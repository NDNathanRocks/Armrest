"""Fullscreen and "skip ad" on players that fight back, in a real Edge.

The page imitates what streaming sites do: the control bar is only there while the pointer moves
over the player, an ad lies on top of it for a while (and the bar has to be woken again once it is
gone), look-alike buttons come first, Escape closes the player, a click opens an ad in a new tab.
"""

from __future__ import annotations

import asyncio
import http.server
import threading
import time
from collections.abc import Iterator
from typing import Any

import pytest

from edge_support import free_port
from executors.edge_cdp import EdgeCDP
from support import make_env

pytestmark = pytest.mark.edge

PLAYER = """<!doctype html><title>Film</title><style>body{margin:0}</style>
<button id="skip-navigation" aria-label="Skip navigation" style="position:absolute;left:-999px">x</button>
<span title="Fullscreen" hidden>f</span>
<div id="stage" style="position:relative;width:800px;height:450px;background:#223">
  <video style="width:100%;height:100%"></video></div>
<script>
const q = new URLSearchParams(location.search), stage = document.getElementById('stage');
window.presses = 0; window.escaped = false; let idle;
const bar = () => document.getElementById('bar');
function wake() {
  if (!bar()) {
    const b = document.createElement('button');
    b.id = 'bar'; b.setAttribute('aria-label', 'Enter fullscreen');
    b.style = 'position:absolute;right:8px;bottom:8px;width:40px;height:30px';
    b.onclick = () => {
      window.presses++;
      if (q.has('popup') && window.presses === 1) { window.open(q.get('popup')); return; }
      if (document.fullscreenElement) document.exitFullscreen();
      else setTimeout(() => stage.requestFullscreen(), Number(q.get('lag') || 0));
    };
    stage.append(b);
  }
  clearTimeout(idle); idle = setTimeout(() => bar() && bar().remove(), 1200);
}
stage.addEventListener('mousemove', wake);
if (q.has('ad')) {
  const ad = document.createElement('div');
  ad.style = 'position:absolute;inset:0;z-index:9;background:#a33';
  ad.addEventListener('mousemove', (e) => e.stopPropagation());
  stage.append(ad);
  setTimeout(() => ad.remove(), Number(q.get('ad')));
}
addEventListener('keydown', (e) => { if (e.key === 'Escape') { window.escaped = true; stage.remove(); } });
if (q.has('nofs')) Element.prototype.requestFullscreen = () => Promise.reject(new Error('no'));
</script>"""

# The player is another site's frame, under a see-through ad frame that is bigger than it.
FRAMED = """<!doctype html><title>Film</title><style>body{margin:0}</style>
<iframe src="OTHER/player?ad=600" allow="fullscreen" allowfullscreen style="border:0;width:820px;height:470px"></iframe>
<iframe id="adframe" src="about:blank" style="position:absolute;left:0;top:0;width:1200px;height:700px;opacity:0;border:0"></iframe>
<script>setTimeout(() => document.getElementById('adframe').remove(), 900)</script>"""

YT_AD = """<!doctype html><title>Clip</title>
<button aria-label="Skip navigation" style="position:absolute;left:-999px"
  onclick="window.wrong = true">x</button>
<div id="movie_player" class="ad-showing" style="width:640px;height:360px"><video></video></div>
<script>
let left = 2;  // two ads in a row, each with a button that comes a moment later
function next() {
  setTimeout(() => {
    const b = document.createElement('button');
    b.className = 'ytp-skip-ad-button'; b.textContent = 'Skip';
    b.onclick = () => { b.remove(); if (--left) next(); else document.getElementById('movie_player').classList.remove('ad-showing'); };
    document.getElementById('movie_player').append(b);
  }, 500);
}
next();
</script>"""


@pytest.fixture(scope="module")
def site() -> Iterator[str]:
    port = free_port()

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            if self.path.startswith("/slow-ad"):
                time.sleep(3)  # an ad page that takes its time
            page = PLAYER
            if self.path.startswith("/framed"):
                page = FRAMED.replace("OTHER", f"http://localhost:{port}")
            elif self.path.startswith("/yt"):
                page = YT_AD
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(page.encode())

        def log_message(self, *args: object) -> None:
            return

    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{port}/"
    server.shutdown()


@pytest.fixture
async def tv(edge_port: int) -> Any:
    """The fullscreen pipeline on a real tab; the picture-reading fallback finds nothing."""
    env = make_env()
    cdp = EdgeCDP(f"http://127.0.0.1:{edge_port}")
    env.fullscreener._browser = cdp  # noqa: SLF001
    env.fullscreener._settle_s = 0.4  # noqa: SLF001
    page = await cdp._page()  # noqa: SLF001

    async def go(url: str) -> Any:
        await page.goto(url)
        return page

    yield env.fullscreener, cdp, go
    await page.evaluate("() => document.fullscreenElement && document.exitFullscreen()")
    await asyncio.sleep(0.3)
    await cdp.close()


async def test_the_bar_is_woken_again_once_the_ad_is_gone(tv: Any, site: str) -> None:
    fullscreener, cdp, go = tv
    page = await go(site + "player?ad=1500")
    assert (await fullscreener.dom_js_tiers("fullscreen")).ok
    assert (await cdp.snapshot()).is_fullscreen
    assert await page.evaluate("presses") == 1  # the site's own button, pressed once


async def test_a_player_that_answers_late_is_not_pressed_twice(tv: Any, site: str) -> None:
    fullscreener, cdp, go = tv
    page = await go(site + "player?lag=700")
    assert (await fullscreener.dom_js_tiers("fullscreen")).ok
    await asyncio.sleep(1)
    assert (await cdp.snapshot()).is_fullscreen and await page.evaluate("presses") == 1


async def test_a_player_in_another_sites_frame_under_an_ad_frame(tv: Any, site: str) -> None:
    fullscreener, cdp, go = tv
    page = await go(site + "framed")
    assert (await fullscreener.dom_js_tiers("fullscreen")).ok
    assert "player" in await page.evaluate("document.fullscreenElement.src")


async def test_the_press_that_opens_an_ad_is_followed_by_one_that_counts(
    tv: Any, site: str
) -> None:
    fullscreener, cdp, go = tv
    ad = site.replace("127.0.0.1", "localhost") + "slow-ad"
    page = await go(site + f"player?popup={ad}")
    assert (await fullscreener.dom_js_tiers("fullscreen")).ok
    # the browser tells of the ad's tab only once its slow site answers (3 s): then it is closed
    async with asyncio.timeout(10):
        while len(page.context.pages) > 1:  # noqa: ASYNC110
            await asyncio.sleep(0.1)
    await asyncio.sleep(0.5)
    assert (await cdp.snapshot()).is_fullscreen  # and the film is still on the whole screen
    assert await page.evaluate("document.visibilityState") == "visible"


async def test_a_player_that_cannot_go_fullscreen_is_left_alone(tv: Any, site: str) -> None:
    fullscreener, _cdp, go = tv
    page = await go(site + "player?nofs")
    started = time.monotonic()
    assert not (await fullscreener.dom_js_tiers("fullscreen")).ok
    assert time.monotonic() - started < 12  # (the command's ceiling is 25 s)
    assert not await page.evaluate("escaped")


async def test_skip_ad_presses_the_ads_button_and_waits_out_the_second_ad(
    tv: Any, site: str
) -> None:
    fullscreener, cdp, go = tv
    page = await go(site + "yt")
    assert (await fullscreener.dom_js_tiers("close_ad")).ok
    assert not (await cdp.snapshot()).ad_showing
    assert not await page.evaluate("window.wrong")
