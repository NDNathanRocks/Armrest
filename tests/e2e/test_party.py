"""A film night: one PC on the TV, three phones, and one of them loses its connection half way."""

from __future__ import annotations

import contextlib
import re
import socket
import threading
from collections.abc import Callable, Iterator

import pytest
from playwright.sync_api import Page, expect

from e2e_support import SHOTS, Daemon, free_port, pair

pytestmark = pytest.mark.e2e

PhoneFactory = Callable[..., Page]


class Link:
    """One phone's Wi-Fi: a plain TCP relay to the PC that can be cut and restored."""

    def __init__(self, to_port: int) -> None:
        self.port = free_port()
        self._to = to_port
        self._open: list[socket.socket] = []
        self._server: socket.socket | None = None
        self.up()

    def up(self) -> None:
        self._server = socket.create_server(("127.0.0.1", self.port))
        threading.Thread(target=self._accept, args=(self._server,), daemon=True).start()

    def down(self) -> None:
        if self._server is not None:
            self._server.close()
            self._server = None
        for s in self._open:
            with contextlib.suppress(OSError):
                s.shutdown(socket.SHUT_RDWR)
            s.close()
        self._open.clear()

    def _accept(self, server: socket.socket) -> None:
        while True:
            try:
                near, _ = server.accept()
                far = socket.create_connection(("127.0.0.1", self._to))
            except OSError:
                if self._server is not server:
                    return
                continue
            self._open += [near, far]
            for a, b in ((near, far), (far, near)):
                threading.Thread(target=self._copy, args=(a, b), daemon=True).start()

    @staticmethod
    def _copy(a: socket.socket, b: socket.socket) -> None:
        with contextlib.suppress(OSError):
            while data := a.recv(65536):
                b.sendall(data)
        for s in (a, b):
            with contextlib.suppress(OSError):
                s.shutdown(socket.SHUT_RDWR)


@pytest.fixture
def link(daemon: Daemon) -> Iterator[Link]:
    wifi = Link(daemon.port)
    yield wifi
    wifi.down()


def badge(page: Page, text: str, timeout: float = 20_000) -> None:
    expect(page.locator("[aria-label^='Connection:']")).to_contain_text(text, timeout=timeout)


def test_three_phones_one_drops_out_and_the_pc_restarts(
    phone: PhoneFactory, daemon: Daemon, link: Link
) -> None:
    host, friend, roamer = phones = [phone(), phone(), phone()]
    pair(host, daemon)
    pair(friend, daemon)
    roamer.goto(daemon.pair_url.replace(f":{daemon.port}/", f":{link.port}/"))
    badge(roamer, "Connected")
    for page in phones:
        expect(page.get_by_text("Connected · 3")).to_be_visible(timeout=10_000)

    def now(page: Page) -> object:
        return page.locator("[aria-label='Now playing']")

    host.get_by_label("Type a command").fill("play lofi on youtube")
    host.get_by_role("button", name="Send").click()
    for page in phones:
        expect(now(page)).to_contain_text(re.compile("lofi.*Playing", re.S), timeout=10_000)  # type: ignore[arg-type]

    # one phone walks out of range: it says so, and the evening goes on without it
    link.down()
    badge(roamer, "Reconnecting")
    expect(now(roamer)).to_contain_text("Last seen playing")  # type: ignore[arg-type]
    expect(roamer.get_by_role("button", name="Play / Pause")).to_be_disabled()
    for page in (host, friend):
        expect(page.get_by_text("Connected · 2")).to_be_visible(timeout=15_000)
    friend.get_by_role("button", name="Play / Pause").click()
    expect(now(host)).to_contain_text("Paused", timeout=10_000)  # type: ignore[arg-type]
    SHOTS.mkdir(parents=True, exist_ok=True)
    roamer.screenshot(path=str(SHOTS / "party-dropped.png"))
    host.screenshot(path=str(SHOTS / "party-host.png"))

    # back in range: no reload, the missed change is there, and its buttons work for everyone
    link.up()
    badge(roamer, "Connected", timeout=40_000)
    expect(now(roamer)).to_contain_text("Paused", timeout=10_000)  # type: ignore[arg-type]
    for page in phones:
        expect(page.get_by_text("Connected · 3")).to_be_visible(timeout=10_000)
    roamer.get_by_role("button", name="Play / Pause").click()
    for page in (host, friend):
        expect(now(page)).to_contain_text("Playing", timeout=10_000)  # type: ignore[arg-type]

    # the PC app restarts: everyone comes back by themselves
    daemon.stop()
    for page in (host, friend):
        badge(page, "Reconnecting")
    daemon.start()
    for page in phones:
        badge(page, "Connected", timeout=60_000)
        expect(page.get_by_text("Connected · 3")).to_be_visible(timeout=30_000)
    # (the practice app keeps no roles: whoever is back first owns it now, with a "Next tab" button)
    friend.get_by_role("button", name="Next", exact=True).click()
    expect(friend.get_by_text("Next", exact=True).first).to_be_visible(timeout=10_000)
    for page in phones:
        assert [e for e in page.errors if "WebSocket" not in e] == []  # type: ignore[attr-defined]
