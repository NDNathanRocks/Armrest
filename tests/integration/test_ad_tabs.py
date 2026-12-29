"""Every way an ad site opens a tab, in a real Edge: the ad goes, the film's tab stays."""

from __future__ import annotations

import asyncio
import http.server
import threading
import time
from collections.abc import Iterator
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

from edge_support import free_port
from executors import edge_cdp
from executors.edge_cdp import EdgeCDP

pytestmark = pytest.mark.edge

FILM = """<!doctype html><title>Film</title>
<script>const AD = 'http://localhost:PORT';</script>
<button id="open" onclick="window.open(AD + '/ad')">a</button>
<button id="noopener" onclick="window.open(AD + '/ad', '_blank', 'noopener')">a</button>
<a id="link" target="_blank" rel="noopener noreferrer" href="http://localhost:PORT/ad">a</a>
<button id="window" onclick="window.open(AD + '/ad', 'x', 'width=500,height=400')">a</button>
<button id="slow" onclick="window.open(AD + '/ad?wait=6')">a</button>
<button id="blank" onclick="const w = window.open('about:blank');
  setTimeout(() => { w.location = AD + '/ad'; }, 1500)">a</button>
<button id="written" onclick="const w = window.open('about:blank'); w.document.write('<h1>Win!</h1>')">a</button>
<button id="hop" onclick="window.open('/hop')">a</button>
<button id="latehop" onclick="window.open('/latehop')">a</button>
<button id="two" onclick="window.open(AD + '/ad?1'); window.open(AD + '/ad?2', '_blank', 'noopener')">a</button>
<button id="chain" onclick="window.open(AD + '/chain')">a</button>
<button id="stuck" onclick="window.open(AD + '/stuck')">a</button>
<button id="under" onclick="window.open('/film?copy');
  setTimeout(() => { location = AD + '/ad'; }, 1200)">a</button>
<iframe id="frame" src="http://localhost:PORT/frame"></iframe>
<a id="own" target="_blank" rel="noopener" href="/film?2">episode 2</a>
<a id="leave" href="http://localhost:PORT/ad?mine">another site</a>"""

PAGES = {
    "/ad": "<title>Ad</title>WIN",
    "/hop": "<title>Hop</title><script>location = 'http://localhost:PORT/ad'</script>",
    "/latehop": "<title>Hop</title><script>setTimeout(() => {"
    " location = 'http://localhost:PORT/ad' }, 2500)</script>",
    "/chain": "<title>Ad</title><script>window.open('http://localhost:PORT/ad?2')</script>",
    "/stuck": "<title>Ad</title><script>const t = Date.now(); while (Date.now() - t < 9000);</script>",
    "/frame": "<button id='b' onclick=\"window.open('http://localhost:PORT/ad')\">a</button>",
}


@pytest.fixture(scope="module")
def site() -> Iterator[str]:
    port = free_port()

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            at = urlsplit(self.path)
            time.sleep(float(parse_qs(at.query).get("wait", ["0"])[0]))
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(PAGES.get(at.path, FILM).replace("PORT", str(port)).encode())

        def log_message(self, *args: object) -> None:
            return

    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{port}"
    server.shutdown()


def listed(port: int) -> list[str]:
    tabs = httpx.get(f"http://127.0.0.1:{port}/json/list", timeout=3).json()
    return [t["url"] for t in tabs if t["type"] == "page"]


@pytest.fixture
async def film(edge_port: int, site: str) -> Any:
    cdp = EdgeCDP(f"http://127.0.0.1:{edge_port}")
    page = await cdp._page()  # noqa: SLF001
    await page.goto(site + "/film")
    yield cdp, page
    for other in page.context.pages:
        if other is not page:
            await other.close()
    await cdp.close()


async def left_after(edge_port: int, seconds: float, film_url: str) -> list[str]:
    """The tabs that are not the film, once they are gone or the time is up."""
    until = time.monotonic() + seconds
    await asyncio.sleep(1)
    while True:
        others = [u for u in await asyncio.to_thread(listed, edge_port) if u != film_url]
        if not others or time.monotonic() > until:
            return others
        await asyncio.sleep(0.2)


