"""The seventeenth review and the twelfth scoring: a film that was lost to a phrase, timers with
long names, clock times, and what is said when nothing could be done."""

from __future__ import annotations

import asyncio
import json
import os
from collections.abc import Callable, Coroutine
from datetime import datetime
from pathlib import Path
from typing import Any

import pytest

import datafiles
import lifecycle
from agent.fastpath import minutes_until, plan_answer, plan_text
from command_queue import CommandRequest
from contracts import CmdResultPayload
from daemon.test_edge_tab_safety import GotoPage, TabContext, cdp_with
from daemon.test_tab_list import Tabs, button, service_with, tab
from executors.base import BrowserSnapshot
from llm.base import LLMError
from room import RoomStore
from support import AgentEnv, make_env
from timers import TimerService

Say = Callable[..., Coroutine[Any, Any, CmdResultPayload]]


@pytest.fixture
def env() -> AgentEnv:
    env = make_env()
    env.deps.timers = TimerService(lambda info: asyncio.sleep(0))

    class Down:
        async def complete(self, *_: Any, **__: Any) -> Any:
            raise LLMError("down")

    env.deps.router = Down()  # type: ignore[assignment]
    return env


@pytest.fixture
def say(env: AgentEnv) -> Say:
    from agent.memory import ConversationMemory

    env.deps.memory = ConversationMemory(None)
    runner = env.runner()
    count = [0]

    async def run(words: str, device: str = "d") -> CmdResultPayload:
        count[0] += 1
        n = str(count[0])
        return await runner.run(
            CommandRequest(
                command_id=n, idempotency_key=n, device_id=device, kind="text", text=words
            )
        )

    return run


def film(env: AgentEnv, url: str = "https://www.netflix.com/watch/1") -> None:
    env.browser.snap = env.browser.snap.model_copy(
        update={"url": url, "title": "Dune", "is_playing": True, "duration_s": 7200.0}
    )


@pytest.mark.parametrize(
    "words",
    ["put the subtitles on", "put the sound on", "put mute on", "put fullscreen on"]
    + ["show me the subtitles", "show me my bookmarks", "show me the tabs", "put the lights on"],
)
async def test_a_control_is_no_title_to_look_for(env: AgentEnv, say: Say, words: str) -> None:
    film(env)
    await say(words)
    assert not any("search_and_play" in call for call in env.browser.calls)


@pytest.mark.parametrize(
    ("at", "tabs"),
    [
        ("https://www.primevideo.com/watch/1", 2),
        ("https://www.bbc.co.uk/iplayer/1", 1),  # its own site: the next pick
    ],
)
async def test_an_address_never_costs_anyone_the_film(at: str, tabs: int) -> None:
    page = GotoPage(at)
    page.frames = []  # type: ignore[attr-defined]
    ctx = TabContext([page])
    page.context = ctx
    cdp = cdp_with([], [page])
    cdp._browser.contexts = [ctx]

    async def snapshot() -> BrowserSnapshot:
        return BrowserSnapshot(url=page.url, title="Dune", is_playing=True, duration_s=7200.0)

    cdp.snapshot = snapshot  # type: ignore[method-assign]
    assert (await cdp.open_saved("https://bbc.co.uk")).ok
    assert len(ctx.pages) == tabs
    assert ctx.pages[-1].url == "https://bbc.co.uk"
    if tabs == 2:
        assert page.url == at and cdp._page_ref is ctx.pages[1]


async def test_a_mistyped_address_is_said_at_once_and_the_film_stays_on() -> None:
    page = GotoPage("https://www.primevideo.com/watch/1")
    page.frames = []  # type: ignore[attr-defined]
    ctx = TabContext([page])
    page.context = ctx

    async def lost(url: str, **_: Any) -> None:
        raise RuntimeError(f"Page.goto: net::ERR_NAME_NOT_RESOLVED at {url}")

    fresh = GotoPage()
    fresh.goto = lost  # type: ignore[method-assign]

    async def new_page() -> Any:
        ctx.pages.append(fresh)
        return fresh

    ctx.new_page = new_page  # type: ignore[method-assign]
    cdp = cdp_with([], [page])
    cdp._browser.contexts = [ctx]

    async def snapshot() -> BrowserSnapshot:
        return BrowserSnapshot(url=page.url, title="Dune", is_playing=True, duration_s=7200.0)

    cdp.snapshot = snapshot  # type: ignore[method-assign]
    result = await cdp.open_saved("https://bbc.co.uq")
    assert not result.ok and result.fallback_reason == "item_not_found"  # no reload, no retry
    assert (result.error or "").startswith("I can't find bbc.co.uq.")
    assert fresh.closed and page.fronted == 1


@pytest.mark.parametrize("thing", ["take the pizza out of the oven", "call mom's doctor"])
async def test_a_timer_with_a_long_name_can_be_chosen(env: AgentEnv, say: Say, thing: str) -> None:
    timers = env.deps.timers
    assert timers is not None
    await say(f"remind me to {thing} in 10 minutes")
    await say("sleep timer 30 minutes")
    before = timers.list()[0].ends_at
    which = await say("add 5 minutes to the timer")
    assert which.ask is not None and which.ask.choices is not None
    assert (await say(which.ask.choices[0])).ok
    assert timers.list()[0].ends_at - before == pytest.approx(300)
    which = await say("cancel the timer")
    assert which.ask is not None and which.ask.choices is not None
    assert (await say(which.ask.choices[0])).ok
    assert [t.action for t in timers.list()] == ["pause"]


