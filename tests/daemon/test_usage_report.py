"""Wi-Fi usage totals (usage_report.py): what is counted, what is sent, and that it is only counts."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from contracts import (
    AudioBegin,
    AudioChunk,
    CmdButton,
    CmdText,
    InputKey,
    InputPointer,
    Message,
    UsageReportPayload,
    envelope,
)
from usage_report import APP_KEYS, KEEP_DAYS, WifiUsage, app_key

DAY = 1_765_600_000.0  # 2025-12-13 04:26 UTC
ROOM = "room-abcdef12"


def button(action: str = "play_pause", n: int = 1) -> Message:
    return envelope(
        CmdButton, ROOM, {"command_id": f"c{n}", "idempotency_key": f"k{n}", "action": action}
    )


def text() -> Message:
    return envelope(CmdText, ROOM, {"command_id": "t", "idempotency_key": "t", "text": "pause"})


def voice() -> Message:
    return envelope(
        AudioBegin, ROOM, {"command_id": "v", "idempotency_key": "v", "mime": "audio/webm"}
    )


def pointer() -> Message:
    return envelope(InputPointer, ROOM, {"dx": 3, "dy": 1})


def usage_at(path: Path | None, t: list[float], enabled: bool = True) -> WifiUsage:
    return WifiUsage(path, enabled=enabled, clock=lambda: t[0])


def totals(reports: list[UsageReportPayload]) -> dict[str, dict[str, int]]:
    return {r.day: dict(r.counts) for r in reports}


def test_counts_commands_buttons_phones_and_inputs_once() -> None:
    t = [DAY]
    u = usage_at(None, t)
    for n in range(3):
        u.record(button(n=n), "phone-a")
    u.record(button("next"), "phone-b")
    u.record(text(), "phone-a")
    u.record(voice(), "phone-b")
    for _ in range(50):  # a touchpad stream: one "used the touchpad today"
        u.record(pointer(), "phone-a")
    u.record(envelope(InputKey, ROOM, {"key": "enter"}), "phone-a")
    u.record(envelope(AudioChunk, ROOM, {"command_id": "v", "seq": 0, "b64": "AA=="}), "phone-b")
    assert totals(u.pending()) == {
        "2025-12-13": {
            "commands": 6,
            "cmd_button": 4,
            "b_play_pause": 3,
            "b_next": 1,
            "cmd_text": 1,
            "cmd_voice": 1,
            "phones": 2,
            "touchpad": 1,
            "keyboard": 1,
        }
    }


def test_sends_only_what_is_new_and_each_report_has_its_own_id() -> None:
    t = [DAY]
    u = usage_at(None, t)
    u.record(button(), "phone-a")
    first = u.pending()
    u.sent(first[0])
    assert u.pending() == []
    u.record(button(n=2), "phone-a")  # the same phone: no new "phones"
    second = u.pending()
    assert totals(second) == {"2025-12-13": {"commands": 1, "cmd_button": 1, "b_play_pause": 1}}
    assert second[0].report_id != first[0].report_id
    t[0] += 86400  # the next day is its own report; yesterday's leftovers go with it
    u.record(text(), "phone-a")
    assert set(totals(u.pending())) == {"2025-12-13", "2025-12-14"}


def test_off_means_nothing_is_counted_or_sent(tmp_path: Path) -> None:
    u = usage_at(tmp_path / "usage.json", [DAY], enabled=False)
    u.record(button(), "phone-a")
    assert u.pending() == [] and not (tmp_path / "usage.json").exists()


def test_survives_a_restart_and_forgets_after_a_week(tmp_path: Path) -> None:
    path = tmp_path / "usage.json"
    t = [DAY]
    u = usage_at(path, t)
    u.record(button(), "phone-a")
    again = usage_at(path, t)
    again.record(button(n=2), "phone-a")  # the same salt: the phone is still known
    assert totals(again.pending())["2025-12-13"]["phones"] == 1
    t[0] += (KEEP_DAYS + 1) * 86400
    assert usage_at(path, t).pending() == []


def test_the_file_holds_no_phone_ids_or_contents(tmp_path: Path) -> None:
    path = tmp_path / "usage.json"
    u = usage_at(path, [DAY])
    u.record(button(), "phone-secret-id")
    u.record(
        envelope(
            CmdText, ROOM, {"command_id": "t", "idempotency_key": "t", "text": "play my diary"}
        ),
        "phone-secret-id",
    )
    raw = path.read_text(encoding="utf-8")
    assert "phone-secret-id" not in raw and "diary" not in raw
    sent = json.dumps([r.model_dump() for r in u.pending()])
    assert "phone" not in sent.replace('"phones"', "") and "diary" not in sent


def test_a_damaged_file_starts_afresh(tmp_path: Path) -> None:
    path = tmp_path / "usage.json"
    path.write_text('{"days": {"2025-12-13": {"counts": 5}}, "salt": 3}', encoding="utf-8")
    u = usage_at(path, [DAY])
    assert u.pending() == []
    u.record(button(), "phone-a")
    assert totals(u.pending())["2025-12-13"]["commands"] == 1


# --------------------------------------------------------------------------- results, apps, version


def test_every_result_is_counted_with_its_reason_speed_and_app() -> None:
    from contracts import CmdResultPayload

    u = usage_at(None, [DAY])
    u.result(
        CmdResultPayload(command_id="a", ok=True, message="", tier_used="dom", latency_ms=300),
        "netflix",
    )
    u.result(
        CmdResultPayload(command_id="b", ok=False, message="", latency_ms=4000, reason="no_media"),
        "web",
    )
    u.result(CmdResultPayload(command_id="c", ok=False, message=""), "made_up")
    assert totals(u.pending())["2025-12-13"] == {
        "results_ok": 1, "results_failed": 2, "lat_under_1s": 1, "lat_slow": 1, "tier_dom": 1,
        "fail_no_media": 1, "fail_other": 1, "app_netflix": 1, "app_web": 2,
    }  # fmt: skip


def test_the_version_goes_once_a_day() -> None:
    t = [DAY]
    u = WifiUsage(None, clock=lambda: t[0], version="0.9.0")
    first = u.pending()
    assert totals(first) == {"2025-12-13": {"ver_0_9_0": 1}}
    u.sent(first[0])
    assert u.pending() == []
    t[0] += 86400
    assert totals(u.pending()) == {"2025-12-14": {"ver_0_9_0": 1}}
    assert WifiUsage(None, version="0.9.0-dev").pending() == []  # a dev build is not tracked


@pytest.mark.parametrize(
    ("app", "source", "url", "key"),
    [
        (None, "youtube", "https://www.youtube.com/watch?v=x", "youtube"),
        (None, "ytmusic", "https://music.youtube.com/", "ytmusic"),
        ("Spotify", "other", None, "spotify"),
        ("VLC media player", "other", None, "vlc"),
        ("Some Player", "other", None, "desktop"),
        (None, None, "https://www.netflix.com/watch/1", "netflix"),
        (None, None, "https://www.primevideo.com/", "prime_video"),
        (None, None, "https://example.org/", "web"),
        (None, None, None, "none"),
    ],
)
def test_apps_are_known_names_or_a_plain_kind(
    app: str | None, source: str | None, url: str | None, key: str
) -> None:
    from contracts import NowPlaying

    playing = None if source is None else NowPlaying(title="t", source=source, app=app)  # type: ignore[arg-type]
    assert app_key(playing, url) == key
    assert key in APP_KEYS
