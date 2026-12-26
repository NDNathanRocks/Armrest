"""Shared look and small helpers for the Control Center windows (Qt)."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import math
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any, Protocol

from PySide6.QtCore import QRectF, Qt
from PySide6.QtGui import QBrush, QColor, QGuiApplication, QIcon, QImage, QPainter, QPixmap, QScreen
from PySide6.QtWidgets import QComboBox

from activity import Entry
from contracts import DevicePresence, RoomState
from control.health import Row
from design import (
    ACCENT,
    ACCENT_DOWN,
    ACCENT_UP,
    BAD,
    CANVAS,
    FG,
    FG_2,
    GOOD,
    INK,
    KEY,
    KEY_2,
    LINE,
    MUTED,
    RADIUS_CARD,
    RADIUS_KEY,
    RADIUS_SM,
    SURFACE,
    WARN,
    WELL,
)
from hud.qr import qr_matrix
from licensing import Licence
from look import FAMILIES, asset, paint_mark

log = logging.getLogger(__name__)

TONE_COLORS = {"good": GOOD, "warn": WARN, "bad": BAD}


def _mix(over: str, under: str, share: float) -> str:
    a, b = (bytes.fromhex(c.lstrip("#")) for c in (over, under))
    return "#" + "".join(
        f"{round(x * share + y * (1 - share)):02x}" for x, y in zip(a, b, strict=True)
    )


LAMPLIGHT = _mix(ACCENT, CANVAS, 0.26)  # the lamp over the setup pages, as on the phone
# In a style sheet a file is named by an address: forward slashes, whatever the system
_TICK = asset("tick.png").as_posix()
_TICK_OFF = asset("tick-off.png").as_posix()
_CHEVRON = asset("chevron.png").as_posix()
_FAMILIES = ", ".join(f"'{name}'" for name in FAMILIES)

STYLE = f"""
QWidget {{ background: {CANVAS}; color: {FG}; font-family: {_FAMILIES}; font-size: 11pt; }}
QLabel, QCheckBox, QRadioButton, QSlider, QWidget#plain, QWidget#row {{
    background: transparent; }}
QWidget#side {{ background: {WELL}; }}
QWidget#side QLabel {{ background: transparent; }}
QListWidget#nav {{ background: transparent; border: none; padding: 4px 10px; outline: 0; }}
QListWidget#nav::item {{ padding: 6px 12px; border-radius: {RADIUS_KEY}px; margin: 1px 0;
    color: {MUTED}; border: 2px solid transparent; }}
QListWidget#nav::item:hover {{ background: {SURFACE}; color: {FG}; }}
QListWidget#nav::item:selected {{ background: {KEY}; color: {FG}; }}
QListWidget#nav[keys="true"]::item:selected:focus {{ border: 2px solid {ACCENT}; }}
QLabel#brand {{ font-size: 14pt; font-weight: 700; }}
QLabel#title {{ font-size: 21pt; font-weight: 700; }}
QLabel#muted, QLabel[muted="true"] {{ color: {MUTED}; }}
QLabel#section {{ color: {FG_2}; font-weight: 600; margin-top: 14px;
    qproperty-indent: 0; }}
QLabel#np-title {{ font-size: 16pt; font-weight: 600; }}
QLabel#time {{ color: {MUTED}; font-size: 10pt; }}
QFrame#card {{ background: {SURFACE}; border: none; border-radius: {RADIUS_CARD}px; }}
QFrame#warn {{ background: {SURFACE}; border: 2px solid {WARN};
    border-radius: {RADIUS_CARD}px; }}
QPushButton {{ background: {KEY}; border: 2px solid {KEY}; border-top-color: {KEY_2};
    border-radius: {RADIUS_KEY}px; padding: 8px 16px; font-weight: 600; }}
