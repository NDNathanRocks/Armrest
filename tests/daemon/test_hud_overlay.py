"""Renders the real Qt overlay offscreen and checks the pixels (marker: gui)."""

from __future__ import annotations

import os

import pytest

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

pytestmark = pytest.mark.gui
pytest.importorskip("PySide6")

from PySide6.QtCore import Qt  # noqa: E402
from PySide6.QtGui import QColor, QImage  # noqa: E402
from PySide6.QtWidgets import QApplication  # noqa: E402

from hud.qr import qr_matrix  # noqa: E402
from hud.tv_overlay import TvOverlay, initials, phone_colour  # noqa: E402
from hud.viewmodel import HudViewModel  # noqa: E402
from roles import HUES  # noqa: E402

URL = "https://pwa.example/?room=room-abcdef123&secret=abcdefghijklmnop"


@pytest.fixture(scope="module")
def qapp() -> QApplication:
    return QApplication.instance() or QApplication([])  # type: ignore[return-value]


def render(overlay: TvOverlay) -> QImage:
    overlay.resize(1920, 1080)
    overlay.refresh()
    image = QImage(overlay.size(), QImage.Format.Format_ARGB32)
    image.fill(Qt.GlobalColor.transparent)
    overlay.render(image)
    return image


def make_overlay(qapp: QApplication, **kw: object) -> tuple[TvOverlay, HudViewModel]:
    vm = HudViewModel(cloud_url=lambda: URL, lan_url=lambda: None)
    overlay = TvOverlay(vm)
    return overlay, vm


def test_window_is_click_through_always_on_top_and_translucent(qapp: QApplication) -> None:
    overlay, _ = make_overlay(qapp)
    flags = overlay.windowFlags()
    assert flags & Qt.WindowType.WindowStaysOnTopHint
    assert flags & Qt.WindowType.FramelessWindowHint
    assert flags & Qt.WindowType.WindowTransparentForInput
    assert flags & Qt.WindowType.WindowDoesNotAcceptFocus
    assert overlay.testAttribute(Qt.WidgetAttribute.WA_TranslucentBackground)
    assert overlay.testAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)


def test_the_qr_code_on_screen_decodes_back_to_the_pairing_url(qapp: QApplication) -> None:
    overlay, _ = make_overlay(qapp)
    image = render(overlay)
    layout = overlay.qr_layout()
    assert layout is not None
    rect, module = layout
    expected = qr_matrix(URL)
    assert rect.width() == module * len(expected)
    for r, row in enumerate(expected):
        for c, dark in enumerate(row):
            px = image.pixelColor(
                rect.x() + c * module + module // 2, rect.y() + r * module + module // 2
            )
            assert (px.red() < 80) == dark, f"module ({r},{c}) rendered wrong"
    # the quiet zone around the modules is white, as the QR spec requires
    assert image.pixelColor(rect.x() - 1, rect.y() - 1) == QColor(255, 255, 255)


def test_transparent_where_nothing_is_drawn_so_the_video_shows_through(qapp: QApplication) -> None:
    overlay, vm = make_overlay(qapp)
    vm.handle_event(
        "state.snapshot",
        {"devices": [{"device_id": "a", "name": "A", "online": True, "last_seen": 1}]},
    )
    vm.request_qr(0.0001)  # make sure no QR window is open
    image = render(overlay)
    center = image.pixelColor(960, 540)
    assert center.alpha() == 0
    assert image.pixelColor(1000, 900).alpha() == 0


def test_toasts_and_status_are_painted(qapp: QApplication) -> None:
    clock = [1000.0]
    vm = HudViewModel(cloud_url=lambda: URL, lan_url=lambda: None, clock=lambda: clock[0])
    overlay = TvOverlay(vm)
    blank = render(overlay)
    vm.handle_event("cmd.result", {"command_id": "c", "ok": True, "message": "Fullscreen on"})
    assert render(overlay).pixelColor(960, 70).alpha() < 30  # it fades in, not pops in
    clock[0] += 1.0
    shown = render(overlay)
    [(card, badge, text)] = overlay.toast_layout(vm.frame().toasts)
    assert text == "Fullscreen on"
    middle = shown.pixelColor(int(card.right() - 10), int(card.center().y()))  # past the text
    assert (
        middle.alpha() > 200 and max(middle.red(), middle.green(), middle.blue()) < 80
    )  # dark card
    ring = shown.pixelColor(int(badge.x() + 3), int(badge.center().y()))
    assert ring.green() > ring.red() and ring.green() > ring.blue()  # the green "ok" badge
    assert blank.pixelColor(960, 70).alpha() == 0
    clock[0] += 3.9  # in its last moments it fades away
    assert render(overlay).pixelColor(int(card.right() - 10), int(card.center().y())).alpha() < 200
    status_pill = shown.pixelColor(60, 78)
    assert status_pill.alpha() > 150  # the small dark status pill, top-left


