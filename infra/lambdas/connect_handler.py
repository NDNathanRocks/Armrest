"""$connect: authenticate the WebSocket handshake.

PC:    ?room=<id>&role=pc  + headers  Authorization: Bearer <pc_key>, X-Room-Secret-Hash: <sha256>
       The first PC to present a new room id registers it (trust on first use).
       A browser extension cannot set headers, so it offers WebSocket subprotocols instead:
       Sec-WebSocket-Protocol: armrest.v1, k.<pc_key>, h.<sha256>. The answer names armrest.v1
       only (a browser refuses a handshake that does not echo one of its offers).
Phone: ?room=<id>&token=<device JWT>      (returning device)
       ?room=<id>&pair=1                  (new device; must then send pair.request)
       ?code=<8-char code>&pair=1         (new device that typed the TV's code: the code names
                                           the room; pair.request then repeats the code)
Returning a non-2xx statusCode rejects the handshake.
"""

from __future__ import annotations

import logging
import os
import re
import time
from typing import Any

from common import auth
from common.budget import CONNECT_COST, source_of, spend, spent
from common.ddb import Store
from common.models import HEX64_RE, ROOM_ID_RE
from common.presence import broadcast_presence
from common.runtime import get_gateway, get_store, prewarm

log = logging.getLogger(__name__)

# Per source IP. Generous for a household behind one router (several phones reconnecting at
# once), tight for a script. New rooms are rare: one per install. Stack parameters (staging
# raises them for scripts/relay_load.py, which runs many homes from one machine).
CONNECTS_PER_MINUTE = int(os.environ.get("CONNECTS_PER_MINUTE", "60"))
NEW_ROOMS_PER_HOUR = int(os.environ.get("NEW_ROOMS_PER_HOUR", "5"))
# A typed pairing code is short (about 39 bits) and lives 10 minutes: allow a few typos per IP,
# never a guessing run.
CODE_TRIES_PER_10_MIN = int(os.environ.get("CODE_TRIES_PER_10_MIN", "10"))
CODE_RE = re.compile(r"^[A-HJ-NP-Z2-9]{8}$")  # pc-daemon/pair_codes.py ALPHABET
SUBPROTOCOL = "armrest.v1"


def _reject(status: int, reason: str) -> dict[str, Any]:
    log.info("connect rejected: %s", reason)
    return {"statusCode": status, "body": reason}


def _agent_credentials(headers: dict[str, str]) -> tuple[str, str, bool]:
    """(pc_key, secret_hash, by_subprotocol): from headers, or from a browser's subprotocols."""
    bearer = headers.get("authorization", "")
    if bearer.lower().startswith("bearer "):
        return bearer[7:], headers.get("x-room-secret-hash", ""), False
    offered = [p.strip() for p in headers.get("sec-websocket-protocol", "").split(",")]
    if SUBPROTOCOL not in offered:
        return "", "", False
    key = next((p[2:] for p in offered if p.startswith("k.")), "")
    secret_hash = next((p[2:] for p in offered if p.startswith("h.")), "")
    return key, secret_hash, True


def _source(event: dict[str, Any]) -> str | None:
    ip = (event.get("requestContext") or {}).get("identity", {}).get("sourceIp")
    return source_of(str(ip)) if ip else None


