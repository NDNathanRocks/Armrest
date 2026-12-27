"""What the twentieth full review found: spoken numbers while a timer rings, the apostrophe phones
type, alarms that keep the right name, and lists that cannot grow without end."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest

from agent.fastpath import clock_name, normalize, plan_text, plan_without_ai
from contracts import TimerInfo
from daemon.test_fourteenth_scoring import moment, rung
from daemon.test_twelfth_scoring import Say, env, film, say
from support import AgentEnv
from timers import MAX_TIMERS, TimerService

__all__ = ["env", "say"]  # fixtures


def labels(env: AgentEnv, ringing: bool = False) -> list[str]:
    timers = env.deps.timers
    assert timers is not None
    return [t.label for t in (timers.ringing() if ringing else timers.list())]


@pytest.mark.parametrize(
    ("words", "minutes"),
    [("five more minutes", 5.0), ("another five minutes", 5.0), ("add ten minutes", 10.0)]
    + [("snooze for ten minutes", 10.0), ("twenty five more minutes", 25.0)],
)
def test_a_bell_understands_spoken_numbers(words: str, minutes: float) -> None:
    given: dict[str, Any] = {"running": True}
    assert moment(words, **given) == ("timer_seen", {"timer_id": "a", "minutes": minutes})


async def test_more_time_goes_to_the_timer_that_was_named(env: AgentEnv, say: Say) -> None:
    await rung(env, "Pasta")
    await say("set an egg timer for 10 minutes")
    assert (
        await say("add 5 minutes to the pasta timer")
    ).message == "Pasta timer set for 5 minutes"
    assert labels(env, ringing=True) == [] and labels(env) == ["Pasta", "Egg"]


@pytest.mark.parametrize("words", ["don\u2019t", "Don\u2019t shut down!", "no don\u2019t"])
async def test_the_apostrophe_a_phone_types_calls_off_a_shutdown(
    env: AgentEnv, say: Say, words: str
) -> None:
    await say("shut down the pc")
    assert (await say(words)).message == "Shutdown cancelled"


@pytest.mark.parametrize(
    "words",
    ["set an alarm for 7 o'clock", "wake me up at 7 o'clock", "turn off the tv at 11 o'clock"]
    + ["let's play some jazz on youtube", "what's the capital of peru", "i'd like to watch netflix"]
    + ["what's playing", "what's the time", "i'm going to bed"],
)
def test_both_apostrophes_say_the_same(words: str) -> None:
    curly = words.replace("'", "\u2019")
    assert normalize(curly) == normalize(words)
    assert plan_text(curly) == plan_text(words)
    assert plan_without_ai(curly) == plan_without_ai(words)
    assert plan_text(words) or plan_without_ai(words)


async def test_all_timers_are_also_the_ones_that_ring(env: AgentEnv, say: Say) -> None:
    await rung(env, "Pasta")
    await say("set an egg timer for 10 minutes")
    assert (await say("stop all timers")).message == "Timers cancelled"
    assert labels(env) == labels(env, ringing=True) == []


async def test_all_alarms_leave_the_other_timers_alone(env: AgentEnv, say: Say) -> None:
    await rung(env, "7 am")
    await rung(env, "Pasta")
    await say("set an egg timer for 10 minutes")
    assert (await say("stop all alarms")).message == "Alarms cancelled"
    assert labels(env) == ["Egg"] and labels(env, ringing=True) == ["Pasta"]


async def test_another_timer_is_no_answer_to_a_bell(env: AgentEnv, say: Say) -> None:
    await rung(env, "10 minutes")
    await say("set a timer for 20 minutes")
    await say("wake me up at 7 am")
    assert labels(env, ringing=True) == ["10 minutes"]


async def test_an_alarm_that_moves_says_the_new_time(env: AgentEnv, say: Say) -> None:
    timers = env.deps.timers
    assert timers is not None
    await say("set an alarm for 7 pm")
    assert (await say("add 5 minutes")).message == "Added 5 minutes to the alarm"
    assert labels(env) == ["7:05 pm"]
    timers.cancel_all()
    await say("set an alarm for midnight")
    await say("make it 20 minutes")
    assert labels(env) == ["20 minutes"]
    timers.cancel_all()
    await rung(env, "noon")
    await say("snooze")
    assert labels(env) == ["5 minutes"] and labels(env, ringing=True) == []


def test_a_new_time_is_written_like_the_old_one() -> None:
    from datetime import datetime

    def name(hour: int, minute: int, like: str) -> str:
        return clock_name(datetime(2026, 1, 1, hour, minute), like)

    assert name(12, 5, "noon") == "12:05 pm" and name(0, 5, "midnight") == "12:05 am"
    assert name(8, 0, "7 AM") == "8 am" and name(13, 5, "12:55") == "1:05"
    assert name(19, 50, "19:45") == "19:50" and name(0, 40, "0:30") == "0:40"


async def test_a_guest_can_stop_the_bell_and_the_film_during_the_shutdown_minute(
    env: AgentEnv, say: Say
) -> None:
    film(env)
    await say("shut down the pc")
    env.deps.is_guest = lambda _d: True
    await rung(env, "Pasta")
    assert (await say("stop")).message == "Pasta timer stopped"
    before = len(env.browser.calls)
    assert (await say("stop")).ok
    assert [c for c in env.browser.calls[before:] if "pause" in str(c)]
    for words in ("cancel", "no", "cancel the shutdown"):
        refused = await say(words)
        assert not refused.ok and "Guests" in refused.message, words
    assert labels(env) == ["Shutting down"]


async def test_there_is_an_end_to_how_many_timers_run(env: AgentEnv, say: Say) -> None:
    timers = env.deps.timers
    assert timers is not None
    for _ in range(MAX_TIMERS):
        timers.start(10, "Tea")
    refused = await say("set a timer for 5 minutes")
    assert not refused.ok and refused.message == "20 timers are running. Cancel one first."
    assert len(timers.list()) == MAX_TIMERS


async def test_and_to_how_many_ring() -> None:
    async def fired(_info: TimerInfo) -> None: ...

    timers = TimerService(fired)
    for n in range(MAX_TIMERS + 5):
        timers.start(0.0001, f"Tea {n}")
    await asyncio.sleep(0.2)
    assert len(timers.ringing()) == MAX_TIMERS
    await timers.shutdown()


async def test_a_jump_past_the_end_is_refused_however_it_is_said(env: AgentEnv, say: Say) -> None:
    film(env)
    snap = env.browser.snap
    snap.position_s = snap.duration_s - 1200
    before = len(env.browser.calls)
    refused = await say("forward 30 minutes")
    assert not refused.ok and refused.message == "Only 20:00 of this one is left"
    assert not [c for c in env.browser.calls[before:] if "seek" in str(c)]
    assert (await say("forward 10 minutes")).ok
