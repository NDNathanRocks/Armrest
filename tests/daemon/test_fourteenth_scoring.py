"""What the fourteenth look at the running app found: a timer that rings stops at a word and on
every phone, a shutdown is called off at a word, and a few things people simply say."""

from __future__ import annotations

import asyncio
import time
from typing import Any

import pytest

from agent.fastpath import plan_moment, plan_text
from capabilities import DESKTOP
from contracts import TimerInfo
from daemon.test_twelfth_scoring import Say, env, film, say
from support import AgentEnv
from timers import RING_S, TimerService

__all__ = ["env", "say"]  # fixtures


def moment(words: str, **now: Any) -> tuple[str, dict[str, Any]] | None:
    given: dict[str, Any] = {"ringing": [("a", "Pasta")], "rang_ago_s": 5.0}
    given |= {"running": False, "shutting_down": False} | now
    plan = plan_moment(words, **given)
    return (plan.steps[0].op, dict(plan.steps[0].args)) if plan else None


async def rung(env: AgentEnv, label: str) -> None:
    """A timer of that name has just run out."""
    timers = env.deps.timers
    assert timers is not None
    timers.start(0.0001, label)
    while not any(t.label == label for t in timers.ringing()):
        await asyncio.sleep(0.01)


@pytest.mark.parametrize(
    "words",
    ["stop", "Stop!", "stop it", "ok", "got it", "dismiss", "stop the timer", "turn the alarm off"]
    + ["stop the pasta timer", "cancel all timers", "turn off the alarm", "stop the ringing"],
)
def test_words_that_answer_a_bell(words: str) -> None:
    assert moment(words) == ("timer_seen", {"timer_id": "a"})


@pytest.mark.parametrize(
    ("words", "minutes"),
    [("snooze", 5.0), ("snooze for 10 minutes", 10.0), ("5 more minutes", 5.0)]
    + [("add 3 minutes", 3.0), ("another 2 minutes", 2.0)],
)
def test_a_bell_can_wait(words: str, minutes: float) -> None:
    assert moment(words) == ("timer_seen", {"timer_id": "a", "minutes": minutes})


def test_other_words_are_not_about_the_bell() -> None:
    for words in ("pause", "stop the rice timer", "play lofi", "volume 20", "stop the sleep timer"):
        assert moment(words) is None, words
    # after two minutes a bare "stop" is about the film again, and "the timer" the one that runs
    late: dict[str, Any] = {"rang_ago_s": 200.0, "running": True}
    for words in ("stop", "ok", "stop the timer", "add 5 minutes"):
        assert moment(words, **late) is None, words
    assert moment("stop the pasta timer", **late) == ("timer_seen", {"timer_id": "a"})
    assert moment("stop", ringing=[]) is None


@pytest.mark.parametrize(
    "words",
    ["cancel", "no", "No, don't!", "abort", "stop", "undo", "never mind", "wait", "cancel it"]
    + ["cancel the timer", "don't do that", "no wait"],
)
def test_words_that_call_off_a_shutdown(words: str) -> None:
    now = {"ringing": [], "shutting_down": True}
    assert moment(words, **now) == ("power", {"action": "cancel_shutdown"})
    assert moment(words, ringing=[]) is None


async def test_stop_is_about_the_bell_and_the_film_goes_on(env: AgentEnv, say: Say) -> None:
    film(env)
    await rung(env, "Pasta")
    before = len(env.browser.calls)
    assert (await say("stop")).message == "Pasta timer stopped"
    assert env.deps.timers is not None and env.deps.timers.ringing() == []
    assert not [c for c in env.browser.calls[before:] if "pause" in str(c)]


async def test_five_more_minutes_ring_again_under_the_same_name(env: AgentEnv, say: Say) -> None:
    assert env.deps.timers is not None
    await rung(env, "Pasta")
    assert (await say("5 more minutes")).message == "Pasta timer set for 5 minutes"
    assert env.deps.timers.ringing() == []
    assert [t.label for t in env.deps.timers.list()] == ["Pasta"]
    assert (await say("5 more minutes")).message == "Added 5 minutes to the pasta timer"
    nothing = await say("snooze")
    assert not nothing.ok and nothing.message == "No timer is ringing."


