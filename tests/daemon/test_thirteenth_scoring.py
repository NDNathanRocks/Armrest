"""What the thirteenth look at the running app found: answers about timers, questions asked during
a film, words that are no title, and timers that come back under their own name."""

from __future__ import annotations

from typing import Any

import pytest

from agent.fastpath import plan_text, plan_without_ai
from capabilities import DESKTOP
from daemon.test_twelfth_scoring import Say, env, film, say
from hud.viewmodel import called
from support import AgentEnv

__all__ = ["env", "say"]  # fixtures


def said(words: str) -> tuple[str, dict[str, Any]]:
    plan = plan_text(words)
    assert plan is not None, words
    return plan.steps[0].op, dict(plan.steps[0].args)


@pytest.mark.parametrize(
    ("words", "args"),
    [
        ("how long is left on the rice timer", {"label": "rice"}),
        ("How long left on rice?", {"label": "rice"}),
        ("how much time is left", {}),
        ("how long is left of the movie", {"of": "film"}),
        ("when does the pasta timer go off", {"label": "pasta"}),
        ("how much time is left on the sleep timer", {"kind": "sleep"}),
        ("show me the timers", {}),
        ("how long do I have left", {}),
        ("how much time do we have left", {}),
        ("how long has the rice timer got left", {"label": "rice"}),
        ("how much time do I have left on the rice timer", {"label": "rice"}),
        ("how many minutes are left in the game", {"of": "film"}),
        ("when is my alarm", {"kind": "alarm"}),
    ],
)
def test_how_long_is_left_is_known_here(words: str, args: dict[str, Any]) -> None:
    assert said(words) == ("time_left", args)


def test_other_questions_are_still_for_the_web() -> None:
    assert said("how long is the great wall of china")[0] == "web_search"


@pytest.mark.parametrize(
    ("words", "op"),
    [
        ("play it slower", "speed"),
        ("play it faster", "speed"),
        ("make it a bit louder", "media_key"),
        ("play that again", "seek"),
        ("thanks", "say"),
        ("ok thank you so much", "say"),
    ],
)
def test_a_control_or_a_thank_you_is_no_title(words: str, op: str) -> None:
    assert said(words)[0] == op


def test_titles_that_look_like_one_still_are() -> None:
    plan = plan_without_ai("play faster")
    assert plan is None or plan.steps[0].op != "speed"


def test_a_name_before_the_length() -> None:
    assert said("set timer for tea 3 min")[1] == {
        "minutes": 3.0,
        "label": "Tea",
        "action": "notify",
    }
    assert said("set a timer for the pasta for 12 minutes")[1]["label"] == "Pasta"
    assert said("add 2 minutes to tea") == ("timer_add", {"minutes": 2.0, "label": "tea"})


async def test_the_time_left_is_said(env: AgentEnv, say: Say) -> None:
    assert (await say("how long is left")).message == "There is no timer running."
    await say("set a rice timer for 8 minutes")
    assert (await say("how long is left on the rice timer")).message in (
        "8:00 left",
        "Rice: 8:00 left",
        "Rice: 7:59 left",
    )
    await say("sleep timer 30 minutes")
    both = (await say("how long is left")).message
    assert both.startswith("Rice: ") and "Sleep: " in both and both.endswith(" left")
    gone = await say("how long is left on the tea timer")
    assert not gone.ok and gone.message == "There is no tea timer."


async def test_a_question_does_not_cover_the_film(env: AgentEnv, say: Say) -> None:
    film(env)
    before = list(env.browser.calls)
    asked = await say("how tall is the eiffel tower")
    assert not asked.ok and asked.suggest is not None
    assert asked.suggest.text == "search the web for how tall is the eiffel tower"
    assert not [c for c in env.browser.calls[len(before) :] if "search" in str(c)]
    assert (await say(asked.suggest.text)).ok  # asked for by name: at once


async def test_a_question_with_nothing_on_is_answered(env: AgentEnv, say: Say) -> None:
    env.browser.snap = env.browser.snap.model_copy(update={"is_playing": False})
    assert (await say("how tall is the eiffel tower")).ok


@pytest.mark.parametrize(
    ("words", "label", "action", "message"),
    [
        ("bring back the timer with 299 seconds: Rice", "Rice", "notify", "The rice timer is back"),
        (
            "bring back the timer with 299 seconds: 5 minutes",
            "5 minutes",
            "notify",
            "The timer is back",
        ),
        (
            "bring back the sleep timer with 900 seconds: 30 minutes",
            "30 minutes",
            "pause",
            "The sleep timer is back",
        ),
    ],
)
async def test_a_timer_comes_back_under_its_own_name(
    env: AgentEnv, say: Say, words: str, label: str, action: str, message: str
) -> None:
    assert "timer_back" in DESKTOP
    assert (await say(words)).message == message
    assert env.deps.timers is not None
    [timer] = env.deps.timers.list()
    assert (timer.label, timer.action) == (label, action)


async def test_who_may_type_is_told_by_name_and_a_timer_is_no_video(
    env: AgentEnv, say: Say
) -> None:
    env.deps.is_guest = lambda _d: True
    env.deps.owner_name = lambda: "Maya"
    assert (await say("type hello")).message == "Guests can't do that. Ask Maya."
    env.deps.is_guest = lambda _d: False
    odd = await say("timer potato please sometime")
    assert not odd.ok and odd.suggest is None


def test_the_tv_calls_a_sleep_timer_one() -> None:
    assert called({"label": "40 minutes", "action": "pause"}) == "Sleep timer"
    assert called({"label": "40 minutes", "action": "notify"}) == "40 minutes"
    assert called({"label": "Movie night", "action": "pause"}) == "Movie night"


@pytest.mark.parametrize(
    "words",
    ["cancel the 7 p.m. alarm", "cancel the alarm at 7", "cancel the alarm for 7 pm"]
    + ["cancel all alarms", "cancel my alarms"],
)
async def test_an_alarm_is_cancelled_in_everyday_words(env: AgentEnv, say: Say, words: str) -> None:
    await say("set a pasta timer for 9 minutes")
    await say("set an alarm for 7 p.m.")
    assert (await say(words)).ok
    assert env.deps.timers is not None
    assert [t.label for t in env.deps.timers.list()] == ["Pasta"]  # which is no alarm
