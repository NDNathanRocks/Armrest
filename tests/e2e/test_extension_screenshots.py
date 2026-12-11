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


def frame_popup(page: Page, popup_url: str) -> None:
    """The toolbar popup, shown as it appears over a browser: on the glow, at the top right."""
    page.set_content(
        f"""<html><body style="margin:0;background:#0b0c10;height:800px;overflow:hidden;
        background-image:radial-gradient(60% 40% at 15% -5%,rgba(139,155,255,.25),transparent 70%),
        radial-gradient(50% 35% at 100% 8%,rgba(236,130,210,.14),transparent 70%)">
        <div style="position:absolute;left:80px;top:250px;color:#ecedf3;font:600 54px Inter,system-ui">
        Your phone is<br>the remote.</div>
        <div style="position:absolute;left:82px;top:420px;color:#9aa0ae;font:24px Inter,system-ui">
        Scan once. Play, pause, volume and subtitles<br>from the sofa.</div>
        <iframe src="{popup_url}" style="position:absolute;right:90px;top:70px;width:340px;height:262px;
        border:0;border-radius:16px;box-shadow:0 30px 80px rgba(0,0,0,.6)"></iframe></body></html>"""
    )


def frame_phone(page: Page, shot: Path) -> None:
    """The phone's Browse tab (docs/store/phone-browse-medium.png, from test_store_screenshots)
    beside what it does: the browser's tabs, from the sofa."""
    data = base64.b64encode(shot.read_bytes()).decode()
    page.set_content(
        f"""<html><body style="margin:0;background:#0b0c10;height:800px;overflow:hidden;
        background-image:radial-gradient(60% 40% at 15% -5%,rgba(139,155,255,.25),transparent 70%),
        radial-gradient(50% 35% at 100% 8%,rgba(236,130,210,.14),transparent 70%)">
        <div style="position:absolute;left:80px;top:250px;color:#ecedf3;font:600 54px Inter,system-ui">
        Every tab,<br>in your hand.</div>
        <div style="position:absolute;left:82px;top:420px;color:#9aa0ae;font:24px Inter,system-ui">
        See what's open on the TV. Tap to switch,<br>close one, or start a new tab.</div>
        <img src="data:image/png;base64,{data}" style="position:absolute;right:120px;top:40px;width:330px;
        border-radius:40px;border:10px solid #1c1d24;box-shadow:0 30px 80px rgba(0,0,0,.6)"></body></html>"""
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
            finally:
                ctx.close()
    for name in ("1-setup.png", "2-pair-on-the-tv.png", "3-popup.png"):
        assert (OUT / name).stat().st_size > 10_000
