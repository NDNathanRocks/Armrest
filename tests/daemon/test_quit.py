"""Quit always quits: open phone streams, a stuck clean-up step or a hung exit cannot hold it."""

from __future__ import annotations

import asyncio
import socket
import threading
import time
from collections.abc import Iterator

import httpx
import pytest
import uvicorn

import lifecycle
from config import Settings
from local_api import create_app
from main import SHUTDOWN_GRACE_S, build_runtime, make_server, shutdown_runtime


@pytest.fixture(autouse=True)
def clean_lifecycle() -> Iterator[None]:
    lifecycle.reset()
    yield
    lifecycle.reset()


async def _quit_with_a_phone_listening(stopping: asyncio.Event | None) -> float:
    """Serve /events, connect a phone that never hangs up, then Quit; how long did it take?"""
    rt = build_runtime(Settings(_env_file=None), dry_run=True)
    app = create_app(rt.service, rt.telemetry, keepalive_s=30.0, stopping=stopping)
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    server = make_server(app, host="127.0.0.1", port=0, settings=Settings(_env_file=None))
    serving = asyncio.create_task(server.serve(sockets=[sock]))
    async with asyncio.timeout(5):
        while not server.started:
            await asyncio.sleep(0.01)
    url = f"http://127.0.0.1:{sock.getsockname()[1]}/events"
    async with (
        httpx.AsyncClient(timeout=None) as client,
        client.stream("GET", url, params={"device": "phone-1"}) as resp,
    ):
        assert resp.status_code == 200
        await anext(resp.aiter_lines())  # the phone is connected and listening
        started = time.monotonic()
        if stopping is not None:
            stopping.set()  # what the tray's Quit does, with the server stop below
        server.should_exit = True
        async with asyncio.timeout(SHUTDOWN_GRACE_S + 3):
            await serving
    return time.monotonic() - started


async def test_quit_ends_the_phones_event_streams_at_once(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """The bug: uvicorn waited forever for /events to end, so the tray's Quit hung."""
    took = await _quit_with_a_phone_listening(asyncio.Event())
    assert took < 1.0
    # no "graceful shutdown exceeded" error: that would file a crash report on every Quit
    assert not [r for r in caplog.records if r.levelname == "ERROR"]


async def test_the_grace_limit_still_cuts_a_stream_that_will_not_end() -> None:
    took = await _quit_with_a_phone_listening(None)  # e.g. a handler that ignores the stop
    assert took < SHUTDOWN_GRACE_S + 2


async def test_a_stuck_clean_up_step_cannot_hold_quit(monkeypatch: pytest.MonkeyPatch) -> None:
    import main

    monkeypatch.setattr(main, "STEP_TIMEOUT_S", 0.2)
    rt = build_runtime(Settings(_env_file=None), dry_run=True)
    await rt.service.start()
    closed: list[bool] = []

    async def stuck_forever() -> None:
        await asyncio.Event().wait()

    async def close_browser() -> None:
        closed.append(True)

    assert rt.deps is not None and rt.deps.voice is not None
    monkeypatch.setattr(rt.deps.voice, "aclose", stuck_forever)
    monkeypatch.setattr(rt.deps.browser, "close", close_browser, raising=False)
    background = [asyncio.create_task(asyncio.Event().wait())]
    async with asyncio.timeout(3):
        await shutdown_runtime(rt, background)
    assert background[0].cancelled()
    assert closed == [True]  # the browser link (Playwright's node.exe) is closed too


def test_quit_shuts_the_ui_at_once() -> None:
    closed: list[str] = []
    lifecycle.set_stopper(lambda: closed.append("server"))
    lifecycle.add_closer(lambda: closed.append("ui"))
    lifecycle.request_exit(lifecycle.EXIT_QUIT)
    assert closed == ["ui", "server"]


def test_a_failing_ui_closer_still_stops_the_server() -> None:
    stopped: list[bool] = []

    def broken() -> None:
        raise RuntimeError("window already gone")

    lifecycle.add_closer(broken)
    lifecycle.set_stopper(lambda: stopped.append(True))
    lifecycle.request_exit(lifecycle.EXIT_QUIT)
    assert stopped == [True]


def test_a_hung_exit_is_ended_with_the_quit_code_after_the_deadline() -> None:
    ended = threading.Event()
    codes: list[int] = []

    def fake_exit(code: int) -> None:
        codes.append(code)
        ended.set()

    lifecycle.enable_hard_exit(0.05, exit_fn=fake_exit)
    lifecycle.request_exit(lifecycle.EXIT_QUIT)
    assert ended.wait(2)
    assert codes == [lifecycle.EXIT_QUIT]  # the supervisor sees Quit, so it does not restart


def test_asking_twice_arms_one_deadline() -> None:
    codes: list[int] = []
    lifecycle.enable_hard_exit(0.05, exit_fn=codes.append)
    lifecycle.request_exit(lifecycle.EXIT_QUIT)
    lifecycle.request_exit(lifecycle.EXIT_QUIT)
    time.sleep(0.3)
    assert codes == [lifecycle.EXIT_QUIT]


def test_no_deadline_unless_enabled() -> None:
    lifecycle.request_exit(lifecycle.EXIT_QUIT)  # tests and source runs: never os._exit
    assert lifecycle.deadline_armed() is False


def test_the_server_config_bounds_the_graceful_shutdown() -> None:
    server = make_server(object(), host="127.0.0.1", port=0, settings=Settings(_env_file=None))
    assert isinstance(server, uvicorn.Server)
    assert server.config.timeout_graceful_shutdown == SHUTDOWN_GRACE_S


def test_the_packaged_worker_arms_the_deadline_and_skips_python_teardown(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import app_entry
    import main

    exits: list[int] = []
    monkeypatch.setattr(app_entry, "configure_logging", lambda name: None)
    monkeypatch.setattr(main, "main", lambda argv: lifecycle.EXIT_QUIT)
    monkeypatch.setattr(lifecycle, "flush_and_exit", exits.append)
    assert app_entry.run_worker([]) == lifecycle.EXIT_QUIT
    assert exits == [lifecycle.EXIT_QUIT]
    lifecycle.request_exit(lifecycle.EXIT_QUIT)
    assert lifecycle.deadline_armed()
