"""The tray icon (the menu bar on a Mac): click to open the app; its menu has the TV's media,
the pairing QR, updates and Quit."""

from __future__ import annotations

import sys
from collections.abc import Awaitable, Callable
from typing import Any

from PySide6.QtCore import QRectF, Qt
from PySide6.QtGui import QAction, QColor, QIcon, QPainter, QPen, QPixmap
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
    from control.qt_common import app_icon  # the phone app's tile, as the window uses

    return app_icon()


class QrTray:
    def __init__(
        self,
        toggle: Callable[[], bool],
        reset: Callable[[], Awaitable[Any]],
        quit_app: Callable[[], None],
        open_app: Callable[[], None] | None = None,
        check_updates: Callable[[], None] | None = None,
        media: Callable[[str], None] | None = None,
    ) -> None:
        self._tray = QSystemTrayIcon(_icon())
        self._tray.setToolTip(APP_NAME)
        self._on_message_click: Callable[[], None] | None = None
        self._tray.messageClicked.connect(self._message_clicked)
        menu = QMenu()
        self._open_action = QAction(f"Open {APP_NAME}...")
        self._open_action.triggered.connect(lambda: open_app() if open_app else None)
        self._open_action.setVisible(open_app is not None)
        # the TV's media, without reaching for the phone (or opening the window)
        self._media_actions: list[QAction] = []
        for text, key in (
            ("Play / pause", "play_pause"),
            ("Next", "next"),
            ("Previous", "prev"),
        ):
            item = QAction(text)
            item.triggered.connect(lambda _=False, a=key: media(a) if media else None)
            item.setVisible(media is not None)
            self._media_actions.append(item)
        self._toggle_action = QAction("Show / hide QR code")
        self._toggle_action.triggered.connect(lambda: toggle())
        self._reset_action = QAction("New QR code (removes guest phones)")
        self._reset_action.triggered.connect(lambda: _spawn(reset()))
        self._update_action = QAction("Check for Updates...")
        self._update_action.triggered.connect(lambda: check_updates() if check_updates else None)
        self._update_action.setVisible(check_updates is not None)
        self._quit_action = QAction("Quit")
        self._quit_action.triggered.connect(lambda: quit_app())
        actions = (
            self._open_action,
            *self._media_actions,
            self._toggle_action,
            self._reset_action,
            self._update_action,
            self._quit_action,
        )
        for action in actions:
            menu.addAction(action)
            if action is self._open_action or (
                self._media_actions and action is self._media_actions[-1]
            ):
                menu.addSeparator()
        self._menu = menu  # keep alive
        self._tray.setContextMenu(menu)
        # a click opens the app, as every tray icon does; the QR code is in the menu
        click = open_app if open_app is not None else toggle
        self._tray.activated.connect(
            lambda reason: click() if reason == QSystemTrayIcon.ActivationReason.Trigger else None
        )
        self._tray.show()

    def set_status(self, text: str) -> None:
        """The hover text: what the app is doing, without opening it."""
        tip = f"{APP_NAME} \u00b7 {text}" if text else APP_NAME
        if self._tray.toolTip() != tip:
            self._tray.setToolTip(tip[:127])  # Windows cuts tray tips at 128 characters

    def notify(self, title: str, text: str, on_click: Callable[[], None] | None = None) -> None:
        """A Windows notification. Kept for the rare things worth interrupting for."""
        self._on_message_click = on_click
        self._tray.showMessage(title, text, _icon(), 8000)

    def _message_clicked(self) -> None:
        if self._on_message_click is not None:
            self._on_message_click()

    def hide(self) -> None:
        """Quit: the icon leaves the tray at once, while the app finishes in the background."""
        self._tray.hide()


def _spawn(coro: Awaitable[Any]) -> None:
    from control.qt_common import spawn  # logs a failure and keeps the task alive

    spawn(coro)