QPushButton:hover {{ background: {KEY_2}; border-color: {KEY_2}; }}
QPushButton:pressed {{ background: {WELL}; border-color: {WELL}; }}
QPushButton:disabled {{ color: {MUTED}; background: {SURFACE}; border-color: {LINE}; }}
QPushButton#primary, QPushButton[lead="true"], QPushButton#play {{
    background: {ACCENT}; color: {INK};
    border-color: {ACCENT}; }}
QPushButton#primary:hover, QPushButton[lead="true"]:hover, QPushButton#play:hover {{
    background: {ACCENT_UP};
    border-color: {ACCENT_UP}; }}
QPushButton#primary:pressed, QPushButton[lead="true"]:pressed,
QPushButton#play:pressed {{ background: {ACCENT_DOWN};
    border-color: {ACCENT_DOWN}; }}
QPushButton#primary:disabled {{ color: {MUTED}; background: {SURFACE}; border-color: {LINE}; }}
QPushButton#danger {{ color: {BAD}; }}
QPushButton:focus {{ border: 2px solid {ACCENT}; }}
QPushButton#primary:focus, QPushButton[lead="true"]:focus, QPushButton#play:focus {{
    border: 2px solid {FG}; }}
QPushButton#key {{ min-width: 48px; max-width: 48px; min-height: 44px; max-height: 44px;
    padding: 0; }}
QPushButton#play {{ min-width: 92px; max-width: 92px; min-height: 44px; max-height: 44px;
    padding: 0; }}
QPushButton#chip {{ padding: 7px 14px; }}
QPushButton[quiet="true"] {{ background: transparent; border-color: transparent; color: {MUTED}; }}
QPushButton[quiet="true"]:hover {{ background: {KEY}; color: {FG}; }}
QPushButton[quiet="true"]:focus {{ border-color: {ACCENT}; }}
QLineEdit, QComboBox, QDoubleSpinBox {{ background: {WELL}; border: 2px solid {WELL};
    border-radius: {RADIUS_KEY}px; padding: 8px 12px;
    selection-background-color: {ACCENT}; selection-color: {INK}; }}
QComboBox, QDoubleSpinBox {{ min-height: 20px; max-height: 20px; }}
QDoubleSpinBox {{ padding-left: 6px; }}
QLineEdit:focus, QComboBox:focus, QDoubleSpinBox:focus {{ border-color: {ACCENT}; }}
QComboBox::drop-down {{ border: none; background: transparent; width: 34px; }}
QComboBox::down-arrow {{ image: url("{_CHEVRON}"); width: 20px; height: 20px; }}
QComboBox QAbstractItemView {{ background: {KEY}; border: 1px solid {LINE};
    selection-background-color: {KEY_2}; selection-color: {FG}; }}
QCheckBox, QRadioButton {{ spacing: 10px; }}
QCheckBox::indicator, QRadioButton::indicator {{ width: 18px; height: 18px;
    border: 2px solid {MUTED}; background: {WELL}; }}
QCheckBox::indicator {{ border-radius: 6px; }}
QRadioButton::indicator {{ border-radius: 11px; }}
QCheckBox::indicator:checked {{ background: {ACCENT}; border-color: {ACCENT};
    image: url("{_TICK}"); }}
QCheckBox::indicator:checked:disabled {{ background: {KEY}; border-color: {MUTED};
    image: url("{_TICK_OFF}"); }}
QRadioButton::indicator:checked {{ border-color: {ACCENT};
    background: qradialgradient(cx: 0.5, cy: 0.5, radius: 0.5, fx: 0.5, fy: 0.5,
        stop: 0 {ACCENT}, stop: 0.55 {ACCENT}, stop: 0.6 {WELL}, stop: 1 {WELL}); }}
