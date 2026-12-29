"""End to end: the browser extension, built and loaded into a real Chromium, logs in to the local
relay (the real Lambdas, tests/local_relay.py); a phone pairs with it through the relay, sees
it as an extension agent, and its commands are answered (including the plain "Allow" message
when the extension has no page access yet, and the QR page opening on the TV).

Needs Node (to build the extension) and Playwright's Chromium. Run with: pytest -m e2e tests/e2e/test_extension_e2e.py
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import shutil
import subprocess
import threading
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

import pytest
from playwright.sync_api import BrowserContext, Route, expect, sync_playwright
from websockets.asyncio.client import ClientConnection, connect

from local_relay import LocalRelay

pytestmark = pytest.mark.e2e
ROOT = Path(__file__).resolve().parents[2]
EXT = ROOT / "browser-extension"


def frame(type_: str, payload: dict[str, Any], room_id: str) -> str:
    return json.dumps(
        {
            "v": 1,
            "type": type_,
            "id": os.urandom(8).hex(),
            "ts": 0,
            "room_id": room_id,
            "from": "",
            "payload": payload,
        }
    )


async def receive(ws: ClientConnection, type_: str, timeout: float = 10.0) -> dict[str, Any]:
    async with asyncio.timeout(timeout):
        while True:
            msg: dict[str, Any] = json.loads(await ws.recv())
            if msg["type"] == type_:
                return msg


def run_async(coro: Any) -> None:
    """Playwright's sync API owns this thread's event loop: the phone runs in its own thread."""
    with ThreadPoolExecutor(1) as pool:
        pool.submit(asyncio.run, coro).result()


@pytest.fixture(scope="module")
def relay() -> Iterator[LocalRelay]:
    with LocalRelay() as running:
        yield running


def build(relay: LocalRelay, out: Path, *flags: str) -> Path:
    if not shutil.which("node"):
        pytest.skip("Node is needed to build the extension")
    # built straight into the test's folder: the repo's dist/ may be loaded unpacked in someone's browser
    env = {
        **os.environ,
        "ARMREST_RELAY_WS_URL": relay.url,
        "ARMREST_CRASH_DSN": "",
        "ARMREST_EXT_OUT": str(out / "dist"),
    }
    subprocess.run(["node", "build.mjs", *flags], cwd=EXT, env=env, check=True, capture_output=True)  # noqa: S607
    return out / "dist"


@pytest.fixture(scope="module")
def built(relay: LocalRelay, tmp_path_factory: pytest.TempPathFactory) -> Path:
    return build(relay, tmp_path_factory.mktemp("ext"))


@pytest.fixture(scope="module")
def granted(relay: LocalRelay, tmp_path_factory: pytest.TempPathFactory) -> Path:
    """The same extension with page access already allowed (a robot can't click Allow)."""
    return build(relay, tmp_path_factory.mktemp("ext-granted"), "--test-grant")


VIDEO_PAGE = b"""<!doctype html><title>Test video</title>
<canvas id=c width=64 height=36></canvas><video id=v muted playsinline width=640 height=360></video>
<script>
const c = document.getElementById('c'), g = c.getContext('2d'); let n = 0;
setInterval(() => { g.fillStyle = 'hsl(' + (n++ % 360) + ',80%,50%)'; g.fillRect(0, 0, 64, 36); }, 40);
const v = document.getElementById('v'); v.srcObject = c.captureStream(25); v.play();
</script>"""


# A music player that answers the keyboard's media keys, its own "next" button disabled (as
# YouTube Music's is during an ad): the phone's Next / Previous must still change the song.
QUEUE_PAGE = b"""<!doctype html><title>Queue</title>
<ytmusic-player-bar><button class="next-button" disabled>next</button></ytmusic-player-bar>
<script>
window.calls = [];
navigator.mediaSession.setActionHandler('nexttrack', () => calls.push('next'));
navigator.mediaSession.setActionHandler('previoustrack', () => calls.push('prev'));
</script>"""


@pytest.fixture(scope="module")
def site() -> Iterator[str]:
    class Page(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(QUEUE_PAGE if self.path == "/queue" else VIDEO_PAGE)

        def log_message(self, *args: Any) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Page)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_address[1]}/watch"
    server.shutdown()


