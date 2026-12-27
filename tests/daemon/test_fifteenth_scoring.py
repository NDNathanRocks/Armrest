"""What the fifteenth look at the running app found: alarms that look like timers, a screen that
can be turned off and not on, "Paused" with nothing playing, and plain words nobody understood."""

from __future__ import annotations

from datetime import datetime
from typing import Any

import pytest

from agent.fastpath import plan_text, which_half
from contracts import RoomState
from daemon.test_fourteenth_scoring import rung
from daemon.test_twelfth_scoring import Say, env, film, say
from executors.fakes import PracticeBrowser
from hud.viewmodel import called, format_remaining
from support import AgentEnv

__all__ = ["env", "say"]  # fixtures


def step(words: str) -> tuple[str, dict[str, Any]]:
    plan = plan_text(words)
    assert plan is not None, words
    return plan.steps[-1].op, dict(plan.steps[-1].args)


def test_an_alarm_says_which_half_of_the_day() -> None:
    morning, evening = datetime(2026, 1, 2, 7, 30), datetime(2026, 1, 1, 19, 30)
    assert [which_half("7:30", t) for t in (morning, evening)] == ["7:30 am", "7:30 pm"]
    assert which_half("7:00", datetime(2026, 1, 2, 7, 0)) == "7 am"
    for clear in ("19:30", "7 pm", "noon", "0:30"):
        assert which_half(clear, evening) == clear


async def test_an_alarm_is_called_one_everywhere(env: AgentEnv, say: Say) -> None:
    timers = env.deps.timers
    assert timers is not None
    done = await say("wake me at 7")
    [alarm] = timers.list()
    assert alarm.label in ("7 am", "7 pm") and done.message == f"Alarm set for {alarm.label}"
    timers.cancel_all()
    timers.start(13 * 60 + 5, "6:45 pm")
    timers.start(20, "Bins")
    assert (await say("how long is left")).message in (
        "Bins: 20:00 left, 6:45 pm alarm in 13 hours 5 minutes",
        "Bins: 19:59 left, 6:45 pm alarm in 13 hours 5 minutes",
    )
    assert (await say("cancel the timer")).ask.choices[:2] == [  # type: ignore[union-attr]
        "Cancel the Bins timer",
        "Cancel the 6:45 pm alarm",
    ]
    assert (await say("the 6:45 pm alarm")).ok
    assert [t.label for t in timers.list()] == ["Bins"]


async def test_the_alarm_is_the_only_alarm(env: AgentEnv, say: Say) -> None:
    timers = env.deps.timers
    assert timers is not None
    timers.start(60, "7 pm")
    timers.start(20, "Bins")
    assert (await say("cancel the alarm")).ok
    assert [t.label for t in timers.list()] == ["Bins"]
    await rung(env, "Pasta")
    timers._rung = {i: (t, at - 200) for i, (t, at) in timers._rung.items()}
    assert (await say("cancel the timer")).ok  # long after the bell: the one that runs
    assert timers.list() == [] and [t.label for t in timers.ringing()] == ["Pasta"]


def test_the_tv_writes_alarms_and_long_times_plainly() -> None:
    assert called({"label": "7 AM", "action": "notify"}) == "Alarm 7 am"
    assert called({"label": "Pasta", "action": "notify"}) == "Pasta"
    assert [format_remaining(s) for s in (59, 3599, 3600, 47115)] == ["0:59", "59:59", "1 h"] + [
        "13 h 5 min"
    ]


async def test_the_screen_goes_off_and_on(env: AgentEnv, say: Say) -> None:
    assert RoomState().screen_off is False
    assert (await say("screen off")).message == "Screen off" and env.deps.os_ctl.display_off()
    assert (await say("screen on")).message == "Screen on" and not env.deps.os_ctl.display_off()


async def test_nothing_playing_is_not_paused() -> None:
    tv = PracticeBrowser()
    tv.snap = tv.snap.model_copy(update={"title": "Netflix", "is_playing": None})
    refused = await tv.media_command("pause")
    assert not refused.ok and refused.error == "There is no video playing here."
    assert (await tv.snapshot()).is_playing is None
    await tv.browser_action("new_tab")
    assert not (await tv.media_command("play_pause")).ok


@pytest.mark.parametrize(
    ("words", "name"),
    [("set a timer for 20 minutes called fish and chips", "Fish and chips")]
    + [("start a 10 minute timer called mac and cheese", "Mac and cheese")],
)
def test_a_timers_name_runs_to_the_end(words: str, name: str) -> None:
    op, args = step(words)
    assert op == "timer_start" and args["label"] == name
    both = plan_text("set a timer for 10 minutes called tea and pause")
    assert both is not None and [s.op for s in both.steps] == ["timer_start", "media_key"]


def test_plain_words_have_plain_answers() -> None:
    assert step("restart the film") == step("start the movie over") == step("start over")
    for words in ("hello", "good evening", "who is connected", "who's here right now"):
        assert step(words)[0] == "say", words
    assert step("back 10s") == ("seek", {"delta_s": -10})


async def test_an_answer_gets_no_tick_and_the_volume_is_said(env: AgentEnv, say: Say) -> None:
    film(env)
    assert (await say("close all tabs")).detail == "answer"
    assert (await say("what's playing")).detail == "answer"
    done = await say("turn it up a bit and pause")
    assert done.message == "Volume 54%, then paused" and done.detail == ""
