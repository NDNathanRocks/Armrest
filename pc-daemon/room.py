"""Persistent room identity: room_id, room_secret (in the QR) and pc_key (never leaves the PC).

Secrets are encrypted at rest: Windows DPAPI (current-user scope) on Windows, AES-GCM with a key
in the login Keychain on a Mac (macos/keychain.py). Elsewhere (tests, dev on Linux) the file is
plain base64 with 0600 permissions.
"""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import secrets
import sys
import threading
import time
from collections.abc import Iterable
from dataclasses import dataclass, replace
from pathlib import Path
from urllib.parse import urlencode

from cryptography.exceptions import InvalidTag

from datafiles import atomic_write_text

log = logging.getLogger(__name__)


def sha256_hex(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _dpapi(data: bytes, *, protect: bool) -> bytes:
    import ctypes
    from ctypes import wintypes

    class DataBlob(ctypes.Structure):
        _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

    buf = ctypes.create_string_buffer(data, len(data))
    blob_in = DataBlob(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))
    blob_out = DataBlob()
    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    fn = crypt32.CryptProtectData if protect else crypt32.CryptUnprotectData
    # Both calls share the shape (in, descr, entropy, reserved, prompt, flags, out).
    if not fn(ctypes.byref(blob_in), None, None, None, None, 0, ctypes.byref(blob_out)):
        raise OSError("DPAPI call failed")
    try:
        return ctypes.string_at(blob_out.pbData, blob_out.cbData)
    finally:
        kernel32.LocalFree(blob_out.pbData)


def protect_bytes(data: bytes) -> bytes:
    if sys.platform == "win32":
        return _dpapi(data, protect=True)
    if sys.platform == "darwin":
        from macos.keychain import KeychainBox

        return KeychainBox().seal(data)
    return data


def unprotect_bytes(data: bytes) -> bytes:
    if sys.platform == "win32":
        return _dpapi(data, protect=False)
    if sys.platform == "darwin":
        from macos.keychain import KeychainBox

        return KeychainBox().open(data)
    return data


@dataclass(frozen=True)
class RoomIdentity:
    room_id: str
    room_secret: str
    pc_key: str
    created_at: float
    # Per-room HS256 key handed to us by the relay; lets us verify device tokens offline (LAN).
    room_key: str | None = None
    # Our own, for phones that pair on the Wi-Fi before the relay was ever reached. Such a phone
    # keeps working there once the relay's key has come.
    local_key: str | None = None
    revoked: frozenset[str] = frozenset()  # device ids that may no longer connect

    @property
    def room_secret_hash(self) -> str:
        return sha256_hex(self.room_secret)

    @property
    def pc_key_hash(self) -> str:
        return sha256_hex(self.pc_key)

    def pairing_url(self, pwa_base_url: str) -> str:
        query = urlencode({"room": self.room_id, "secret": self.room_secret})
        return f"{pwa_base_url.rstrip('/')}/?{query}"


READ_TRIES = 5
SAVE_AGAIN_S = 5.0


def _new_room() -> RoomIdentity:
    return RoomIdentity(
        room_id=secrets.token_urlsafe(9),
        room_secret=secrets.token_urlsafe(24),
        pc_key=secrets.token_urlsafe(32),
        created_at=time.time(),
    )


