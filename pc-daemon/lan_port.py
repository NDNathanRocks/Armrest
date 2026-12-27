"""The port phones on this Wi-Fi use, when another program already has the usual one.

Starting on a taken port ended the app, which the supervisor then restarted for ever with nothing
on screen. Instead the next free port is used and written down, so a second launch of the app
(which asks the running copy to open its window) still finds it.
"""

from __future__ import annotations

import contextlib
import logging
import socket
import sys
from pathlib import Path

import app_dirs

log = logging.getLogger(__name__)

TRIES = 10


def _file() -> Path:
    return app_dirs.local_dir() / "port"


def is_free(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        if sys.platform != "win32":  # as the server does: a just-closed port counts as free
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind((host, port))
        except OSError:  # in use, or in a range Windows has reserved
            return False
    return True


def pick(host: str, wanted: int) -> int:
    """``wanted`` if it is free, else the next free port after it (``wanted`` when none is)."""
    for port in range(wanted, min(wanted + TRIES, 65536)):
        if is_free(host, port):
            return port
    return wanted


def remember(port: int) -> None:
    with contextlib.suppress(OSError):
        _file().parent.mkdir(parents=True, exist_ok=True)
        _file().write_text(str(port), encoding="ascii")


def forget() -> None:
    with contextlib.suppress(OSError):
        _file().unlink(missing_ok=True)


def running(default: int) -> int:
    """The port of the copy that is running now, or ``default`` if it did not say."""
    try:
        port = int(_file().read_text(encoding="ascii"))
    except (OSError, ValueError):
        return default
    return port if 0 < port < 65536 else default
