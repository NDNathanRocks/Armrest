"""What the twenty-second full review and the seventeenth scoring found: timers cancelled together
are one piece of news, "everything" is also the shutdown, a snoozed alarm stays an alarm."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest

from agent.fastpath import plan_text
from agent.graph import _only_the_tv_knows
from agent.state import ActionStep, Intent, IntentPlan
from config import Settings
from contracts import TimerInfo
from daemon.test_fourteenth_scoring import rung
from daemon.test_twelfth_scoring import Say, env, film, say
from executors.fakes import FakeBrowser
from main import build_runtime
from support import AgentEnv
from timers import SHUTDOWN_TIMER, TimerService, is_alarm

__all__ = ["env", "say"]  # fixtures


def kitchen(env: AgentEnv) -> TimerService:
    assert env.deps.timers is not None
    return env.deps.timers


def labels(env: AgentEnv) -> list[str]:
    return [t.label for t in kitchen(env).list()]


async def test_timers_cancelled_together_are_one_piece_of_news(env: AgentEnv, say: Say) -> None:
    """The phones offer to bring back what went with one change: with a change for each timer,
    only the last came back."""
    lists: list[list[str]] = []
    timers = TimerService(lambda _t: asyncio.sleep(0), on_change=lambda: lists.append(labels(env)))
    env.deps.timers = timers
    for minutes, label in ((10, "Pasta"), (20, "Egg"), (30, "Tea")):
        timers.start(minutes, label)
    lists.clear()
    assert (await say("cancel all timers")).ok
    assert lists == [[]]


async def test_more_timers_than_a_plan_has_steps_are_no_error(env: AgentEnv, say: Say) -> None:
    lines = [f"bring back the timer with {60 + n} seconds: Timer {n}" for n in range(9)]
    assert plan_text("\n".join(lines[:8])) is not None
    assert plan_text("\n".join(lines)) is None
    assert not (await say("\n".join(lines))).ok


async def test_nothing_at_all_to_cancel(env: AgentEnv, say: Say) -> None:
    result = await say("cancel everything")
    assert not result.ok and result.message == "There is no timer or alarm to cancel."


async def test_everything_is_the_shutdown_too(env: AgentEnv, say: Say) -> None:
    await say("shut down the pc")
    kitchen(env).start(10, "Pasta")
    kitchen(env).start(600, "9 am")
    assert (await say("cancel all timers")).message == "Timers cancelled. The 9 am alarm stays"
    assert SHUTDOWN_TIMER in {t.timer_id for t in kitchen(env).list()}  # it has words of its own
    assert (await say("cancel everything")).message == "Everything cancelled"
    assert labels(env) == []


async def test_everything_a_guest_cancels_is_not_the_shutdown(env: AgentEnv, say: Say) -> None:
    await say("shut down the pc")
    kitchen(env).start(10, "Pasta")
    env.deps.is_guest = lambda _d: True
    assert (await say("cancel everything")).ok
    assert [t.timer_id for t in kitchen(env).list()] == [SHUTDOWN_TIMER]


async def test_a_snoozed_alarm_is_still_an_alarm(env: AgentEnv, say: Say) -> None:
    await say("set an alarm for 7 pm called medicine")
    timers = kitchen(env)
    alarm = timers.list()[0]
    timers.cancel(alarm.timer_id)
    timers._rung[alarm.timer_id] = (alarm, alarm.ends_at)
    assert (await say("snooze")).message == "Alarm again in 5 minutes"
    assert [is_alarm(t) for t in timers.list()] == [True]
    timers.cancel_all()
    await rung(env, "Pasta")
    assert "imer" in (await say("snooze")).message
    assert [is_alarm(t) for t in timers.list()] == [False]


@pytest.mark.parametrize(
    ("op", "args", "told"),
    [
        ("timer_cancel", {"every": True}, True),  # "...the 9 am alarm stays"
        ("timer_cancel", {"kind": "alarm"}, True),
        ("timer_cancel", {}, False),
        ("timer_add", {"minutes": 5.0}, True),
        ("timer_start", {"minutes": 5.0, "alarm": True}, True),
        ("timer_start", {"minutes": 5.0}, False),
    ],
)
def test_what_is_said_aloud_is_what_the_tv_found(op: Any, args: dict[str, Any], told: bool) -> None:
    plan = IntentPlan(
        intent=Intent.TIMER, confidence=1.0, slots={}, steps=[ActionStep(op=op, args=args)]
    )
    assert _only_the_tv_knows(plan) is told


async def test_an_advert_armrest_closed_is_no_tab_to_bring_back() -> None:
    service = build_runtime(Settings(_env_file=None), dry_run=True).service  # type: ignore[call-arg]
    browser = service._browser
    assert isinstance(browser, FakeBrowser)
    tab = lambda i, url: {"id": i, "url": url, "title": i}  # noqa: E731
    mine, news, advert = (
        tab("A", "https://film.example/watch"),
        tab("B", "https://news.example/"),
        tab("C", "https://ads.example/win"),
    )
    tabs = [mine, news]

    async def listed() -> list[dict[str, str]]:
        return list(tabs)

    browser.tab_list = listed  # type: ignore[method-assign]
    browser.turned_away = set()  # type: ignore[attr-defined]
    await service.refresh_state()
    tabs.remove(news)
    await service.refresh_state()
    tabs.append(advert)
    await service.refresh_state()
    browser.turned_away.add("C")  # type: ignore[attr-defined]
    tabs.remove(advert)
    await service.refresh_state()
    assert (await service.reopen_last_tab()).ok
    assert "open_tab:https://news.example/" in browser.calls


async def test_faster_says_how_fast(env: AgentEnv, say: Say) -> None:
    film(env)
    assert (await say("faster")).message == "Speed 1.25x"
    assert (await say("slower")).message == "Speed 1x"


async def test_more_than_full_volume_offers_the_loud_end(env: AgentEnv, say: Say) -> None:
    asked = await say("volume 120")
    assert asked.ask is not None
    assert asked.ask.choices == ["Volume 60", "Volume 80", "Volume 100"]


@pytest.mark.parametrize(
    ("words", "label"),
    [
        ("remind me about pasta in 12 minutes", "Pasta"),
        ("remind me in 12 minutes about pasta", "Pasta"),
        ("remind me of the match in 1 hour", "The match"),
        ("remind me to check pasta in 12 minutes", "Check pasta"),
    ],
)
async def test_a_reminder_is_about_something(
    env: AgentEnv, say: Say, words: str, label: str
) -> None:
    assert (await say(words)).ok
    timers: list[TimerInfo] = kitchen(env).list()
    assert [t.label for t in timers] == [label]
