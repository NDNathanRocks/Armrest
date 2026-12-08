"""Notice that the computer just woke from sleep, so the relay connection is replaced at once.

After sleep (a Mac closing its lid, a PC sleeping overnight) the old connection is dead but may
look open until a ping times out, which leaves phones waiting. A wall-clock jump much larger
than this loop's own tick means the machine was asleep: reconnect straight away. The same loop
works on every OS and needs no system notification APIs.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable

log = logging.getLogger(__name__)

TICK_S = 5.0
SLEPT_AFTER_S = 20.0  # a tick this late means the machine slept (or was frozen) in between


def slept(
    before: float, after: float, tick_s: float = TICK_S, gap_s: float = SLEPT_AFTER_S
) -> bool:
    return after - before > tick_s + gap_s


async def watch_for_wake(
    on_wake: Callable[[], Awaitable[None]],
    *,
    clock: Callable[[], float] = time.time,
    tick_s: float = TICK_S,
) -> None:
    last = clock()
    while True:
        await asyncio.sleep(tick_s)
        now = clock()
        if slept(last, now, tick_s):
            log.info("woke from sleep (%.0fs gap): reconnecting", now - last)
            try:
                await on_wake()
            except Exception:  # noqa: BLE001 - never stop watching
                log.warning("reconnect after wake failed", exc_info=True)
        last = now
