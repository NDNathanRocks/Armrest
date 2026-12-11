"""The TV's button gallery: an owner's phone shares its own buttons, every phone sees them."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from contracts import (
    MAX_SHARED_BUTTONS,
    CmdButton,
    CmdButtonPayload,
    CmdResult,
    ErrorMsg,
    SharedButtonDraft,
    envelope,
)
from event_bus import EventBus
from service import CommandService
from shared_buttons import GalleryFull, SharedButtonStore
from support import AgentEnv
from timers import TimerService

REOPEN = {"label": "Reopen tab", "kind": "key", "key": "t", "mods": ["shift", "ctrl"]}
MOVIE = {"label": "Movie night", "kind": "say", "text": "volume 30 and fullscreen"}


def share(*buttons: dict[str, Any]) -> CmdButton:
    payload = CmdButtonPayload(
        command_id="c1",
        idempotency_key="k1",
        action="buttons_share",
        args={"buttons": json.dumps(list(buttons))},
    )
    return envelope(CmdButton, "r1", payload)


def unshare(button_id: str) -> CmdButton:
    payload = CmdButtonPayload(
        command_id="c2",
        idempotency_key="k2",
        action="button_unshare",
        args={"button_id": button_id},
    )
    return envelope(CmdButton, "r1", payload)


def make_service(env: AgentEnv) -> tuple[CommandService, list[Any]]:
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


def last_result(published: list[Any]) -> CmdResult:
    return [m for m in published if isinstance(m, CmdResult)][-1]


async def test_an_owner_shares_buttons_and_every_phone_sees_them(env: AgentEnv) -> None:
    service, published = make_service(env)
    assert await service.handle_envelope(share(REOPEN, MOVIE), "owner-1") == []
    gallery = service.state.state.shared_buttons
    assert [(b.kind, b.label) for b in gallery] == [("key", "Reopen tab"), ("say", "Movie night")]
    assert gallery[0].mods == ["ctrl", "shift"]  # tidied into one order
    assert all(b.id.startswith("sb_") for b in gallery)
    assert last_result(published).payload.message == "Shared 2 buttons with every phone here"

    # sharing the same again adds nothing; a new name renames it
    await service.handle_envelope(share({**REOPEN, "label": "Undo close"}), "owner-1")
    gallery = service.state.state.shared_buttons
    assert len(gallery) == 2 and gallery[0].label == "Undo close"
    assert last_result(published).payload.message == "Already on this TV"

    await service.handle_envelope(unshare(gallery[1].id), "owner-1")
    assert [b.label for b in service.state.state.shared_buttons] == ["Undo close"]


async def test_a_guest_cannot_add_to_or_empty_the_gallery(env: AgentEnv) -> None:
    service, _ = make_service(env)
    await service.handle_envelope(share(MOVIE), "owner-1")
    service.set_role("guest-1", "guest")
    replies = await service.handle_envelope(share(REOPEN), "guest-1")
    assert isinstance(replies[0], ErrorMsg) and replies[0].payload.code == "guest"
    gallery = service.state.state.shared_buttons
    replies = await service.handle_envelope(unshare(gallery[0].id), "guest-1")
    assert isinstance(replies[0], ErrorMsg)
    assert len(service.state.state.shared_buttons) == 1


def test_shortcuts_the_pc_refuses_are_not_shared() -> None:
    store = SharedButtonStore()
    bad = SharedButtonDraft(kind="key", key="delete", mods=["ctrl", "alt"])
    assert store.share([bad], "Pixel") == (0, 0)
    assert store.items() == []


def test_a_full_gallery_says_so(tmp_path: Path) -> None:
    store = SharedButtonStore(tmp_path / "shared_buttons.json")
    drafts = [
        SharedButtonDraft(kind="say", text=f"open site {i}") for i in range(MAX_SHARED_BUTTONS)
    ]
    assert store.share(drafts, "Pixel") == (MAX_SHARED_BUTTONS, 0)
    with pytest.raises(GalleryFull):
        store.share([SharedButtonDraft(kind="say", text="one more")], "Pixel")
    # kept across restarts
    assert len(SharedButtonStore(tmp_path / "shared_buttons.json").items()) == MAX_SHARED_BUTTONS


def test_a_damaged_file_is_an_empty_gallery(tmp_path: Path) -> None:
    path = tmp_path / "shared_buttons.json"
    path.write_text("{nope", encoding="utf-8")
    assert SharedButtonStore(path).items() == []


@pytest.mark.parametrize(
    "args",
    [
        {},
        {"buttons": "not json"},
        {"buttons": "[]"},
        {"buttons": json.dumps([{"kind": "key", "key": "F4!"}])},
        {"buttons": json.dumps([{"kind": "say", "text": "x", "key": "a"}])},
        {"buttons": json.dumps([{"kind": "say", "text": "x"}] * (MAX_SHARED_BUTTONS + 1))},
        {"buttons": json.dumps([MOVIE]), "extra": 1},
    ],
)
def test_a_share_carries_only_well_formed_buttons(args: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        CmdButtonPayload(command_id="c", idempotency_key="k", action="buttons_share", args=args)


def test_an_unshare_carries_only_a_gallery_id() -> None:
    with pytest.raises(ValidationError):
        CmdButtonPayload(
            command_id="c", idempotency_key="k", action="button_unshare", args={"button_id": "../x"}
        )