def test_qr_disappears_once_a_friend_is_paired_and_the_linger_ends(qapp: QApplication) -> None:
    clock = [1000.0]
    vm = HudViewModel(
        cloud_url=lambda: URL, lan_url=lambda: None, clock=lambda: clock[0], qr_linger_s=10
    )
    overlay = TvOverlay(vm)
    assert render(overlay) is not None and overlay.qr_layout() is not None
    vm.handle_event(
        "state.patch",
        {"devices": [{"device_id": "a", "name": "A", "online": True, "last_seen": 1}], "rev": 2},
    )
    clock[0] += 11
    render(overlay)
    assert overlay.qr_layout() is None


def test_scales_with_the_screen_height(qapp: QApplication) -> None:
    overlay, _ = make_overlay(qapp)
    overlay.resize(1920, 1080)
    overlay.refresh()
    big = overlay.qr_layout()
    overlay.resize(1280, 720)
    small = overlay.qr_layout()
    assert big is not None and small is not None
    assert small[0].width() < big[0].width()
    assert small[0].right() <= 1280 and small[0].bottom() <= 720


def test_tray_icon_builds_and_its_actions_call_through() -> None:
    from hud.tray import QrTray

    QApplication.instance() or QApplication([])
    calls: list[str] = []

    async def reset() -> None:
        calls.append("reset")

    tray = QrTray(lambda: calls.append("toggle") or True, reset, lambda: calls.append("quit"))
    tray._toggle_action.trigger()
    tray._quit_action.trigger()
    assert calls == ["toggle", "quit"]


def test_clicking_the_tray_icon_opens_the_app_and_its_tip_says_how_things_are() -> None:
    from PySide6.QtWidgets import QSystemTrayIcon

    from hud.tray import QrTray

    QApplication.instance() or QApplication([])
    calls: list[str] = []

    async def reset() -> None:
        return None

    tray = QrTray(
        lambda: calls.append("toggle") or True,
        reset,
        lambda: None,
        open_app=lambda: calls.append("open"),
    )
    tray._tray.activated.emit(QSystemTrayIcon.ActivationReason.Trigger)
    assert calls == ["open"]  # not the QR code on the TV: that is in the menu
    tray.set_status("Online · 1 connected")
    assert tray._tray.toolTip() == "Armrest · Online · 1 connected"
    tray.notify(
        "New phone paired", "Sam's Pixel can now control this PC.", lambda: calls.append("phones")
    )
    tray._tray.messageClicked.emit()
    assert calls[-1] == "phones"
    tray.hide()


def test_without_a_window_a_tray_click_still_shows_the_qr_code() -> None:
    from PySide6.QtWidgets import QSystemTrayIcon

    from hud.tray import QrTray

    QApplication.instance() or QApplication([])
    calls: list[str] = []

    async def reset() -> None:
        return None

    tray = QrTray(lambda: calls.append("toggle") or True, reset, lambda: None)
    tray._tray.activated.emit(QSystemTrayIcon.ActivationReason.Trigger)
    assert calls == ["toggle"]
    tray.hide()


def test_the_status_pill_fades_away_when_nothing_happens_and_returns_on_activity(
    qapp: QApplication,
) -> None:
    clock = [1000.0]
    vm = HudViewModel(cloud_url=lambda: URL, lan_url=lambda: None, clock=lambda: clock[0])
    overlay = TvOverlay(vm)
    assert render(overlay).pixelColor(60, 78).alpha() > 150  # shown at first
    clock[0] += 60  # a quiet minute: the movie is not covered by a badge
    assert render(overlay).pixelColor(60, 78).alpha() == 0
    vm.touch()
    assert render(overlay).pixelColor(60, 78).alpha() > 150


def test_a_slider_shows_one_line_on_the_tv_that_follows_it(qapp: QApplication) -> None:
    clock = [1000.0]
    vm = HudViewModel(cloud_url=lambda: URL, lan_url=lambda: None, clock=lambda: clock[0])
    overlay = TvOverlay(vm)
    vm.toast("Playing a rather long title", "ok")
    for level in (30, 34, 40):
        vm.level(f"Volume {level}%")
        clock[0] += 0.1
    toasts = vm.frame().toasts
    assert [t.text for t in toasts] == ["Playing a rather long title", "Volume 40%"]
    assert toasts[1].shown_at == 1000.0  # it does not fade in again at every step
    (first, _, _), (second, _, _) = overlay.toast_layout(toasts)
    assert first.width() == second.width()
    clock[0] += 2.0
    assert [t.text for t in vm.frame().toasts] == ["Playing a rather long title"]


def test_the_address_to_type_fits_on_the_pairing_card(qapp: QApplication) -> None:
    from PySide6.QtGui import QFont, QFontMetrics

    import design
    from hud.tv_overlay import QR_CARD, site_of
    from look import font

    face = font(design.TV_QR_CAPTION, QFont.Weight.DemiBold)
    for url in ("https://armrest-app.pages.dev/?r=x", "http://192.168.100.200:18765/?r=x"):
        assert QFontMetrics(face).horizontalAdvance(site_of(url)) < QR_CARD - 24


