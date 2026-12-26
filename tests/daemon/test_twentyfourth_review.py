"""What the twenty-fourth full review found: an alarm and a timer with one name are two things, and
"set an alarm" sets an alarm."""

from __future__ import annotations

import pytest

from daemon.test_twelfth_scoring import Say, env, say
from support import AgentEnv
from timers import TimerService, is_alarm

__all__ = ["env", "say"]  # fixtures


def left(env: AgentEnv) -> list[tuple[str, bool]]:
    assert isinstance(env.deps.timers, TimerService)
    return [(t.label, is_alarm(t)) for t in env.deps.timers.list()]


async def both(say: Say) -> None:
    await say("set a timer for 20 minutes")
    await say("set an alarm for 20 minutes")


@pytest.mark.parametrize(
    "answer",
    ["Cancel the 20 minutes alarm", "cancel the 20 minute alarm", "the 20 minutes alarm"],
)
async def test_the_alarm_chosen_is_the_alarm_that_goes(
    env: AgentEnv, say: Say, answer: str
) -> None:
    await both(say)
    asked = await say("cancel the timer")
    assert asked.ask is not None
    assert "Cancel the 20 minutes alarm" in asked.ask.choices
    assert (await say(answer)).ok
    assert left(env) == [("20 minutes", False)]


async def test_the_timer_chosen_is_the_timer_that_goes(env: AgentEnv, say: Say) -> None:
    await both(say)
    assert (await say("cancel the 20 minutes timer")).ok
    assert left(env) == [("20 minutes", True)]


async def test_more_time_for_the_one_that_was_named(env: AgentEnv, say: Say) -> None:
    await both(say)
    assert env.deps.timers is not None
    before = {is_alarm(t): t.ends_at for t in env.deps.timers.list()}
    assert (await say("add 5 minutes to the 20 minute alarm")).ok
    after = {is_alarm(t): t.ends_at for t in env.deps.timers.list()}
    assert after[False] == before[False] and round(after[True] - before[True]) == 300
    assert (await say("how long is left on the 20 minute alarm")).message == "Alarm in 25 minutes"


async def test_the_alarm_named_in_an_answer_gets_the_minutes(env: AgentEnv, say: Say) -> None:
    await both(say)
    asked = await say("add 5 minutes to the timer")
    assert asked.ask is not None
    assert (await say("the 20 minutes alarm")).ok
    assert env.deps.timers is not None
    ends = {is_alarm(t): t.ends_at for t in env.deps.timers.list()}
    assert ends[True] - ends[False] > 290


async def test_a_timer_called_an_alarm_is_still_found(env: AgentEnv, say: Say) -> None:
    await say("set a pasta timer for 10 minutes")
    assert (await say("cancel the pasta alarm")).ok
    assert left(env) == []


@pytest.mark.parametrize(
    ("answer", "message"),
    [("20 minutes", "Alarm in 20 minutes"), ("Set an alarm for 1 hour", "Alarm in 1 hour")]
    + [("7 am", "Alarm set for 7 am"), ("at 7 pm", "Alarm set for 7 pm")],
)
async def test_set_an_alarm_sets_an_alarm(
    env: AgentEnv, say: Say, answer: str, message: str
) -> None:
    asked = await say("set an alarm")
    assert asked.ask is not None and asked.ask.question == "When should it ring?"
    assert (await say(answer)).message == message
    assert [alarm for _, alarm in left(env)] == [True]
