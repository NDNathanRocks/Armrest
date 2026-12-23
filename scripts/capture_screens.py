"""Photograph every screen of the app, for before / after reviews.

    python scripts/capture_screens.py OUT_DIR [phone] [pc] [tv] [extension]

phone      the web app at 390, 768 and 1440 px and on its side, against a --dry-run daemon
           (run `npm run build` in web-remote first)
pc         the Control Center's pages and the welcome wizard, with the tests' fake backend
tv         the TV overlay at 1920x1080 over a bright and a dark picture
extension  the browser extension's setup, popup and TV pages, through the local relay

Nothing here touches the real relay, room or settings.
"""

from __future__ import annotations

import os
import sys
import tempfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
for extra in ("tests", "tests/daemon", "pc-daemon", "infra/lambdas"):
    sys.path.insert(0, str(ROOT / extra))

SIZES = {"390": (390, 844), "768": (768, 1024), "1440": (1440, 900)}


def phone(out: Path) -> None:
    from playwright.sync_api import Error, Page, sync_playwright

    from e2e_support import Daemon, free_port, pair
    from room import RoomStore

    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as p:
        room = Path(tmp) / "room.json"
        store = RoomStore(room)
        store.load_or_create()
        store.set_room_key("e" * 64)
        daemon = Daemon(free_port(), room, log=Path(tmp) / "daemon.log")
        daemon.start()
        browser = p.chromium.launch(channel="msedge", headless=True)

        def shot(page: Page, name: str) -> None:
            page.wait_for_timeout(700)
            page.screenshot(path=str(out / f"phone-{name}.png"))

        def attempt(what: str, do: Callable[[], None]) -> None:
            try:
                do()
            except Error as exc:
                print(f"  skipped {what}: {str(exc).splitlines()[0]}")

        def new(size: tuple[int, int], **kw: Any) -> Page:
            touch = size[0] < 1000
            ctx = browser.new_context(
                viewport={"width": size[0], "height": size[1]},
                device_scale_factor=2 if touch else 1,
                is_mobile=touch,
                has_touch=touch,
                **kw,
            )
            page = ctx.new_page()
            page.set_default_timeout(8000)
            return page

        try:
            for label, size in SIZES.items():
                page = new(size)
                page.goto(daemon.url)
                shot(page, f"{label}-landing")
                pair(page, daemon)
                shot(page, f"{label}-remote-idle")
                page.get_by_label("Type a command").fill("play lofi hip hop radio on youtube")
                page.get_by_role("button", name="Send").click()
                page.wait_for_timeout(300)
                shot(page, f"{label}-remote-toast")
                page.wait_for_timeout(5500)
                shot(page, f"{label}-remote-playing")
                page.screenshot(path=str(out / f"phone-{label}-remote-full.png"), full_page=True)
                page.get_by_role("tab", name="Browse").click()
                shot(page, f"{label}-browse")
                page.get_by_role("tab", name="Keys").click()
                shot(page, f"{label}-keys")
                page.screenshot(path=str(out / f"phone-{label}-keys-full.png"), full_page=True)
                page.get_by_role("tab", name="Remote").click()
                page.get_by_role("button", name="Settings").click()
                shot(page, f"{label}-settings")
                attempt("log", lambda pg=page: pg.get_by_role("button", name="Log").first.click())
                shot(page, f"{label}-log")
                page.context.close()

            # the light and tinted themes, the invite sheet, on its side, and offline
            page = new(SIZES["390"], color_scheme="light")
            pair(page, daemon)
            for theme in ("light", "pink", "blue", "teal"):
                page.evaluate(f"() => localStorage.setItem('cj.theme', '{theme}')")
                page.reload()
                page.get_by_role("button", name="Play / Pause").wait_for()
                shot(page, f"390-theme-{theme}")
            page.evaluate("() => localStorage.setItem('cj.theme', 'dark')")
            page.reload()
            page.get_by_role("button", name="Play / Pause").wait_for()
            attempt("invite", lambda: page.get_by_role("button", name="Invite").first.click())
            shot(page, "390-invite")
            page.context.close()

            page = new((844, 390))
            pair(page, daemon)
            shot(page, "landscape-remote")
            page.context.close()

            page = new(SIZES["390"])
            pair(page, daemon)
            daemon.stop()
            page.wait_for_timeout(3000)
            shot(page, "390-offline")
            page.wait_for_timeout(20_000)
            shot(page, "390-offline-long")
            page.context.close()
        finally:
            daemon.stop()
            browser.close()


def _qt() -> Any:
    os.environ.setdefault("QT_QPA_PLATFORM", "windows" if sys.platform == "win32" else "offscreen")
    from PySide6.QtWidgets import QApplication

    return QApplication.instance() or QApplication([])