def launch(p: Any, dist: Path, profile: Path) -> BrowserContext:
    return p.chromium.launch_persistent_context(
        str(profile),
        channel="chromium",
        headless=True,
        args=[
            "--host-resolver-rules=MAP *.netflix.com 127.0.0.1:9",  # never the real site
            f"--disable-extensions-except={dist}",
            f"--load-extension={dist}",
        ],
    )


@pytest.fixture
def browser(built: Path, tmp_path: Path) -> Iterator[BrowserContext]:
    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(
            str(tmp_path / "profile"),
            channel="chromium",
            headless=True,
            args=[f"--disable-extensions-except={built}", f"--load-extension={built}"],
        )
        yield ctx
        ctx.close()


def press_connect(ctx: BrowserContext) -> None:
    """Nothing connects by itself: somebody presses the button, as here in setup."""
    base = ctx.service_workers[0].url.rsplit("/", 1)[0]
    page = ctx.new_page()
    page.goto(f"{base}/setup.html")
    page.get_by_role("button", name="Show my QR code").click()
    page.get_by_role("img", name="Pairing QR code").wait_for(timeout=10_000)
    page.close()


def identity(ctx: BrowserContext) -> dict[str, str]:
    worker = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker")
    for _ in range(100):
        got = worker.evaluate(
            "chrome.storage.local.get('identity.v1').then(r => r['identity.v1'] || null)"
        )
        if got:
            press_connect(ctx)
            return dict(got)
        ctx.pages[0].wait_for_timeout(100) if ctx.pages else None
    raise AssertionError("the extension never made a room")


async def pair_phone(relay: LocalRelay, room_id: str, secret: str) -> ClientConnection:
    async with asyncio.timeout(15):
        while True:  # the extension may still be logging in: the room exists once it has
            ws = await connect(f"{relay.url}?{urlencode({'room': room_id, 'pair': '1'})}")
            await ws.send(
                frame("pair.request", {"room_secret": secret, "device_name": "Pixel"}, room_id)
            )
            msg = json.loads(await ws.recv())
            await ws.close()
            if msg["type"] == "pair.granted":
                break
            await asyncio.sleep(0.3)
    token = msg["payload"]["device_token"]
    phone = await connect(f"{relay.url}?{urlencode({'room': room_id, 'token': token})}")
    await phone.send(frame("state.sync", {}, room_id))
    return phone


