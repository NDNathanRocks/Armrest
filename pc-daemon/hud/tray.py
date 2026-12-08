"""The tray icon (the menu bar on a Mac): click to show or hide the pairing QR on the TV."""

from __future__ import annotations

import sys
from collections.abc import Awaitable, Callable
from typing import Any

from PySide6.QtCore import QRectF, Qt
from PySide6.QtGui import QAction, QColor, QFont, QIcon, QPainter, QPen, QPixmap
from PySide6.QtWidgets import QMenu, QSystemTrayIcon

from brand import APP_NAME


def _menubar_icon() -> QIcon:
    """A Mac: a black template image; macOS tints it for light and dark menu bars."""
    pix = QPixmap(44, 44)
    pix.fill(Qt.GlobalColor.transparent)
    painter = QPainter(pix)
    painter.setRenderHint(QPainter.RenderHint.Antialiasing)
    pen = QPen(QColor("black"))
    pen.setWidthF(3.5)
    painter.setPen(pen)
    painter.drawRoundedRect(QRectF(6, 9, 32, 22), 4, 4)  # the TV
    painter.drawLine(16, 36, 28, 36)  # its stand
    painter.setBrush(QColor("black"))
    painter.drawEllipse(QRectF(18, 15, 8, 8))  # the remote's button
    painter.end()
    icon = QIcon(pix)
    icon.setIsMask(True)
    return icon


def _icon() -> QIcon:
    if sys.platform == "darwin":
        return _menubar_icon()
    pix = QPixmap(64, 64)
    pix.fill(Qt.GlobalColor.transparent)
    painter = QPainter(pix)
    painter.setRenderHint(QPainter.RenderHint.Antialiasing)
    painter.setBrush(QColor("#7dd3fc"))
    painter.setPen(Qt.PenStyle.NoPen)
    painter.drawRoundedRect(2, 2, 60, 60, 14, 14)
    painter.setPen(QColor("#0b1220"))
    font = QFont("Segoe UI", 24)
    font.setBold(True)
    painter.setFont(font)
    painter.drawText(pix.rect(), Qt.AlignmentFlag.AlignCenter, APP_NAME[0])
    painter.end()
    return QIcon(pix)


class QrTray:
    def __init__(
        self,
        toggle: Callable[[], bool],
        reset: Callable[[], Awaitable[Any]],
        quit_app: Callable[[], None],
        open_app: Callable[[], None] | None = None,
        check_updates: Callable[[], None] | None = None,
    ) -> None:
        self._tray = QSystemTrayIcon(_icon())
        self._tray.setToolTip(f"{APP_NAME} - click to show or hide the QR code")
        menu = QMenu()
        self._open_action = QAction(f"Open {APP_NAME}...")
        self._open_action.triggered.connect(lambda: open_app() if open_app else None)
        self._open_action.setVisible(open_app is not None)
        self._toggle_action = QAction("Show / hide QR code")
        self._toggle_action.triggered.connect(lambda: toggle())
        self._reset_action = QAction("Reset QR code (old ones stop working)")
        self._reset_action.triggered.connect(lambda: _spawn(reset()))
        self._update_action = QAction("Check for Updates...")
        self._update_action.triggered.connect(lambda: check_updates() if check_updates else None)
        self._update_action.setVisible(check_updates is not None)
        self._quit_action = QAction("Quit")
        self._quit_action.triggered.connect(lambda: quit_app())
        actions = (
            self._open_action,
            self._toggle_action,
            self._reset_action,
            self._update_action,
            self._quit_action,
        )
        for action in actions:
            menu.addAction(action)
        self._menu = menu  # keep alive
        self._tray.setContextMenu(menu)
        self._tray.activated.connect(
            lambda reason: toggle() if reason == QSystemTrayIcon.ActivationReason.Trigger else None
        )
        self._tray.show()


def _spawn(coro: Awaitable[Any]) -> None:
    import asyncio

    asyncio.ensure_future(coro)
