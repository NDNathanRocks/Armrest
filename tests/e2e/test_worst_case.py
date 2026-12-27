"""The phone app with the worst data real people have: endless words, emoji names, 40 tabs, 20 phones.

The built app runs in a real browser at four widths; a stand-in socket inside the page answers
with the room. Nothing may push the page sideways or shrink a button below 44 px."""

from __future__ import annotations

import functools
import http.server
import json
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from playwright.sync_api import expect, sync_playwright

pytestmark = pytest.mark.e2e
DIST = Path(__file__).resolve().parents[2] / "web-remote" / "dist"
WORD = "Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft"
NAMES = ["Aleksandra Wiśniewska-Kowalczyk's Extraor", "Jo", "👨‍👩‍👧‍👦", "محمد", "W" * 40]
CAPABILITIES = [
    "media",
    "sliders",
    "system_volume",
    "app_media",
    "apps",
    "tabs",
    "tab_list",
    "fullscreen",
    "subtitles",
    "speed",
    "skip_ad",
    "scroll",
    "share",
    "assistant",
    "voice_audio",
    "voice_replies",
    "touchpad",
    "keyboard",
    "power",
    "display_sleep",
    "tv_qr",
    "invite",
    "remove_guests",
    "phone_roles",
    "shared_buttons",
    "bookmarks",
    "timers",
    "adblock",
    "panic",
]


def room(role: str = "owner") -> dict[str, Any]:
    titles = [WORD, "أفضل الأغاني", "x", "", "👨‍👩‍👧‍👦🎬 Movie night", NAMES[0]]
    return {
        "pc_online": True,
        "rev": 1,
        "daemon_version": "1.0.0",
        "volume": 100,
        "agent": {"kind": "windows", "capabilities": CAPABILITIES},
        "now_playing": {
            "title": f"{WORD} – Director's Cut (4K HDR) [Official Extended Remaster]",
            "source": "other",
            "app": "Windows Media Player Legacy Edition for Workgroups",
            "is_playing": True,
            "position_s": 359_990,
            "duration_s": 360_000,
        },
        "tab": {"title": WORD, "url": "https://" + "sub." * 12 + "example.com/" + "x" * 300},
        "tabs": [
            {
                "id": str(i),
                "title": titles[i % 6],
                "url": f"https://{'long-name-' * (i % 3)}{i}.example.com/",
                "active": i == 0,
            }
            for i in range(40)
        ],
        "devices": [
            {
                "device_id": f"dev-{i}",
                "name": NAMES[i % 5],
                "online": i % 3 != 0,
                "last_seen": 1,
                "role": role if i == 1 else "guest" if i % 2 else "owner",  # dev-1 is this phone
            }
            for i in range(20)
        ],
        "timers": [
            {"timer_id": "t1", "label": WORD[:60], "ends_at": time.time() + 86_399},
            {"timer_id": "t2", "label": "x", "ends_at": time.time() + 1},
        ],
        "bookmarks": [{"id": "b1", "title": WORD, "url": "https://example.com/" + "y" * 200}],
        "license": {"status": "trial", "days_left": 1},
    }


SOCKET = """(state) => {
  localStorage.setItem('cj.pairing', JSON.stringify({ roomId: 'living-room1', deviceId: 'dev-1',
    deviceToken: 'tok', expiresAt: 4000000000, deviceName: 'Phone' }));
  class Stand { constructor() { this.readyState = 0; setTimeout(() => { this.readyState = 1;
      this.onopen?.({}); this.push('state.snapshot', state); }, 30); }
    push(type, payload) { this.onmessage?.({ data: JSON.stringify({ v: 1, type, payload,
      id: 'm' + Math.random(), ts: 1, room_id: 'living-room1', from: 'pc', reply_to: null }) }); }
    send(d) { if (JSON.parse(d).type === 'ping') this.push('pong', {}); }
    close() { this.readyState = 3; } }
  Stand.OPEN = 1; window.WebSocket = Stand; }"""

PROBLEMS = """() => {
  const out = [], width = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > width)
    out.push(`the page is ${document.documentElement.scrollWidth} px wide`);
  for (const el of document.querySelectorAll('button, a, input, [role=slider]')) {
    const r = el.getBoundingClientRect();
    if (r.width && (r.height < 43.5 || r.width < 43.5))
      out.push(`${Math.round(r.width)}x${Math.round(r.height)}: ${el.ariaLabel || el.textContent}`);
  }
  return out; }"""


@pytest.fixture(scope="module")
def site() -> Iterator[str]:
    if not (DIST / "index.html").is_file():
        pytest.skip("run `npm run build` in web-remote first")

    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            pass

    handler = functools.partial(Quiet, directory=str(DIST))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}/"
    server.shutdown()


@pytest.mark.parametrize(
    ("role", "tabs"),
    [("owner", ("Remote", "Browse", "Keys")), ("guest", ("Remote", "Browse"))],
)
@pytest.mark.parametrize("width", [320, 390, 768, 1440])
def test_the_worst_data_neither_widens_the_page_nor_shrinks_a_button(
    site: str, width: int, role: str, tabs: tuple[str, ...]
) -> None:
    errors: list[str] = []
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="msedge", headless=True)
        try:
            context = browser.new_context(
                viewport={"width": width, "height": 844}, service_workers="block"
            )
            page = context.new_page()
            page.on("pageerror", lambda exc: errors.append(str(exc)))
            page.add_init_script(f"({SOCKET})({json.dumps(room(role))})")
            page.goto(site)
            page.get_by_role("tab", name="Browse").wait_for()
            expect(page.get_by_role("tab")).to_have_count(len(tabs))  # once the TV has answered
            for tab in tabs:
                page.get_by_role("tab", name=tab).click()
                page.wait_for_timeout(400)
                assert page.evaluate(PROBLEMS) == [], f"{tab} at {width} px"
        finally:
            browser.close()
    assert errors == []


def test_the_page_never_widens_while_a_tab_slides_in(site: str) -> None:
    """Rows that reach the screen's edge slid past it for a moment (seen on a slow PC)."""
    watch = """(name) => new Promise((done) => {
      const tab = [...document.querySelectorAll('[role=tab]')].find((t) => t.textContent === name);
      tab.click();
      let widest = 0;
      const end = performance.now() + 400;
      const look = () => {
        widest = Math.max(widest, document.documentElement.scrollWidth);
        if (performance.now() < end) requestAnimationFrame(look); else done(widest);
      };
      look(); })"""
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="msedge", headless=True)
        try:
            page = browser.new_context(
                viewport={"width": 320, "height": 700}, service_workers="block"
            ).new_page()
            page.add_init_script(f"({SOCKET})({json.dumps(room())})")
            page.goto(site)
            page.get_by_role("tab", name="Browse").wait_for()
            for name in ("Browse", "Keys", "Browse", "Remote"):
                assert page.evaluate(watch, name) == 320, name
        finally:
            browser.close()