class RoomStore:
    def __init__(self, path: Path, *, retry_s: float = 0.3) -> None:
        self._path = path
        self._retry_s = retry_s
        self.started_over = False  # the saved room could not be read: every phone must pair again
        self.created = False  # this run made the room: no phone was ever paired to it
        self._identity: RoomIdentity | None = None
        self._unsaved = False  # a change that is not in the file yet
        self._writing = threading.Lock()

    @property
    def identity(self) -> RoomIdentity:
        if self._identity is None:
            return self.load_or_create()
        return self._identity

    def load_or_create(self) -> RoomIdentity:
        self._identity = self._read_or_set_aside() if self._path.exists() else None
        if self._identity is None:
            self._identity = _new_room()
            self._write(self._identity)  # with no saved room there is nothing to pair with
            self.created = True
        return self._identity

    def start_over(self) -> RoomIdentity:
        """A brand-new room (id, secret, PC key): every phone must pair again. Used after the
        relay has forgotten the old room ("delete my cloud data"). Written over the old one, so
        that a file another program holds is only late (see ``unsaved``)."""
        self.created = True
        return self._change(_new_room())

    @property
    def unsaved(self) -> bool:
        """The file still has the old room: a restart now would bring that back."""
        return self._unsaved

    def rotate_secret(self) -> RoomIdentity:
        """Issue a new room_secret (invalidates the old QR) while keeping room_id and pc_key."""
        current = self.identity
        return self._change(replace(current, room_secret=secrets.token_urlsafe(24)))

    def set_room_key(self, room_key: str) -> RoomIdentity:
        """Remember the relay-issued room key (idempotent)."""
        current = self.identity
        if current.room_key != room_key:
            self._change(replace(current, room_key=room_key))
        return self.identity

    def ensure_local_key(self) -> None:
        """No relay so far: phones on this Wi-Fi can pair all the same."""
        current = self.identity
        if current.room_key is None and current.local_key is None:
            self._change(replace(current, local_key=secrets.token_hex(32)))

    def add_revoked(self, device_ids: Iterable[str]) -> RoomIdentity:
        """Remember revoked device ids (a set that only grows; the relay is authoritative)."""
        current = self.identity
        merged = current.revoked | frozenset(device_ids)
        if merged != current.revoked:
            self._change(replace(current, revoked=merged))
        return self.identity

    def _change(self, identity: RoomIdentity) -> RoomIdentity:
        """In force at once, whatever the disk says: a removed phone stays out and an old QR stops
        pairing. A file that cannot be written now is written as soon as it can be."""
        self._identity = identity
        try:
            with self._writing:
                self._write(identity)
                self._unsaved = False
        except OSError:
            log.warning("room.json could not be saved; trying again soon", exc_info=True)
            if not self._unsaved:
                self._unsaved = True
                self._save_later()
        return identity

    def _save_later(self) -> None:
        timer = threading.Timer(SAVE_AGAIN_S, self._save_again)
        timer.daemon = True
        timer.start()

    def _save_again(self) -> None:
        with self._writing:
            if not self._unsaved or self._identity is None:
                return
            try:
                self._write(self._identity)
                self._unsaved = False
                return
            except OSError:
                pass  # still held
        self._save_later()

    def _read_or_set_aside(self) -> RoomIdentity | None:
        """The saved room, or None after putting a file nobody can read out of the way.

        Stopping there instead ended the app at every start, with no window to explain it. A file
        another program is using is tried again first, and never set aside: it may be fine."""
        for attempt in range(1, READ_TRIES + 1):
            try:
                return self._read()
            except (OSError, ValueError, KeyError, TypeError, AttributeError, InvalidTag) as exc:
                problem = exc
            if attempt < READ_TRIES:
                time.sleep(self._retry_s)
        if isinstance(problem, PermissionError):
            raise problem
        aside = self._path.with_name(f"{self._path.name}.unreadable-{int(time.time())}")
        self._path.replace(aside)
        self.started_over = True
        log.error(
            "room.json could not be read (%s); kept as %s and started a new room: "
            "phones must pair again",
            type(problem).__name__,
            aside.name,
        )
        return None

    def _read(self) -> RoomIdentity:
        doc = json.loads(self._path.read_text(encoding="utf-8"))
        blob = unprotect_bytes(base64.b64decode(doc["secrets"]))
        sec = json.loads(blob)
        return RoomIdentity(
            room_id=doc["room_id"],
            room_secret=sec["room_secret"],
            pc_key=sec["pc_key"],
            created_at=float(doc["created_at"]),
            room_key=sec.get("room_key"),
            local_key=sec.get("local_key"),
            revoked=frozenset(doc.get("revoked", [])),
        )

    def _write(self, ident: RoomIdentity) -> None:
        sec = json.dumps(
            {
                "room_secret": ident.room_secret,
                "pc_key": ident.pc_key,
                "room_key": ident.room_key,
                "local_key": ident.local_key,
            }
        ).encode()
        doc = {
            "room_id": ident.room_id,
            "created_at": ident.created_at,
            "revoked": sorted(ident.revoked),
            "secrets": base64.b64encode(protect_bytes(sec)).decode("ascii"),
        }
        atomic_write_text(self._path, json.dumps(doc))