@pytest.mark.parametrize(
    "how",
    [
        "open",
        "noopener",
        "link",
        "window",
        "slow",
        "blank",
        "written",
        "hop",
        "latehop",
        "two",
        "chain",
        "stuck",
        "frame",
    ],
)
async def test_an_ads_tab_is_closed(film: Any, edge_port: int, site: str, how: str) -> None:
    cdp, page = film
    if how == "frame":
        await page.frame_locator("#frame").locator("#b").click()
    else:
        await page.click(f"#{how}", no_wait_after=True)
    if how in ("latehop", "blank"):
        await asyncio.sleep(3)  # it is only an ad by then
    assert await left_after(edge_port, 9, site + "/film") == []
    assert (await cdp.snapshot()).url == site + "/film"


async def test_the_sites_own_tab_stays(film: Any, edge_port: int, site: str) -> None:
    cdp, page = film
    await page.click("#own")
    await asyncio.sleep(3)
    assert site + "/film?2" in await asyncio.to_thread(listed, edge_port)
    assert (await cdp.snapshot()).url == site + "/film?2"


async def test_a_tab_the_user_opens_by_hand_stays(film: Any, edge_port: int, site: str) -> None:
    """Edge's own New tab button, or a link from another program: no page opened that one."""
    cdp, _page = film
    other = site.replace("127.0.0.1", "localhost") + "/ad?mine"
    await asyncio.to_thread(httpx.put, f"http://127.0.0.1:{edge_port}/json/new?{other}")
    await asyncio.sleep(3)
    assert other in await asyncio.to_thread(listed, edge_port)
    assert (await cdp.snapshot()).url == other


async def test_the_old_tab_that_becomes_the_ad_is_closed(
    film: Any, edge_port: int, site: str
) -> None:
    """The film goes on in a new tab while the one it was in leaves for an ad."""
    cdp, page = film
    await page.context.new_page()  # (the fixture's tab may go: Edge must not end with it)
    await page.bring_to_front()
    await page.click("#under")
    await asyncio.sleep(3.5)
    tabs = await asyncio.to_thread(listed, edge_port)
    assert site + "/film?copy" in tabs and not any("/ad" in url for url in tabs)
    assert (await cdp.snapshot()).url == site + "/film?copy"


async def test_ads_of_a_tab_no_command_went_to_yet(film: Any, edge_port: int, site: str) -> None:
    cdp, page = film
    other = await page.context.new_page()  # Armrest has not looked since: it follows `page`
    await other.goto(site + "/film?other")
    await other.click("#noopener")
    await asyncio.sleep(2)
    assert not any("/ad" in url for url in await asyncio.to_thread(listed, edge_port))
    assert (await cdp.snapshot()).url == site + "/film?other"


async def own_tab(cdp: EdgeCDP, page: Any, site: str) -> Any:
    """The site opens a tab of its own, and Armrest follows it there."""
    await page.click("#own")
    for _ in range(50):
        if (await cdp.snapshot()).url == site + "/film?2":
            return next(p for p in page.context.pages if p.url == site + "/film?2")
        await asyncio.sleep(0.1)
    raise AssertionError("the site's own tab was not followed")


async def test_another_site_asked_for_right_after_is_no_ad(
    film: Any, edge_port: int, site: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    cdp, page = film
    await own_tab(cdp, page, site)
    monkeypatch.setattr(edge_cdp, "url_allowed", lambda _url: True)
    mine = site.replace("127.0.0.1", "localhost") + "/ad?mine"
    assert (await cdp.navigate(mine)).ok
    await asyncio.sleep(1.5)
    assert mine in await asyncio.to_thread(listed, edge_port)
    assert (await cdp.snapshot()).url == mine


async def test_a_link_clicked_right_after_is_no_ad(film: Any, edge_port: int, site: str) -> None:
    cdp, page = film
    tab = await own_tab(cdp, page, site)
    await asyncio.sleep(0.5)
    async with tab.expect_navigation():
        await tab.click("#leave", no_wait_after=True)
    await asyncio.sleep(1.5)
    mine = site.replace("127.0.0.1", "localhost") + "/ad?mine"
    assert mine in await asyncio.to_thread(listed, edge_port)


async def test_next_tab_never_shows_an_ad_not_yet_judged(film: Any, site: str) -> None:
    cdp, page = film
    await page.click("#blank", no_wait_after=True)  # empty for a while: an ad, or not?
    await asyncio.sleep(0.5)
    assert cdp._judging  # noqa: SLF001
    assert (await cdp.browser_action("next_tab")).ok
    assert (await cdp.snapshot()).url == site + "/film"