def test_a_phone_pairs_with_the_extension_and_gets_answers(
    relay: LocalRelay, browser: BrowserContext
) -> None:
    ident = identity(browser)
    room = ident["roomId"]

    async def phone_side() -> None:
        phone = await pair_phone(relay, room, ident["roomSecret"])
        snap = await receive(phone, "state.snapshot")
        agent = snap["payload"]["agent"]
        assert agent["kind"] == "extension"
        assert "media" in agent["capabilities"] and "touchpad" not in agent["capabilities"]

        # no page access granted yet: a clear way forward, not a silent failure
        await phone.send(
            frame(
                "cmd.button",
                {"command_id": "c1", "idempotency_key": "k1", "action": "play_pause", "args": {}},
                room,
            )
        )
        ack = await receive(phone, "cmd.ack")
        assert ack["payload"]["command_id"] == "c1"
        result = await receive(phone, "cmd.result")
        assert result["payload"]["ok"] is False
        assert "Allow" in result["payload"]["message"] or "web page" in result["payload"]["message"]

        # a whole-computer request points to the app
        await phone.send(
            frame(
                "cmd.text",
                {"command_id": "c2", "idempotency_key": "k2", "text": "shut down the computer"},
                room,
            )
        )
        result = await receive(phone, "cmd.result")
        assert result["payload"]["detail"] == "needs_app"

        # the QR page opens on the TV
        await phone.send(
            frame(
                "cmd.button",
                {"command_id": "c3", "idempotency_key": "k3", "action": "show_qr", "args": {}},
                room,
            )
        )
        result = await receive(phone, "cmd.result")
        assert result["payload"]["ok"] is True

        # often the first thing said, with that page on screen: Armrest cannot look into its own
        # pages for a film to spare, and that must not stop it
        for n, words in enumerate(("open netflix", "open netflix in a new tab")):
            said = {"command_id": f"n{n}", "idempotency_key": f"nk{n}", "text": words}
            await phone.send(frame("cmd.text", said, room))
            result = await receive(phone, "cmd.result")
            assert result["payload"]["ok"] is True, result["payload"]
        await phone.close()

    run_async(phone_side())
    asked: list[str] = []
    for _ in range(50):  # the address leads nowhere here (see launch): two tabs that tried it
        asked = [pg.url for pg in browser.pages if "netflix" in pg.url or "chrome-error" in pg.url]
        if len(asked) == 2:
            break
        browser.pages[0].wait_for_timeout(100)
    assert len(asked) == 2, [pg.url for pg in browser.pages]
    for _ in range(50):
        if any(p.url.endswith("/tv.html") for p in browser.pages):
            break
        browser.pages[0].wait_for_timeout(100)
    tv = next(p for p in browser.pages if p.url.endswith("/tv.html"))
    tv.get_by_role("img", name="Pairing QR code").wait_for(timeout=10_000)


def test_the_setup_page_is_reachable_by_keyboard_and_names_every_control(
    browser: BrowserContext,
) -> None:
    identity(browser)
    ext_id = browser.service_workers[0].url.split("/")[2]
    page = browser.new_page()
    page.goto(f"chrome-extension://{ext_id}/setup.html")
    page.get_by_role("heading", name="Armrest", exact=True).wait_for()
    page.get_by_role("status").filter(has_text="Online").wait_for(timeout=15_000)
    assert (
        page.get_by_role("switch", name="Typing and clicks").get_attribute("aria-checked")
        == "false"
    )
    assert (
        page.get_by_role("switch", name="Send crash reports").get_attribute("aria-checked")
        == "false"
    )
    page.get_by_role("img", name="Pairing QR code: scan it with your phone's camera").wait_for()
    # Tab reaches the first action (Allow), with a visible focus ring
    page.keyboard.press("Tab")
    focused = page.evaluate("document.activeElement && document.activeElement.textContent")
    assert focused and "Allow" in focused


def test_the_phone_plays_and_pauses_a_video_in_the_tv_tab(
    relay: LocalRelay, granted: Path, site: str, tmp_path: Path
) -> None:
    with sync_playwright() as p:
        ctx = launch(p, granted, tmp_path / "profile")
        try:
            ident = identity(ctx)
            room = ident["roomId"]
            tv = ctx.pages[0] if ctx.pages else ctx.new_page()
            tv.goto(site)
            tv.wait_for_function("() => !document.getElementById('v').paused")
            tv.bring_to_front()

            async def phone_side() -> list[dict[str, Any]]:
                phone = await pair_phone(relay, room, ident["roomSecret"])
                results = []
                told: list[dict[str, Any]] = []  # what the phone has heard about the film

                async def hear(wanted: str) -> dict[str, Any]:
                    while True:
                        got = json.loads(await phone.recv())
                        if got["type"] == "state.patch" and got["payload"].get("now_playing"):
                            told.append(got["payload"]["now_playing"])
                        if got["type"] == wanted:
                            return dict(got)

                for i, action in enumerate(["play_pause", "play_pause"]):
                    cmd = {
                        "command_id": f"p{i}",
                        "idempotency_key": f"pk{i}",
                        "action": action,
                        "args": {},
                    }
                    await phone.send(frame("cmd.button", cmd, room))
                    async with asyncio.timeout(10):
                        results.append((await hear("cmd.result"))["payload"])
                    if i == 0:
                        paused = results[-1]
                # now playing reaches the phone, and says it plays again
                async with asyncio.timeout(10):
                    while not (told and told[-1]["source"] == "other" and told[-1]["is_playing"]):
                        await hear("state.patch")
                # from here the phone counts the seconds itself: nothing more is sent
                before = len(told)
                with contextlib.suppress(TimeoutError):
                    async with asyncio.timeout(7):
                        while True:
                            await hear("state.patch")
                assert len(told) - before <= 1, told[before:]
                await phone.close()
                assert paused["ok"], paused
                return results

            results: list[dict[str, Any]] = []

            async def collect() -> None:
                results.extend(await phone_side())

            run_async(collect())
            assert [r["message"] for r in results] == ["Paused", "Playing"], results
            assert tv.evaluate("() => !document.getElementById('v').paused")
        finally:
            ctx.close()


