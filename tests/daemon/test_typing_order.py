"""Typing over the relay stays in order, and a lost key never stops it (typing_order.py)."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator

import pytest

from contracts import ErrorMsg, InputKey, InputText, envelope
from event_bus import EventBus
from executors.base import ActionResult
from service import CommandService
from support import AgentEnv
from timers import TimerService
from typing_order import MAX_HELD, TypingOrder


def test_what_arrives_early_waits_for_what_was_typed_before_it() -> None:
    line: TypingOrder[str] = TypingOrder()
    assert line.arrive("a", 0, "w") == ["w"]
    assert line.arrive("a", 2, "r") == []
    assert line.waiting
    assert line.arrive("a", 1, "o") == ["o", "r"]
    assert not line.waiting


def test_a_lost_key_is_skipped_and_typed_after_all_if_it_comes_late() -> None:
    line: TypingOrder[str] = TypingOrder()
    assert line.arrive("a", 1, "b") == []
    assert line.give_up() == ["b"]
    assert line.arrive("a", 2, "c") == ["c"]
    assert line.arrive("a", 0, "a") == ["a"]


def test_a_new_connection_starts_over_and_nothing_held_is_lost() -> None:
    line: TypingOrder[str] = TypingOrder()
    line.arrive("a", 3, "x")
    assert line.arrive("b", 0, "y") == ["x", "y"]


def test_a_phone_cannot_pile_up_keys_for_ever() -> None:
    line: TypingOrder[int] = TypingOrder()
    typed = [i for n in range(1, MAX_HELD + 2) for i in line.arrive("a", n, n)]
    assert typed == list(range(1, MAX_HELD + 2))
    assert not line.waiting


@pytest.fixture
async def svc(env: AgentEnv, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[CommandService]:
    monkeypatch.setattr("service.TYPING_WAIT_S", 0.05)
    service = CommandService(
        room_id="room1",
        bus=EventBus(),
        runner=env.runner(),
        browser=env.browser,
        os_ctl=env.os,
        telemetry=env.telemetry,
        timers=TimerService(lambda info: asyncio.sleep(0)),
        mode="lan",
        state_poll_s=3600,
    )
    await service.start()
    yield service
    await service.stop()


def text(value: str, seq: int | None = None) -> InputText:
    place = {} if seq is None else {"run": "r1", "seq": seq}
    return envelope(InputText, "room1", {"text": value, **place}, from_="d1")


def key(name: str, seq: int) -> InputKey:
    return envelope(InputKey, "room1", {"key": name, "run": "r1", "seq": seq}, from_="d1")


@pytest.fixture
def typed(env: AgentEnv, monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Text and keys as the computer got them, in one list."""
    log: list[str] = []

    async def type_text(value: str) -> ActionResult:
        log.append(value)
        return ActionResult(True, "os")

    async def press_key(name: str, mods: tuple[str, ...]) -> ActionResult:
        log.append(f"<{name}>")
        return ActionResult(True, "os")

    monkeypatch.setattr(env.os, "type_text", type_text)
    monkeypatch.setattr(env.os, "press_key", press_key)
    return log


async def test_a_correction_that_arrives_backwards_is_typed_forwards(
    svc: CommandService, typed: list[str]
) -> None:
    for msg in (text("wp", 0), text("ord", 2), key("backspace", 1)):
        await svc.handle_envelope(msg, "d1")
    assert typed == ["wp", "<backspace>", "ord"]


async def test_after_a_lost_key_the_rest_is_typed_and_an_older_phone_never_waits(
    svc: CommandService, typed: list[str]
) -> None:
    await svc.handle_envelope(text("b", 1), "d1")
    assert typed == []
    await asyncio.sleep(0.15)
    assert len(typed) == 1
    await svc.handle_envelope(text("no number"), "d2")
    assert len(typed) == 2


async def test_a_phone_that_became_a_guest_meanwhile_types_nothing(
    svc: CommandService, typed: list[str]
) -> None:
    svc.device_connected("d0", "Owner")
    svc.device_connected("d1", "Phone")
    svc.set_role("d1", "owner")
    await svc.handle_envelope(text("late", 1), "d1")
    async with svc.bus.subscribe() as queue:
        svc.set_role("d1", "guest")
        await asyncio.sleep(0.15)
        events = [queue.get_nowait() for _ in range(queue.qsize())]
    assert typed == []
    refused = [e for e in events if e.type == "error"]
    assert len(refused) == 1 and '"to":"d1"' in refused[0].data.replace(" ", "")


async def test_errors_go_to_the_phone_that_asked_only(svc: CommandService) -> None:
    svc.remote_input_enabled = False
    (error,) = await svc.handle_envelope(text("x"), "dev-1")
    assert isinstance(error, ErrorMsg) and error.to == "dev-1"


async def test_a_numbered_key_that_fails_is_told_to_its_own_phone_only(
    svc: CommandService, env: AgentEnv, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def refused(value: str) -> ActionResult:
        return ActionResult(False, "os", error="no")

    monkeypatch.setattr(env.os, "type_text", refused)
    (error,) = await svc.handle_envelope(text("x", 0), "dev-1")
    assert isinstance(error, ErrorMsg) and error.to == "dev-1"


async def test_a_key_that_arrives_while_held_ones_are_typed_comes_after_them(
    svc: CommandService, env: AgentEnv, monkeypatch: pytest.MonkeyPatch
) -> None:
    got: list[str] = []

    async def slow(value: str) -> ActionResult:
        await asyncio.sleep(0.01)
        got.append(value)
        return ActionResult(True, "os")

    monkeypatch.setattr(env.os, "type_text", slow)
    for i, letter in enumerate("abcdef"):
        if letter != "b":  # lost on the way
            await svc.handle_envelope(text(letter, i), "d1")
    while len(got) < 2:  # the wait is over: c is out, d to f are on their way
        await asyncio.sleep(0.002)
    await asyncio.gather(*(svc.handle_envelope(text(x, n), "d1") for x, n in (("g", 6), ("h", 7))))
    assert "".join(got) == "acdefgh"
