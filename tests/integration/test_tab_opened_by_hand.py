"""A tab opened with Edge's own "New tab" button must become the tab every command drives.

Edge keeps the next new-tab page loaded out of sight, as a target Playwright turns away ("not a
page"), and does not announce it again when the button puts it on screen. Commands then went to
the previous tab: fullscreen brought that one back. Headless Edge has no such button, so this one
runs in a window (placed off the screen) and presses it through Windows' accessibility interface.
"""

from __future__ import annotations

import asyncio
import http.server
import json
import subprocess
import tempfile
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from websockets.sync.client import connect

from edge_support import EDGE, close_browser, free_port, kill_tree
from executors.edge_cdp import EdgeCDP
from support import make_env
from watchdog import build_edge_command

pytestmark = pytest.mark.edge

PAGE = b"""<!doctype html><title>Film</title>
<div id="movie_player" style="width:640px;height:360px;background:#222"><video></video>
<button class="ytp-fullscreen-button" style="width:60px;height:40px"
  onclick="document.getElementById('movie_player').requestFullscreen()">fs</button></div>
<a id="more" target="_blank" href="/same-site" style="display:block">more</a>"""

PRESS_NEW_TAB = r"""
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$A=[Windows.Automation.AutomationElement]; $T=[Windows.Automation.TreeScope]
$ids=@(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" |
  Where-Object {$_.CommandLine -like '*PROFILE*'} | ForEach-Object {$_.ProcessId})
$button=New-Object Windows.Automation.PropertyCondition(
  $A::ControlTypeProperty,[Windows.Automation.ControlType]::Button)
foreach($w in $A::RootElement.FindAll($T::Children,[Windows.Automation.Condition]::TrueCondition)){
  if($ids -contains $w.Current.ProcessId){
    foreach($b in $w.FindAll($T::Descendants,$button)){
      if($b.Current.Name -match '^New tab'){
        $b.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke(); 'pressed'; exit
      }}}}"""


@pytest.fixture(scope="module")
def site() -> Iterator[str]:
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(PAGE)

        def log_message(self, *args: object) -> None:
            return

    server = http.server.ThreadingHTTPServer(("127.0.0.1", free_port()), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_address[1]}/"
    server.shutdown()


class Window:
    def __init__(self, port: int, profile: str) -> None:
        self.port, self.profile = port, profile

    def tabs(self) -> list[dict[str, Any]]:
        listed = httpx.get(f"http://127.0.0.1:{self.port}/json/list", timeout=3).json()
        return [t for t in listed if t["type"] == "page"]

    def press_new_tab(self) -> None:
        before = len(self.tabs())
        script = PRESS_NEW_TAB.replace("PROFILE", self.profile)
        done = subprocess.run(  # noqa: S603
            ["powershell", "-NoProfile", "-Command", script],  # noqa: S607
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        if "pressed" not in done.stdout:
            pytest.skip("Edge's New tab button cannot be reached here (no desktop?)")
        until = time.monotonic() + 5
        while len(self.tabs()) == before and time.monotonic() < until:
            time.sleep(0.1)

    def type_address(self, url: str) -> None:
        """Load a page in the tab on screen without Playwright, as the user does."""
        with connect(self.tabs()[0]["webSocketDebuggerUrl"], max_size=None) as ws:
            ws.send(json.dumps({"id": 1, "method": "Page.navigate", "params": {"url": url}}))
            while json.loads(ws.recv(timeout=8)).get("id") != 1:
                pass
        time.sleep(1)


@pytest.fixture
def window(site: str) -> Iterator[Window]:
    if not EDGE.exists():
        pytest.skip("Microsoft Edge is not installed")
    port, profile = free_port(), Path(tempfile.mkdtemp(prefix="cj-window-"))
    cmd = [
        *build_edge_command(EDGE, profile, port),
        *("--disable-extensions", "--disable-sync", "--window-position=-3000,-3000"),
        site + "first",
    ]
    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)  # noqa: S603
    until = time.monotonic() + 30
    while time.monotonic() < until:
        try:
            httpx.get(f"http://127.0.0.1:{port}/json/version", timeout=1)
            break
        except httpx.HTTPError:
            time.sleep(0.3)
    time.sleep(3)  # Edge loads its spare new-tab page a moment after it starts
    yield Window(port, profile.name)
    close_browser(port)
    kill_tree(proc)


async def test_fullscreen_goes_to_the_tab_opened_with_edges_own_button(
    window: Window, site: str
) -> None:
    env = make_env()
    cdp = EdgeCDP(f"http://127.0.0.1:{window.port}")
    env.fullscreener._browser = cdp  # noqa: SLF001
    env.fullscreener._settle_s = 0.4  # noqa: SLF001
    try:
        assert (await cdp.snapshot()).url == site + "first"
        connection, missed = cdp._browser, 0  # noqa: SLF001
        for n in range(3):  # the first press may still get a tab Playwright was told about
            url = f"{site}tab{n}"
            await asyncio.to_thread(window.press_new_tab)
            await asyncio.to_thread(window.type_address, url)
            assert (await asyncio.to_thread(window.tabs))[0]["url"] == url

            assert (await cdp.snapshot()).url == url
            assert (await cdp.snapshot()).tab_count == n + 2
            missed += cdp._browser is not connection  # noqa: SLF001
            connection = cdp._browser  # noqa: SLF001
            assert (await env.fullscreener.dom_js_tiers("fullscreen")).ok
            await asyncio.sleep(0.5)
            snap = await cdp.snapshot()
            assert (snap.url, snap.is_fullscreen) == (url, True)
            assert (await asyncio.to_thread(window.tabs))[0]["url"] == url
            assert (await cdp.browser_action("exit_fullscreen")).ok
            await asyncio.sleep(0.8)
        assert missed, "Edge no longer hides the new tab from Playwright: this test tests nothing"

        # the tabs keep their order, so "previous tab" is still the one opened before
        assert (await cdp.browser_action("prev_tab")).ok
        await asyncio.sleep(0.5)
        assert (await cdp.snapshot()).url == f"{site}tab1"
    finally:
        await cdp.close()
