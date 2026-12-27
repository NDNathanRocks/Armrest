"""Store screenshots for the browser extension (1280x800), from the real built extension.

pytest -m e2e tests/e2e/test_extension_screenshots.py  ->  docs/store/extension/*.png
"""

from __future__ import annotations

import base64
from pathlib import Path

import pytest
from playwright.sync_api import Page, sync_playwright

from e2e.test_extension_e2e import build, identity, launch  # noqa: F401 - shared fixtures below
from local_relay import LocalRelay

pytestmark = pytest.mark.e2e
OUT = Path(__file__).resolve().parents[2] / "docs" / "store" / "extension"
SIZE = {"width": 1280, "height": 800}
FONT = Path(__file__).resolve().parents[2] / "browser-extension/public/fonts"


def font_face() -> str:
    """The app's own typeface, inside the page (a made-up page has no address to load it from)."""
    data = base64.b64encode((FONT / "familjen-grotesk-latin.woff2").read_bytes()).decode()
    return (
        "<style>@font-face{font-family:F;font-weight:400 700;"
        f"src:url(data:font/woff2;base64,{data}) format('woff2')}}</style>"
    )


def frame_popup(page: Page, popup_url: str) -> None:
    """The toolbar popup, shown as it appears over a browser: on the glow, at the top right."""
    page.set_content(
        f"""<html>{font_face()}<body style="margin:0;background:#141f1b;height:800px;overflow:hidden;
        background-image:radial-gradient(70% 55% at 50% -12%,rgba(255,198,92,.3),transparent 70%)">
        <div style="position:absolute;left:80px;top:250px;color:#f4f0e4;font:600 64px/1.08 F,system-ui;letter-spacing:-.02em">
        Your phone is<br>the remote.</div>
        <div style="position:absolute;left:82px;top:420px;color:#b2c3b9;font:24px/1.4 F,system-ui">
        Scan once. Play, pause, volume and subtitles<br>from the sofa.</div>
        <iframe src="{popup_url}" style="position:absolute;right:50px;top:92px;width:340px;height:316px;
        zoom:1.6;border:0;border-radius:16px;box-shadow:0 30px 80px rgba(0,0,0,.6)"></iframe></body></html>"""
    )


def frame_phone(page: Page, shot: Path) -> None:
    """The phone's Browse tab (docs/store/phone-browse-medium.png, from test_store_screenshots)
    beside what it does: the browser's tabs, from the sofa."""
    data = base64.b64encode(shot.read_bytes()).decode()
    page.set_content(
        f"""<html>{font_face()}<body style="margin:0;background:#141f1b;height:800px;overflow:hidden;
        background-image:radial-gradient(70% 55% at 50% -12%,rgba(255,198,92,.3),transparent 70%)">
        <div style="position:absolute;left:80px;top:250px;color:#f4f0e4;font:600 64px/1.08 F,system-ui;letter-spacing:-.02em">
        Every tab,<br>in your hand.</div>
        <div style="position:absolute;left:82px;top:420px;color:#b2c3b9;font:24px/1.4 F,system-ui">
        See what's open on the TV. Tap to switch,<br>close one, or start a new tab.</div>
        <img src="data:image/png;base64,{data}" style="position:absolute;right:120px;top:40px;width:330px;
        border-radius:40px;border:10px solid #1a2622;box-shadow:0 30px 80px rgba(0,0,0,.6)"></body></html>"""
    )


def frame_promo(page: Page) -> None:
    """The store's small tile (440x280): the icon, the name and what it is."""
    icon = base64.b64encode((FONT.parent / "icons" / "icon-128.png").read_bytes()).decode()
    page.set_viewport_size({"width": 440, "height": 280})
    page.set_content(
        f"""<html>{font_face()}<body style="margin:0;background:#141f1b;height:280px;overflow:hidden;
        font-family:F,system-ui;background-image:
        radial-gradient(70% 70% at 50% -12%,rgba(255,198,92,.34),transparent 70%)">
        <img src="data:image/png;base64,{icon}" width="96" style="position:absolute;left:36px;top:92px">
        <div style="position:absolute;left:158px;top:88px;color:#f4f0e4;font-weight:600;font-size:46px;
        line-height:1;letter-spacing:-.02em">Armrest</div>
        <div style="position:absolute;left:159px;top:146px;color:#b2c3b9;font-size:20px;
        line-height:1.35">Your phone is the remote<br>for the browser on your TV.</div></body></html>"""
    )


def test_store_screenshots(tmp_path: Path) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    with LocalRelay() as relay:
        dist = build(relay, tmp_path / "ext", "--test-grant")
        with sync_playwright() as p:
            ctx = launch(p, dist, tmp_path / "profile")
            try:
                identity(ctx)
                ext = ctx.service_workers[0].url.split("/")[2]
                page = ctx.new_page()
                page.set_viewport_size(SIZE)
                page.goto(f"chrome-extension://{ext}/setup.html")
                page.get_by_role("status").filter(has_text="Online").wait_for(timeout=15_000)
                page.wait_for_timeout(500)
                page.screenshot(path=str(OUT / "1-setup.png"))

                page.goto(f"chrome-extension://{ext}/tv.html")
                page.get_by_role("img", name="Pairing QR code").wait_for()
                page.wait_for_timeout(1500)  # the typed code appears once the relay confirms it
                page.screenshot(path=str(OUT / "2-pair-on-the-tv.png"))

                frame_popup(page, f"chrome-extension://{ext}/popup.html")
                page.wait_for_timeout(1500)
                page.screenshot(path=str(OUT / "3-popup.png"))

                phone_shot = OUT.parent / "phone-browse-medium.png"
                if phone_shot.exists():  # made by STORE_SHOTS=1 test_store_screenshots.py
                    frame_phone(page, phone_shot)
                    page.wait_for_timeout(500)
                    page.screenshot(path=str(OUT / "4-tabs-on-your-phone.png"))
                frame_promo(page)
                page.wait_for_timeout(300)
                page.screenshot(path=str(OUT / "promo-440x280.png"))
            finally:
                ctx.close()
    for name in ("1-setup.png", "2-pair-on-the-tv.png", "3-popup.png"):
        assert (OUT / name).stat().st_size > 10_000