def other_extension(folder: Path) -> Path:
    """An extension that puts its own frame into every page, as password managers do. Chrome
    then refuses to attach Armrest's debugger to the tab."""
    folder.mkdir()
    (folder / "manifest.json").write_text(
        json.dumps(
            {
                "manifest_version": 3,
                "name": "Other",
                "version": "1",
                "content_scripts": [{"matches": ["<all_urls>"], "js": ["cs.js"]}],
                "web_accessible_resources": [{"resources": ["f.html"], "matches": ["<all_urls>"]}],
            }
        ),
        encoding="utf-8",
    )
    (folder / "cs.js").write_text(
        "const f = document.createElement('iframe'); f.src = chrome.runtime.getURL('f.html');"
        " f.style.cssText = 'width:4px;height:4px'; document.documentElement.appendChild(f);",
        encoding="utf-8",
    )
    (folder / "f.html").write_text("<p>other</p>", encoding="utf-8")
    return folder


@pytest.mark.parametrize("with_other_extension", [False, True], ids=["debugger", "page-script"])
def test_typing_and_clicks_turns_on_in_setup_and_drives_the_tv_tab(
    relay: LocalRelay, granted: Path, site: str, tmp_path: Path, with_other_extension: bool
) -> None:
    """Chrome refuses "debugger" as an optional permission, so the switch is a setting: one click
    turns it on. Then the phone types, deletes, scrolls and taps in the TV's page: through the
    debugger, or (another extension's frame in the page) through Armrest's page script."""
    exts = [str(granted)]
    if with_other_extension:
        exts.append(str(other_extension(tmp_path / "other")))
    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(
            str(tmp_path / "profile"),
            channel="chromium",
            headless=True,
            viewport={"width": 1280, "height": 720},
            args=[
                f"--disable-extensions-except={','.join(exts)}",
                f"--load-extension={','.join(exts)}",
            ],
        )
        try:
            ident = identity(ctx)
            room = ident["roomId"]
            ext_id = ctx.service_workers[0].url.split("/")[2]
            setup = ctx.new_page()
            setup.goto(f"chrome-extension://{ext_id}/setup.html")
            switch = setup.get_by_role("switch", name="Typing and clicks")
            assert switch.get_attribute("aria-checked") == "false"  # off until the person says so
            switch.click()
            setup.wait_for_function(
                "() => document.querySelector('[role=switch][aria-checked=true]') !== null"
            )
            setup.close()

            tv = ctx.pages[0] if ctx.pages else ctx.new_page()
            tv.goto(site)
            tv.evaluate(
                """() => {
                  const i = document.createElement('input'); i.id = 'box';
                  document.body.prepend(i); i.focus();
                  const b = document.createElement('button'); b.id = 'b'; b.textContent = 'Tap me';
                  b.style.cssText = 'position:fixed;left:540px;top:310px;width:200px;height:100px';
                  b.onclick = () => { b.dataset.tapped = '1'; f.q.focus(); };
                  document.body.append(b);
                  document.body.style.height = '4000px';
                  const f = document.createElement('form'); f.id = 'f';
                  f.innerHTML = '<input id=q name=q><button>Go</button>';
                  const t = document.createElement('textarea'); t.id = 't';
                  f.onsubmit = (e) => {
                    e.preventDefault(); f.dataset.sent = f.q.value; t.focus();
                  };
                  document.body.append(f, t);
                }"""
            )
            tv.bring_to_front()

            async def phone_side() -> None:
                phone = await pair_phone(relay, room, ident["roomSecret"])
                async with asyncio.timeout(10):  # the agent says it can type in the page
                    while True:
                        msg = json.loads(await phone.recv())
                        agent = msg["payload"].get("agent") or {}
                        if "page_keyboard" in agent.get("capabilities", []):
                            break
                for type_, payload in [
                    ("input.text", {"text": "hello"}),
                    ("input.key", {"key": "backspace", "mods": []}),
                    ("input.pointer", {"scroll": 3}),
                    ("input.pointer", {"action": "click"}),  # the cursor starts mid-screen
                    ("input.text", {"text": "shoes"}),  # that button leads to the search form
                    ("input.key", {"key": "enter", "mods": []}),  # and sending it to the text
                    ("input.text", {"text": "one"}),
                    ("input.key", {"key": "enter", "mods": []}),
                    ("input.text", {"text": "two"}),
                ]:
                    await phone.send(frame(type_, payload, room))
                    try:  # no news is good news: a failure comes back as an error
                        err = await receive(phone, "error", 1.5)
                        raise AssertionError(f"{type_}: {err['payload']}")
                    except TimeoutError:
                        pass
                await phone.close()

            run_async(phone_side())
            tv.wait_for_function("() => document.getElementById('box').value === 'hell'")
            # Enter sends a form, and starts a new line in a longer text
            tv.wait_for_function("() => document.getElementById('f').dataset.sent === 'shoes'")
            tv.wait_for_function("() => document.getElementById('t').value === 'one\\ntwo'")
            tv.wait_for_function("() => scrollY > 0")
            tv.wait_for_function("() => document.getElementById('b').dataset.tapped === '1'")
        finally:
            ctx.close()


