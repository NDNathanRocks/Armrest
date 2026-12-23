"""Shared look and small helpers for the Control Center windows (Qt)."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any, Protocol

from PySide6.QtCore import QRectF, Qt
from PySide6.QtGui import QColor, QIcon, QImage, QPainter, QPen, QPixmap

from activity import Entry
from contracts import DevicePresence, RoomState
from control.health import Row
from hud.qr import qr_matrix
from licensing import Licence

log = logging.getLogger(__name__)

# The phone app's look (web-remote/src/index.css): night canvas, glassy cards, indigo accent.
BG, NAV, PANEL, LINE, TEXT, MUTED = (
    "#0b0c10",
    "#101117",
    "rgba(255, 255, 255, 0.055)",
    "rgba(255, 255, 255, 0.09)",
    "#ecedf3",
    "#9aa0ae",
)
BUTTON, BUTTON_HOVER = "rgba(255, 255, 255, 0.08)", "rgba(255, 255, 255, 0.14)"
ACCENT, ACCENT_INK, GOOD, WARN, BAD = "#8b9bff", "#0e0f13", "#34d399", "#fbbf24", "#fb7185"
TONE_COLORS = {"good": GOOD, "warn": WARN, "bad": BAD}
# The app tile's colours (scripts/make_icons.py)
TILE_BG, TILE_BODY, TILE_ACCENT, TILE_DOTS = "#0b0d12", "#1e2430", "#0ea5e9", "#e8eaf0"

STYLE = f"""
QWidget {{ background: {BG}; color: {TEXT}; font-family: 'Segoe UI Variable Text', 'Segoe UI',
    '-apple-system', 'Helvetica Neue'; font-size: 10.5pt; }}
QLabel, QCheckBox, QRadioButton, QWidget#plain, QWidget#row {{ background: transparent; }}
QWidget#side {{ background: {NAV}; border-right: 1px solid {LINE}; }}
QListWidget#nav {{ background: transparent; border: none; padding: 4px 10px; outline: 0; }}
QListWidget#nav::item {{ padding: 9px 12px; border-radius: 10px; margin: 1px 0; color: {MUTED}; }}
QListWidget#nav::item:hover {{ background: rgba(255, 255, 255, 0.05); color: {TEXT}; }}
QListWidget#nav::item:selected {{ background: rgba(139, 155, 255, 0.16); color: {TEXT}; }}
QLabel#brand {{ font-size: 13pt; font-weight: 600; }}
QLabel#title {{ font-family: 'Segoe UI Variable Display', 'Segoe UI'; font-size: 19pt;
    font-weight: 600; }}
QLabel#muted, QLabel[muted="true"] {{ color: {MUTED}; }}
QLabel#section {{ color: {MUTED}; font-size: 8.5pt; font-weight: 600; letter-spacing: 1px;
                  margin-top: 14px; }}
QLabel#np-title {{ font-size: 15pt; font-weight: 600; }}
QLabel#time {{ color: {MUTED}; font-size: 9pt; }}
QFrame#card {{ background: {PANEL}; border: 1px solid {LINE}; border-radius: 16px; }}
QFrame#warn {{ background: rgba(251, 191, 36, 0.10); border: 1px solid rgba(251, 191, 36, 0.35);
    border-radius: 14px; }}
QPushButton {{ background: {BUTTON}; border: 1px solid {LINE}; border-radius: 10px;
    padding: 8px 16px; }}
QPushButton:hover {{ background: {BUTTON_HOVER}; }}
QPushButton:pressed {{ background: rgba(139, 155, 255, 0.22); }}
QPushButton:disabled {{ color: {MUTED}; background: rgba(255, 255, 255, 0.03); }}
QPushButton#primary {{ background: {ACCENT}; color: {ACCENT_INK}; font-weight: 600;
    border: none; }}
QPushButton#primary:hover {{ background: #a3b0ff; }}
QPushButton#danger {{ background: transparent; color: {BAD};
    border: 1px solid rgba(251, 113, 133, 0.6); }}
QPushButton#danger:hover {{ background: rgba(251, 113, 133, 0.12); }}
QPushButton:focus {{ border: 2px solid {TEXT}; }}
QPushButton#primary:focus, QPushButton#play:focus {{ border: 2px solid {TEXT}; }}
QCheckBox:focus, QRadioButton:focus {{ color: #ffffff; text-decoration: underline; }}
QCheckBox::indicator:focus, QRadioButton::indicator:focus {{ border-color: {TEXT}; }}
QListWidget#nav::item:selected:focus {{ border: 1px solid {ACCENT}; }}
QSlider:focus {{ border: 1px solid {ACCENT}; border-radius: 6px; }}
QPushButton#round {{ border-radius: 22px; min-width: 44px; max-width: 44px; min-height: 44px;
    max-height: 44px; padding: 0; font-size: 13pt; }}
