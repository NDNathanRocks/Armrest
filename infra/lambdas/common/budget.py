"""One sender's share of the relay.

The relay is paid per message and switches itself off past a cap (spend_guard.py). So that no single
visitor can use that cap up for everybody, each source address may move MESSAGES_PER_SOURCE_PER_DAY
messages a day, counted in and out. A household uses a few thousand on a busy evening.

Frames of the "keepalive" route are answered by API Gateway and never seen here; together with
everything else they are bounded by the guard's daily share.
"""

from __future__ import annotations

import ipaddress
import os

from common.ddb import Store

DAY_S = 86400
MESSAGES_PER_SOURCE_PER_DAY = int(os.environ.get("MESSAGES_PER_SOURCE_PER_DAY", "100000"))
# One write per this many messages: a busy touchpad must not cost a write per move. What is counted
# here and not yet written is lost with the instance; that is a rounding error.
BATCH = 50
MAX_SOURCES = 2000

_unwritten: dict[str, int] = {}


def source_of(ip: str) -> str:
    """An address, or for IPv6 its /64: one home has 2^64 of those to pick from."""
    try:
        address = ipaddress.ip_address(ip)
    except ValueError:
        return ip
    if address.version == 6:
        return str(ipaddress.ip_network((address, 64), strict=False).network_address) + "/64"
    return ip


def spent(store: Store, source: str) -> bool:
    limit = MESSAGES_PER_SOURCE_PER_DAY
    return limit > 0 and store.read_counter(f"msgs#{source}", DAY_S) > limit


def spend(store: Store, source: str, messages: int) -> bool:
    """Count these; False once the source is past today's share."""
    if MESSAGES_PER_SOURCE_PER_DAY <= 0:
        return True
    waiting = _unwritten.pop(source, 0) + messages
    if waiting < BATCH:
        if len(_unwritten) >= MAX_SOURCES:
            _unwritten.clear()
        _unwritten[source] = waiting
        return True
    return store.bump_counter(f"msgs#{source}", DAY_S, waiting) <= MESSAGES_PER_SOURCE_PER_DAY
