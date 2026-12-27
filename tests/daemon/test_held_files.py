"""A file another program holds for a moment (a virus scanner, a sync tool) is not an empty one."""

from __future__ import annotations

import os
from collections.abc import Callable
from pathlib import Path

import pytest

import datafiles
from bookmarks import BookmarkStore
from contracts import SharedButtonDraft
from licensing import LicenceFile, LicenceManager
from room import RoomStore
from shared_buttons import SharedButtonStore

Hold = Callable[[int], None]


@pytest.fixture
def hold(monkeypatch: pytest.MonkeyPatch) -> Hold:
    """hold(n): the next n reads of any saved file fail."""
    left = [0]
    real = Path.read_text

    def read_text(self: Path, *args: str, **kw: str) -> str:
        if left[0] > 0:
            left[0] -= 1
            raise PermissionError(13, "in use by another program")
        return real(self, *args, **kw)

    monkeypatch.setattr(datafiles, "READ_WAIT_S", 0)
    monkeypatch.setattr(Path, "read_text", read_text)
    return lambda n: left.__setitem__(0, n)


def test_a_short_hold_goes_unnoticed(tmp_path: Path, hold: Hold) -> None:
    path = tmp_path / "bookmarks.json"
    BookmarkStore(path).add("Cats", "https://cats.example/")
    hold(3)
    assert [b.title for b in BookmarkStore(path).items()] == ["Cats"]


def test_saved_pages_outlive_a_long_hold(tmp_path: Path, hold: Hold) -> None:
    path = tmp_path / "bookmarks.json"
    BookmarkStore(path).add("Cats", "https://cats.example/")
    hold(datafiles.READ_TRIES)
    late = BookmarkStore(path)
    assert late.items() == []
    hold(datafiles.READ_TRIES)
    late.add("Dogs", "https://dogs.example/")  # still held: nothing is written over
    late.add("Owls", "https://owls.example/")  # free again: all of them
    assert [b.title for b in late.items()] == ["Cats", "Dogs", "Owls"]
    assert [b.title for b in BookmarkStore(path).items()] == ["Cats", "Dogs", "Owls"]


def test_shared_buttons_outlive_a_long_hold(tmp_path: Path, hold: Hold) -> None:
    path = tmp_path / "shared.json"
    SharedButtonStore(path).share([SharedButtonDraft(kind="say", text="play lofi")], "Pixel")
    hold(datafiles.READ_TRIES)
    late = SharedButtonStore(path)
    late.share([SharedButtonDraft(kind="say", text="play jazz")], "Pixel")
    assert [b.text for b in SharedButtonStore(path).items()] == ["play lofi", "play jazz"]


async def test_a_paid_key_outlives_a_long_hold(tmp_path: Path, hold: Hold) -> None:
    path = tmp_path / "license.json"
    saved = '{"key": "a-paid-key", "first_run": 1, "last_seen": 1}'
    path.write_text(saved, encoding="utf-8")
    hold(datafiles.READ_TRIES)
    manager = LicenceManager("direct", False, LicenceFile(path))
    assert manager.allows()  # nobody is locked out meanwhile
    before = manager.current
    hold(datafiles.READ_TRIES)
    assert await manager.refresh() == before
    assert path.read_text(encoding="utf-8") == saved


@pytest.fixture
def lock(monkeypatch: pytest.MonkeyPatch) -> Hold:
    """lock(n): the next n attempts to replace a saved file fail."""
    left = [0]
    real = os.replace

    def replace(src: str, dst: str) -> None:
        if left[0] > 0:
            left[0] -= 1
            raise PermissionError(13, "in use by another program")
        real(src, dst)

    monkeypatch.setattr(datafiles, "READ_WAIT_S", 0)
    monkeypatch.setattr(os, "replace", replace)
    return lambda n: left.__setitem__(0, n)


def test_a_change_waits_for_a_short_lock(tmp_path: Path, lock: Hold) -> None:
    path = tmp_path / "bookmarks.json"
    lock(datafiles.WRITE_TRIES - 1)
    BookmarkStore(path).add("Cats", "https://cats.example/")
    assert [b.title for b in BookmarkStore(path).items()] == ["Cats"]
    assert [p.name for p in tmp_path.iterdir()] == ["bookmarks.json"]  # nothing left lying about


def test_a_removed_phone_stays_out_and_is_written_down_later(
    tmp_path: Path, lock: Hold, monkeypatch: pytest.MonkeyPatch
) -> None:
    waiting: list[Callable[[], None]] = []
    path = tmp_path / "room.json"
    store = RoomStore(path)
    old = store.load_or_create()
    monkeypatch.setattr(store, "_save_later", lambda: waiting.append(store._save_again))
    lock(datafiles.WRITE_TRIES * 3)
    assert "gone" in store.add_revoked(["gone"]).revoked  # in force at once
    new = store.rotate_secret()
    assert new.room_secret != old.room_secret and new.revoked == {"gone"}
    assert len(waiting) == 1  # one retry for both changes
    waiting.pop()()  # still locked: once more
    assert RoomStore(path).load_or_create() == old
    waiting.pop()()
    assert RoomStore(path).load_or_create() == new and not waiting
