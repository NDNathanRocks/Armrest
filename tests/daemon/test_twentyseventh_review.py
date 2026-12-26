"""What the twenty-seventh full review found (PREMIUM_PASS.md, BL)."""

from __future__ import annotations

import asyncio
import time
from pathlib import Path
from typing import Any

import pytest

import timers as timers_module
from contracts import TimerInfo
from daemon.test_twelfth_scoring import Say, env, say
from lan_auth import LanAuth
from room import RoomStore
from support import AgentEnv
from timers import TimerService

__all__ = ["env", "say"]  # fixtures


class Kitchen:
    def __init__(self) -> None:
        self.fired: list[str] = []
        self.told: list[list[str]] = []
        self.timers = TimerService(self._fire, on_change=self._change)

    async def _fire(self, info: TimerInfo) -> None:
        self.fired.append(info.label)

    def _change(self) -> None:
        self.told.append([t.label for t in self.timers.ringing()])


async def until(ready: Any) -> None:
    for _ in range(300):
        if ready():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("never happened")


async def test_a_bell_nobody_answers_ends_on_every_phone(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(timers_module, "RING_S", 0.1)
    kitchen = Kitchen()
    kitchen.timers.start(0.001, "Pasta")
    await until(lambda: ["Pasta"] in kitchen.told)
    await until(lambda: kitchen.told[-1] == [])
    await kitchen.timers.shutdown()


async def test_what_ended_while_the_pc_slept_does_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    kitchen = Kitchen()
    kitchen.timers.start(60, "1 hour", "pause")
    kitchen.timers.start(60, "Pasta")
    kitchen.timers.start(9.1 * 60, "Later")
    real = time.time
    monkeypatch.setattr(time, "time", lambda: real() + 9 * 3600)
    kitchen.timers.woke()
    await until(lambda: len(kitchen.timers.list()) == 1)
    assert kitchen.fired == [] and kitchen.timers.ringing() == []
    assert [t.label for t in kitchen.timers.list()] == ["Later"]
    await kitchen.timers.shutdown()


async def test_waking_shortens_the_wait_of_what_still_runs(monkeypatch: pytest.MonkeyPatch) -> None:
    """A Mac's clock for waits stands still while it sleeps."""
    kitchen = Kitchen()
    kitchen.timers.start(60, "Pasta")
    real = time.time
    monkeypatch.setattr(time, "time", lambda: real() + 3600)
    kitchen.timers.woke()
    await until(lambda: kitchen.fired == ["Pasta"])
    assert [t.label for t in kitchen.timers.ringing()] == ["Pasta"]
    await kitchen.timers.shutdown()


def test_a_phone_pairs_on_the_wifi_before_the_relay_was_ever_reached(tmp_path: Path) -> None:
    store = RoomStore(tmp_path / "room.json")
    store.load_or_create()
    lan = LanAuth(store)
    assert not lan.ready
    store.ensure_local_key()
    first = lan.pair(store.identity.room_secret, "Pixel")
    assert first is not None and lan.verify_token(first.device_token) == first.device_id
    # the relay's key comes: the phone stays, and new ones are signed with that
    again = RoomStore(tmp_path / "room.json")
    again.load_or_create()
    again.set_room_key("k" * 64)
    lan = LanAuth(again)
    assert lan.verify_token(first.device_token) == first.device_id
    second = lan.pair(again.identity.room_secret, "iPhone")
    assert second is not None and lan.verify_token(second.device_token) == second.device_id
    again.ensure_local_key()  # (keeps the one there is)
    assert lan.verify_token(first.device_token) == first.device_id
    lan.revoke(first.device_id)
    assert lan.verify_token(first.device_token) is None


@pytest.mark.parametrize(
    ("first", "then", "message", "left"),
    [
        (
            "sleep timer 30 minutes",
            "set the sleep timer to 60 minutes",
            "Sleep timer changed to 1 hour",
            ["1 hour"],
        ),
        (
            "sleep timer 30 minutes",
            "make the sleep timer 20 minutes",
            "Sleep timer changed to 20 minutes",
            ["20 minutes"],
        ),
        (
            "timer 10 minutes",
            "make the timer 20 minutes",
            "Timer changed to 20 minutes",
            ["20 minutes"],
        ),
        (
            "pasta timer 10 minutes",
            "make the timer 20 minutes",
            "Pasta timer changed to 20 minutes",
            ["Pasta"],
        ),
        ("alarm at 7 am", "make the alarm 8 am", "Alarm changed to 8 am", ["8 am"]),
        ("alarm at 7 am", "change the alarm to 8 am", "Alarm changed to 8 am", ["8 am"]),
        ("alarm at 7 am", "change the 7 am alarm to 8 am", "Alarm changed to 8 am", ["8 am"]),
        (
            "turn off the tv in 45 minutes",
            "set the sleep timer to 20 minutes",
            "Sleep timer changed to 20 minutes",
            ["20 minutes"],
        ),
        (
            "pasta timer 10 minutes",
            "set the pasta timer to 20 minutes",
            "Pasta timer changed to 20 minutes",
            ["Pasta"],
        ),
        # nothing of the kind runs: a new one
        (
            "timer 10 minutes",
            "set the pasta timer for 20 minutes",
            "Pasta timer set for 20 minutes",
            ["10 minutes", "Pasta"],
        ),
        (
            "alarm at 7 am",
            "make the timer 20 minutes",
            "Timer set for 20 minutes",
            ["20 minutes", "7 am"],
        ),
        # "for" sets another
        ("alarm at 7 am", "set the alarm for 8 am", "Alarm set for 8 am", ["7 am", "8 am"]),
    ],
)
async def test_the_one_that_runs_is_changed(
    env: AgentEnv, say: Say, first: str, then: str, message: str, left: list[str]
) -> None:
    assert (await say(first)).ok
    assert (await say(then)).message == message
    assert env.deps.timers is not None
    assert sorted(t.label for t in env.deps.timers.list()) == sorted(left)


async def test_changing_an_alarm_that_is_not_there_makes_none(env: AgentEnv, say: Say) -> None:
    assert (await say("change the alarm to 8 am")).message == "There is no alarm."
    assert (await say("change the 9 am alarm to 8 am")).message == "There is no 9 am alarm."
    await say("alarm at 7 am")
    await say("alarm at 9 am")
    several = await say("change the alarm to 8 am")
    assert not several.ok and "Say which one" in several.message
    assert (await say("change the 7 am alarm to 8 am")).message == "Alarm changed to 8 am"


async def test_when_does_an_alarm_with_a_long_name_ring(say: Say) -> None:
    await say("remind me to take out the trash in 20 minutes")
    left = await say("when does the take out the trash timer ring")
    assert left.ok and "Take out the trash" in left.message
