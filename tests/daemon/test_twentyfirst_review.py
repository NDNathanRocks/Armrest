"""What the twenty-first full review and the sixteenth scoring found: "stop the alarm" means the
alarm, an alarm is one under any name, and what was closed or stopped comes back by words."""

from __future__ import annotations

import time

import pytest

from agent.fastpath import plan_text
from bookmarks import BookmarkStore
from contracts import TimerInfo
from daemon.test_fourteenth_scoring import rung
from daemon.test_twelfth_scoring import Say, env, film, say
from executors.base import ActionResult
from hud.viewmodel import called
from support import AgentEnv
from timers import MAX_TIMERS, TimerService, is_alarm

__all__ = ["env", "say"]  # fixtures


def kitchen(env: AgentEnv) -> TimerService:
    assert env.deps.timers is not None
    return env.deps.timers


def labels(env: AgentEnv) -> tuple[list[str], list[str]]:
    timers = kitchen(env)
    return [t.label for t in timers.list()], [t.label for t in timers.ringing()]


async def ringing_a_while(env: AgentEnv, label: str) -> None:
    """It rings, but a bare "stop" is about the film again."""
    await rung(env, label)
    rang = kitchen(env)._rung
    for timer_id, (timer, _at) in list(rang.items()):
        rang[timer_id] = (timer, time.time() - 300)


async def test_stop_the_alarm_never_stops_a_timer(env: AgentEnv, say: Say) -> None:
    await say("set a pasta timer for 10 minutes")
    result = await say("cancel the alarm")
    assert not result.ok and result.message == "There is no alarm."
    assert labels(env) == (["Pasta"], [])


async def test_stop_the_alarm_is_the_one_that_rings(env: AgentEnv, say: Say) -> None:
    timers = kitchen(env)
    await ringing_a_while(env, "7 am")
    timers.start(60, "9 am")
    timers.start(90, "10 am")
    timers.start(10, "Pasta")
    assert (await say("stop the alarm")).message == "Alarm stopped"
    assert labels(env) == (["Pasta", "9 am", "10 am"], [])
    asked = await say("stop the alarm")  # none rings now, and there are two
    assert asked.ask is not None
    assert asked.ask.choices == ["Cancel the 9 am alarm", "Cancel the 10 am alarm"] + [
        "Cancel everything"
    ]


async def test_a_bell_nobody_named_is_the_alarm_when_there_is_no_other(
    env: AgentEnv, say: Say
) -> None:
    await ringing_a_while(env, "Pasta")
    kitchen(env).start(10, "Egg")
    assert (await say("stop the alarm")).message == "Pasta timer stopped"
    assert labels(env) == (["Egg"], [])


async def test_all_timers_leave_the_alarm_that_wakes_someone(env: AgentEnv, say: Say) -> None:
    timers = kitchen(env)
    timers.start(600, "9 am")
    timers.start(10, "Pasta")
    timers.start(20, "Egg")
    assert (await say("cancel all timers")).message == "Timers cancelled. The 9 am alarm stays"
    none = await say("cancel all timers")
    assert not none.ok and none.message == "There is no timer to cancel. The 9 am alarm stays."
    timers.start(660, "10 am")
    timers.start(10, "Pasta")
    assert (await say("cancel all timers")).message == "Timers cancelled. 2 alarms stay"
    timers.start(10, "Pasta")
    assert (await say("cancel everything")).message == "Timers and alarms cancelled"
    assert labels(env) == ([], [])


async def test_an_alarm_with_a_name_is_one(env: AgentEnv, say: Say) -> None:
    await say("set an alarm for 7 pm called medicine")
    [alarm] = kitchen(env).list()
    assert alarm.alarm and is_alarm(alarm)
    assert called(alarm.model_dump()) == "Alarm: Medicine"
    assert (await say("when is my alarm")).message.startswith("Medicine alarm in ")
    await say("set a pasta timer for 10 minutes")
    asked = await say("cancel the timer")
    assert asked.ask is not None and asked.ask.choices is not None
    assert "Cancel the Medicine alarm" in asked.ask.choices
    assert (await say("add 5 minutes to the alarm")).message == "Added 5 minutes to the alarm"
    assert (await say("cancel the alarm")).ok
    assert labels(env) == (["Pasta"], [])
    back = await say("bring back the alarm with 3600 seconds: Medicine")
    assert back.message == "The medicine alarm is back"
    assert [t.label for t in kitchen(env).list() if is_alarm(t)] == ["Medicine"]