async def test_a_shutdown_is_called_off_by_a_word_and_only_by_an_owner(
    env: AgentEnv, say: Say
) -> None:
    assert env.deps.timers is not None
    await say("shut down the pc")
    assert [t.action for t in env.deps.timers.list()] == ["shutdown"]
    env.deps.is_guest = lambda _d: True
    assert not (await say("cancel")).ok
    env.deps.is_guest = lambda _d: False
    assert (await say("no")).message == "Shutdown cancelled"
    assert env.deps.timers.list() == []


async def test_one_answer_is_enough_for_every_phone() -> None:
    assert "timer_seen" in DESKTOP
    changes: list[list[str]] = []

    async def fired(_info: TimerInfo) -> None: ...

    timers = TimerService(fired, lambda: changes.append([t.label for t in timers.ringing()]))
    first = timers.start(0.0001, "10 minutes")
    timers.start(0.0001, "Go to sleep", "pause")  # does what it says: nothing to answer
    await asyncio.sleep(0.1)
    assert changes[-1] == ["10 minutes"]
    assert timers.seen(first.timer_id) and changes[-1] == []
    assert not timers.seen(first.timer_id)
    # an older phone's "+5 min" only starts another: that answers it as well
    timers.start(0.0001, "10 minutes")
    timers.start(0.0001, "Tea")
    await asyncio.sleep(0.1)
    timers.start(5, "5 minutes")
    assert changes[-1] == ["Tea"]
    timers._rung = {i: (t, time.time() - RING_S) for i, (t, _) in timers._rung.items()}
    assert timers.ringing() == [] and timers.rang_ago() == float("inf")
    await timers.shutdown()


def said(words: str) -> tuple[str, dict[str, Any]]:
    plan = plan_text(words)
    assert plan is not None, words
    return plan.steps[0].op, dict(plan.steps[0].args)


async def test_the_timer_that_runs_gets_more_time_or_another_length(
    env: AgentEnv, say: Say
) -> None:
    assert env.deps.timers is not None
    await say("set a timer for 10 minutes")
    for words in ("add 5 minutes", "5 more minutes", "make it 5 minutes longer"):
        assert (await say(words)).message == "Added 5 minutes to the timer", words
    [timer] = env.deps.timers.list()
    assert timer.ends_at - time.time() == pytest.approx(25 * 60, abs=5)
    assert (await say("make it 20 minutes")).message == "Timer changed to 20 minutes"
    [timer] = env.deps.timers.list()
    assert timer.label == "20 minutes"
    assert timer.ends_at - time.time() == pytest.approx(20 * 60, abs=5)
    await say("set a pasta timer for 9 minutes")
    assert (await say("change the pasta timer to 12 minutes")).message == (
        "Pasta timer changed to 12 minutes"
    )
    assert said("5 minutes")[0] == "timer_start"  # a length alone is a new one


async def test_things_people_simply_say(env: AgentEnv, say: Say) -> None:
    assert (await say("what's the time")).message.startswith("It's ")
    assert "can't be paused" in (await say("pause the timer")).message
    assert "one tab at a time" in (await say("close all tabs")).message
    night = await say("goodnight")
    assert night.ask is not None and "Sleep timer 30 minutes" in night.ask.choices
    assert len(plan_text("pause and cancel the timer").steps) == 2  # type: ignore[union-attr]


async def test_an_alarm_is_called_one(env: AgentEnv, say: Say) -> None:
    assert (await say("set an alarm for 7 am")).message == "Alarm set for 7 am"
    back = await say("bring back the timer with 299 seconds: 7 am")
    assert back.message == "The 7 am alarm is back"
    await rung(env, "7 am")
    assert (await say("stop")).message == "Alarm stopped"


async def test_no_jump_past_the_end(env: AgentEnv, say: Say) -> None:
    film(env)
    env.browser.snap = env.browser.snap.model_copy(update={"duration_s": 2520.0})
    far = await say("go to 1:05:00")
    assert not far.ok and far.message == "This one is only 42:00 long"
    assert (await say("go to 5:00")).ok