def test_the_timer_that_was_offered_is_taken_by_its_own_name() -> None:
    offered = ["Cancel the Turn off the oven timer", "Cancel the 30 minutes sleep timer"]
    choices = [*offered, "Cancel all timers"]
    first = plan_answer("Which timer?", choices, "the first one")
    assert first is not None and first.steps[0].args == {"label": "Turn off the oven"}
    last = plan_answer("Which timer?", choices, offered[1])
    assert last is not None and last.steps[0].args == {"label": "30 minutes", "kind": "sleep"}


NOON = datetime(2026, 5, 1, 12, 0, 20)


@pytest.mark.parametrize(
    ("clock", "minutes"),
    [
        ("7 pm", 420),
        ("7:30", 450),  # the evening comes first
        ("11:30", 690),
        ("13:30", 90),
        ("noon", 1440),
        ("midnight", 720),
        ("12 am", 720),
        ("0:15", 735),
        ("7 a.m.", 1140),
    ],
)
def test_until_the_clock_says_that(clock: str, minutes: int) -> None:
    until = minutes_until(clock, NOON)
    assert until == pytest.approx(minutes - 1 / 3)


@pytest.mark.parametrize("clock", ["25:00", "13 pm", "7:75", "0 am", "soon"])
def test_no_such_time(clock: str) -> None:
    assert minutes_until(clock, NOON) is None


async def test_an_alarm_for_a_time_of_day(env: AgentEnv, say: Say) -> None:
    timers = env.deps.timers
    assert timers is not None
    assert (await say("set an alarm for 7pm")).message == "Timer set for 7 pm"
    assert (await say("pause at 11 pm")).message == "Pausing at 11 pm"
    assert (await say("turn off the tv at 11:30 pm")).message == "Screen off at 11:30 pm"
    named = await say("remind me at 18:30 to call mom")
    assert named.message == "Call mom timer set for 18:30"
    ends = datetime.fromtimestamp(next(t for t in timers.list() if t.label == "7 pm").ends_at)
    assert (ends.hour, ends.minute) == (19, 0)
    assert (await say("cancel the 7 pm alarm")).ok
    assert "7 pm" not in [t.label for t in timers.list()]


async def test_a_title_leaves_an_ordinary_page_but_not_a_video(env: AgentEnv, say: Say) -> None:
    env.browser.snap = env.browser.snap.model_copy(
        update={"url": "https://www.nytimes.com/", "is_playing": False, "duration_s": None}
    )
    assert (await say("play dune")).message == "Playing dune"
    film(env, "https://films.example/dune")
    stayed = await say("play lofi")
    assert not stayed.ok and stayed.message == "I stayed on this page. Look on YouTube instead?"


async def test_typing_is_no_search_and_not_for_guests(env: AgentEnv, say: Say) -> None:
    env.deps.is_guest = lambda device_id: device_id == "guest"
    told = await say("type hello")
    assert "open Keys" in told.message and told.suggest is None
    refused = await say("type hello", "guest")
    assert refused.message.startswith("Guests can't do that") and refused.suggest is None


def test_a_link_keeps_its_capitals() -> None:
    for words in ("play https://youtu.be/AbC", "open youtu.be/AbC and mute"):
        plan = plan_text(words)
        assert plan is not None and plan.steps[0].args == {"url": "https://youtu.be/AbC"}


async def test_a_tab_closed_by_words_can_be_brought_back(env: AgentEnv) -> None:
    tabs = Tabs([tab(1, "https://a.example/?q=1"), tab(2, "https://b.example/")])
    service, _published = service_with(env, tabs)
    await service.refresh_state()
    tabs.tabs.pop(0)  # "close the tab", or its cross on the PC
    await service.handle_envelope(button("tab_reopen", "T1"), "d1")
    assert tabs.calls[-1] == "open:https://a.example/?q=1"


@pytest.fixture
def held(monkeypatch: pytest.MonkeyPatch) -> list[bool]:
    """held[0] = True: another program keeps every saved file from being replaced."""
    state = [False]
    replace = os.replace

    def busy(src: Any, dst: Any) -> None:
        if state[0]:
            raise PermissionError(13, "in use by another program")
        replace(src, dst)

    monkeypatch.setattr(datafiles, "READ_WAIT_S", 0.01)
    monkeypatch.setattr(datafiles.os, "replace", busy)
    return state


async def test_a_new_room_waits_for_its_file_before_the_restart(
    tmp_path: Path, held: list[bool]
) -> None:
    from main import _restart_once_saved

    store = RoomStore(tmp_path / "room.json")
    old = store.load_or_create()
    held[0] = True
    new = store.start_over()
    assert new.room_id != old.room_id and store.unsaved and store.created
    stopped: list[bool] = []
    lifecycle.reset()
    lifecycle.set_stopper(lambda: stopped.append(True))
    _restart_once_saved(store)
    await asyncio.sleep(0.7)
    assert not stopped  # a restart now would bring the old room back
    held[0] = False
    store._save_again()
    await asyncio.sleep(0.6)
    assert stopped and RoomStore(tmp_path / "room.json").load_or_create() == new
    lifecycle.reset()


def test_counters_never_keep_the_phones_waiting(tmp_path: Path, held: list[bool]) -> None:
    path = tmp_path / "usage.json"
    path.write_text("{}", "utf-8")
    held[0] = True
    waits: list[float] = []
    datafiles.time.sleep, real = waits.append, datafiles.time.sleep  # type: ignore[assignment]
    try:
        with pytest.raises(PermissionError):
            datafiles.atomic_write_text(path, json.dumps({"a": 1}), patient=False)
        assert waits == []
        with pytest.raises(PermissionError):
            datafiles.atomic_write_text(path, "{}")
        assert waits
    finally:
        datafiles.time.sleep = real
    assert [p.name for p in tmp_path.iterdir()] == ["usage.json"]
