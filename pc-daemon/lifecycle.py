"""How the daemon asks its supervisor (app_entry) to stop for good or to restart right away.

The supervisor restarts a daemon that exits for any other reason (a crash), with backoff, so
"Quit" needs its own exit code: without it the tray's Quit came back two seconds later.

Quitting happens in three steps, so Quit always quits:
1. the closers run at once: the tray icon, the window and the TV overlay go away (feedback);
2. the stopper ends the server, and the daemon cleans up (each step has its own time limit);
3. in the packaged app, a deadline ends the process with the same code if anything still hangs
   (a stuck worker thread, a COM shutdown hook), so the supervisor never sees a "crash".
"""

from __future__ import annotations

import logging
import os
import threading
from collections.abc import Callable

log = logging.getLogger(__name__)

EXIT_RESTART = 3  # start again at once (new identity, changed settings)
EXIT_QUIT = 10  # the user chose Quit: the supervisor stops too
HARD_EXIT_AFTER_S = 10.0  # clean-up gets this long; then the process ends anyway


def flush_and_exit(code: int) -> None:
    """End the process now, skipping interpreter teardown (atexit hooks, thread joins) that can
    hang a GUI app on Windows. The app's files are written as they change; the log is flushed."""
    logging.shutdown()
    os._exit(code)


_exit_code = 0
_stopper: Callable[[], None] | None = None
_closers: list[Callable[[], None]] = []
_hard_exit_after: float | None = None  # None: never (tests, source runs)
_hard_exit_fn: Callable[[int], None] = flush_and_exit
_deadline: threading.Timer | None = None


def set_stopper(stop: Callable[[], None] | None) -> None:
    """Register how to end the running daemon (stop the server / Qt loop)."""
    global _stopper
    _stopper = stop


def add_closer(close: Callable[[], None]) -> None:
    """Something to put away the moment Quit is chosen (tray icon, windows, TV overlay)."""
    _closers.append(close)


def enable_hard_exit(
    after_s: float = HARD_EXIT_AFTER_S, exit_fn: Callable[[int], None] = flush_and_exit
) -> None:
    """Packaged worker only: once an exit is asked for, end the process after ``after_s``."""
    global _hard_exit_after, _hard_exit_fn
    _hard_exit_after, _hard_exit_fn = after_s, exit_fn


def deadline_armed() -> bool:
    return _deadline is not None


def request_exit(code: int) -> None:
    """End the daemon with this exit code (EXIT_QUIT or EXIT_RESTART)."""
    global _exit_code
    _exit_code = code
    _arm_deadline()
    while _closers:
        close = _closers.pop()
        try:
            close()
        except Exception:  # noqa: BLE001 - a window that is already gone must not block Quit
            log.warning("closing the UI on exit failed", exc_info=True)
    if _stopper is not None:
        _stopper()


def _arm_deadline() -> None:
    global _deadline
    if _hard_exit_after is None or _deadline is not None:
        return
    after, exit_fn = _hard_exit_after, _hard_exit_fn

    def expire() -> None:
        log.warning("exit took over %.0fs; ending the process (code %d)", after, _exit_code)
        exit_fn(_exit_code)

    _deadline = threading.Timer(after, expire)
    _deadline.daemon = True
    _deadline.start()


def exit_code() -> int:
    return _exit_code


def reset() -> None:
    """Tests only."""
    global _exit_code, _stopper, _hard_exit_after, _hard_exit_fn, _deadline
    if _deadline is not None:
        _deadline.cancel()
    _exit_code, _stopper, _hard_exit_after, _deadline = 0, None, None, None
    _hard_exit_fn = flush_and_exit
    _closers.clear()