def test_the_phone_lists_the_tv_tabs_and_switches_and_closes_them(
    relay: LocalRelay, granted: Path, site: str, tmp_path: Path
) -> None:
    """Browsers keep their tab strip out of an extension's reach, so the phone gets the TV
    window's tabs (the shown one first) and picks or closes one by id."""
    with sync_playwright() as p:
        ctx = launch(p, granted, tmp_path / "profile")
        try:
            ident = identity(ctx)
            room = ident["roomId"]
            first = ctx.pages[0] if ctx.pages else ctx.new_page()
            whole = site + "?q=red+shoes#top"  # the phones only ever see .../watch
            first.goto(whole)
            second = ctx.new_page()
            second.goto(site + "?second")
            second.bring_to_front()

            async def phone_side() -> None:
                phone = await pair_phone(relay, room, ident["roomSecret"])

                async def tabs_until(check: Any) -> list[dict[str, Any]]:
                    async with asyncio.timeout(10):
                        while True:
                            msg = json.loads(await phone.recv())
                            tabs = msg["payload"].get("tabs")
                            if tabs is not None and check(tabs):
                                return list(tabs)

                tabs = await tabs_until(lambda t: len(t) >= 2)
                assert tabs[0]["active"] and tabs[0]["url"].endswith("/watch")  # no ?query kept
                other = tabs[1]["id"]
                cmd = {"command_id": "t1", "idempotency_key": "tk1", "action": "tab_activate"}
                await phone.send(frame("cmd.button", {**cmd, "args": {"tab_id": other}}, room))
                await tabs_until(lambda t: t[0]["id"] == other and t[0]["active"])
                cmd = {"command_id": "t2", "idempotency_key": "tk2", "action": "tab_close"}
                await phone.send(frame("cmd.button", {**cmd, "args": {"tab_id": other}}, room))
                left = await tabs_until(lambda t: all(x["id"] != other for x in t))
                cmd = {"command_id": "t3", "idempotency_key": "tk3", "action": "tab_reopen"}
                await phone.send(frame("cmd.button", {**cmd, "args": {"tab_id": other}}, room))
                await tabs_until(lambda t: len(t) == len(left) + 1 and t[0]["active"])
                await phone.close()

            run_async(phone_side())

            def open_pages() -> list[str]:
                return sorted(pg.url for pg in ctx.pages if pg.url.startswith(site))

            for _ in range(50):  # the browser did it; Playwright hears of it a moment later
                if open_pages() == sorted([whole, site + "?second"]) and first.is_closed():
                    break
                second.wait_for_timeout(100)
            assert first.is_closed()  # closed, and back with its whole address in a new tab
            assert open_pages() == sorted([whole, site + "?second"])
        finally:
            ctx.close()


