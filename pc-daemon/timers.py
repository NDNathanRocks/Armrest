"""Sleep/notify timers shown on the TV HUD and phones. Fires a callback when one elapses."""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from datetime import datetime

from agent.fastpath import clock_name, only_says_when, rings_by_the_clock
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
# One that ends this late (the PC slept meanwhile) is dropped: nobody wants last night's pause.
TOO_LATE_S = 300.0
# Enough for any kitchen; the list has to fit in one message to a phone that is not on the Wi-Fi.
MAX_TIMERS = 20
# What "+5 min" starts from a phone too old to answer a bell itself.
_FIVE_MORE = "5 minutes"


def is_alarm(timer: TimerInfo) -> bool:
    """It rings at a time of the day: "the 7 am alarm", or one called "Medicine"."""
    return timer.action == "notify" and (timer.alarm or rings_by_the_clock(timer.label))


def _answers(label: str, rung: str) -> bool:
    """Whether a new timer is more time for the one that rang: it has its name."""
    if only_says_when(rung):
        return label == _FIVE_MORE
    return label.lower() == rung.lower()


class TimerService:
    def __init__(self, on_fire: TimerCallback, on_change: Callable[[], None] | None = None) -> None:
        self._on_fire = on_fire
        self._on_change = on_change
        self._timers: dict[str, TimerInfo] = {}
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._rung: dict[str, tuple[TimerInfo, float]] = {}  # and when it did
        self._quiet: dict[str, asyncio.TimerHandle] = {}  # what ends a bell nobody answers

    def start(
        self,
        minutes: float,
        label: str,
        action: str = "notify",
        timer_id: str = "",
        alarm: bool = False,
    ) -> TimerInfo:
        if not 0 < minutes <= MAX_TIMER_MIN:
            raise ValueError("timer must be between 0 and 24 hours")
        info = TimerInfo(
            timer_id=timer_id or new_id(),
            label=label,
            ends_at=time.time() + minutes * 60,
            action=action,
            alarm=alarm and action == "notify",
        )
        if action == "notify":  # "five more minutes" answers the one that rang
            for rung in self.ringing():
                if _answers(label, rung.label):
                    self._hush(rung.timer_id)
        self._timers[info.timer_id] = info
        self._tasks[info.timer_id] = asyncio.create_task(self._run(info, minutes * 60))
        self._changed()
        return info

    def extend(self, timer_id: str, minutes: float) -> TimerInfo:
        """More time for a timer that runs. It keeps its place and what it does."""
        old = self._timers[timer_id]
        left = old.ends_at - time.time() + minutes * 60
        if not minutes > 0 or left > MAX_TIMER_MIN * 60:
            raise ValueError("timer must be between 0 and 24 hours")
        ends_at, label = old.ends_at + minutes * 60, old.label
        if rings_by_the_clock(label):  # "7 pm" would no longer be true
            label = clock_name(datetime.fromtimestamp(round(ends_at / 60) * 60), label)
        return self._run_until(old.model_copy(update={"ends_at": ends_at, "label": label}), left)

    def set_left(self, timer_id: str, minutes: float, label: str) -> TimerInfo:
        """ "Make it 20 minutes": this long from now."""
        if not 0 < minutes <= MAX_TIMER_MIN:
            raise ValueError("timer must be between 0 and 24 hours")
        ends_at, old = time.time() + minutes * 60, self._timers[timer_id]
        update = {"ends_at": ends_at, "label": label, "alarm": is_alarm(old)}
        changed = old.model_copy(update=update)
        return self._run_until(changed, minutes * 60)

    def _run_until(self, info: TimerInfo, left: float) -> TimerInfo:
        timer_id = info.timer_id
        self._tasks.pop(timer_id).cancel()
        self._timers[timer_id] = info
        self._tasks[timer_id] = asyncio.create_task(self._run(info, max(0.0, left)))
        self._changed()
        return info

    def cancel(self, *timer_ids: str) -> bool:
        """Several in one go are one piece of news: the phones offer to bring back what went
        with it, all of it."""
        gone = [i for i in timer_ids if i in self._tasks]
        for timer_id in gone:
            self._tasks.pop(timer_id).cancel()
            self._timers.pop(timer_id, None)
        if gone:
            self._changed()
        return bool(gone)

    def cancel_all(self) -> int:
        """Not the shutdown, which has words of its own."""
        every = [t for t in self._timers if t != SHUTDOWN_TIMER]
        self.cancel(*every)
        return len(every)

    def shutting_down(self, soon: bool) -> None:
        if soon and SHUTDOWN_TIMER not in self._timers:
            self.start(SHUTDOWN_DELAY_S / 60, "Shutting down", "shutdown", SHUTDOWN_TIMER)
        elif not soon:
            self.cancel(SHUTDOWN_TIMER)

    def ringing(self) -> list[TimerInfo]:
        """Those that ran out and nobody has answered, the latest last."""
        now = time.time()
        return [info for info, at in self._rung.values() if now - at < RING_S]

    def rang_ago(self) -> float:
        """Seconds since the last one began to ring."""
        ago = [time.time() - at for _, at in self._rung.values()]
        return min((s for s in ago if s < RING_S), default=float("inf"))

    def seen(self, timer_id: str) -> bool:
        """Someone answered, or nobody did for long enough: it stops on every phone."""
        if not self._hush(timer_id):
            return False
        self._changed()
        return True

    def _hush(self, timer_id: str) -> bool:
        if (end := self._quiet.pop(timer_id, None)) is not None:
            end.cancel()
        return self._rung.pop(timer_id, None) is not None

    def woke(self) -> None:
        """The machine slept, and with it every wait: each timer ends when it said it would."""
        for timer_id, info in self._timers.items():
            self._tasks[timer_id].cancel()
            left = max(0.0, info.ends_at - time.time())
            self._tasks[timer_id] = asyncio.create_task(self._run(info, left))
        for timer_id, (_, at) in list(self._rung.items()):
            if time.time() - at >= RING_S:
                self.seen(timer_id)

    def list(self) -> list[TimerInfo]:
        return sorted(self._timers.values(), key=lambda t: t.ends_at)

    async def shutdown(self) -> None:
        tasks = list(self._tasks.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self._tasks.clear()
        self._timers.clear()
        for timer_id in list(self._rung):
            self._hush(timer_id)

    async def _run(self, info: TimerInfo, seconds: float) -> None:
        try:
            await asyncio.sleep(seconds)
        except asyncio.CancelledError:
            return
        self._timers.pop(info.timer_id, None)
        self._tasks.pop(info.timer_id, None)
        late = time.time() - info.ends_at > TOO_LATE_S
        if info.action == "notify" and not late:
            self._rung[info.timer_id] = (info, time.time())
            loop = asyncio.get_running_loop()
            self._quiet[info.timer_id] = loop.call_later(RING_S, self.seen, info.timer_id)
            for forgotten in list(self._rung)[:-MAX_TIMERS]:
                self._hush(forgotten)
        self._changed()
        if late:
            log.info("timer %s ended while the computer slept: dropped", info.timer_id)
            return
        try:
            await self._on_fire(info)
        except Exception:
            log.exception("timer callback failed: %s", info.timer_id)

    def _changed(self) -> None:
        if self._on_change is not None:
            self._on_change()
