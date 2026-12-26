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
# A timer that ran out rings until someone answers it, on any phone or by voice, or this long.
RING_S = 600.0


def _own_name(label: str) -> str:
    """ "10 minutes" and "7 pm" only say when: all such timers go by no name."""
    return "" if label[:1].isdigit() else label.lower()


class TimerService:
    def __init__(self, on_fire: TimerCallback, on_change: Callable[[], None] | None = None) -> None:
        self._on_fire = on_fire
        self._on_change = on_change
        self._timers: dict[str, TimerInfo] = {}
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._rung: dict[str, tuple[TimerInfo, float]] = {}  # and when it did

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
        if action == "notify":  # "five more minutes" answers the one that rang
            for rung in self.ringing():
                if _own_name(rung.label) == _own_name(label):
                    del self._rung[rung.timer_id]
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
        return self._run_until(old.model_copy(update={"ends_at": old.ends_at + minutes * 60}), left)

    def set_left(self, timer_id: str, minutes: float, label: str) -> TimerInfo:
        """ "Make it 20 minutes": this long from now."""
        if not 0 < minutes <= MAX_TIMER_MIN:
            raise ValueError("timer must be between 0 and 24 hours")
        ends_at = time.time() + minutes * 60
        changed = self._timers[timer_id].model_copy(update={"ends_at": ends_at, "label": label})
        return self._run_until(changed, minutes * 60)

    def _run_until(self, info: TimerInfo, left: float) -> TimerInfo:
        timer_id = info.timer_id
        self._tasks.pop(timer_id).cancel()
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

    def ringing(self) -> list[TimerInfo]:
        """Those that ran out and nobody has answered, the latest last."""
        now = time.time()
        self._rung = {i: r for i, r in self._rung.items() if now - r[1] < RING_S}
        return [info for info, _ in self._rung.values()]

    def rang_ago(self) -> float:
        """Seconds since the last one began to ring."""
        return min((time.time() - at for _, at in self._rung.values()), default=float("inf"))

    def seen(self, timer_id: str) -> bool:
        """Someone answered: it stops on every phone."""
        if self._rung.pop(timer_id, None) is None:
            return False
        self._changed()
        return True

    def list(self) -> list[TimerInfo]:
        return sorted(self._timers.values(), key=lambda t: t.ends_at)

    async def shutdown(self) -> None:
        tasks = list(self._tasks.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self._tasks.clear()
        self._timers.clear()
        self._rung.clear()

    async def _run(self, info: TimerInfo, seconds: float) -> None:
        try:
            await asyncio.sleep(seconds)
        except asyncio.CancelledError:
            return
        self._timers.pop(info.timer_id, None)
        self._tasks.pop(info.timer_id, None)
        if info.action == "notify":
            self._rung[info.timer_id] = (info, time.time())
        self._changed()
        try:
            await self._on_fire(info)
        except Exception:
            log.exception("timer callback failed: %s", info.timer_id)

    def _changed(self) -> None:
        if self._on_change is not None:
            self._on_change()
