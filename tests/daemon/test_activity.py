"""The Control Center's Activity list (activity.py) and the PC window's own commands."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from typing import Any

import pytest

from activity import MAX_ENTRIES, REASONS, ActivityLog, describe
from command_queue import CommandRequest
from contracts import FAIL_REASONS, CmdButton, CmdText, envelope
from event_bus import EventBus
from service import THIS_PC, CommandService
from support import AgentEnv
from timers import TimerService


def test_entries_read_like_the_phone_and_say_why_they_failed() -> None:
    log = ActivityLog(clock=lambda: 100.0)
    log.started("a", "Jane's iPhone", "button", "play_pause", None)
    log.started("b", "Sam's Pixel", "text", None, "open netflix")
    log.started("c", "Jane's iPhone", "voice", None, None)
    log.finished("a", True, "", None, 240)
    log.finished("b", False, "", "no_media", 900)
    log.finished("c", True, "Paused", None, 300, heard="pause it")
    a, b, c = sorted(log.entries(), key=lambda e: e.command_id)
    assert (a.what, a.outcome) == ("Play / pause", "Done")
    assert (b.what, b.outcome) == ("\u201copen netflix\u201d", "Failed: nothing was playing")
    assert (c.what, c.outcome) == ("\u201cpause it\u201d", "Paused")  # the words heard
    assert [e.command_id for e in log.entries()] == ["c", "b", "a"]  # newest first


def test_a_resent_command_is_one_line_and_the_list_is_bounded() -> None:
    log = ActivityLog()
    log.started("a", "Phone", "button", "next", None)
    log.started("a", "Phone", "button", "next", None)
    assert len(log.entries()) == 1
    for i in range(MAX_ENTRIES + 20):
        log.started(f"x{i}", "Phone", "button", "next", None)
    assert len(log.entries()) == MAX_ENTRIES
    log.clear()
    assert log.entries() == []


def test_every_failure_the_app_can_report_says_why() -> None:
    assert FAIL_REASONS - {"other"} <= set(REASONS)


def test_unknown_buttons_read_as_words() -> None:
    assert describe("button", "close_tab", None) == "Close tab"
    assert describe("voice", None, None) == "Voice command"


@pytest.fixture
async def svc(env: AgentEnv) -> AsyncIterator[CommandService]:
    timers = TimerService(lambda info: asyncio.sleep(0))
    env.deps.timers = timers
    service = CommandService(
        room_id="room1",
        bus=EventBus(),
        runner=env.runner(),
        browser=env.browser,
        os_ctl=env.os,
        telemetry=env.telemetry,
        timers=timers,
        mode="lan",
        state_poll_s=3600,
    )
    await service.start()
    yield service
    await service.stop()


def results(svc: CommandService) -> list[dict[str, Any]]:
    out = [json.loads(e.data) for e in svc.bus.replay_since(0)]
    return [e["payload"] for e in out if e["type"] == "cmd.result"]


async def until_done(svc: CommandService, n: int = 1) -> None:
    async with asyncio.timeout(3):
        while sum(e.done for e in svc.activity.entries()) < n:
            await asyncio.sleep(0.01)


async def test_phone_commands_land_in_the_activity_list(svc: CommandService) -> None:
    svc.device_connected("d1", "Jane's iPhone")
    press = {"command_id": "c1", "idempotency_key": "k1", "action": "next"}
    await svc.handle_envelope(envelope(CmdButton, "room1", press, from_="d1"), "d1")
    await until_done(svc)
    entry = svc.activity.entries()[0]
    assert (entry.who, entry.what, entry.ok) == ("Jane's iPhone", "Next", True)
    # the same press again (a flaky network): answered from cache, still one line
    await svc.handle_envelope(
        envelope(CmdButton, "room1", {**press, "command_id": "c2"}, from_="d1"), "d1"
    )
    assert len(svc.activity.entries()) == 1


async def test_the_pc_window_controls_the_tv_like_the_owners_phone(
    svc: CommandService, env: AgentEnv
) -> None:
    assert await svc.local_command(action="next") is None
    await until_done(svc)
    assert env.browser.calls.count("media:next") == 1
    assert svc.activity.entries()[0].who == "This PC"
    assert await svc.local_command(text="volume to 20") is None
    await until_done(svc, 2)
    assert env.os.volume == 20
    assert svc.activity.entries()[0].what == "\u201cvolume to 20\u201d"
    assert await svc.local_command(text="   ") == "Type what the TV should do"
    said: list[str] = []
    svc.on_level = said.append
    assert await svc.local_command(action="volume_set", args={"level": 35}) is None
    assert said == ["Volume 35%"]  # the TV shows it, like the phone does
    assert env.os.volume == 35 and svc.state.state.volume == 35  # at once, not queued
    assert all(r["ok"] for r in results(svc))


async def test_the_pc_window_respects_an_ended_trial(svc: CommandService) -> None:
    class Ended:
        def allows(self) -> bool:
            return False

        def refusal(self) -> str:
            return "Your free trial has ended."

        def buy(self) -> str:
            return ""

    svc.licence = Ended()
    assert await svc.local_command(action="next") == "Your free trial has ended."
    assert svc.activity.entries() == []


async def test_typed_commands_from_phones_are_listed_with_their_words(
    svc: CommandService,
) -> None:
    typed = {"command_id": "t1", "idempotency_key": "t1", "text": "volume to 30"}
    await svc.handle_envelope(envelope(CmdText, "room1", typed, from_="d9"), "d9")
    await until_done(svc)
    entry = svc.activity.entries()[0]
    assert entry.who == "A phone" and entry.what == "\u201cvolume to 30\u201d"
    assert THIS_PC != "d9"


async def test_a_sleep_timer_is_not_a_phone_pressing_stop(svc: CommandService) -> None:
    svc.submit(
        CommandRequest(
            command_id="z1", idempotency_key="z1", device_id="timer", kind="button", action="panic"
        )
    )
    await until_done(svc)
    entry = svc.activity.entries()[0]
    assert (entry.who, entry.what) == ("Sleep timer", "Pause")