QCheckBox:focus, QRadioButton:focus {{ text-decoration: underline; }}
QCheckBox::indicator:focus, QRadioButton::indicator:focus {{ border-color: {FG}; }}
QSlider {{ min-height: 26px; border: 2px solid transparent; border-radius: 13px; }}
QSlider:focus {{ border-color: {ACCENT}; }}
QSlider::groove:horizontal {{ height: 8px; background: {WELL}; border-radius: 4px; }}
QSlider::sub-page:horizontal {{ background: {ACCENT}; border-radius: 4px; }}
QSlider::handle:horizontal {{ background: {FG}; width: 18px; height: 18px; margin: -5px 0;
    border-radius: 9px; }}
QSlider::handle:horizontal:disabled {{ background: {MUTED}; }}
QSlider::sub-page:horizontal:disabled {{ background: {KEY_2}; }}
QScrollBar:vertical {{ background: transparent; width: 12px; margin: 2px; }}
QScrollBar::handle:vertical {{ background: {KEY_2}; border-radius: 4px; min-height: 30px; }}
QScrollBar::handle:vertical:hover {{ background: {MUTED}; }}
QScrollBar::add-line, QScrollBar::sub-line {{ height: 0; }}
QScrollBar::add-page, QScrollBar::sub-page {{ background: transparent; }}
QScrollArea {{ border: none; }}
QToolTip {{ background: {KEY}; color: {FG}; border: 1px solid {LINE}; padding: 6px; }}
QFrame#item {{ background: {SURFACE}; border: none; border-radius: {RADIUS_KEY}px; }}
QWizard {{ background: {CANVAS}; }}
/* the buttons end where the page's text and fields do */
QWizard QPushButton[lead="true"] {{ margin-right: 25px; }}
QWizard QPushButton[quiet="true"] {{ margin-left: 7px; }}
QWizardPage {{ background: qradialgradient(cx: 0.5, cy: -0.1, radius: 0.5, fx: 0.5, fy: -0.1,
    stop: 0 {LAMPLIGHT}, stop: 1 {CANVAS}); }}