def pc(out: Path) -> None:
    app = _qt()
    from PySide6.QtCore import Qt
    from PySide6.QtWidgets import QWidget
    from test_control_center import FakeBackend

    from control.health import Health, rows
    from control.window import PAGES, ControlWindow
    from control.wizard import WelcomeWizard

    def grab(widget: QWidget, name: str) -> None:
        for _ in range(5):
            app.processEvents()
        widget.grab().save(str(out / f"pc-{name}.png"))

    with tempfile.TemporaryDirectory() as tmp:
        backend = FakeBackend(Path(tmp))
        backend.autostart_on = True
        for cid, who, text, ok, answer, reason in (
            ("c3", "This PC", "open the third one", False, "", "item_not_found"),
            ("c2", "Sam's Pixel", "volume 35", True, "Volume 35", None),
            ("c1", "Jane's iPhone", "play lofi on youtube", True, "Playing lofi radio", None),
        ):
            backend.log.started(cid, who, "text", None, text)
            backend.log.finished(cid, ok, answer, reason, 840)
        window = ControlWindow(backend)  # type: ignore[arg-type]
        window.setAttribute(Qt.WidgetAttribute.WA_DontShowOnScreen)
        healthy = rows(
            Health(brain_state="ready", brain_detail="Ready.", speech="ready"),
            relay="up",
            browser_ok=True,
            licence_status="active",
            licence_days=None,
            licence_source="preview",
            phones_online=1,
        )
        broken = rows(
            Health(brain_state="not_installed", speech="failed"),
            relay="down",
            browser_ok=False,
            licence_status="expired",
            licence_days=0,
            licence_source="trial",
            phones_online=0,
        )
        for page in PAGES:
            window.open_page(page)
            if page == "Status":
                grab(window, "status-checking")
                window.show_status(broken)
                grab(window, "status-problems")
                window.show_status(healthy)
            grab(window, page.lower())
        window.quitting = True
        window.resize(780, 520)
        window.open_page("Remote")
        grab(window, "remote-small")
        window.close()
        wizard = WelcomeWizard(backend, on_finished=lambda: None)  # type: ignore[arg-type]
        wizard.setAttribute(Qt.WidgetAttribute.WA_DontShowOnScreen)
        wizard.show()
        for i in range(len(wizard.pageIds())):
            grab(wizard, f"wizard-{i + 1}")
            wizard.next()
        wizard.hide()


def tv(out: Path) -> None:
    app = _qt()
    from PySide6.QtCore import QPoint, QPointF
    from PySide6.QtGui import QColor, QImage, QLinearGradient, QPainter, QRegion

    from hud.tv_overlay import TvOverlay
    from hud.viewmodel import HudViewModel

    clock = [1000.0]
    url = "https://armrest-app.pages.dev/?room=room-abcdef123&secret=abcdefghijklmnopqrstuvwxyz"

    def scene(name: str, vm: HudViewModel, colors: tuple[str, str]) -> None:
        overlay = TvOverlay(vm)
        overlay.setGeometry(0, 0, 1920, 1080)
        overlay.refresh()
        app.processEvents()
        image = QImage(1920, 1080, QImage.Format.Format_ARGB32)
        painter = QPainter(image)
        wash = QLinearGradient(QPointF(0, 0), QPointF(1920, 1080))
        wash.setColorAt(0, QColor(colors[0]))
        wash.setColorAt(1, QColor(colors[1]))
        painter.fillRect(image.rect(), wash)
        painter.end()
        overlay.render(image, QPoint(0, 0), QRegion(), overlay.RenderFlag.DrawChildren)
        image.save(str(out / f"tv-{name}.png"))

    def vm() -> HudViewModel:
        return HudViewModel(
            cloud_url=lambda: url,
            lan_url=lambda: None,
            clock=lambda: clock[0],
            pair_code=lambda _t: "K7QM-4XPA",
        )

    bright, dark = ("#f7e7c6", "#9fd0ee"), ("#0c1420", "#2a1330")
    first = vm()
    scene("pairing", first, dark)
    busy = vm()
    busy.handle_event("state.snapshot", {"mode": "cloud", "devices": [], "timers": []})
    busy.handle_event(
        "state.patch",
        {
            "devices": [{"device_id": "a", "name": "iPhone", "online": True}],
            "timers": [{"label": "Pasta", "ends_at": 1000 + 754}],
        },
    )
    busy.hide_qr()
    busy.handle_event("cmd.result", {"command_id": "1", "ok": True, "message": "Fullscreen on"})
    busy.handle_event(
        "cmd.result", {"command_id": "2", "ok": False, "message": "That page has no subtitles"}
    )
    busy.handle_event(
        "agent.progress", {"command_id": "3", "node": "intent_router", "status": "start"}
    )
    clock[0] += 1
    scene("toasts-dark", busy, dark)
    scene("toasts-bright", busy, bright)


def extension(out: Path) -> None:
    from playwright.sync_api import sync_playwright

    from e2e.test_extension_e2e import build, identity, launch
    from local_relay import LocalRelay

    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp, LocalRelay() as relay:
        dist = build(relay, Path(tmp) / "ext", "--test-grant")
        with sync_playwright() as p:
            ctx = launch(p, dist, Path(tmp) / "profile")
            try:
                identity(ctx)
                ext = ctx.service_workers[0].url.split("/")[2]
                page = ctx.new_page()
                for name, size in {**SIZES, "tv": (1920, 1080), "popup": (340, 420)}.items():
                    page.set_viewport_size({"width": size[0], "height": size[1]})
                    file = {"tv": "tv", "popup": "popup"}.get(name, "setup")
                    page.goto(f"chrome-extension://{ext}/{file}.html")
                    page.wait_for_timeout(2000)
                    page.screenshot(path=str(out / f"ext-{file}-{name}.png"), full_page=True)
            finally:
                ctx.close()


def main() -> None:
    out = Path(sys.argv[1]).resolve()
    out.mkdir(parents=True, exist_ok=True)
    parts = {"phone": phone, "pc": pc, "tv": tv, "extension": extension}
    chosen = sys.argv[2:] or list(parts)
    if len(chosen) > 1:  # one process each: Qt and Playwright both want the main thread's loop
        import subprocess

        for name in chosen:
            print(name, flush=True)
            subprocess.run([sys.executable, __file__, str(out), name], check=False)  # noqa: S603
        return
    parts[chosen[0]](out)


if __name__ == "__main__":
    main()
