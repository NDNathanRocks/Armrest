"""The website's download page, served with the live site's own security headers: the small remote
in it works, the download says what comes next, and a phone is offered the link instead."""

from __future__ import annotations

import functools
import http.server
import threading
from collections.abc import Iterator
from pathlib import Path

import pytest
from playwright.sync_api import Browser, Page, expect

pytestmark = pytest.mark.e2e
PUBLIC = Path(__file__).resolve().parents[2] / "web-remote" / "public"
IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1"


class Site(http.server.SimpleHTTPRequestHandler):
    def end_headers(self) -> None:
        for line in (PUBLIC / "_headers").read_text(encoding="utf-8").splitlines():
            if line.startswith("  Content-Security-Policy: "):
                self.send_header(*line.strip().split(": ", 1))
        super().end_headers()

    def log_message(self, *_: object) -> None:
        pass


@pytest.fixture(scope="module")
def site() -> Iterator[str]:
    handler = functools.partial(Site, directory=str(PUBLIC))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}/get.html"
    server.shutdown()


def visit(browser: Browser, url: str, **kw: object) -> tuple[Page, list[str]]:
    page = browser.new_context(**kw).new_page()  # type: ignore[arg-type]
    wrong: list[str] = []
    page.on("pageerror", lambda e: wrong.append(str(e)))
    page.on("console", lambda m: wrong.append(m.text) if m.type == "error" else None)
    page.goto(url)
    return page, wrong


def test_the_remote_on_the_page_works(browser: Browser, site: str) -> None:
    page, wrong = visit(browser, site)
    room = page.locator("#room")
    page.get_by_role("button", name="Play", exact=True).click()
    expect(room).to_have_attribute("data-lights", "low")
    expect(page.locator("#at")).to_have_text("0:28", timeout=5_000)  # it runs by itself
    page.get_by_role("button", name="Pause").click()
    expect(room).to_have_attribute("data-lights", "up")
    page.get_by_role("slider", name="Seek").fill("60")
    expect(page.locator("#left")).to_have_text("-1:00")
    page.get_by_role("button", name="Forward 10 seconds").click()
    expect(page.locator("#at")).to_have_text("1:10")
    page.get_by_role("button", name="Say a command").click()
    expect(page.locator("#caption")).to_be_visible()
    page.get_by_role("slider", name="Volume").fill("80")
    expect(page.locator("#note")).to_have_text("Volume 80%")
    page.get_by_role("button", name="Screen off").click()
    expect(room).to_have_attribute("data-screen", "off")
    assert not wrong


def test_the_download_says_what_comes_next(browser: Browser, site: str) -> None:
    page, wrong = visit(browser, site)
    file = {"Content-Disposition": "attachment; filename=Armrest-Setup.exe"}
    page.context.route("https://github.com/**", lambda route: route.fulfill(body="x", headers=file))
    link = page.locator("#download")
    assert (link.get_attribute("href") or "").endswith("/Armrest-Setup.exe")
    expect(page.locator("#after")).to_be_hidden()
    with page.expect_download() as got:
        link.click()
    assert got.value.suggested_filename == "Armrest-Setup.exe"
    expect(page.locator("#after")).to_contain_text("Run anyway")
    assert not wrong


@pytest.mark.parametrize("width", [320, 390, 768, 1366, 1920])
def test_it_fits_every_width(browser: Browser, site: str, width: int) -> None:
    page, wrong = visit(browser, site, viewport={"width": width, "height": 800})
    assert page.evaluate("document.documentElement.scrollWidth") <= width
    assert not wrong


def test_a_phone_is_offered_the_link(browser: Browser, site: str) -> None:
    page, _ = visit(browser, site, user_agent=IPHONE, viewport={"width": 390, "height": 844})
    expect(page.get_by_role("button", name="Send the link to my computer")).to_be_visible()
