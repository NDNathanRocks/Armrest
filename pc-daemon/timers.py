"""Sleep/notify timers shown on the TV HUD and phones. Fires a callback when one elapses."""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable

from contracts import TimerInfo, new_id
from executors.base import SHUTDOWN_DELAY_S

log = logging.getLogger(__name__)

TimerCallback = Callable[[TimerInfo], Awaitable[None]]


MAX_TIMER_MIN = 24 * 60
# The minute before the PC shuts down, listed with the timers so every phone (and the TV) counts
# down and an owner can stop it. Windows does the shutting down; this row only shows it.
SHUTDOWN_TIMER = "shutdown"


class TimerService:
    def __init__(self, on_fire: TimerCallback, on_change: Callable[[], None] | None = None) -> None:
        self._on_fire = on_fire
        self._on_change = on_change
        self._timers: dict[str, TimerInfo] = {}
        self._tasks: dict[str, asyncio.Task[None]] = {}

    def start(
        self, minutes: float, label: str, action: str = "notify", timer_id: str = ""
    ) -> TimerInfo:
        if not 0 < minutes <= MAX_TIMER_MIN:
            raise ValueError("timer must be between 0 and 24 hours")
        info = TimerInfo(
            timer_id=timer_id or new_id(),
            label=label,
            ends_at=time.time() + minutes * 60,
            action=action,
        )
        self._timers[info.timer_id] = info
        self._tasks[info.timer_id] = asyncio.create_task(self._run(info, minutes * 60))
        self._changed()
        return info

    def extend(self, timer_id: str, minutes: float) -> TimerInfo:
        """More time for a timer that runs. It keeps its place, its name and what it does."""
        old = self._timers[timer_id]
        left = old.ends_at - time.time() + minutes * 60
        if not minutes > 0 or left > MAX_TIMER_MIN * 60:
            raise ValueError("timer must be between 0 and 24 hours")
        self._tasks.pop(timer_id).cancel()
        info = old.model_copy(update={"ends_at": old.ends_at + minutes * 60})
        self._timers[timer_id] = info
        self._tasks[timer_id] = asyncio.create_task(self._run(info, max(0.0, left)))
        self._changed()
        return info

    def cancel(self, timer_id: str) -> bool:
        task = self._tasks.pop(timer_id, None)
        if task is None:
            return False
        task.cancel()
        self._timers.pop(timer_id, None)
        self._changed()
        return True

    def cancel_all(self) -> int:
        """ "Cancel the timers": not the shutdown, which has words of its own."""
        return sum(self.cancel(t) for t in list(self._timers) if t != SHUTDOWN_TIMER)

    def shutting_down(self, soon: bool) -> None:
        if soon and SHUTDOWN_TIMER not in self._timers:
            self.start(SHUTDOWN_DELAY_S / 60, "Shutting down", "shutdown", SHUTDOWN_TIMER)
        elif not soon:
            self.cancel(SHUTDOWN_TIMER)

    def list(self) -> list[TimerInfo]:
        return sorted(self._timers.values(), key=lambda t: t.ends_at)

    async def shutdown(self) -> None:
        tasks = list(self._tasks.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self._tasks.clear()
        self._timers.clear()

    async def _run(self, info: TimerInfo, seconds: float) -> None:
        try:
            await asyncio.sleep(seconds)
        except asyncio.CancelledError:
            return
        self._timers.pop(info.timer_id, None)
        self._tasks.pop(info.timer_id, None)
        self._changed()
        try:
            await self._on_fire(info)
        except Exception:
            log.exception("timer callback failed: %s", info.timer_id)

    def _changed(self) -> None:
        if self._on_change is not None:
            self._on_change()