async def test_more_time_for_an_alarm(env: AgentEnv, say: Say) -> None:
    await say("set a pasta timer for 10 minutes")
    gone = await say("add 5 minutes to the alarm")
    assert not gone.ok and gone.message == "There is no alarm."
    kitchen(env).start(60, "7 am")
    done = await say("add 5 minutes to the 7 am alarm")
    assert done.message == "Added 5 minutes to the 7 am alarm"
    await rung(env, "noon")
    kitchen(env).cancel_all()
    assert (await say("add 5 minutes to the alarm")).message == "Alarm again in 5 minutes"
    assert labels(env) == (["5 minutes"], [])


async def test_a_snooze_that_cannot_be_leaves_the_bell(env: AgentEnv, say: Say) -> None:
    timers = kitchen(env)
    await rung(env, "7 am")
    long = await say("snooze for 25 hours")
    assert not long.ok and long.message == "Timers can run for up to 24 hours"
    for n in range(MAX_TIMERS):
        timers.start(10 + n, f"Pot {n}")
    full = await say("snooze")
    assert not full.ok and "Cancel one first" in full.message
    assert [t.label for t in timers.ringing()] == ["7 am"]


async def test_several_come_back_together(env: AgentEnv, say: Say) -> None:
    words = (
        "bring back the timer with 240 seconds: Pasta\n"
        "bring back the sleep timer with 600 seconds: 30 minutes"
    )
    assert (await say(words)).message == "The timers are back"
    assert [(t.label, t.action) for t in kitchen(env).list()] == [
        ("Pasta", "notify"),
        ("30 minutes", "pause"),
    ]
    assert plan_text("bring back the timer with 240 seconds: Pasta\nshut down the pc") is None


def test_what_follows_and_is_no_part_of_the_name() -> None:
    plan = plan_text("set a timer for 10 minutes for pasta and play dune on youtube")
    assert plan is not None
    assert [s.op for s in plan.steps] == ["timer_start", "navigate"]
    assert plan.steps[0].args["label"] == "Pasta"
    chips = plan_text("set a timer for 10 minutes called fish and chips")
    assert chips is not None and chips.steps[0].args["label"] == "Fish and chips"


@pytest.mark.parametrize("is_playing", [True, False])
async def test_a_question_never_replaces_a_paused_film(
    env: AgentEnv, say: Say, is_playing: bool
) -> None:
    film(env)
    env.browser.snap = env.browser.snap.model_copy(update={"is_playing": is_playing})
    asked = await say("what is the capital of peru")
    assert not asked.ok and asked.suggest is not None
    assert asked.suggest.text.startswith("search the web for")
    left = await say("how much is left of the film")
    assert left.ok and left.message.endswith("left of what's playing")


async def test_the_last_tab_comes_back_by_words(env: AgentEnv, say: Say) -> None:
    async def back() -> ActionResult:
        return ActionResult(True, "dom")

    env.deps.reopen_tab = back
    assert (await say("reopen the last tab")).message == "The tab is back"


def test_a_saved_page_is_known_by_its_whole_address() -> None:
    saved = BookmarkStore()
    saved.add("Search", "https://www.google.com/search?q=cats")
    assert saved.has("https://www.google.com/search?q=cats")
    assert not saved.has("https://www.google.com/search?q=dogs")


def test_a_timer_from_an_older_list_is_no_alarm() -> None:
    timer = TimerInfo.model_validate({"timer_id": "a", "label": "Pasta", "ends_at": 1.0})
    assert not is_alarm(timer)
