"""Helpers shared by the real-Edge integration tests (importable as ``edge_support``)."""

from __future__ import annotations

import socket
import subprocess
import time
from pathlib import Path

import httpx
from websockets.exceptions import WebSocketException
from websockets.sync.client import connect

EDGE = Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")


def close_browser(port: int, timeout_s: float = 10.0) -> None:
    """Ask the browser on this debugging port to quit, and wait until it has.

    Edge can relaunch itself at start-up, so the process a test started may already be gone while
    the browser it wanted runs on under another id: killing the first one closes nothing."""
    base = f"http://127.0.0.1:{port}"
    try:
        ws_url = httpx.get(f"{base}/json/version", timeout=2).json()["webSocketDebuggerUrl"]
        with connect(ws_url, open_timeout=5) as ws:
            ws.send('{"id": 1, "method": "Browser.close"}')
    except (httpx.HTTPError, OSError, WebSocketException):
        return  # not running
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        try:
            httpx.get(f"{base}/json/version", timeout=1)
        except httpx.HTTPError:
            return
        time.sleep(0.2)
    raise RuntimeError(f"the test browser on port {port} did not close")


def kill_tree(proc: subprocess.Popen[bytes]) -> None:
    """Chromium spawns renderer/GPU children that outlive a plain kill() of the parent."""
    subprocess.run(  # noqa: S603
        ["taskkill", "/F", "/T", "/PID", str(proc.pid)],  # noqa: S607
        capture_output=True,
        check=False,
    )
    proc.wait(10)


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])
