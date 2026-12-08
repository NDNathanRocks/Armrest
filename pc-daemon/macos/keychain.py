"""Room secrets at rest on a Mac: encrypted with a key kept in the login Keychain.

The Windows app uses DPAPI (room.py). Here a random 256-bit key lives in the user's Keychain
(service "Armrest", account "room-key"), and room.json holds only AES-GCM ciphertext. Copying
room.json to another Mac or account gives nothing; the Keychain item never leaves this Mac
(it is not synced to iCloud). Reading the Keychain goes through the ``keyring`` package's macOS
backend (the Security framework), so no secret is ever on a command line.
"""

from __future__ import annotations

import base64
import os
from collections.abc import Callable

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

SERVICE = "Armrest"
ACCOUNT = "room-key"
MAGIC = b"AKC1"  # Armrest Keychain, version 1
NONCE = 12

Getter = Callable[[], str | None]
Setter = Callable[[str], None]


def _keyring_get() -> str | None:
    import keyring

    value: str | None = keyring.get_password(SERVICE, ACCOUNT)
    return value


def _keyring_set(value: str) -> None:
    import keyring

    keyring.set_password(SERVICE, ACCOUNT, value)


class KeychainBox:
    def __init__(self, get: Getter = _keyring_get, put: Setter = _keyring_set) -> None:
        self._get = get
        self._put = put

    def _key(self, *, create: bool) -> bytes | None:
        stored = self._get()
        if stored:
            return base64.b64decode(stored)
        if not create:
            return None
        key = AESGCM.generate_key(bit_length=256)
        self._put(base64.b64encode(key).decode("ascii"))
        return key

    def seal(self, data: bytes) -> bytes:
        key = self._key(create=True)
        assert key is not None
        nonce = os.urandom(NONCE)
        return MAGIC + nonce + AESGCM(key).encrypt(nonce, data, MAGIC)

    def open(self, blob: bytes) -> bytes:
        """Decrypt; plain data written before the Keychain was used passes through unchanged."""
        if not blob.startswith(MAGIC):
            return blob
        key = self._key(create=False)
        if key is None:
            raise OSError("the Keychain item for the room is missing")
        body = blob[len(MAGIC) :]
        return AESGCM(key).decrypt(body[:NONCE], body[NONCE:], MAGIC)
