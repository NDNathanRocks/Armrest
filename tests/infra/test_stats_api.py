"""The owner's stats endpoint (stats_api.py): who may read it and what it returns."""

from __future__ import annotations

import datetime as dt
import json
from typing import Any

import stats_api
from infra_support import World, button

TOKEN = "t" * 32
NOW = dt.datetime.now(dt.UTC)
ENV = {
    "STATS_TOKEN": TOKEN,
    "API_ID": "api",
    "STAGE_NAME": "prod",
    "ROUTER_FUNCTION": "router",
    "CONNECT_FUNCTION": "connect",
    "MONTHLY_MESSAGE_CAP": "2000000",
    "ROOMS_TABLE": "rooms",
    "DEVICES_TABLE": "devices",
}


class FakeCloudWatch:
    def __init__(self, fail: bool = False) -> None:
        self.fail = fail

    def get_metric_data(self, **kwargs: Any) -> dict[str, Any]:
        if self.fail:
            raise RuntimeError("no metrics")
        hour = kwargs["StartTime"] + dt.timedelta(hours=1)
        values = {"router_calls": 100.0, "router_errors": 5.0}
        return {
            "MetricDataResults": [
                {"Id": q["Id"], "Timestamps": [hour], "Values": [values.get(q["Id"], 0.0)]}
                for q in kwargs["MetricDataQueries"]
            ]
        }

    def get_metric_statistics(self, **kwargs: Any) -> dict[str, Any]:
        if self.fail:
            raise RuntimeError("no metrics")
        return {"Datapoints": [{"Sum": 1000.0}]}


class FakeApiGw:
    def __init__(self, off: bool = False) -> None:
        self.off = off

    def get_stage(self, **kwargs: Any) -> dict[str, Any]:
        rate = 0 if self.off else 500
        return {"DefaultRouteSettings": {"ThrottlingRateLimit": rate, "ThrottlingBurstLimit": rate}}


class FakeDynamo:
    """3 homes; 9 phones of which 2 were removed. Counts come back in two pages, like a big table."""

    def __init__(self, scan_fails: bool = False) -> None:
        self.scan_fails = scan_fails

    def scan(self, **kw: Any) -> dict[str, Any]:
        if self.scan_fails:
            raise RuntimeError("AccessDenied")
        assert kw["Select"] == "COUNT"
        n = {"rooms": 3, "devices": 7 if "FilterExpression" in kw else 9}[kw["TableName"]]
        if "ExclusiveStartKey" not in kw:
            return {"Count": 1, "LastEvaluatedKey": {"k": "1"}}
        return {"Count": n - 1}

    def describe_table(self, TableName: str) -> dict[str, Any]:  # noqa: N803
        return {"Table": {"ItemCount": {"rooms": 30, "devices": 90}[TableName]}}


def call(
    world: World,
    headers: dict[str, str] | None = None,
    method: str = "GET",
    cloudwatch: Any = None,
    apigw: Any = None,
    env: dict[str, str] | None = None,
    query: dict[str, str] | None = None,
) -> tuple[int, dict[str, Any]]:
    event = {
        "requestContext": {"http": {"method": method}},
        "headers": {"authorization": f"Bearer {TOKEN}"} if headers is None else headers,
        "queryStringParameters": query,
    }
    resp = stats_api.run(
        event,
        world.store.usage,
        FakeDynamo(),
        cloudwatch or FakeCloudWatch(),
        apigw or FakeApiGw(),
        ENV if env is None else env,
        NOW,
    )
    return resp["statusCode"], json.loads(resp["body"])


def test_no_token_wrong_token_or_a_short_configured_token_is_refused(world: World) -> None:
    assert call(world, headers={})[0] == 401
    assert call(world, headers={"authorization": "Bearer nope"})[0] == 401
    assert call(world, headers={"Authorization": f"Bearer {TOKEN}"})[0] == 200
    assert (
        call(world, env={**ENV, "STATS_TOKEN": "short"}, headers={"authorization": "Bearer short"})[
            0
        ]
        == 401
    )
    assert call(world, method="POST")[0] == 405


def test_usage_totals_and_health_come_back_together(world: World) -> None:
    world.connect_pc()
    world.pair_phone("p1")
    world.send("p1", button("k1", "c1", "next"))
    status, body = call(world, query={"days": "7"})
    assert status == 200
    assert len(body["days"]) == 7 and body["days"][-1]["date"] == NOW.strftime("%Y-%m-%d")
    today = body["days"][-1]
    assert today["commands"] == 1 and today["active_home"] == 1 and today["b_next"] == 1
    assert body["days"][0] == {"date": body["days"][0]["date"]}  # quiet days are just empty
    assert len(body["weeks"]) == 12 and body["weeks"][-1]["active_phone"] == 1
    assert len(body["months"]) == 12 and body["months"][-1]["active_home"] == 1
    assert body["totals"] == {"homes": 3, "phones": 7}
    health = body["health"]
    assert len(health["hours"]) == 25 and health["series"]["router_calls"][1] == 100.0
    assert health["month"] == {"cap": 2000000, "used": 2000}  # messages + connects
    assert health["switched_off"] is False
    assert health["status"] == "degraded"  # 5 errors in 100 calls is past 1%


def test_health_says_off_and_survives_missing_metrics(world: World) -> None:
    status, body = call(world, cloudwatch=FakeCloudWatch(fail=True), apigw=FakeApiGw(off=True))
    assert status == 200
    health = body["health"]
    assert health["series"] is None and health["month"]["used"] is None
    assert health["status"] == "off" and len(health["notes"]) == 2


def test_days_are_clamped(world: World) -> None:
    assert len(call(world, query={"days": "9999"})[1]["days"]) == 400
    assert len(call(world, query={"days": "x"})[1]["days"]) == 30


def test_totals_fall_back_to_the_lagging_count() -> None:
    env = {"ROOMS_TABLE": "rooms", "DEVICES_TABLE": "devices"}
    assert stats_api.totals(FakeDynamo(scan_fails=True), env) == {"homes": 30, "phones": 90}