QPushButton#play {{ background: {ACCENT}; color: {ACCENT_INK}; border: none; border-radius: 28px;
    min-width: 56px; max-width: 56px; min-height: 56px; max-height: 56px; padding: 0;
    font-size: 16pt; }}
QPushButton#play:hover {{ background: #a3b0ff; }}
QPushButton#chip {{ border-radius: 16px; padding: 6px 14px; }}
QLineEdit, QComboBox, QDoubleSpinBox {{ background: rgba(255, 255, 255, 0.05);
    border: 1px solid {LINE}; border-radius: 10px; padding: 7px 10px;
    selection-background-color: {ACCENT}; selection-color: {ACCENT_INK}; }}
QLineEdit:focus, QComboBox:focus, QDoubleSpinBox:focus {{ border-color: {ACCENT}; }}
QComboBox QAbstractItemView {{ background: {NAV}; border: 1px solid {LINE};
    selection-background-color: rgba(139, 155, 255, 0.25); }}
QCheckBox, QRadioButton {{ spacing: 10px; }}
QCheckBox::indicator, QRadioButton::indicator {{ width: 16px; height: 16px;
    border: 2px solid {MUTED}; background: transparent; }}
QCheckBox::indicator {{ border-radius: 5px; }}
QRadioButton::indicator {{ border-radius: 10px; }}
QCheckBox::indicator:checked, QRadioButton::indicator:checked {{ background: {ACCENT};
    border-color: {ACCENT}; }}
QSlider::groove:horizontal {{ height: 4px; background: rgba(255, 255, 255, 0.12);
    border-radius: 2px; }}
QSlider::sub-page:horizontal {{ background: {ACCENT}; border-radius: 2px; }}
QSlider::handle:horizontal {{ background: #ffffff; width: 14px; height: 14px; margin: -5px 0;
    border-radius: 7px; }}
QSlider::handle:horizontal:disabled {{ background: {MUTED}; }}
QSlider::sub-page:horizontal:disabled {{ background: rgba(255, 255, 255, 0.2); }}
QScrollBar:vertical {{ background: transparent; width: 10px; }}
QScrollBar::handle:vertical {{ background: rgba(255, 255, 255, 0.14); border-radius: 5px;
    min-height: 30px; }}
QScrollBar::add-line, QScrollBar::sub-line {{ height: 0; }}
QScrollBar::add-page, QScrollBar::sub-page {{ background: transparent; }}
QScrollArea {{ border: none; }}
QToolTip {{ background: {NAV}; color: {TEXT}; border: 1px solid {LINE}; padding: 6px; }}
QWizard, QWizardPage {{ background: {BG}; }}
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
    """The Armrest tile (the phone app's icon, scripts/make_icons.py): a remote with a lit dot."""
    pix = QPixmap(size, size)
    pix.fill(Qt.GlobalColor.transparent)
    p = QPainter(pix)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    p.setPen(Qt.PenStyle.NoPen)
    p.setBrush(QColor(TILE_BG))
    p.drawRoundedRect(QRectF(0, 0, size, size), size * 0.225, size * 0.225)
    h = size * 0.74
    w = h * 0.56
    x0, y0 = (size - w) / 2, (size - h) / 2
    pen = QPen(QColor(TILE_ACCENT))
    pen.setWidthF(max(1.5, size / 40))
    p.setPen(pen)
    p.setBrush(QColor(TILE_BODY))
    p.drawRoundedRect(QRectF(x0, y0, w, h), w * 0.28, w * 0.28)
    p.setPen(Qt.PenStyle.NoPen)
    p.setBrush(QColor(TILE_ACCENT))
    cx = size / 2
    p.drawEllipse(QRectF(cx - w * 0.2, y0 + h * 0.12, w * 0.4, w * 0.4))
    p.setBrush(QColor(TILE_DOTS))
    r = w * 0.08
    for row in range(3):
        for col in range(2):
            bx = cx + (col - 0.5) * w * 0.42
            by = y0 + h * (0.5 + row * 0.15)
            p.drawEllipse(QRectF(bx - r, by - r, 2 * r, 2 * r))
    p.end()
    return pix


def app_icon() -> QIcon:
    icon = QIcon()
    for size in (16, 24, 32, 48, 64, 128, 256):
        icon.addPixmap(app_icon_pixmap(size))
    return icon


def qr_pixmap(text: str, size: int = 220) -> QPixmap:
    matrix = qr_matrix(text)
    n = len(matrix)
    img = QImage(n, n, QImage.Format.Format_RGB32)
    dark, light = QColor(0, 0, 0).rgb(), QColor(255, 255, 255).rgb()
    for y, row in enumerate(matrix):
        for x, cell in enumerate(row):
            img.setPixel(x, y, dark if cell else light)
    return QPixmap.fromImage(img).scaled(
        size, size, Qt.AspectRatioMode.KeepAspectRatio, Qt.TransformationMode.FastTransformation
    )
