"""What the twenty-third full review found: a reminder is found again by its name, and what someone
set as an alarm stays one."""

from __future__ import annotations

import pytest

from daemon.test_twelfth_scoring import Say, env, say
from support import AgentEnv
from timers import TimerService, is_alarm

__all__ = ["env", "say"]  # fixtures


def kitchen(env: AgentEnv) -> TimerService:
    assert env.deps.timers is not None
    return env.deps.timers


@pytest.mark.parametrize(
    "words",
    ["cancel the pasta timer", "add 5 minutes to the pasta timer", "make the pasta timer 7 minutes"]
    + ["how long is left on the pasta timer", "cancel the timer for the pasta"],
)
@pytest.mark.parametrize("start", ["about the pasta", "of my pasta", "about pasta"])
async def test_a_reminder_is_found_again(env: AgentEnv, say: Say, start: str, words: str) -> None:
    assert (await say(f"remind me {start} in 10 minutes")).ok
    kitchen(env).start(20, "Egg")
    assert [t.label for t in kitchen(env).list()] == ["Pasta", "Egg"]
    result = await say(words)
    assert result.ok and result.ask is None, result.message


async def test_a_thing_to_do_keeps_its_words(env: AgentEnv, say: Say) -> None:
    await say("remind me to take my pills in 10 minutes")
    assert [t.label for t in kitchen(env).list()] == ["Take my pills"]


async def test_an_alarm_with_another_length_is_still_one(env: AgentEnv, say: Say) -> None:
    await say("set an alarm for 7 pm called medicine")
    assert (await say("make it 20 minutes")).message == "Alarm changed to 20 minutes"
    assert [is_alarm(t) for t in kitchen(env).list()] == [True]
    kitchen(env).cancel_all()
    await say("set an alarm for 7 pm")
    await say("make it 20 minutes")
    assert [(t.label, is_alarm(t)) for t in kitchen(env).list()] == [("20 minutes", True)]
    kitchen(env).cancel_all()
    await say("set a pasta timer for 10 minutes")
    await say("make it 20 minutes")
    assert [is_alarm(t) for t in kitchen(env).list()] == [False]


@pytest.mark.parametrize("words", ["set an alarm for 20 minutes", "wake me in 20 minutes"])
async def test_an_alarm_by_its_length_is_an_alarm(env: AgentEnv, say: Say, words: str) -> None:
    assert (await say(words)).message == "Alarm in 20 minutes"
    assert (await say("how long is left on the alarm")).message == "Alarm in 20 minutes"
    assert (await say("cancel all timers")).ok is False  # it wakes someone up
    assert (await say("cancel the alarm")).ok
    assert kitchen(env).list() == []