def test_next_and_previous_use_the_sites_media_key_handlers(
    relay: LocalRelay, granted: Path, site: str, tmp_path: Path
) -> None:
    with sync_playwright() as p:
        ctx = launch(p, granted, tmp_path / "profile")
        try:
            ident = identity(ctx)
            room = ident["roomId"]
            worker = ctx.service_workers[0]
            for _ in range(50):  # the page hook is registered as the extension starts
                if worker.evaluate(
                    "chrome.scripting.getRegisteredContentScripts().then(s => s.length)"
                ):
                    break
                ctx.pages[0].wait_for_timeout(100)
            tv = ctx.pages[0] if ctx.pages else ctx.new_page()
            tv.goto(site.replace("/watch", "/queue"))
            tv.bring_to_front()
            results: list[dict[str, Any]] = []

            async def phone_side() -> None:
                phone = await pair_phone(relay, room, ident["roomSecret"])
                for i, action in enumerate(["next", "prev"]):
                    cmd = {
                        "command_id": f"t{i}",
                        "idempotency_key": f"tk{i}",
                        "action": action,
                        "args": {},
                    }
                    await phone.send(frame("cmd.button", cmd, room))
                    results.append((await receive(phone, "cmd.result"))["payload"])
                await phone.close()

            run_async(phone_side())
            assert [r["message"] for r in results] == ["Next", "Previous"], results
            assert tv.evaluate("calls") == ["next", "prev"]
        finally:
            ctx.close()


def test_an_owner_makes_a_guest_an_owner_from_the_phone_app(
    relay: LocalRelay, browser: BrowserContext, tmp_path: Path
) -> None:
    """The phone app itself through the relay. The relay lists the phones but never says who is a
    guest, so the app must take that from the TV; every phone once looked like an owner."""
    site = tmp_path / "phone"
    subprocess.run(  # noqa: S603
        ["node", "node_modules/vite/bin/vite.js", "build", "--outDir", str(site)],  # noqa: S607
        cwd=ROOT / "web-remote",
        env={**os.environ, "VITE_RELAY_WS_URL": relay.url},
        check=True,
        capture_output=True,
    )

    def serve(route: Route) -> None:
        name = route.request.url.split("armrest.test/", 1)[1].split("?")[0].split("#")[0]
        file = site / (name or "index.html")
        route.fulfill(path=file) if file.is_file() else route.fulfill(status=404)

    ident = identity(browser)
    room = ident["roomId"]
    browser.route("https://armrest.test/**", serve)  # not an address on this network: cloud mode
    # the test's relay is on this PC, which a web page may only reach with permission
    browser.grant_permissions(["local-network-access"], origin="https://armrest.test")
    owner = browser.new_page()
    link = urlencode({"room": room, "secret": ident["roomSecret"]})
    owner.goto(f"https://armrest.test/?{link}")
    badge = owner.locator("[aria-label^='Connection:']")
    expect(badge).to_contain_text("Connected", timeout=20_000)

    left = threading.Event()

    async def friend() -> None:
        phone = await pair_phone(relay, room, ident["roomSecret"])
        await asyncio.to_thread(left.wait, 60)
        await phone.close()

    with ThreadPoolExecutor(1) as pool:
        there = pool.submit(asyncio.run, friend())
        try:
            people = owner.get_by_role("region", name="Connected friends")
            expect(people.get_by_text("Guest", exact=True)).to_have_count(1, timeout=20_000)
            people.get_by_role("button", name="Pixel").click()
            people.get_by_role("button", name="Make owner").click()
            expect(people.get_by_text("Guest", exact=True)).to_have_count(0, timeout=10_000)
            people.get_by_role("button", name="Pixel").click()
            expect(people.get_by_role("button", name="Make guest")).to_be_visible()
        finally:
            left.set()
        there.result(30)