QWizardPage QLabel, QWizardPage QRadioButton, QWizardPage QCheckBox {{ background: transparent; }}
QLabel#step {{ color: {ACCENT}; font-weight: 600; }}
"""


class ControlBackend(Protocol):
    """Everything the windows need from the running app (main.py provides the real one)."""

    version: str
    channel: str
    packaged: bool
    config_path: Path

    async def status(self) -> list[Row]: ...
    def room(self) -> RoomState: ...
    async def press(
        self, action: str, args: dict[str, str | int | float | bool] | None = None
    ) -> str | None: ...
    async def say(self, text: str) -> str | None: ...
    def activity(self) -> list[Entry]: ...
    def clear_activity(self) -> None: ...
    def has_tv_qr(self) -> bool: ...
    def toggle_qr(self) -> bool: ...
    async def new_qr(self) -> None: ...
    def devices(self) -> list[DevicePresence]: ...
    def revoke(self, device_id: str) -> None: ...
    def set_guest(self, device_id: str, guest: bool) -> None: ...
    def licence(self) -> Licence: ...
    def uses_store(self) -> bool: ...
    def enter_key(self, text: str) -> bool: ...
    def buy(self) -> str: ...
    async def open_browser(self) -> bool: ...
    async def reconnect(self) -> None: ...
    def allow_accessibility(self) -> bool: ...
    def brain_setup(self) -> str: ...
    def pairing_url(self) -> str | None: ...
    def restart(self) -> None: ...
    def autostart(self) -> bool | None: ...
    def set_autostart(self, on: bool) -> bool: ...
    async def delete_cloud(self) -> str | None: ...
    def diagnostics(self) -> str: ...
    def open_url(self, url: str) -> None: ...
    def notices_path(self) -> Path | None: ...


_running: set[asyncio.Task[None]] = set()  # asyncio itself keeps only weak references


def spawn[T](
    coro: Awaitable[T],
    done: Callable[[T], Any] | None = None,
    failed: Callable[[], Any] | None = None,
) -> None:
    """Run a coroutine on the app's event loop (qasync) and hand its result back to the UI.
    ``failed`` runs instead when it raised, so the page can say so."""

    async def runner() -> None:
        try:
            result = await coro
        except Exception:  # noqa: BLE001 - a button must never take the app down
            log.warning("control center action failed", exc_info=True)
            if failed is not None:
                failed()
            return
        if done is not None:
            done(result)

    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:  # no event loop (a test, or the app shutting down): nothing to run on
        close = getattr(coro, "close", None)
        if close is not None:
            close()
        return
    task = loop.create_task(runner())
    _running.add(task)
    task.add_done_callback(_running.discard)


def app_icon_pixmap(size: int = 64) -> QPixmap:
    """The Armrest tile, as scripts/make_icons.py draws it: a lamp-lit remote on a dark room."""
    pix = QPixmap(size, size)
    pix.fill(Qt.GlobalColor.transparent)
    p = QPainter(pix)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    paint_mark(p, 0, 0, size)
    p.end()
    return pix


def app_icon() -> QIcon:
    icon = QIcon()
    for size in (16, 24, 32, 48, 64, 128, 256):
        icon.addPixmap(app_icon_pixmap(size))
    return icon


def qr_pixmap(text: str, size: int = 220) -> QPixmap:
    """The code on its own white card; the corners round off only the quiet zone."""
    matrix = qr_matrix(text)
    n = len(matrix)
    img = QImage(n, n, QImage.Format.Format_RGB32)
    dark, light = QColor(0, 0, 0).rgb(), QColor(255, 255, 255).rgb()
    for y, row in enumerate(matrix):
        for x, cell in enumerate(row):
            img.setPixel(x, y, dark if cell else light)
    code = img.scaled(
        size, size, Qt.AspectRatioMode.KeepAspectRatio, Qt.TransformationMode.FastTransformation
    )
    pix = QPixmap(size, size)
    pix.fill(Qt.GlobalColor.transparent)
    p = QPainter(pix)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    p.setPen(Qt.PenStyle.NoPen)
    p.setBrush(QBrush(code))
    p.drawRoundedRect(QRectF(0, 0, size, size), RADIUS_SM, RADIUS_SM)
    p.end()
    return pix


def number(value: str, default: str = "0") -> float:
    """A number from config.env. One written by hand may be anything: then it is the default, as
    for the app itself (config.py), and the window still opens to put it right."""
    for text in (value, default):
        with contextlib.suppress(ValueError):
            if math.isfinite(found := float(text)):
                return found
    return 0.0


def screen_name(index: int, screen: QScreen) -> str:
    """ "Screen 2: LG TV". A laptop's own panel only has a part number, and that helps nobody."""
    name = screen.name().strip()
    telling = " " in name or (name.isalpha() and len(name) > 2)
    if screen == QGuiApplication.primaryScreen():
        return f"Screen {index + 1}: {name} (main)" if telling else f"Screen {index + 1} (main)"
    return f"Screen {index + 1}: {name}" if telling else f"Screen {index + 1}"


def show_choice(combo: QComboBox, value: str) -> None:
    """One set by hand that is not on the list stays the choice."""
    if combo.findData(value) < 0 and combo.findData(value.lower()) >= 0:
        value = value.lower()  # "EN"
    if combo.findData(value) < 0:
        combo.addItem(value, value)
    combo.setCurrentIndex(combo.findData(value))


def show_screen(combo: QComboBox, value: str) -> None:
    """Choose the TV's screen in a list of the screens there are. One that is off or unplugged
    now stays the choice: saving another setting must not move the overlay to another screen."""
    wanted = int(number(value))
    if combo.count() == 0:
        for i, screen in enumerate(QGuiApplication.screens()):
            size = screen.size()
            combo.addItem(f"{screen_name(i, screen)}, {size.width()} x {size.height()}", i)
    if combo.findData(wanted) < 0:
        combo.addItem(f"Screen {wanted + 1} (not connected now)", wanted)
    combo.setCurrentIndex(combo.findData(wanted))
