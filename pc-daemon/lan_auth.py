"""Offline device authentication for the LAN fallback.

Uses the per-room HS256 key the relay handed us (room.key), or our own before it ever did.
Tokens minted by the relay verify here, and phones can pair directly with the PC over the LAN
using the QR room_secret, so the LAN mode keeps working with the internet down.
LAN-minted tokens are only valid on the LAN:
the relay does not know those device ids.
"""

from __future__ import annotations

import hmac
import secrets
import time
from collections import deque
from collections.abc import Callable
from typing import Any

import jwt

from contracts import PairGrantedPayload
from pair_codes import PairCodes
from room import RoomStore, sha256_hex

ISSUER = "couch-jarvis"  # still issued: CouchJarvis (<= 0.4) PCs accept only this one
# Accepted when checking. Issue "armrest" once no PC older than 0.5.0 is left; drop "couch-jarvis"
# 180 days (TOKEN_TTL_S) after that.
ACCEPTED_ISSUERS = (ISSUER, "armrest")
TOKEN_TTL_S = 180 * 24 * 3600
LOCKOUT_FAILURES = 10
LOCKOUT_WINDOW_S = 60.0


class LanAuth:
    def __init__(
        self,
        store: RoomStore,
        codes: PairCodes | None = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._store = store
        self._codes = codes
        self._clock = clock
        self._failures: deque[float] = deque()

    def revoke(self, device_id: str) -> None:
        self._store.add_revoked([device_id])

    def _locked_out(self) -> bool:
        """Too many wrong QR secrets recently (from any connection): stop answering for a while."""
        now = self._clock()
        while self._failures and now - self._failures[0] > LOCKOUT_WINDOW_S:
            self._failures.popleft()
        return len(self._failures) >= LOCKOUT_FAILURES

    @property
    def ready(self) -> bool:
        """False until there is a key: the relay's, or our own when it cannot be reached."""
        return bool(self._keys())

    def _keys(self) -> list[str]:
        """The first one signs; a phone that paired before the relay's came has the other."""
        ident = self._store.identity
        return [key for key in (ident.room_key, ident.local_key) if key is not None]

    def verify_token(self, token: str) -> str | None:
        """Device id for a valid token of this room, else None. Never raises."""
        ident = self._store.identity
        claims = next((c for key in self._keys() if (c := self._claims(token, key))), None)
        if claims is None:
            return None
        sub = claims.get("sub")
        if claims.get("rid") != ident.room_id or not isinstance(sub, str):
            return None
        if sub in ident.revoked:  # cut off by the PC owner: tokens alone are not enough
            return None
        if float(claims["exp"]) <= self._clock():
            return None
        return sub

    @staticmethod
    def _claims(token: str, key: str) -> dict[str, Any] | None:
        try:
            return jwt.decode(
                token,
                key,
                algorithms=["HS256"],
                issuer=ACCEPTED_ISSUERS,
                options={
                    "require": ["exp", "sub", "rid", "iss"],
                    "verify_exp": False,
                    "verify_iat": False,
                },
            )
        except jwt.PyJWTError:
            return None

    def pair(self, room_secret: str, device_name: str) -> PairGrantedPayload | None:
        """Mint a token if the QR secret is right (constant-time compare). None otherwise."""
        ident = self._store.identity
        if not self.ready or not 0 < len(device_name) <= 64:
            return None
        if self._locked_out():  # reconnecting does not reset this: it is global, not per socket
            return None
        if not hmac.compare_digest(sha256_hex(room_secret), ident.room_secret_hash):
            self._failures.append(self._clock())
            return None
        return self._grant()

    def pair_with_code(self, code: str, device_name: str) -> PairGrantedPayload | None:
        """The short code shown under the QR (pair_codes.py): it works once."""
        ident = self._store.identity
        if self._codes is None or not self.ready or not 0 < len(device_name) <= 64:
            return None
        if self._locked_out():  # the same budget as wrong QR secrets: guessing stays slow
            return None
        if not self._codes.check(code):
            self._failures.append(self._clock())
            return None
        granted = self._grant()
        return granted.model_copy(update={"room_id": ident.room_id})

    def _grant(self) -> PairGrantedPayload:
        ident = self._store.identity
        now = self._clock()
        device_id = f"lan-{secrets.token_hex(6)}"
        claims = {
            "iss": ISSUER,
            "sub": device_id,
            "rid": ident.room_id,
            "iat": int(now),
            "exp": int(now + TOKEN_TTL_S),
        }
        token = jwt.encode(claims, self._keys()[0], algorithm="HS256")
        return PairGrantedPayload(
            device_id=device_id, device_token=token, expires_at=now + TOKEN_TTL_S
        )
