"""The phone's tab list: the PC sends the browser's tabs and shows or closes one at once."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from pydantic import ValidationError

from contracts import CmdButton, CmdButtonPayload, CmdResult, envelope
from event_bus import EventBus
from executors.base import ActionResult
from service import CommandService
from support import AgentEnv
from timers import TimerService


class Tabs:
    """Edge's tab list as the executor reads it, the tab on screen first."""

    def __init__(self, tabs: list[dict[str, str]]) -> None:
        self.tabs = tabs
        self.calls: list[str] = []

    async def tab_list(self) -> list[dict[str, str]]:
        return self.tabs

    async def activate_tab(self, tab_id: str) -> ActionResult:
        self.calls.append(f"activate:{tab_id}")
        found = [t for t in self.tabs if t["id"] == tab_id]
        if not found:
            return ActionResult(False, "dom", "That tab is no longer open.", "no_tab")
        self.tabs = found + [t for t in self.tabs if t["id"] != tab_id]
        return ActionResult(True, "dom")

    async def open_tab(self, url: str) -> ActionResult:
        self.calls.append(f"open:{url}")
        self.tabs = [{"id": "T9", "url": url, "title": "Back"}, *self.tabs]
        return ActionResult(True, "dom")

    async def close_tab_by_id(self, tab_id: str) -> ActionResult:
        self.calls.append(f"close:{tab_id}")
        self.tabs = [t for t in self.tabs if t["id"] != tab_id]
        return ActionResult(True, "dom")


def tab(i: int, url: str, title: str = "") -> dict[str, str]:
    return {"id": f"T{i}", "url": url, "title": title or f"Tab {i}"}


def service_with(env: AgentEnv, tabs: Tabs) -> tuple[CommandService, list[Any]]:
    for name in ("tab_list", "activate_tab", "close_tab_by_id", "open_tab"):
        setattr(env.browser, name, getattr(tabs, name))
    bus = EventBus()
    service = CommandService(
        room_id="r1",
        bus=bus,
        runner=env.runner(),
        browser=env.browser,
        os_ctl=env.os,
        telemetry=env.telemetry,
        timers=TimerService(lambda info: asyncio.sleep(0)),
        mode="lan",
    )
    published: list[Any] = []
    bus.publish = published.append  # type: ignore[method-assign]
    return service, published


def button(action: str, tab_id: str) -> CmdButton:
    return envelope(
        CmdButton,
        "r1",
        CmdButtonPayload(
            command_id="c1", idempotency_key="k1", action=action, args={"tab_id": tab_id}
        ),
    )


async def test_the_phone_gets_the_tabs_trimmed_with_the_shown_one_first(env: AgentEnv) -> None:
    tabs = Tabs(
        [
            tab(1, "https://www.youtube.com/watch?v=abc#t=3", "Song"),
            tab(2, "https://bank.example/reset?token=s3cret", "Reset"),
            tab(3, "edge://newtab/", "New tab"),
            tab(4, "https://example.com/" + "a" * 400),
        ]
    )
    service, _ = service_with(env, tabs)
    await service.refresh_state()
    got = service.state.state.tabs
    assert [(t.id, t.active) for t in got] == [
        ("T1", True),
        ("T2", False),
        ("T3", False),
        ("T4", False),
    ]
    assert got[0].url == "https://www.youtube.com/watch?v=abc"
    assert got[1].url == "https://bank.example/reset"  # no token for the phones to see
    assert got[2].url == ""  # the new tab page has no web address
    assert got[3].url == "https://example.com"  # too long: the site only


async def test_picking_a_tab_shows_it_and_the_list_follows_at_once(env: AgentEnv) -> None:
    tabs = Tabs([tab(1, "https://a.example/"), tab(2, "https://b.example/")])
    service, published = service_with(env, tabs)
    await service.refresh_state()
    assert await service.handle_envelope(button("tab_activate", "T2"), "d1") == []
    assert tabs.calls == ["activate:T2"]
    assert [t.id for t in service.state.state.tabs if t.active] == ["T2"]
    results = [m for m in published if isinstance(m, CmdResult)]
    assert results and results[-1].payload.ok

    await service.handle_envelope(button("tab_close", "T1"), "d1")
    assert [t.id for t in service.state.state.tabs] == ["T2"]


async def test_a_closed_tab_says_so(env: AgentEnv) -> None:
    tabs = Tabs([tab(1, "https://a.example/")])
    service, published = service_with(env, tabs)
    await service.handle_envelope(button("tab_activate", "T9"), "d1")
    result = [m for m in published if isinstance(m, CmdResult)][-1]
    assert not result.payload.ok and result.payload.message == "That tab is no longer open."


def test_a_tab_button_carries_only_a_plain_tab_id() -> None:
    with pytest.raises(ValidationError):
        CmdButtonPayload(command_id="c", idempotency_key="k", action="tab_activate", args={})
    with pytest.raises(ValidationError):
        CmdButtonPayload(
            command_id="c", idempotency_key="k", action="tab_close", args={"tab_id": "../x"}
        )


async def test_undo_brings_back_the_whole_address_which_phones_never_saw(env: AgentEnv) -> None:
    results = "https://www.google.com/search?q=red+running+shoes#top"
    tabs = Tabs([tab(1, results), tab(2, "https://b.example/")])
    service, published = service_with(env, tabs)
    await service.refresh_state()
    assert service.state.state.tabs[0].url == "https://www.google.com/search"
    await service.handle_envelope(button("tab_close", "T1"), "d1")
    await service.handle_envelope(button("tab_reopen", "T1"), "d1")
    assert tabs.calls == ["close:T1", f"open:{results}"]
    assert [t.id for t in service.state.state.tabs] == ["T9", "T2"]
    await service.handle_envelope(button("tab_reopen", "T1"), "d1")  # once is enough
    last = [m for m in published if isinstance(m, CmdResult)][-1].payload
    assert not last.ok and last.message == "That tab can't be brought back."
    assert len(tabs.calls) == 2


async def test_undo_can_be_tapped_again_when_the_browser_did_not_answer(env: AgentEnv) -> None:
    tabs = Tabs([tab(1, "https://a.example/?q=1"), tab(2, "https://b.example/")])
    service, _published = service_with(env, tabs)
    await service.refresh_state()
    await service.handle_envelope(button("tab_close", "T1"), "d1")
    working = tabs.open_tab

    async def dead(url: str) -> ActionResult:
        return ActionResult(False, "dom", "The browser isn't answering.", "no_browser")

    service._browser.open_tab = dead  # type: ignore[attr-defined]
    await service.handle_envelope(button("tab_reopen", "T1"), "d1")
    service._browser.open_tab = working  # type: ignore[attr-defined]
    await service.handle_envelope(button("tab_reopen", "T1"), "d1")
    assert tabs.calls[-1] == "open:https://a.example/?q=1"