def test_the_overlay_follows_the_tv(qapp, monkeypatch: pytest.MonkeyPatch) -> None:  # type: ignore[no-untyped-def]
    """Started with Windows while the TV was off, then the TV comes on, then changes resolution."""
    from PySide6.QtCore import QRect

    from hud import tv_overlay

    class Screen:
        def __init__(self, *area: int) -> None:
            self.area = QRect(*area)

        def geometry(self) -> QRect:
            return self.area

    laptop, tv = Screen(0, 0, 1920, 1080), Screen(1920, 0, 3840, 2160)
    screens = [laptop]

    class Gui:
        screens = staticmethod(lambda: screens)
        primaryScreen = staticmethod(lambda: laptop)  # noqa: N815 - Qt's name

    monkeypatch.setattr(tv_overlay, "QGuiApplication", Gui)
    overlay = tv_overlay.TvOverlay(HudViewModel(cloud_url=lambda: None, lan_url=lambda: None), 1)
    assert overlay.geometry() == laptop.area
    screens.append(tv)
    overlay._tick()
    assert overlay.geometry() == tv.area
    tv.area = QRect(1920, 0, 1280, 720)
    overlay._tick()
    assert overlay.geometry() == tv.area
    screens.remove(tv)
    overlay._tick()
    assert overlay.geometry() == laptop.area
    overlay._timer.stop()


def test_a_film_that_starts_and_a_friend_who_joins_come_up_in_lamplight(qapp: QApplication) -> None:
    clock = [1000.0]
    vm = HudViewModel(cloud_url=lambda: URL, lan_url=lambda: None, clock=lambda: clock[0])
    overlay = TvOverlay(vm)
    me = {"device_id": "a", "name": "Ana", "online": True, "last_seen": 1, "role": "owner"}
    bob = {
        "device_id": "b",
        "name": "Bob",
        "online": True,
        "last_seen": 1,
        "role": "guest",
        "hue": 25,
    }
    vm.handle_event("state.snapshot", {"devices": [me]})
    vm.handle_event("cmd.result", {"command_id": "c", "ok": True, "message": "Playing Dune"})
    vm.new_phone("Bob")  # the PC has never met this one
    vm.handle_event("state.patch", {"devices": [me, bob]})
    film, friend = vm.frame().toasts
    assert (film.moment, film.name, film.detail) == ("film", "Dune", "Now playing")
    assert (friend.moment, friend.name, friend.detail) == ("friend", "Bob", "Joined as a guest")
    clock[0] += 0.3
    early = render(overlay)
    clock[0] += 1.0
    late = render(overlay)
    (_, tile, title), (_, face, name) = overlay.toast_layout(vm.frame().toasts)
    assert (title, name) == ("Dune", "Bob")

    def warmth(image: QImage) -> int:  # just beside the tile, where the lamp shines on the card
        px = image.pixelColor(int(tile.right() + 8), int(tile.center().y()))
        return px.red() - px.blue()

    assert warmth(late) > warmth(early) > 0
    edge = late.pixelColor(int(face.x() + 10), int(face.center().y()))
    his = phone_colour(bob["hue"])
    for got, want in zip(edge.getRgb()[:3], his.getRgb()[:3], strict=True):
        assert abs(got - want) <= 1
    # Bob's phone locks and wakes up: that is no arrival
    vm.handle_event("state.patch", {"devices": [me, {**bob, "online": False}]})
    clock[0] += 60
    vm.handle_event("state.patch", {"devices": [me, bob]})
    assert [t.moment for t in vm.frame().toasts] == [None]


def test_a_phone_has_the_colour_and_the_letters_it_has_on_the_phones() -> None:
    # what a browser makes of the oklch() in FriendsBar.tsx, give or take the rounding
    for name, letters in (("Sam's Pixel", "SP"), ("iPhone 2", "I"), ("Ana", "A"), ("7", "7")):
        assert initials(name) == letters
    assert len({phone_colour(hue).name() for hue in HUES}) == len(HUES)
    for hue in HUES:  # white letters read on every one of them (4.5 : 1)
        rgb = phone_colour(hue).getRgbF()[:3]
        lin = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb]
        light = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
        assert 1.05 / (light + 0.05) >= 4.5, hue


def test_a_phone_the_pc_knows_is_not_greeted_as_new_after_a_start() -> None:
    vm = HudViewModel(cloud_url=lambda: URL, lan_url=lambda: None)
    me = {"device_id": "a", "name": "Ana", "online": True, "last_seen": 1, "role": "owner"}
    vm.handle_event("state.snapshot", {"devices": []})
    vm.handle_event("state.patch", {"devices": [me]})
    (toast,) = vm.frame().toasts
    assert (toast.text, toast.moment) == ("Ana connected", None)