def handler(event: dict[str, Any], context: Any = None) -> dict[str, Any]:
    connection_id: str = event["requestContext"]["connectionId"]
    query: dict[str, str] = event.get("queryStringParameters") or {}
    headers = {k.lower(): v for k, v in (event.get("headers") or {}).items()}
    room_id = query.get("room", "")
    code = query.get("code")
    if code is None and not ROOM_ID_RE.match(room_id):
        return _reject(400, "bad room id")

    store = get_store()
    role = query.get("role", "phone")
    ip = _source(event)
    if ip is not None and store.bump_counter(f"ip#{ip}", 60) > CONNECTS_PER_MINUTE:
        return _reject(429, "too many connections")
    if ip is not None and spent(store, ip):
        return _reject(429, "used up today's share of the relay")
    if ip is not None:  # refused ones too: a loop of those is as much of a flood
        spend(store, ip, CONNECT_COST)
    if code is not None:
        if role != "phone" or query.get("pair") != "1":
            return _reject(400, "a code is only for pairing a phone")
        return _connect_with_code(store, connection_id, code, ip)

    if role == "pc":
        pc_key, secret_hash, by_subprotocol = _agent_credentials(headers)
        if not pc_key or not HEX64_RE.match(secret_hash):
            return _reject(401, "missing pc credentials")
        pc_key_hash = auth.sha256_hex(pc_key)
        room = store.get_room(room_id)
        new_room = room is None and ip is not None
        if new_room and store.bump_counter(f"newroom#{ip}", 3600) > NEW_ROOMS_PER_HOUR:
            return _reject(429, "too many new rooms")
        registered = False
        if room is None and not store.register_room(room_id, pc_key_hash, secret_hash):
            room = store.get_room(room_id)  # lost the registration race
        elif room is None:
            room = {"pc_key_hash": pc_key_hash, "room_secret_hash": secret_hash}
            registered = True
        assert room is not None
        if not auth.equals(str(room["pc_key_hash"]), pc_key_hash):
            return _reject(401, "bad pc key")
        agent = "ext" if by_subprotocol else "app"
        store.usage.add(
            {"pc_connects": 1, "new_homes": int(registered), f"new_homes_{agent}": int(registered)}
        )
        store.usage.seen("home", room_id)
        store.usage.seen(f"home_{agent}", room_id, periods=("d",))
        if room["room_secret_hash"] != secret_hash:
            store.set_room_secret_hash(room_id, secret_hash)  # QR secret was rotated
        store.put_connection(connection_id, room_id, "pc", "pc", authed=True, source=ip)
        previous = store.swap_pc_connection(room_id, connection_id)
        gateway = get_gateway(event)
        if previous and previous != connection_id:
            gateway.close(previous)  # one PC per room: the newer connection wins
        broadcast_presence(store, gateway, room_id, frozenset({connection_id}))
        if by_subprotocol:
            return {"statusCode": 200, "headers": {"Sec-WebSocket-Protocol": SUBPROTOCOL}}
        return {"statusCode": 200}

    if role != "phone":
        return _reject(400, "bad role")
    room = store.get_room(room_id)
    if room is None:
        return _reject(403, "unknown room")

    token = query.get("token")
    if token:
        key = auth.derive_room_key(store.master_key(), room_id)
        claims = auth.verify_device_token(key, room_id, token, time.time())
        if claims is None:
            return _reject(401, "invalid or expired token")
        device = store.get_device(room_id, claims["sub"])
        if device is None or device.get("revoked"):
            return _reject(401, "device revoked")
        store.put_connection(
            connection_id,
            room_id,
            "phone",
            claims["sub"],
            authed=True,
            token_exp=claims["exp"],
            source=ip,
        )
        store.touch_device(room_id, claims["sub"])
        store.usage.add({"phone_connects": 1})
        store.usage.seen("phone", f"{room_id}/{claims['sub']}")
        broadcast_presence(store, get_gateway(event), room_id, frozenset({connection_id}))
        return {"statusCode": 200}

    if query.get("pair") == "1":
        store.put_connection(connection_id, room_id, "phone", None, authed=False, source=ip)
        return {"statusCode": 200}
    return _reject(401, "token or pair=1 required")


def _connect_with_code(
    store: Store, connection_id: str, code: str, ip: str | None
) -> dict[str, Any]:
    """The code names the room. Counted per IP whether it is right or not (guessing is slow)."""
    if ip is not None and store.bump_counter(f"code#{ip}", 600) > CODE_TRIES_PER_10_MIN:
        return _reject(429, "too many codes")
    normalized = "".join(ch for ch in code.upper() if ch.isalnum())
    if not CODE_RE.match(normalized):
        return _reject(400, "bad code")
    hashed = auth.sha256_hex(normalized)
    room_id = store.pair_code_room(hashed)
    if room_id is None:
        return _reject(403, "unknown or expired code")
    store.put_connection(
        connection_id, room_id, "phone", None, authed=False, pair_code_hash=hashed, source=ip
    )
    return {"statusCode": 200}


prewarm()
