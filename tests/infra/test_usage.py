"""The relay's anonymous usage totals (common/usage.py), as the owner's dashboard reads them."""

from __future__ import annotations

import datetime as dt
import json
from typing import Any

import pytest

from common import usage
from common.usage import Usage, recent_keys
from infra_support import PC_HEADERS, ROOM, World, button, msg


def today(world: World) -> dict[str, int]:
    key = usage.day_key(dt.datetime.now(dt.UTC).timestamp())
    return world.store.usage.read("d", [key])[key]


def setup_room(world: World) -> str:
    world.connect_pc()
    return str(world.pair_phone("p1", "Pixel")["device_id"])


def test_a_new_home_and_a_new_phone_are_counted(world: World) -> None:
    setup_room(world)
    day = today(world)
    assert day["new_homes"] == 1 and day["new_homes_app"] == 1 and day["pc_connects"] == 1
    assert day["new_phones"] == 1 and day["active_home"] == 1 and day["active_phone"] == 1
    assert day["active_home_app"] == 1 and "new_homes_ext" not in day


def test_homes_and_phones_count_once_a_period_however_often_they_connect(world: World) -> None:
    device = setup_room(world)
    world.connect_pc("pc-2")
    token = world.pair_phone("p2", "Other")["device_token"]
    for n in range(3):
        assert world.connect_phone(f"again-{n}", token=token)["statusCode"] == 200
    day = today(world)
    assert day["pc_connects"] == 2 and day["new_homes"] == 1  # the second connect is the same home
    assert day["phone_connects"] == 3 and day["active_phone"] == 2 and day["active_home"] == 1
    now = dt.datetime.now(dt.UTC).timestamp()
    week = world.store.usage.read("w", [usage.week_key(now)])[usage.week_key(now)]
    month = world.store.usage.read("m", [usage.month_key(now)])[usage.month_key(now)]
    assert week["active_home"] == month["active_home"] == 1
    assert week["active_phone"] == month["active_phone"] == 2
    assert device


def test_a_fresh_container_does_not_count_a_home_twice(world: World) -> None:
    setup_room(world)
    fresh = Usage(world.store._idem)  # a new Lambda container: empty memo, same table
    fresh.seen("home", ROOM)
    assert today(world)["active_home"] == 1


def test_the_extension_is_told_apart_from_the_app(world: World) -> None:
    offer = f"armrest.v1, k.{PC_HEADERS['Authorization'][7:]}, h.{PC_HEADERS['X-Room-Secret-Hash']}"
    assert world.connect_pc(headers={"Sec-WebSocket-Protocol": offer})["statusCode"] == 200
    day = today(world)
    assert (
        day["new_homes_ext"] == 1 and day["active_home_ext"] == 1 and "active_home_app" not in day
    )


def test_commands_buttons_and_results_are_counted(world: World) -> None:
    setup_room(world)
    world.send("p1", button("k1", "c1", "play_pause"))
    world.send("p1", button("k2", "c2", "play_pause"))
    world.send("p1", button("k2", "c2", "play_pause"))  # a retry: de-duplicated, not a command
    world.send("p1", msg("cmd.text", {"command_id": "c3", "idempotency_key": "k3", "text": "hi"}))
    world.send("p1", msg("audio.begin", {"command_id": "c4", "idempotency_key": "k4"}))
    for _ in range(5):  # a touchpad stream counts the phone once, not every move
        world.send("p1", msg("input.pointer", {"dx": 1, "dy": 1}))
    world.send(
        "pc-1",
        msg(
            "cmd.result",
            {
                "command_id": "c1",
                "ok": True,
                "message": "ok",
                "latency_ms": 420.0,
                "tier_used": "dom",
            },
        ),
    )
    world.send(
        "pc-1",
        msg("cmd.result", {"command_id": "c3", "ok": False, "message": "no", "latency_ms": 4200.0}),
    )
    day = today(world)
    assert day["commands"] == 4 and day["cmd_button"] == 2 and day["b_play_pause"] == 2
    assert day["cmd_text"] == 1 and day["cmd_voice"] == 1 and day["cmd_duplicates"] == 1
    assert day["active_touchpad_phone"] == 1 and day["active_home_using"] == 1
    assert day["results_ok"] == 1 and day["results_failed"] == 1
    assert day["lat_under_1s"] == 1 and day["lat_slow"] == 1 and day["tier_dom"] == 1


