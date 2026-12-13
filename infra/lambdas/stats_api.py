"""GET <function URL>?days=30 with "Authorization: Bearer <StatsToken>": the owner's dashboard data.

Returns the usage totals (common/usage.py) for recent days, weeks and months, how many homes and
phones the relay knows, and the relay's health over the last 24 hours (Lambda and API Gateway
metrics, this month's messages against the spending cap, and whether the cap switched it off).

Each health part that fails is reported as null with a note, so the dashboard still shows the
rest. The token is a stack parameter (StatsToken); without it this function is not deployed.
"""

from __future__ import annotations

import datetime as dt
import hmac
import json
import logging
import os
from collections.abc import Mapping
from typing import Any

from common.usage import Usage, recent_keys
from spend_guard import is_switched_off, month_usage

log = logging.getLogger()
log.setLevel(logging.INFO)

MIN_TOKEN_LEN = 24
HEALTH_HOURS = 24


def _response(status: int, body: dict[str, Any]) -> dict[str, Any]:
    return {
        "statusCode": status,
        "headers": {"content-type": "application/json", "cache-control": "no-store"},
        "body": json.dumps(body, separators=(",", ":")),
    }


def authorized(headers: Mapping[str, str], token: str) -> bool:
    if len(token) < MIN_TOKEN_LEN:
        return False  # a missing or short token never opens the stats
    bearer = {k.lower(): v for k, v in headers.items()}.get("authorization", "")
    if not bearer.lower().startswith("bearer "):
        return False
    return hmac.compare_digest(bearer[7:].strip().encode(), token.encode())


def _days(query: Mapping[str, str] | None) -> int:
    try:
        return max(1, min(400, int((query or {}).get("days", "30"))))
    except ValueError:
        return 30


def usage_report(usage: Usage, days: int, now: float) -> dict[str, Any]:
    day_keys = recent_keys("d", days, now)
    week_keys = recent_keys("w", 12, now)
    month_keys = recent_keys("m", 12, now)
    by_day, by_week, by_month = (
        usage.read("d", day_keys),
        usage.read("w", week_keys),
        usage.read("m", month_keys),
    )
    return {
        "days": [{"date": k, **by_day[k]} for k in day_keys],
        "weeks": [{"week": k, **by_week[k]} for k in week_keys],
        "months": [{"month": k, **by_month[k]} for k in month_keys],
    }


def totals(dynamodb: Any, env: Mapping[str, str]) -> dict[str, int | None]:
    """Homes and phones the relay knows, counted exactly (DescribeTable's ItemCount lags up to 6
    hours, and would count removed phones). A COUNT scan returns no items: about 1 read unit per
    16,000 rooms, so it stays cheap; if it fails, the lagging count is better than none."""
    out: dict[str, int | None] = {}
    for name, table, live_only in (
        ("homes", "ROOMS_TABLE", False),
        ("phones", "DEVICES_TABLE", True),
    ):
        try:
            out[name] = _count(dynamodb, env[table], live_only)
        except Exception:  # noqa: BLE001 - report what we can
            log.warning("count %s failed", table, exc_info=True)
            try:
                out[name] = int(dynamodb.describe_table(TableName=env[table])["Table"]["ItemCount"])
            except Exception:  # noqa: BLE001
                out[name] = None
    return out


def _count(dynamodb: Any, table: str, live_only: bool) -> int:
    """Rows in ``table``; with ``live_only``, leaving out phones that were removed (revoked)."""
    kwargs: dict[str, Any] = {"TableName": table, "Select": "COUNT"}
    if live_only:
        kwargs["FilterExpression"] = "attribute_not_exists(revoked) OR revoked = :no"
        kwargs["ExpressionAttributeValues"] = {":no": {"BOOL": False}}
    total = 0
    while True:
        page = dynamodb.scan(**kwargs)
        total += int(page["Count"])
        if "LastEvaluatedKey" not in page:
            return total
        kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]


def _metric(qid: str, namespace: str, name: str, dims: dict[str, str], stat: str) -> dict[str, Any]:
    return {
        "Id": qid,
        "MetricStat": {
            "Metric": {
                "Namespace": namespace,
                "MetricName": name,
                "Dimensions": [{"Name": k, "Value": v} for k, v in dims.items()],
            },
            "Period": 3600,
            "Stat": stat,
        },
        "ReturnData": True,
    }