def test_closing_the_only_tab_from_the_phone_keeps_the_browser_and_can_be_undone(
    relay: LocalRelay, granted: Path, site: str, tmp_path: Path
) -> None:
    """The browser ends with its last window, and the extension with it: the TV would be gone."""
    with sync_playwright() as p:
        ctx = launch(p, granted, tmp_path / "profile")
        try:
            ident = identity(ctx)
            room = ident["roomId"]
            whole = site + "?q=last#one"
            only = ctx.pages[0]
            only.goto(whole)
            for other in ctx.pages[1:]:  # the setup page that opens on install
                other.close()

            async def phone_side() -> None:
                phone = await pair_phone(relay, room, ident["roomSecret"])

                async def tabs_until(check: Any) -> list[dict[str, Any]]:
                    async with asyncio.timeout(10):
                        while True:
                            tabs = json.loads(await phone.recv())["payload"].get("tabs")
                            if tabs is not None and check(tabs):
                                return list(tabs)

                tabs = await tabs_until(lambda t: len(t) == 1 and t[0]["url"].endswith("/watch"))
                gone = {"args": {"tab_id": tabs[0]["id"]}}
                cmd = {"command_id": "x1", "idempotency_key": "x1", "action": "tab_close", **gone}
                await phone.send(frame("cmd.button", cmd, room))
                await tabs_until(lambda t: len(t) == 1 and t[0]["id"] != tabs[0]["id"])
                cmd = {"command_id": "x2", "idempotency_key": "x2", "action": "tab_reopen", **gone}
                await phone.send(frame("cmd.button", cmd, room))
                await tabs_until(lambda t: t[0]["url"].endswith("/watch") and t[0]["active"])
                await phone.close()

            run_async(phone_side())
            for _ in range(50):
                if only.is_closed() and any(pg.url == whole for pg in ctx.pages):
                    break
                ctx.cookies()  # lets Playwright hear of closed tabs, without needing one
                time.sleep(0.1)
            assert only.is_closed() and any(pg.url == whole for pg in ctx.pages)
        finally:
            ctx.close()


def test_a_setup_page_left_open_gets_a_new_code_before_the_old_one_runs_out(
    browser: BrowserContext,
) -> None:
    identity(browser)
    worker = browser.service_workers[0]
    page = browser.new_page()
    page.goto(f"chrome-extension://{worker.url.split('/')[2]}/tv.html")
    code = "() => (document.body.innerText.match(/[A-Z2-9]{4}-[A-Z2-9]{4}/) || [''])[0]"
    page.wait_for_function(f"() => ({code})() !== ''")
    before = page.evaluate(code)
    # nine minutes later, with nobody doing anything: only the alarm goes off
    worker.evaluate("() => { const real = Date.now; Date.now = () => real() + 9 * 60 * 1000; }")
    worker.evaluate("chrome.alarms.create('keepalive', { when: Date.now() - 9 * 60 * 1000 + 500 })")
    page.wait_for_function(f"(old) => !['', old].includes(({code})())", arg=before, timeout=45000)
