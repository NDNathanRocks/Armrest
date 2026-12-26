"""What the twenty-fourth and twenty-fifth full reviews found: an alarm and a timer with one name are two things, and
"set an alarm" sets an alarm."""

from __future__ import annotations

from pathlib import Path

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


async def test_a_reminder_to_go_to_sleep_is_no_sleep_timer(env: AgentEnv, say: Say) -> None:
    await say("remind me to go to sleep at 11 pm")
    await say("set a pasta timer for 10 minutes")
    asked = await say("cancel the timer")
    assert asked.ask is not None and "Cancel the Go to sleep alarm" in asked.ask.choices
    assert (await say("Cancel the Go to sleep alarm")).ok
    assert left(env) == [("Pasta", False)]


async def test_its_time_changes_and_the_sleep_timer_stays(env: AgentEnv, say: Say) -> None:
    await say("set a sleep timer for 1 hour")
    await say("remind me to go to sleep in 30 minutes")
    assert env.deps.timers is not None

    def minutes() -> dict[str, int]:
        assert env.deps.timers is not None
        now = env.deps.timers.list()
        first = min(t.ends_at for t in now)
        return {t.action: round((t.ends_at - first) / 60) for t in now}

    assert minutes() == {"pause": 30, "notify": 0}
    assert (await say("add 5 minutes to the go to sleep timer")).ok
    assert minutes() == {"pause": 25, "notify": 0}
    assert (await say("make the go to sleep timer 10 minutes")).ok
    assert minutes() == {"pause": 50, "notify": 0}
    assert (await say("make the 1 hour sleep timer 20 minutes")).ok
    assert minutes() == {"pause": 10, "notify": 0}


@pytest.mark.parametrize(
    ("answer", "message"),
    [("30", "Alarm in 30 minutes"), ("thirty", "Alarm in 30 minutes")]
    + [
        ("10", "Alarm in 10 minutes"),
        ("7", "Alarm set for 7 "),
        ("at 10", "Alarm set for 10 "),
    ],
)
async def test_a_bare_number_says_when(say: Say, answer: str, message: str) -> None:
    await say("set an alarm")
    assert (await say(answer)).message.startswith(message)


async def test_no_such_alarm(say: Say) -> None:
    assert "There is no 7 am alarm." in (await say("cancel the 7 am alarm")).message


def test_the_window_shows_the_address_that_works_now() -> None:
    from hud.viewmodel import HudViewModel

    vm = HudViewModel(cloud_url=lambda: "https://cloud/", lan_url=lambda: "http://192.168.1.20/")
    assert vm.pairing_url() == "https://cloud/"
    vm.handle_event("state.patch", {"mode": "lan"})  # the internet is down
    assert vm.pairing_url() == "http://192.168.1.20/"


def test_a_mistyped_switch_shows_what_the_app_made_of_it(tmp_path: Path) -> None:
    from control import settings_file

    file = tmp_path / "config.env"
    file.write_text("ARMREST_SHARE_USAGE=flase\n", encoding="utf-8")
    assert settings_file.current(file)["ARMREST_SHARE_USAGE"] == "false"
    assert settings_file.save(file, {"ARMREST_SHARE_USAGE": "true"}) == ["ARMREST_SHARE_USAGE"]
    assert file.read_text(encoding="utf-8").strip() == "ARMREST_SHARE_USAGE=true"