def test_made_up_button_names_are_not_counted_by_name(world: World) -> None:
    setup_room(world)
    world.send("p1", button("k1", "c1", "x" * 30))
    assert not any(name.startswith("b_") for name in today(world))


def test_a_command_while_the_pc_is_away_counts_as_pc_offline(world: World) -> None:
    setup_room(world)
    world.api.gone.add("pc-1")
    world.send("p1", button("k1", "c1", "next"))
    day = today(world)
    assert day["cmd_pc_offline"] == 1 and "commands" not in day


def test_nothing_identifying_is_stored(world: World) -> None:
    device = setup_room(world)
    world.send("p1", button("k1", "c1", "next"))
    rows = world.store._idem.scan()["Items"]
    stats = [r for r in rows if str(r["pk"]).startswith(("stats#", "seen#"))]
    assert stats
    dump = json.dumps(stats, default=str)
    assert ROOM not in dump and device not in dump and "Pixel" not in dump
    assert all(int(r["ttl"]) > 0 for r in stats)


def test_a_failing_table_never_breaks_the_relay(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    def boom(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError("DynamoDB is down")

    setup_room(world)
    monkeypatch.setattr(
        world.store.usage, "_table", type("T", (), {"put_item": boom, "update_item": boom})()
    )
    world.send("p1", button("k1", "c1", "next"))
    assert world.api.to("pc-1", "cmd.button")  # still delivered


def test_period_keys() -> None:
    ts = dt.datetime(2026, 12, 31, 23, 0, tzinfo=dt.UTC).timestamp()
    assert usage.day_key(ts) == "2026-12-31" and usage.month_key(ts) == "2026-12"
    assert usage.week_key(ts) == "2026-W53"
    assert usage.period_end("d", ts) == dt.datetime(2027, 1, 1, tzinfo=dt.UTC).timestamp()
    assert usage.period_end("m", ts) == dt.datetime(2027, 1, 1, tzinfo=dt.UTC).timestamp()
    assert usage.period_end("w", ts) == dt.datetime(2027, 1, 4, tzinfo=dt.UTC).timestamp()
    assert recent_keys("d", 3, ts) == ["2026-12-29", "2026-12-30", "2026-12-31"]
    assert recent_keys("m", 2, ts) == ["2026-11", "2026-12"]
    assert recent_keys("w", 2, ts) == ["2026-W52", "2026-W53"]


# ---------------------------------------------------------------------------- Wi-Fi reports


def report(rid: str, day: str, **counts: int) -> dict[str, Any]:
    return msg("usage.report", {"report_id": rid * 32, "day": day, "counts": counts})


def day_ago(n: int) -> str:
    return (dt.datetime.now(dt.UTC) - dt.timedelta(days=n)).strftime("%Y-%m-%d")


def test_wifi_use_reported_by_the_pc_is_counted_once(world: World) -> None:
    world.connect_pc()
    today_key = day_ago(0)
    r = report("a", today_key, commands=40, cmd_button=30, cmd_voice=10, phones=2, b_play_pause=25)
    world.send("pc-1", r)
    world.send("pc-1", r)  # resent after a reconnect: counted once
    world.send("pc-1", report("b", today_key, commands=2, cmd_text=2))
    day = today(world)
    assert day["wifi_commands"] == 42 and day["wifi_cmd_button"] == 30
    assert day["wifi_cmd_voice"] == 10 and day["wifi_cmd_text"] == 2 and day["wifi_phones"] == 2
    assert day["b_play_pause"] == 25  # buttons are ranked across Wi-Fi and the relay
    assert day["active_home_using"] == 1 and day["active_wifi_home"] == 1
    assert "commands" not in day  # relay commands stay apart from Wi-Fi ones
    assert world.api.to("pc-1", "error") == []  # no reply at all: each one costs a message


def test_a_report_lands_on_its_own_day(world: World) -> None:
    world.connect_pc()
    world.send("pc-1", report("c", day_ago(2), commands=5))
    key = day_ago(2)
    assert world.store.usage.read("d", [key])[key]["wifi_commands"] == 5
    assert "wifi_commands" not in today(world)


@pytest.mark.parametrize(
    ("day", "counts"),
    [
        (day_ago(-1), {"commands": 5}),  # the future
        (day_ago(8), {"commands": 5}),  # older than a week
        (day_ago(0), {"commands": 100_001}),  # beyond belief
        (day_ago(0), {"commands": -3, "made_up": 4, "b_not_a_button": 2}),
        ("2026-13-45", {"commands": 5}),
    ],
)
def test_bad_reports_count_nothing(world: World, day: str, counts: dict[str, int]) -> None:
    world.connect_pc()
    world.send("pc-1", msg("usage.report", {"report_id": "d" * 32, "day": day, "counts": counts}))
    keys = [day_ago(n) for n in range(-1, 9)]
    rows = world.store.usage.read("d", keys)
    assert not any(k.startswith(("wifi_", "b_")) for row in rows.values() for k in row)


def test_a_phone_cannot_send_a_usage_report(world: World) -> None:
    setup_room(world)
    world.send("p1", report("e", day_ago(0), commands=5))
    assert "wifi_commands" not in today(world)


# ---------------------------------------------------------------------------- retention


def test_a_home_active_again_this_week_counts_as_returning(world: World) -> None:
    now = dt.datetime.now(dt.UTC).timestamp()
    clock = {"t": now - 7 * 86400}
    u = Usage(world.store._idem, clock=lambda: clock["t"])
    u.seen("home_using", "room-a")  # last week
    clock["t"] = now
    u.seen("home_using", "room-a")  # back this week
    u.seen("home_using", "room-b")  # new this week
    week = u.read("w", [usage.week_key(now)])[usage.week_key(now)]
    assert week["active_home_using"] == 2 and week["returning_home_using"] == 1
    # last week's marker lasts through this week, then expires
    last = usage.previous_key("w", now)
    ttl = world.store._idem.get_item(
        Key={"pk": f"seen#w#{last}#home_using#{usage.fingerprint('home_using|room-a')}"}
    )
    assert int(ttl["Item"]["ttl"]) >= usage.period_end("w", now)


# ---------------------------------------------------------------------------- results


def result(ok: bool, reason: str | None = None) -> dict[str, Any]:
    payload: dict[str, Any] = {"command_id": "c1", "ok": ok, "message": "x", "latency_ms": 400}
    if reason:
        payload["reason"] = reason
    return msg("cmd.result", payload)


def test_failure_reasons_are_counted_from_a_known_list(world: World) -> None:
    setup_room(world)
    world.send("pc-1", result(False, "no_media"))
    world.send("pc-1", result(False, "something new"))  # an older relay list: "other"
    day = today(world)
    assert day["fail_no_media"] == 1 and day["fail_other"] == 1 and day["results_failed"] == 2


def test_a_pc_that_counts_its_own_results_is_not_counted_twice(world: World) -> None:
    setup_room(world)
    world.send("pc-1", msg("state.sync", {"relay_info": True, "reports_results": True}))
    world.send("pc-1", result(True))
    world.send("pc-1", result(False, "no_media"))
    day = today(world)
    assert "results_ok" not in day and "fail_no_media" not in day
    assert world.api.to("p1", "cmd.result")  # the phones still get them


def test_the_pcs_report_carries_results_apps_and_its_version(world: World) -> None:
    world.connect_pc()
    counts = {
        "results_ok": 9, "results_failed": 1, "lat_under_1s": 8, "lat_slow": 2, "tier_dom": 9,
        "fail_no_media": 1, "fail_made_up": 5, "app_netflix": 6, "app_spotify": 4,
        "app_myspace": 3, "ver_0_9_0": 7, "ver_bad": 1,
    }  # fmt: skip
    world.send("pc-1", report("f", day_ago(0), **counts))
    day = today(world)
    assert day["results_ok"] == 9 and day["results_failed"] == 1 and day["lat_slow"] == 2
    assert day["fail_no_media"] == 1 and day["app_netflix"] == 6 and day["app_spotify"] == 4
    assert day["ver_0_9_0"] == 1  # one home on that version, however it is reported
    assert not {"fail_made_up", "app_myspace", "ver_bad"} & set(day)
