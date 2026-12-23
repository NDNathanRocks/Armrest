from __future__ import annotations

import json
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import pytest

from room import RoomStore, sha256_hex


def test_created_once_and_persisted(tmp_path: Path) -> None:
    path = tmp_path / "room.json"
    first = RoomStore(path).load_or_create()
    second = RoomStore(path).load_or_create()  # simulates a daemon restart
    assert first == second
    assert len(first.room_secret) >= 24
    assert first.pc_key != first.room_secret


def test_secrets_not_stored_in_plaintext(tmp_path: Path) -> None:
    path = tmp_path / "room.json"
    ident = RoomStore(path).load_or_create()
    raw = path.read_text(encoding="utf-8")
    assert ident.room_id in raw
    assert ident.room_secret not in raw
    assert ident.pc_key not in raw


def test_rotation_keeps_room_id_and_pc_key(tmp_path: Path) -> None:
    path = tmp_path / "room.json"
    store = RoomStore(path)
    before = store.load_or_create()
    after = store.rotate_secret()
    assert after.room_id == before.room_id
    assert after.pc_key == before.pc_key
    assert after.room_secret != before.room_secret
    assert RoomStore(path).load_or_create() == after  # rotation is durable


def test_pairing_url_and_hashes(tmp_path: Path) -> None:
    ident = RoomStore(tmp_path / "room.json").load_or_create()
    url = ident.pairing_url("https://example.app/")
    qs = parse_qs(urlparse(url).query)
    assert qs["room"] == [ident.room_id]
    assert qs["secret"] == [ident.room_secret]
    assert ident.room_secret_hash == sha256_hex(ident.room_secret)
    assert len(ident.pc_key_hash) == 64


def test_every_install_gets_its_own_keys(tmp_path: Path) -> None:
    """Two PCs must never share a room: that would let one household control the other's."""
    made = [RoomStore(tmp_path / f"pc{i}" / "room.json").load_or_create() for i in range(50)]
    for field in ("room_id", "room_secret", "pc_key"):
        values = [getattr(identity, field) for identity in made]
        assert len(set(values)) == len(values), field
    assert all(len(i.room_secret) >= 32 and len(i.pc_key) >= 43 for i in made)  # 192 / 256 bit


def test_the_keys_come_from_the_pc_not_from_the_install_folder(tmp_path: Path) -> None:
    """A copied install (or the portable zip) carries no identity: a new folder gets new keys."""
    first = RoomStore(tmp_path / "a" / "room.json").load_or_create()
    again = RoomStore(tmp_path / "a" / "room.json").load_or_create()
    other = RoomStore(tmp_path / "b" / "room.json").load_or_create()
    assert again.room_id == first.room_id and other.room_id != first.room_id


@pytest.mark.parametrize("damage", ["", "{", "[]", '{"room_id": "x"}', "secrets"])
def test_a_damaged_room_file_is_set_aside_not_fatal(tmp_path: Path, damage: str) -> None:
    """It used to end the app at every start, for ever, with no window to say so."""
    path = tmp_path / "room.json"
    before = RoomStore(path).load_or_create()
    if damage == "secrets":  # another Windows account, or a reset password: DPAPI refuses it
        doc = json.loads(path.read_text(encoding="utf-8"))
        path.write_text(json.dumps({**doc, "secrets": "AAAA"}), encoding="utf-8")
    else:
        path.write_text(damage, encoding="utf-8")
    store = RoomStore(path, retry_s=0)
    after = store.load_or_create()
    assert after.room_id != before.room_id and store.started_over
    assert RoomStore(path).load_or_create() == after  # the new one is kept
    (kept,) = tmp_path.glob("room.json.unreadable-*")  # nothing thrown away


def test_a_room_file_that_is_only_busy_is_read_on_the_next_try(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "room.json"
    before = RoomStore(path).load_or_create()
    real, tries = Path.read_text, 0

    def busy(self: Path, *args: Any, **kwargs: Any) -> str:
        nonlocal tries
        tries += 1
        if tries < 3:
            raise PermissionError("in use by a backup")
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", busy)
    store = RoomStore(path, retry_s=0)
    assert store.load_or_create() == before and not store.started_over
