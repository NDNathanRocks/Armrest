"""The hourly spend guard: switches the relay off past the monthly cap and back on next month."""

from __future__ import annotations

import datetime as dt
from pathlib import Path
from typing import Any

import yaml

import spend_guard

NOW = dt.datetime(2026, 11, 20, 12, 0, tzinfo=dt.UTC)
ENV = {
    "API_ID": "abc123",
    "STAGE_NAME": "prod",
    "MONTHLY_MESSAGE_CAP": "1000",
    "NORMAL_RATE": "20",
    "NORMAL_BURST": "40",
    "RESERVED_CONCURRENCY": "0",
    "GUARDED_FUNCTIONS": "connect-fn,router-fn",
    "ALARM_TOPIC_ARN": "arn:aws:sns:us-east-2:1:topic",
}


class FakeCloudWatch:
    def __init__(self, messages: float, connects: float) -> None:
        self.values = {"MessageCount": messages, "ConnectCount": connects}
        self.calls: list[dict[str, Any]] = []

    def get_metric_statistics(self, **kw: Any) -> dict[str, Any]:
        self.calls.append(kw)
        v = self.values[kw["MetricName"]]
        return {"Datapoints": [{"Sum": v / 2}, {"Sum": v / 2}]}


class FakeApiGw:
    def __init__(self, rate: int = 20, burst: int = 40) -> None:
        self.settings = {"ThrottlingRateLimit": rate, "ThrottlingBurstLimit": burst}

    def get_stage(self, ApiId: str, StageName: str) -> dict[str, Any]:
        return {"DefaultRouteSettings": dict(self.settings)}

    def update_stage(
        self, ApiId: str, StageName: str, DefaultRouteSettings: dict[str, int]
    ) -> None:
        self.settings.update(DefaultRouteSettings)


class FakeLambda:
    def __init__(self) -> None:
        self.concurrency: dict[str, int | None] = {}

    def put_function_concurrency(
        self, FunctionName: str, ReservedConcurrentExecutions: int
    ) -> None:
        self.concurrency[FunctionName] = ReservedConcurrentExecutions

    def delete_function_concurrency(self, FunctionName: str) -> None:
        self.concurrency[FunctionName] = None


class FakeSns:
    def __init__(self) -> None:
        self.sent: list[dict[str, Any]] = []

    def publish(self, **kw: Any) -> None:
        self.sent.append(kw)


def test_under_cap_does_nothing() -> None:
    api, lam, sns = FakeApiGw(), FakeLambda(), FakeSns()
    out = spend_guard.run(api, lam, FakeCloudWatch(400, 100), sns, ENV, NOW)
    assert out == {"used": 500, "cap": 1000, "was_off": False, "action": "none"}
    assert api.settings == {"ThrottlingRateLimit": 20, "ThrottlingBurstLimit": 40}
    assert lam.concurrency == {} and sns.sent == []


def test_counts_from_the_first_of_the_month() -> None:
    cw = FakeCloudWatch(1, 1)
    spend_guard.run(FakeApiGw(), FakeLambda(), cw, FakeSns(), ENV, NOW)
    assert {c["StartTime"] for c in cw.calls} == {dt.datetime(2026, 11, 1, tzinfo=dt.UTC)}
    assert {c["MetricName"] for c in cw.calls} == {"MessageCount", "ConnectCount"}


def test_over_cap_switches_off_and_emails() -> None:
    api, lam, sns = FakeApiGw(), FakeLambda(), FakeSns()
    out = spend_guard.run(api, lam, FakeCloudWatch(900, 100), sns, ENV, NOW)
    assert out["action"] == "switched_off"
    assert api.settings == {"ThrottlingRateLimit": 0, "ThrottlingBurstLimit": 0}
    assert lam.concurrency == {"connect-fn": 0, "router-fn": 0}
    assert len(sns.sent) == 1 and "cap" in sns.sent[0]["Subject"]


def test_already_off_is_not_emailed_again() -> None:
    api, sns = FakeApiGw(0, 0), FakeSns()
    out = spend_guard.run(api, FakeLambda(), FakeCloudWatch(5000, 0), sns, ENV, NOW)
    assert out["action"] == "none" and sns.sent == []


def test_new_month_switches_back_on() -> None:
    api, lam = FakeApiGw(0, 0), FakeLambda()
    lam.concurrency = {"connect-fn": 0, "router-fn": 0}
    out = spend_guard.run(api, lam, FakeCloudWatch(10, 2), FakeSns(), ENV, NOW)
    assert out["action"] == "switched_on"
    assert api.settings == {"ThrottlingRateLimit": 20, "ThrottlingBurstLimit": 40}
    assert lam.concurrency == {"connect-fn": None, "router-fn": None}


def test_switch_on_restores_router_reservation() -> None:
    api, lam = FakeApiGw(0, 0), FakeLambda()
    spend_guard.run(
        api, lam, FakeCloudWatch(0, 0), FakeSns(), {**ENV, "RESERVED_CONCURRENCY": "5"}, NOW
    )
    assert lam.concurrency == {"connect-fn": None, "router-fn": 5}