def health(cloudwatch: Any, apigw: Any, env: Mapping[str, str], now: dt.datetime) -> dict[str, Any]:
    api = {"ApiId": env["API_ID"], "Stage": env["STAGE_NAME"]}
    router = {"FunctionName": env["ROUTER_FUNCTION"]}
    connect = {"FunctionName": env["CONNECT_FUNCTION"]}
    queries = [
        _metric("messages", "AWS/ApiGateway", "MessageCount", api, "Sum"),
        _metric("connects", "AWS/ApiGateway", "ConnectCount", api, "Sum"),
        _metric("api_errors", "AWS/ApiGateway", "IntegrationError", api, "Sum"),
        _metric("router_calls", "AWS/Lambda", "Invocations", router, "Sum"),
        _metric("router_errors", "AWS/Lambda", "Errors", router, "Sum"),
        _metric("router_throttles", "AWS/Lambda", "Throttles", router, "Sum"),
        _metric("router_p95_ms", "AWS/Lambda", "Duration", router, "p95"),
        _metric("connect_calls", "AWS/Lambda", "Invocations", connect, "Sum"),
        _metric("connect_errors", "AWS/Lambda", "Errors", connect, "Sum"),
    ]
    start = (now - dt.timedelta(hours=HEALTH_HOURS)).replace(minute=0, second=0, microsecond=0)
    hours = [start + dt.timedelta(hours=h) for h in range(HEALTH_HOURS + 1)]
    out: dict[str, Any] = {"hours": [h.strftime("%Y-%m-%dT%H:00Z") for h in hours], "notes": []}
    try:
        resp = cloudwatch.get_metric_data(
            MetricDataQueries=queries, StartTime=start, EndTime=now, ScanBy="TimestampAscending"
        )
        series: dict[str, list[float | None]] = {}
        for result in resp.get("MetricDataResults", []):
            values = {
                ts.astimezone(dt.UTC).replace(minute=0, second=0, microsecond=0): v
                for ts, v in zip(
                    result.get("Timestamps", []), result.get("Values", []), strict=False
                )
            }
            series[result["Id"]] = [values.get(h) for h in hours]
        out["series"] = series
    except Exception:  # noqa: BLE001 - report what we can
        log.warning("get_metric_data failed", exc_info=True)
        out["series"] = None
        out["notes"].append("CloudWatch metrics unavailable")

    cap = int(env.get("MONTHLY_MESSAGE_CAP") or 0)
    out["month"] = {"cap": cap or None, "used": None}
    try:
        out["month"]["used"] = month_usage(cloudwatch, env["API_ID"], now)
    except Exception:  # noqa: BLE001
        log.warning("month_usage failed", exc_info=True)
        out["notes"].append("monthly usage unavailable")
    try:
        out["switched_off"] = is_switched_off(apigw, env["API_ID"], env["STAGE_NAME"])
    except Exception:  # noqa: BLE001
        log.warning("get_stage failed", exc_info=True)
        out["switched_off"] = None
        out["notes"].append("relay switch state unavailable")
    out["status"] = _status(out)
    return out


def _total(series: dict[str, list[float | None]] | None, key: str) -> float:
    return sum(v or 0 for v in (series or {}).get(key, []))


def _status(h: Mapping[str, Any]) -> str:
    """off: the spending cap switched the relay off; degraded: errors or throttles; else ok."""
    if h.get("switched_off"):
        return "off"
    series = h.get("series")
    if series is None:
        return "unknown"
    calls = _total(series, "router_calls") + _total(series, "connect_calls")
    errors = _total(series, "router_errors") + _total(series, "connect_errors")
    if _total(series, "router_throttles") > 0 or (calls and errors / calls > 0.01):
        return "degraded"
    return "ok"


def run(
    event: Mapping[str, Any],
    usage: Usage,
    dynamodb: Any,
    cloudwatch: Any,
    apigw: Any,
    env: Mapping[str, str],
    now: dt.datetime,
) -> dict[str, Any]:
    method = (event.get("requestContext") or {}).get("http", {}).get("method", "GET")
    if method != "GET":
        return _response(405, {"error": "GET only"})
    if not authorized(event.get("headers") or {}, env.get("STATS_TOKEN", "")):
        return _response(401, {"error": "unauthorized"})
    days = _days(event.get("queryStringParameters"))
    body: dict[str, Any] = {
        "generated_at": now.isoformat(timespec="seconds").replace("+00:00", "Z"),
        **usage_report(usage, days, now.timestamp()),
        "totals": totals(dynamodb, env),
        "health": health(cloudwatch, apigw, env, now),
    }
    return _response(200, body)


def handler(event: dict[str, Any], context: Any = None) -> dict[str, Any]:
    import boto3

    from common.runtime import get_store

    return run(
        event,
        get_store().usage,
        boto3.client("dynamodb"),
        boto3.client("cloudwatch"),
        boto3.client("apigatewayv2"),
        dict(os.environ),
        dt.datetime.now(dt.UTC),
    )