def test_no_topic_still_switches_off() -> None:
    api, sns = FakeApiGw(), FakeSns()
    out = spend_guard.run(
        api, FakeLambda(), FakeCloudWatch(2000, 0), sns, {**ENV, "ALARM_TOPIC_ARN": ""}, NOW
    )
    assert out["action"] == "switched_off" and sns.sent == []


class OneBadDay(FakeCloudWatch):
    """Little all month, a flood on one day."""

    def __init__(self, before: float, flood: float, flooded: dt.datetime) -> None:
        super().__init__(0, 0)
        self.points = [
            {"Sum": before, "Timestamp": dt.datetime(2026, 11, 3, tzinfo=dt.UTC)},
            {"Sum": flood, "Timestamp": flooded.replace(hour=0)},
        ]

    def get_metric_statistics(self, **kw: Any) -> dict[str, Any]:
        return {"Datapoints": self.points if kw["MetricName"] == "MessageCount" else []}


def test_one_bad_day_costs_that_day_and_not_the_month() -> None:
    env = {**ENV, "DAILY_SHARE_PERCENT": "10"}
    api, lam, sns = FakeApiGw(), FakeLambda(), FakeSns()
    out = spend_guard.run(api, lam, OneBadDay(200, 150, NOW), sns, env, NOW)
    assert out["action"] == "switched_off" and api.settings["ThrottlingRateLimit"] == 0
    assert "midnight" in sns.sent[0]["Subject"]
    again = spend_guard.run(api, lam, OneBadDay(200, 150, NOW), sns, env, NOW)
    assert again["action"] == "none" and len(sns.sent) == 1
    tomorrow = NOW.replace(hour=0) + dt.timedelta(days=1, minutes=5)
    out = spend_guard.run(api, lam, OneBadDay(200, 150, NOW), sns, env, tomorrow)
    assert out["action"] == "switched_on" and api.settings["ThrottlingRateLimit"] == 20


class _CfnLoader(yaml.SafeLoader):
    pass


_CfnLoader.add_multi_constructor("!", lambda loader, suffix, node: None)


def test_template_wires_the_guard() -> None:
    tpl = yaml.load(
        (Path(__file__).parents[2] / "infra" / "template.yaml").read_text(encoding="utf-8"),
        _CfnLoader,
    )
    assert tpl["Parameters"]["MonthlyMessageCap"]["Default"] > 0
    assert 0 < tpl["Parameters"]["DailySharePercent"]["Default"] < 100
    assert tpl["Parameters"]["MessagesPerSourcePerDay"]["Default"] > 0
    fn = tpl["Resources"]["SpendGuardFunction"]["Properties"]
    assert fn["Handler"] == "spend_guard.handler"
    assert fn["Events"]["Hourly"]["Properties"]["Schedule"] == "rate(5 minutes)"
    # the budget's notification list must stay as deployed: changing it makes CloudFormation replace the budget
    notes = tpl["Resources"]["CostBudget"]["Properties"]["NotificationsWithSubscribers"]
    assert [n["Notification"]["NotificationType"] for n in notes] == ["ACTUAL"]


def test_alarms_email_only_for_lasting_problems() -> None:
    """Owner alerts must not spam: 2 of 3 five-minute periods over a real threshold, no OK emails,
    and the email subscription is its own resource (an unconfirmed inline one is never re-sent)."""
    tpl = yaml.load(
        (Path(__file__).parents[2] / "infra" / "template.yaml").read_text(encoding="utf-8"),
        _CfnLoader,
    )
    res = tpl["Resources"]
    alarms = {k: v["Properties"] for k, v in res.items() if v["Type"] == "AWS::CloudWatch::Alarm"}
    assert len(alarms) >= 4
    for name, alarm in alarms.items():
        assert (alarm["EvaluationPeriods"], alarm["DatapointsToAlarm"]) == (3, 2), name
        assert alarm["Threshold"] >= 10, name
        assert alarm["TreatMissingData"] == "notBreaching", name
        assert "OKActions" not in alarm and "InsufficientDataActions" not in alarm, name
    assert "Subscription" not in res["AlarmTopic"]["Properties"]
    assert res["AlarmEmailSubscription"]["Properties"]["Protocol"] == "email"


def test_a_function_that_cannot_be_stopped_is_tried_again_and_the_email_still_goes() -> None:
    class Broken(FakeLambda):
        broken = True

        def put_function_concurrency(self, FunctionName: str, **kw: Any) -> None:  # noqa: N803
            if self.broken and FunctionName == "connect-fn":
                raise RuntimeError("TooManyRequests")
            super().put_function_concurrency(FunctionName=FunctionName, **kw)

    api, lam, sns = FakeApiGw(), Broken(), FakeSns()
    spend_guard.run(api, lam, FakeCloudWatch(900, 100), sns, ENV, NOW)
    assert api.settings["ThrottlingRateLimit"] == 0 and len(sns.sent) == 1
    assert lam.concurrency == {"router-fn": 0}
    lam.broken = False
    spend_guard.run(api, lam, FakeCloudWatch(900, 100), sns, ENV, NOW)
    assert lam.concurrency == {"connect-fn": 0, "router-fn": 0} and len(sns.sent) == 1
