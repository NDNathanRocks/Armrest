"""The Control Center window: Remote, Status, Activity, Phones, Settings, Licence and Help.

Opened from the Start menu (a second launch of the app), the tray menu, or after the welcome
wizard. Closing it only hides it: the app keeps running in the tray.
"""

from __future__ import annotations

import datetime as dt
import time
from collections.abc import Callable
from pathlib import Path

from PySide6.QtCore import QPointF, QRectF, QSize, Qt, QTimer
from PySide6.QtGui import (
    QBrush,
    QCloseEvent,
    QColor,
    QFont,
    QGuiApplication,
    QPainter,
    QPen,
    QPixmap,
    QRadialGradient,
)
from PySide6.QtWidgets import (
    QCheckBox,
    QComboBox,
    QDoubleSpinBox,
    QFormLayout,
    QFrame,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QListWidgetItem,
    QMessageBox,
    QPushButton,
    QScrollArea,
    QStackedWidget,
    QVBoxLayout,
    QWidget,
)

from brand import APP_NAME, PRIVACY_URL, SUPPORT_URL, TERMS_URL
from contracts import DevicePresence, NowPlaying
from control import settings_file
from control.health import Row, at_a_glance
from control.icons import icon
from control.qt_common import (
    STYLE,
    TONE_COLORS,
    ControlBackend,
    app_icon,
    app_icon_pixmap,
    number,
    qr_pixmap,
    show_choice,
    show_screen,
    spawn,
)
from control.room import Room
from control.widgets import ChoiceSlider, PageList, WheelGuard
from design import ACCENT, FG, INK, KEY, MUTED, RADIUS_KEY
from hud.tv_overlay import initials, phone_colour
from look import font, load_fonts
from service import AT_THE_PC

PAGES = ("Remote", "Status", "Activity", "Phones", "Settings", "Licence", "Help")
NAV_ICONS = {
    "Remote": "tv",
    "Status": "pulse",
    "Activity": "clock",
    "Phones": "phone",
    "Settings": "gear",
    "Licence": "ticket",
    "Help": "help",
}
# The cover art's colour for apps the phone also tints (web-remote/src/utils/lockScreen.ts).
APP_TINTS = (
    ("music", "#ff2d55"),
    ("youtube", "#ff3b30"),
    ("spotify", "#1ed760"),
    ("netflix", "#e50914"),
    ("prime", "#1a98ff"),
    ("disney", "#3d6bff"),
    ("twitch", "#a970ff"),
    ("apple", "#fa2d48"),
)


FAILED = "That didn't work. Try again."


def _clock(seconds: float) -> str:
    seconds = max(0, int(seconds))
    h, rest = divmod(seconds, 3600)
    return f"{h}:{rest // 60:02d}:{rest % 60:02d}" if h else f"{rest // 60}:{rest % 60:02d}"


def app_name(playing: NowPlaying | None, url: str | None = None) -> str:
    """Who is playing, as the phone's lock screen says it; else the TV page's site."""
    if playing is not None:
        if playing.app:
            return playing.app
        if playing.source == "ytmusic":
            return "YouTube Music"
        if playing.source == "youtube":
            return "YouTube"
    if url:
        host = url.split("//", 1)[-1].split("/", 1)[0].removeprefix("www.")
        return host
    return ""


def cover_pixmap(name: str, size: int = 112) -> QPixmap:
    """The phone's drawn cover art: the app's colour lighting a key from above, and its initial.
    Nothing on: the lamp."""
    tint = QColor(next((c for word, c in APP_TINTS if word in name.lower()), ACCENT))
    pix = QPixmap(size, size)
    pix.fill(Qt.GlobalColor.transparent)
    p = QPainter(pix)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    p.setPen(Qt.PenStyle.NoPen)
    light = QRadialGradient(size / 2, 0, size * 1.15)
    lit = QColor(tint)
    for stop, alpha in ((0.0, 190 if name else 60), (0.45, 90 if name else 24), (1.0, 0)):
        lit.setAlpha(alpha)
        light.setColorAt(stop, lit)
    for brush in (QBrush(QColor(KEY)), QBrush(light)):
        p.setBrush(brush)
        p.drawRoundedRect(QRectF(0, 0, size, size), RADIUS_KEY, RADIUS_KEY)
    if name:
        p.setPen(QColor(FG))
        p.setFont(font(size * 0.42, QFont.Weight.Bold))
        p.drawText(QRectF(0, 0, size, size), Qt.AlignmentFlag.AlignCenter, name[:1].upper())
    else:
        u = size / 24  # the same lamp as the phone's icon, on its 24-unit grid
        p.translate(size * 0.24, size * 0.24)
        p.scale(u * 0.52, u * 0.52)
        p.setBrush(tint)
        p.drawPolygon([QPointF(8.5, 3), QPointF(15.5, 3), QPointF(19, 11), QPointF(5, 11)])
        p.setPen(QPen(tint, 1.8, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
        p.drawLine(QPointF(12, 11), QPointF(12, 20))
        p.drawLine(QPointF(8.5, 20.5), QPointF(15.5, 20.5))
    p.end()
    return pix


def _badge(device: DevicePresence) -> QLabel:
    """The letters and the colour this phone has on every phone and on the TV."""
    pix = QPixmap(64, 64)
    pix.setDevicePixelRatio(2)
    pix.fill(Qt.GlobalColor.transparent)
    p = QPainter(pix)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    p.setPen(Qt.PenStyle.NoPen)
    p.setBrush(phone_colour(device.hue or 0))
    p.drawEllipse(QRectF(0, 0, 32, 32))
    p.setPen(QColor("white"))
    p.setFont(font(12, QFont.Weight.Bold))
    p.drawText(QRectF(0, 0, 32, 32), Qt.AlignmentFlag.AlignCenter, initials(device.name))
    p.end()
    badge = QLabel()
    badge.setPixmap(pix)
    badge.setFixedSize(32, 32)
    return badge


def _label(text: str, name: str | None = None, *, wrap: bool = True) -> QLabel:
    label = QLabel(text)
    label.setTextFormat(Qt.TextFormat.PlainText)  # a page's title or a guest's words are no HTML
    label.setWordWrap(wrap)
    label.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
    if name:
        label.setObjectName(name)
    return label


def _confirm(parent: QWidget, title: str, text: str) -> bool:
    """A yes/no question. Its words may hold a phone's name, so they are never read as HTML."""
    box = QMessageBox(QMessageBox.Icon.Question, title, text, parent=parent)
    box.setTextFormat(Qt.TextFormat.PlainText)
    box.setStandardButtons(QMessageBox.StandardButton.Yes | QMessageBox.StandardButton.No)
    box.setDefaultButton(QMessageBox.StandardButton.No)
    return box.exec() == QMessageBox.StandardButton.Yes


def _button(text: str, name: str | None = None) -> QPushButton:
    button = QPushButton(text)
    button.setCursor(Qt.CursorShape.PointingHandCursor)
    button.setFocusPolicy(Qt.FocusPolicy.TabFocus)  # the focus ring is for the keyboard
    if name:
        button.setObjectName(name)
    return button


def _page(title: str, subtitle: str = "") -> tuple[QWidget, QVBoxLayout]:
    """A scrollable page with a title; returns it and the layout to fill."""
    inner = QWidget()
    layout = QVBoxLayout(inner)
    layout.setContentsMargins(28, 24, 28, 24)
    layout.setSpacing(10)
    layout.addWidget(_label(title, "title"))
    if subtitle:
        layout.addWidget(_label(subtitle, "muted"))
    scroll = QScrollArea()
    scroll.setWidgetResizable(True)
    scroll.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
    scroll.setWidget(inner)
    return scroll, layout


def _clear(layout: QVBoxLayout) -> None:
    while layout.count():
        item = layout.takeAt(0)
        widget = item.widget() if item is not None else None
        if widget is not None:
            widget.setParent(None)  # gone at once, not when Qt gets round to deleting it
            widget.deleteLater()


class ControlWindow(QWidget):
    def __init__(self, backend: ControlBackend) -> None:
        super().__init__()
        self.backend = backend
        self.quitting = False  # the app is quitting: close without asking anything
        # called with the window's size and place each time it is put away (ui.json keeps it)
        self.on_put_away: Callable[[bytes], None] | None = None
        self.setWindowTitle(APP_NAME)
        self.setWindowIcon(app_icon())
        load_fonts()
        self.setStyleSheet(STYLE)
        self.resize(980, 680)
        self.setMinimumSize(780, 520)

        side = QWidget()
        side.setObjectName("side")
        side.setFixedWidth(200)
        side_layout = QVBoxLayout(side)
        side_layout.setContentsMargins(0, 18, 0, 14)
        side_layout.setSpacing(10)
        brand = QHBoxLayout()
        brand.setContentsMargins(20, 0, 16, 6)
        logo = QLabel()
        logo.setPixmap(app_icon_pixmap(30))
        brand.addWidget(logo)
        brand.addWidget(_label(APP_NAME, "brand", wrap=False), 1)
        side_layout.addLayout(brand)
        self.nav = PageList()
        self.nav.setObjectName("nav")
        for name in PAGES:
            item = QListWidgetItem(icon(NAV_ICONS[name], MUTED, 20, selected=ACCENT), name)
            item.setSizeHint(QSize(0, 46))  # all seven fit the smallest window
            self.nav.addItem(item)
        self.nav.setIconSize(QSize(20, 20))
        side_layout.addWidget(self.nav, 1)
        version = _label(f"Version {backend.version}", "time", wrap=False)
        version.setContentsMargins(22, 0, 0, 0)
        side_layout.addWidget(version)
        self.stack = QStackedWidget()
        root = QHBoxLayout(self)
        root.setContentsMargins(0, 0, 0, 0)
        root.setSpacing(0)
        root.addWidget(side)
        root.addWidget(self.stack, 1)

        self.stack.addWidget(self._remote_page())
        self.stack.addWidget(self._status_page())
        self.stack.addWidget(self._activity_page())
        self.stack.addWidget(self._phones_page())
        self.stack.addWidget(self._settings_page())
        self.stack.addWidget(self._licence_page())
        self.stack.addWidget(self._help_page())
        self.nav.currentRowChanged.connect(self._on_page)
        self.nav.setCurrentRow(0)

        self._timer = QTimer(self)
        self._timer.setInterval(5000)
        self._timer.timeout.connect(self.refresh)
        # the remote's timeline and the activity list move faster than the status checks
        self._fast = QTimer(self)
        self._fast.setInterval(1000)
        self._fast.timeout.connect(self._tick)

    # ------------------------------------------------------------------ window

    def open_page(self, name: str = "Remote") -> None:
        self.nav.setCurrentRow(PAGES.index(name) if name in PAGES else 0)
        self.show()
        self.raise_()
        self.activateWindow()

    def showEvent(self, event: object) -> None:  # noqa: N802 - Qt API
        self._timer.start()
        self._fast.start()
        self.refresh()

    def closeEvent(self, event: QCloseEvent) -> None:  # noqa: N802 - Qt API
        if not self.quitting and not self._leave_settings():
            event.ignore()
            return
        self._timer.stop()
        self._fast.stop()
        if self.on_put_away is not None:
            self.on_put_away(bytes(self.saveGeometry().data()))
        event.ignore()
        self.hide()  # the app keeps running in the tray

    def _on_page(self, index: int) -> None:
        if index != self.stack.currentIndex() and not self._leave_settings():
            self.nav.blockSignals(True)  # stay on Settings
            self.nav.setCurrentRow(self.stack.currentIndex())
            self.nav.blockSignals(False)
            return
        self.stack.setCurrentIndex(index)
        self.refresh()

    def _tick(self) -> None:
        page = PAGES[self.stack.currentIndex()]
        if page == "Remote":
            self.show_remote()
        elif page == "Activity":
            self.show_activity()

    def refresh(self) -> None:
        page = PAGES[self.stack.currentIndex()]
        if page == "Remote":
            self.show_remote()
            spawn(self.backend.status(), self._show_attention)
        elif page == "Activity":
            self.show_activity()
        elif page == "Status":
            if self._status_box.count() == 0:  # the browser check can take a second or two
                card = QFrame()
                card.setObjectName("card")
                box = QVBoxLayout(card)
                box.setContentsMargins(16, 14, 16, 14)
                box.addWidget(_label("Checking this PC\u2026"))
                box.addWidget(
                    _label("The browser, the link to your phones and your keys.", "muted")
                )
                self._status_box.addWidget(card)
                for name in ("Internet", "TV browser", "AI helper", "Voice", "Phones"):
                    self._status_box.addWidget(self._status_row(Row(name, "warn", "\u2026"), KEY))
            spawn(self.backend.status(), self.show_status, self._status_failed)
        elif page == "Phones":
            self.show_phones()
        elif page == "Licence":
            self.show_licence()

    # ------------------------------------------------------------------ remote

    def _remote_page(self) -> QWidget:
        page, layout = _page("Remote", "Control the TV from here, like from your phone.")
        self._attention = QFrame()
        self._attention.setObjectName("warn")
        warn_row = QHBoxLayout(self._attention)
        warn_row.setContentsMargins(14, 8, 10, 8)
        self._attention_text = _label("")
        warn_row.addWidget(self._attention_text, 1)
        look = _button("See what's wrong")
        look.clicked.connect(lambda: self.open_page("Status"))
        warn_row.addWidget(look)
        self._attention.hide()
        layout.addWidget(self._attention)

        card = QFrame()
        card.setObjectName("card")
        body = QHBoxLayout(card)
        body.setContentsMargins(18, 18, 18, 18)
        body.setSpacing(18)
        self._cover = QLabel()
        self._cover_for: str | None = None
        self._cover.setFixedSize(112, 112)
        body.addWidget(self._cover, 0, Qt.AlignmentFlag.AlignTop)
        info = QVBoxLayout()
        info.setSpacing(6)
        self._np_title = _label("Nothing playing", "np-title")
        self._np_title.setTextInteractionFlags(Qt.TextInteractionFlag.NoTextInteraction)
        self._np_sub = _label("", "muted", wrap=False)
        info.addWidget(self._np_title)
        info.addWidget(self._np_sub)
        timeline = QHBoxLayout()
        self._pos = _label("0:00", "time", wrap=False)
        self._len = _label("0:00", "time", wrap=False)
        self._seek = ChoiceSlider("Position in the video")
        self._seek.setRange(0, 1000)
        self._seek.chosen.connect(self._seek_chosen)
        timeline.addWidget(self._pos)
        timeline.addWidget(self._seek, 1)
        timeline.addWidget(self._len)
        info.addLayout(timeline)
        transport = QHBoxLayout()
        transport.setSpacing(10)
        transport.addStretch(1)
        self._play: QPushButton | None = None
        for shape, action, name, tip in (
            ("back10", "seek_back_10", "key", "Back 10 seconds"),
            ("prev", "prev", "key", "Previous"),
            ("play", "play_pause", "play", "Play / pause"),
            ("next", "next", "key", "Next"),
            ("fwd10", "seek_fwd_10", "key", "Forward 10 seconds"),
        ):
            button = self._icon_button(shape, name)
            button.setToolTip(tip)
            button.setAccessibleName(tip)
            button.clicked.connect(lambda _=False, a=action: self.press(a))
            transport.addWidget(button)
            if action == "play_pause":
                self._play = button
        transport.addStretch(1)
        info.addLayout(transport)
        body.addLayout(info, 1)
        layout.addWidget(card)

        controls = QFrame()
        controls.setObjectName("card")
        both = QVBoxLayout(controls)
        both.setContentsMargins(18, 12, 18, 14)
        both.setSpacing(10)
        row = QHBoxLayout()
        both.addLayout(row)
        row.setSpacing(10)
        self._mute = self._icon_button("speakerHigh", "key")
        self._mute.setToolTip("Mute / unmute")
        self._mute.setAccessibleName("Mute / unmute")
        self._mute.clicked.connect(lambda: self.press("mute"))
        row.addWidget(self._mute)
        self._volume = ChoiceSlider("Volume")
        self._volume.setRange(0, 100)
        self._volume.setSingleStep(2)
        self._volume.setToolTip("The PC's volume")
        self._volume.chosen.connect(lambda level: self.press("volume_set", {"level": level}))
        row.addWidget(self._volume, 1)
        self._vol_label = _label("50%", "time", wrap=False)
        self._vol_label.setFixedWidth(52)
        row.addWidget(self._vol_label)
        chips = QHBoxLayout()  # under the slider: beside it they left it no room
        chips.setSpacing(8)
        both.addLayout(chips)
        for text, action in (
            ("Skip ad", "skip_ad"),
            ("Subtitles", "subtitles"),
            ("Fullscreen", "fullscreen"),
        ):
            chip = _button(text, "chip")
            chip.clicked.connect(lambda _=False, a=action: self.press(a))
            chips.addWidget(chip, 1)
        layout.addWidget(controls)

        layout.addWidget(_label("Ask the TV", "section"))
        ask = QFrame()
        ask.setObjectName("card")
        ask_layout = QVBoxLayout(ask)
        ask_layout.setContentsMargins(18, 14, 18, 14)
        ask_row = QHBoxLayout()
        self.ask_input = QLineEdit()
        self.ask_input.setAccessibleName("What the TV should do")
        self.ask_input.setPlaceholderText(
            "Type what the TV should do: \u201cplay lofi on YouTube\u201d, "
            "\u201cSpanish subtitles\u201d\u2026"
        )
        self.ask_input.returnPressed.connect(lambda: self.ask())
        ask_row.addWidget(self.ask_input, 1)
        send = _button("Send", "primary")
        send.clicked.connect(lambda: self.ask())
        ask_row.addWidget(send)
        ask_layout.addLayout(ask_row)
        self._ask_note = _label("", "muted")
        ask_layout.addWidget(self._ask_note)
        layout.addWidget(ask)

        layout.addWidget(_label("Quick actions", "section"))
        quick = QHBoxLayout()
        quick.setSpacing(8)
        self._show_qr = _button("Show pairing code on TV", "chip")
        self._show_qr.clicked.connect(lambda: self.backend.toggle_qr())
        quick.addWidget(self._show_qr)
        for text, action in (
            ("Turn the screen off", "sleep_display"),
            ("Stop everything", "panic"),
        ):
            chip = _button(text, "chip")
            chip.clicked.connect(lambda _=False, a=action: self.press(a))
            quick.addWidget(chip)
        quick.addStretch(1)
        layout.addLayout(quick)
        layout.addStretch(1)
        self._news: tuple[str, bool, str] | None = None
        self._shown_np: tuple[str, float, float, bool] | None = None
        self._np_since = time.monotonic()
        return page

    def _icon_button(self, shape: str, name: str) -> QPushButton:
        button = _button("", name)
        self._set_icon(button, shape)
        return button

    @staticmethod
    def _set_icon(button: QPushButton, shape: str) -> None:
        size = 26 if button.objectName() == "play" else 24
        if button.property("shape") != shape:
            button.setProperty("shape", shape)
            button.setIcon(icon(shape, INK if button.objectName() == "play" else FG, size))
            button.setIconSize(QSize(size, size))

    def press(self, action: str, args: dict[str, str | int | float | bool] | None = None) -> None:
        def done(problem: str | None) -> None:
            if problem:
                self._ask_note.setText(problem)

        spawn(self.backend.press(action, args), done, lambda: self._ask_note.setText(FAILED))

    def ask(self) -> None:
        text = self.ask_input.text().strip()
        if not text:
            return

        def done(problem: str | None) -> None:
            self._ask_note.setText(problem or "Sent. The answer shows here and under Activity.")
            if not problem:
                self.ask_input.clear()

        spawn(self.backend.say(text), done, lambda: self._ask_note.setText(FAILED))

    def _seek_chosen(self, _value: int) -> None:
        playing = self.backend.room().now_playing
        if playing is not None and playing.duration_s > 0:
            position = playing.duration_s * self._seek.value() / 1000
            self.press("seek_to", {"position_s": round(position)})

    def show_remote(self) -> None:
        room = self.backend.room()
        playing = room.now_playing
        url = room.tab.url if room.tab is not None else None
        name = app_name(playing, url)
        if playing is not None:
            title = playing.title or "Playing"
            state = "Playing" if playing.is_playing else "Paused"
            sub = f"{name} \u00b7 {state}" if name else state
        else:
            title = (room.tab.title if room.tab is not None and room.tab.title else "") or (
                "Nothing playing"
            )
            sub = name or ("TV is on" if room.pc_online else "")
        if self._np_title.text() != title:
            self._np_title.setText(title)
        if self._cover_for != name:  # drawn on first show too, and when the app changes
            self._cover_for = name
            self._cover.setPixmap(cover_pixmap(name))
        self._np_sub.setText(sub)
        # the timeline moves on between state updates while playing, as on the phone
        key = (
            (title, playing.position_s, playing.duration_s, playing.is_playing)
            if playing is not None
            else None
        )
        if key != self._shown_np:
            self._shown_np, self._np_since = key, time.monotonic()
        has_time = playing is not None and playing.duration_s > 0
        self._seek.setEnabled(has_time)
        if playing is not None and has_time:
            pos = playing.position_s + (
                time.monotonic() - self._np_since if playing.is_playing else 0.0
            )
            pos = min(pos, playing.duration_s)
            self._seek.setSingleStep(max(1, round(10_000 / playing.duration_s)))  # 10 s
            self._seek.setPageStep(max(1, round(60_000 / playing.duration_s)))
            self._seek.show_value(round(1000 * pos / playing.duration_s))
            self._pos.setText(_clock(pos))
            self._len.setText(_clock(playing.duration_s))
        else:
            self._seek.release_hold()
            self._seek.show_value(0)
            self._pos.setText("")
            self._len.setText("")
        if self._play is not None:
            self._set_icon(
                self._play, "pause" if playing is not None and playing.is_playing else "play"
            )
        self._volume.show_value(room.volume)
        self._vol_label.setText("Muted" if room.muted else f"{room.volume}%")
        self._set_icon(self._mute, "speakerMute" if room.muted else "speakerHigh")
        self._show_qr.setVisible(self.backend.has_tv_qr())
        mine = next((e for e in self.backend.activity() if e.who == "This PC"), None)
        if mine is not None and mine.kind == "text":
            news = (mine.command_id, mine.done, mine.outcome)
            if news != self._news:  # else it would wipe a newer message every second
                self._news = news
                self._ask_note.setText(f"{mine.what}: {mine.outcome}")

    def _show_attention(self, rows: list[Row]) -> None:
        bad = [r for r in rows if r.tone == "bad"]
        self._attention.setVisible(bool(bad))
        if bad:
            self._attention_text.setText(f"{bad[0].name}: {bad[0].text}")

    # ------------------------------------------------------------------ activity

    def _activity_page(self) -> QWidget:
        page, layout = _page(
            "Activity",
            "What phones asked the TV to do lately, and whether it worked. Kept on this PC "
            "only, until the app restarts.",
        )
        top = QHBoxLayout()
        top.addStretch(1)
        clear = _button("Clear", "chip")
        clear.clicked.connect(lambda: self.clear_activity())
        top.addWidget(clear)
        layout.addLayout(top)
        self._activity_box = QVBoxLayout()
        self._activity_box.setSpacing(6)
        layout.addLayout(self._activity_box)
        layout.addStretch(1)
        self._activity_key: tuple[object, ...] = ()
        return page

    def clear_activity(self) -> None:
        self.backend.clear_activity()
        self.show_activity(force=True)

    def show_activity(self, *, force: bool = False) -> None:
        entries = self.backend.activity()
        key = tuple((e.command_id, e.done, int(time.time() - e.at) // 60) for e in entries)
        if key == self._activity_key and not force:
            return
        self._activity_key = key
        _clear(self._activity_box)
        if not entries:
            self._activity_box.addWidget(
                _label(
                    "Nothing yet. Commands from your phones show up here as they happen.", "muted"
                )
            )
        for e in entries:
            card = QFrame()
            card.setObjectName("item")
            line = QHBoxLayout(card)
            line.setContentsMargins(14, 8, 14, 8)
            tone = "warn" if not e.done else "good" if e.ok else "bad"
            dot = QLabel("\u25cf")
            dot.setStyleSheet(f"color: {TONE_COLORS[tone]}; font-size: 11pt;")
            line.addWidget(dot)
            what = QVBoxLayout()
            what.setSpacing(0)
            head = _label(e.what, wrap=False)
            head.setStyleSheet("font-weight: 600;")
            what.addWidget(head)
            what.addWidget(_label(e.outcome, "muted"))
            line.addLayout(what, 1)
            meta = f"{e.who} \u00b7 {_ago(e.at)}"
            if e.done and e.latency_ms > 0:
                meta += f" \u00b7 {e.latency_ms / 1000:.1f} s"
            line.addWidget(_label(meta, "time", wrap=False))
            self._activity_box.addWidget(card)

    # ------------------------------------------------------------------ status

    def _status_page(self) -> QWidget:
        page, layout = _page("Status", "What works right now, and how to fix what doesn't.")
        self._status_rows: list[Row] | None = None
        self._status_hero = QFrame()  # the answer at a glance; the rows below say why
        self._status_hero.setObjectName("card")
        self._status_hero.hide()
        hero = QHBoxLayout(self._status_hero)
        hero.setContentsMargins(20, 0, 0, 0)
        words = QVBoxLayout()
        self._status_head = _label("")
        self._status_head.setStyleSheet("font-size: 16pt; font-weight: 700;")
        self._status_more = _label("", "muted")
        words.addStretch(1)
        words.addWidget(self._status_head)
        words.addWidget(self._status_more)
        words.addStretch(1)
        hero.addLayout(words, 1)
        self._status_room = Room(wide=True)
        self._status_room.setFixedSize(306, 150)
        hero.addWidget(self._status_room)
        layout.addWidget(self._status_hero)
        self._status_box = QVBoxLayout()
        layout.addLayout(self._status_box)
        self._status_note = _label("", "muted")
        layout.addWidget(self._status_note)
        layout.addStretch(1)
        return page

    def _status_failed(self) -> None:
        self._status_rows = None
        self._status_hero.hide()
        _clear(self._status_box)
        self._status_box.addWidget(
            _label("Couldn't check this PC. Trying again in a few seconds.", "muted")
        )

    def show_status(self, rows: list[Row]) -> None:
        if rows == self._status_rows:
            return  # nothing new: the buttons, and the focus on them, stay
        self._status_rows = rows
        focus = self._kept_focus()
        _clear(self._status_box)
        head, more, lit = at_a_glance(rows)
        self._status_head.setText(head)
        self._status_more.setText(more)
        self._status_room.show_done(lit)
        self._status_hero.show()
        for row in rows:
            self._status_box.addWidget(self._status_row(row))
        self._restore_focus(focus)

    def _status_row(self, row: Row, tint: str = "") -> QFrame:
        card = QFrame()
        card.setObjectName("item")
        line = QHBoxLayout(card)
        line.setContentsMargins(16, 10, 12, 10)
        dot = QLabel("●")
        dot.setStyleSheet(f"color: {tint or TONE_COLORS[row.tone]}; font-size: 14pt;")
        line.addWidget(dot)
        name = _label(row.name, wrap=False)
        name.setMinimumWidth(130)
        name.setStyleSheet("font-weight: 600;")
        line.addWidget(name)
        line.addWidget(_label(row.text), 1)
        if row.fix:
            fix = _button(row.fix_label)
            fix.clicked.connect(lambda _=False, f=row.fix: self.run_fix(f))
            fix.setProperty("keep", f"fix:{row.name}")
            line.addWidget(fix)
        return card

    def _kept_focus(self) -> str | None:
        """Which control has the keyboard, by a name that outlives a rebuilt list."""
        widget = self.focusWidget()
        keep = widget.property("keep") if widget is not None else None
        return str(keep) if keep else None

    def _restore_focus(self, keep: str | None) -> None:
        if keep is None:
            return
        for widget in self.stack.findChildren(QWidget):
            if widget.property("keep") == keep:
                widget.setFocus()
                return

    def run_fix(self, fix: str) -> None:
        backend = self.backend
        self._status_note.setText("")

        def failed() -> None:
            self._status_note.setText(FAILED)

        if fix == "open_browser":
            spawn(backend.open_browser(), lambda _ok: self.refresh(), failed)
        elif fix == "reconnect":
            spawn(backend.reconnect(), lambda _r: self.refresh(), failed)
        elif fix in ("brain_key", "brain_setup"):
            self.open_page("Settings")
        elif fix == "accessibility":
            backend.allow_accessibility()
            QTimer.singleShot(1500, self.refresh)
        elif fix in ("buy", "enter_key"):
            self.open_page("Licence")

    # ------------------------------------------------------------------ phones

    def _phones_page(self) -> QWidget:
        page, layout = _page(
            "Phones",
            "Every phone that scanned this TV's QR code. The first is yours; later ones join as "
            "guests: playback, volume, tabs and voice, no touchpad or keyboard. Make an owner of "
            "whoever should have those too. A new QR code removes every guest.",
        )
        self._phones_box = QVBoxLayout()
        layout.addLayout(self._phones_box)
        layout.addWidget(_label("Pair a new phone", "section"))
        pair = QFrame()
        pair.setObjectName("card")
        row = QHBoxLayout(pair)
        row.setContentsMargins(18, 18, 18, 18)
        row.setSpacing(18)
        self._qr = QLabel()
        self._qr.setFixedSize(220, 220)
        row.addWidget(self._qr)
        row.addWidget(
            _label(
                "Scan this code with the phone's camera and open the link. The phone stays "
                "paired: closing the browser or locking the phone does not undo it.\n\n"
                "The same code also shows on the TV: press Show it on the TV below."
            ),
            1,
        )
        layout.addWidget(pair)
        qr_row = QHBoxLayout()
        self._qr_on_tv = _button("Show it on the TV", "chip")
        self._qr_on_tv.clicked.connect(lambda: self.backend.toggle_qr())
        qr_row.addWidget(self._qr_on_tv)
        self._new_qr = _button("New QR code \u00b7 remove guests", "danger")
        self._new_qr.setToolTip(
            "Old QR codes stop pairing and guests' phones are cut off. Your phones keep working."
        )
        self._new_qr.clicked.connect(lambda: self.new_qr())
        qr_row.addStretch(1)
        qr_row.addWidget(self._new_qr)  # apart: it cuts guests off
        layout.addLayout(qr_row)
        self._phones_note = _label("", "muted")
        layout.addWidget(self._phones_note)
        layout.addStretch(1)
        self._phones_key: tuple[object, ...] | None = None
        self._phone_widgets: dict[str, tuple[QLabel, QLabel, QPushButton]] = {}
        return page

    def new_qr(self, *, confirm: bool = True) -> None:
        if confirm and not _confirm(
            self,
            "New QR code",
            "Make a new QR code? Old codes stop pairing and guests' phones are cut off. "
            "Your own phones keep working.",
        ):
            return
        self._phones_note.setText("")
        spawn(
            self.backend.new_qr(),
            lambda _r: self.show_phones(),
            lambda: self._phones_note.setText(FAILED),
        )

    def show_phones(self) -> None:
        devices = sorted(self.backend.devices(), key=lambda d: (not d.online, d.name.lower()))
        key = tuple((d.device_id, d.name, d.hue) for d in devices)
        if key != self._phones_key:
            self._phones_key = key
            focus = self._kept_focus()
            self._build_phones(devices)
            self._restore_focus(focus)
        for device in devices:  # what changes often is shown in place: nothing loses the focus
            seen, role, change = self._phone_widgets[device.device_id]
            seen.setText(
                "Connected now"
                if device.online
                else f"Last seen {_ago(device.last_seen)}"
                if device.last_seen
                else "Not seen yet"
            )
            guest = device.role == "guest"
            role.setText("Guest" if guest else "Owner")
            change.setText("Make owner" if guest else "Make guest")
            change.setAccessibleName(f"{change.text()}: {device.name or 'Phone'}")
            change.setProperty("guest", guest)
        tv = self.backend.has_tv_qr()
        self._qr_on_tv.setVisible(tv)
        self._new_qr.setVisible(tv)
        url = self.backend.pairing_url()
        if url:
            self._qr.setPixmap(qr_pixmap(url))
        else:
            self._qr.setText("No pairing code yet")

    def _build_phones(self, devices: list[DevicePresence]) -> None:
        _clear(self._phones_box)
        self._phone_widgets = {}
        if not devices:
            self._phones_box.addWidget(_label("No phones paired yet.", "muted"))
        for device in devices:
            card = QFrame()
            card.setObjectName("item")
            line = QHBoxLayout(card)
            line.setContentsMargins(16, 10, 12, 10)
            line.setSpacing(16)
            line.addWidget(_badge(device))
            line.addWidget(_label(device.name or "Phone", wrap=False), 1)
            who = device.name or "Phone"
            seen = _label("", "muted", wrap=False)
            seen.setMinimumWidth(130)  # what is under each other lines up
            line.addWidget(seen)
            role = _label("", wrap=False)
            role.setMinimumWidth(48)
            line.addWidget(role)
            change = _button("Make guest", "chip")
            change.setMinimumWidth(118)
            change.setProperty("keep", f"guest:{device.device_id}")
            change.setToolTip(
                "Guests get playback, volume, tabs and voice: no touchpad, keyboard or settings."
            )
            self._phone_widgets[device.device_id] = (seen, role, change)
            change.clicked.connect(
                lambda _=False, b=change, d=device.device_id, n=who: self.set_guest(
                    d, n, not b.property("guest")
                )
            )
            line.addWidget(change)
            remove = _button("Remove", "danger")
            remove.setAccessibleName(f"Remove {who}")
            remove.setProperty("keep", f"remove:{device.device_id}")
            remove.clicked.connect(
                lambda _=False, d=device.device_id, n=device.name: self.remove_phone(d, n)
            )
            line.addWidget(remove)
            if device.device_id in AT_THE_PC:  # a browser on this PC: nothing to take away
                role.hide()
                change.hide()
                remove.hide()
            self._phones_box.addWidget(card)

    def set_guest(self, device_id: str, name: str, guest: bool) -> None:
        """Change what a phone may do, and say what that means: an owner gets the PC's touchpad
        and keyboard."""
        self.backend.set_guest(device_id, guest)
        self._phones_note.setText(
            f"{name} is a guest now: playback, volume, tabs and voice only."
            if guest
            else f"{name} is an owner now: it can also use the touchpad and keyboard, and manage "
            "other phones. Make guest takes that back."
        )
        self.show_phones()

    def remove_phone(self, device_id: str, name: str, *, confirm: bool = True) -> None:
        if confirm and not _confirm(
            self,
            "Remove phone",
            f"Remove {name or 'this phone'}? It stops working at once and must scan the "
            "QR code again to come back.",
        ):
            return
        self.backend.revoke(device_id)
        self.show_phones()

    # ------------------------------------------------------------------ settings

    def _settings_page(self) -> QWidget:
        page, layout = _page("Settings", "Saving restarts the app. It takes a few seconds.")
        self.inputs: dict[str, QWidget] = {}
        self._wheel_guard = WheelGuard(self)
        self.errors: dict[str, QLabel] = {}
        values = settings_file.current(self.backend.config_path)
        self.autostart: QCheckBox | None = None
        if self.backend.autostart() is not None:
            layout.addWidget(_label("This PC", "section"))
            card = QFrame()
            card.setObjectName("card")
            box = QVBoxLayout(card)
            box.setContentsMargins(16, 12, 16, 12)
            self.autostart = QCheckBox(f"Start {APP_NAME} when I sign in to Windows")
            self.autostart.setChecked(bool(self.backend.autostart()))
            self.autostart.toggled.connect(self.set_autostart)
            box.addWidget(self.autostart)
            box.addWidget(_label("So the phone always finds the TV. Changes at once.", "muted"))
            layout.addWidget(card)
        section = None
        form: QFormLayout | None = None
        for field in settings_file.FIELDS:
            if field.name == "ARMREST_UPDATE_CHECK" and self.backend.channel == "store":
                continue  # the Store updates Store apps
            if field.section != section:
                section = field.section
                layout.addWidget(_label(section, "section"))
                card = QFrame()
                card.setObjectName("card")
                form = QFormLayout(card)
                form.setContentsMargins(16, 12, 16, 12)
                form.setHorizontalSpacing(18)
                form.setRowWrapPolicy(QFormLayout.RowWrapPolicy.WrapLongRows)
                form.setFieldGrowthPolicy(QFormLayout.FieldGrowthPolicy.AllNonFixedFieldsGrow)
                layout.addWidget(card)
            assert form is not None
            widget = self._input(field, values[field.name])
            widget.setAccessibleName(field.label)
            if isinstance(widget, QCheckBox):
                widget.setText(field.label)  # its words stand beside it, like the one above
            if isinstance(widget, QComboBox | QDoubleSpinBox):
                widget.installEventFilter(self._wheel_guard)
            self.inputs[field.name] = widget
            error = _label("")
            error.setStyleSheet(f"color: {TONE_COLORS['bad']};")
            error.hide()
            self.errors[field.name] = error
            box = QVBoxLayout()
            box.setSpacing(2)
            box.addWidget(widget)
            if field.help:
                box.addWidget(_label(field.help, "muted"))
            box.addWidget(error)
            holder = QWidget()
            holder.setObjectName("plain")
            holder.setLayout(box)
            if isinstance(widget, QCheckBox):
                box.setContentsMargins(0, 4, 0, 4)  # in line with the labels
                form.addRow(holder)
                continue
            label = _label(field.label)
            label.setFixedWidth(130)  # every card's fields start on the same line
            label.setContentsMargins(0, 9, 0, 0)  # its first line stands level with the field's
            form.addRow(label, holder)
        buttons = QHBoxLayout()
        buttons.addStretch(1)
        self.save_button = _button("Save and restart", "primary")
        self.save_button.clicked.connect(lambda: self.save_settings())
        buttons.addWidget(self.save_button)
        layout.addLayout(buttons)
        self.saved_note = _label("", "muted")
        layout.addWidget(self.saved_note)
        layout.addStretch(1)
        self._saved_form = self.form_values()
        return page

    def set_autostart(self, on: bool) -> None:
        if self.backend.set_autostart(on):
            return
        assert self.autostart is not None
        self.autostart.blockSignals(True)  # Windows said no: show what is really set
        self.autostart.setChecked(bool(self.backend.autostart()))
        self.autostart.blockSignals(False)
        QMessageBox.warning(self, APP_NAME, "Windows did not allow that change. Try again later.")

    def settings_changed(self) -> bool:
        return self.form_values() != self._saved_form

    def discard_settings(self) -> None:
        """Put the form back to what is saved."""
        values = settings_file.current(self.backend.config_path)
        for name, widget in self.inputs.items():
            value = values.get(name, "")
            if isinstance(widget, QCheckBox):
                widget.setChecked(value == "true")
            elif name == "ARMREST_HUD_SCREEN_INDEX" and isinstance(widget, QComboBox):
                show_screen(widget, value)
            elif isinstance(widget, QComboBox):
                show_choice(widget, value)
            elif isinstance(widget, QDoubleSpinBox):
                widget.setValue(number(value, settings_file.BY_NAME[name].default))
            elif isinstance(widget, QLineEdit):
                widget.setText(value)
        for label in self.errors.values():
            label.hide()
        self.saved_note.setText("")
        self._saved_form = self.form_values()

    def _leave_settings(self) -> bool:
        """Leaving the Settings page (or closing the window) with changes not saved: ask
        first. False keeps the user where they are."""
        if PAGES[self.stack.currentIndex()] != "Settings" or not self.settings_changed():
            return True
        answer = QMessageBox.question(
            self,
            APP_NAME,
            "Save your changes to Settings? Saving restarts the app.",
            QMessageBox.StandardButton.Save
            | QMessageBox.StandardButton.Discard
            | QMessageBox.StandardButton.Cancel,
            QMessageBox.StandardButton.Save,
        )
        if answer == QMessageBox.StandardButton.Save:
            self.save_settings()
            return not self.settings_changed()  # a problem in the form keeps them here
        if answer == QMessageBox.StandardButton.Discard:
            self.discard_settings()
            return True
        return False

    def _input(self, field: settings_file.Field, value: str) -> QWidget:
        if field.kind == "bool":
            check = QCheckBox()
            check.setChecked(value == "true")
            return check
        if field.name == "ARMREST_HUD_SCREEN_INDEX":
            combo = QComboBox()
            show_screen(combo, value)
            return combo
        if field.kind == "choice":
            combo = QComboBox()
            for v, text in field.choices:
                combo.addItem(text, v)
            show_choice(combo, value)
            return combo
        if field.kind == "number":
            spin = QDoubleSpinBox()
            spin.setDecimals(0)
            spin.setButtonSymbols(
                QDoubleSpinBox.ButtonSymbols.NoButtons
            )  # typed, or with the arrows
            if field.unit:
                spin.setSuffix(f" {field.unit}")
            spin.setRange(field.minimum or 0, field.maximum or 1e6)
            spin.setValue(number(value, field.default))
            return spin
        edit = QLineEdit(value)
        if field.kind == "secret":
            edit.setEchoMode(QLineEdit.EchoMode.Password)
            edit.setPlaceholderText("not set")
        return edit

    def form_values(self) -> dict[str, str]:
        out: dict[str, str] = {}
        for name, widget in self.inputs.items():
            if isinstance(widget, QCheckBox):
                out[name] = "true" if widget.isChecked() else "false"
            elif isinstance(widget, QComboBox):
                out[name] = str(widget.currentData())
            elif isinstance(widget, QDoubleSpinBox):
                out[name] = str(int(widget.value()))
            elif isinstance(widget, QLineEdit):
                out[name] = widget.text().strip()
        return out

    def save_settings(self, *, restart: bool = True) -> list[str]:
        values = self.form_values()
        problems = {n: settings_file.validate(n, v) for n, v in values.items() if v}
        for name, label in self.errors.items():
            problem = problems.get(name)
            label.setText(problem or "")
            label.setVisible(bool(problem))
        if any(problems.values()):
            self.saved_note.setText("Fix the highlighted settings first.")
            return []
        try:
            changed = settings_file.save(self.backend.config_path, values)
        except OSError as exc:
            self.saved_note.setText(f"Windows would not let {APP_NAME} save this: {exc.strerror}.")
            return []
        self._saved_form = values
        if not changed:
            self.saved_note.setText("Nothing changed.")
            return []
        self.saved_note.setText("Saved. Restarting the app...")
        if restart:
            QTimer.singleShot(300, self.backend.restart)
        return changed

    # ------------------------------------------------------------------ licence

    def _licence_page(self) -> QWidget:
        page, layout = _page("Licence")
        self._licence_note = _label("", "muted")
        self._licence_text = _label("")
        self._licence_text.setStyleSheet("font-size: 12pt;")
        self._licence_text.setObjectName("licence")
        card = QFrame()
        card.setObjectName("card")
        about = QVBoxLayout(card)
        about.setContentsMargins(18, 16, 18, 16)
        about.addWidget(self._licence_text)
        self._licence_more = _label("", "muted")
        about.addWidget(self._licence_more)
        layout.addWidget(card)
        self.buy_button = _button(f"Buy {APP_NAME}", "primary")
        self.buy_button.clicked.connect(lambda: self._licence_note.setText(self.backend.buy()))
        row = QHBoxLayout()
        row.addWidget(self.buy_button)
        row.addStretch(1)
        layout.addLayout(row)
        self._key_box = QFrame()
        self._key_box.setObjectName("card")
        key_layout = QVBoxLayout(self._key_box)
        key_layout.addWidget(_label("Have a licence key? Paste it here."))
        key_row = QHBoxLayout()
        self.key_input = QLineEdit()
        self.key_input.setAccessibleName("Licence key")
        self.key_input.setPlaceholderText("ARMREST1....")
        key_row.addWidget(self.key_input, 1)
        activate = _button("Activate")
        activate.clicked.connect(lambda: self.activate_key())
        key_row.addWidget(activate)
        key_layout.addLayout(key_row)
        layout.addWidget(self._key_box)
        layout.addWidget(self._licence_note)
        layout.addStretch(1)
        return page

    def show_licence(self) -> None:
        lic = self.backend.licence()
        if lic.status == "active":
            who = f" to {lic.holder}" if lic.holder else ""
            text = {
                "dev": "Developer build: always licensed.",
                "preview": f"This {APP_NAME} preview is free.",
            }.get(lic.source, f"{APP_NAME} is licensed{who}. Thank you!")
        elif lic.status == "trial":
            text = f"Free trial: {lic.days_left} day{'s' if lic.days_left != 1 else ''} left."
        else:
            text = "Your free trial has ended. Buy a licence to keep using your phones as a remote."
        self._licence_text.setText(text)
        self._licence_more.setText(
            "Everything is unlocked: no licence or trial before version 1.0."
            if lic.source == "preview"
            else f"One key works for {APP_NAME} on this PC and in the browser extension."
        )
        self._licence_more.setVisible(lic.source == "preview" or not self.backend.uses_store())
        self.buy_button.setVisible(lic.status != "active")
        self._key_box.setVisible(
            not self.backend.uses_store() and lic.source not in ("key", "preview")
        )

    def activate_key(self) -> bool:
        try:
            ok = self.backend.enter_key(self.key_input.text())
        except OSError:
            self._licence_note.setText(
                "The key could not be saved: another program is using the file. Try again."
            )
            return False
        self._licence_note.setText(
            "Activated. Thank you!" if ok else "That key is not valid. Check it was pasted whole."
        )
        if ok:
            self.key_input.clear()
            self.show_licence()
        return ok

    # ------------------------------------------------------------------ help

    def _help_page(self) -> QWidget:
        b = self.backend
        build = "Microsoft Store" if b.channel == "store" else b.channel
        page, layout = _page("Help", f"{APP_NAME} {b.version} ({build})")

        def row(what: str, about: str, button: QPushButton) -> None:
            card = QFrame()
            card.setObjectName("item")
            line = QHBoxLayout(card)
            line.setContentsMargins(16, 12, 12, 12)
            line.setSpacing(16)
            words = QVBoxLayout()
            words.setSpacing(2)
            words.addWidget(_label(what))
            words.addWidget(_label(about, "muted"))
            line.addLayout(words, 1)
            line.addWidget(button)
            layout.addWidget(card)

        for what, about, text, action in (
            (
                "Something not working?",
                "Answers to common problems, and how to reach us.",
                "Get help",
                lambda: b.open_url(SUPPORT_URL),
            ),
            (
                "Diagnostics file",
                "What support needs to find a fault. Nothing private is in it.",
                "Save file",
                self.save_diagnostics,
            ),
        ):
            button = _button(text)
            button.setAccessibleName(f"{text}: {what}")
            button.clicked.connect(lambda _=False, a=action: a())
            row(what, about, button)
        self._help_note = _label("", "muted")
        layout.addWidget(self._help_note)
        layout.addWidget(_label("Your data", "section"))
        delete = _button("Delete my cloud data", "danger")
        delete.clicked.connect(lambda: self.delete_cloud())
        row(
            "Kept on this PC",
            "Your settings and paired phones. The cloud relay only keeps this TV's room and its "
            "phones, so they can reach it from anywhere.",
            delete,
        )
        layout.addWidget(_label("The small print", "section"))
        links = QHBoxLayout()
        links.setSpacing(10)
        for text, action in (
            ("Privacy policy", lambda: b.open_url(PRIVACY_URL)),
            ("Terms", lambda: b.open_url(TERMS_URL)),
            ("Third-party licences", self.open_notices),
        ):
            button = _button(text, "chip")
            button.clicked.connect(lambda _=False, a=action: a())
            links.addWidget(button)
        links.addStretch(1)
        layout.addLayout(links)
        layout.addStretch(1)
        return page

    def save_diagnostics(self) -> Path:
        folder = Path.home() / "Documents"
        folder = folder if folder.is_dir() else Path.home()
        path = folder / f"{APP_NAME}-diagnostics-{dt.datetime.now():%Y%m%d-%H%M}.txt"
        text = self.backend.diagnostics()
        clipboard = QGuiApplication.clipboard()
        if clipboard is not None:
            clipboard.setText(text)
        try:
            path.write_text(text, encoding="utf-8")
        except OSError:  # Windows can keep apps out of Documents ("controlled folder access")
            self._help_note.setText(
                f"{folder} could not be written to. The text is copied: paste it into your message."
            )
            return path
        self._help_note.setText(f"Saved to {path} and copied. Nothing private is in it.")
        return path

    def open_notices(self) -> None:
        path = self.backend.notices_path()
        if path is None:
            self._help_note.setText(
                "The licence list is in THIRD_PARTY_NOTICES.txt in the app folder."
            )
        else:
            self.backend.open_url(path.as_uri())

    def delete_cloud(self, *, confirm: bool = True) -> None:
        if confirm and not _confirm(
            self,
            "Delete cloud data",
            "Delete this TV's room and its phones from the cloud relay? Every phone has to "
            "scan a new QR code afterwards. Settings on this PC are kept.",
        ):
            return
        self._help_note.setText("Deleting...")

        def done(problem: str | None) -> None:
            self._help_note.setText(
                f"Could not delete: {problem}"
                if problem
                else "Deleted. Restarting with a new room..."
            )

        spawn(
            self.backend.delete_cloud(),
            done,
            lambda: done("something went wrong. Check the internet connection and try again."),
        )


def _ago(when: float) -> str:
    minutes = int(max(0.0, time.time() - when) // 60)
    if minutes < 1:
        return "just now"
    if minutes < 60:
        return f"{minutes} min ago"
    if minutes < 48 * 60:
        return f"{minutes // 60} h ago"
    return f"{minutes // 1440} days ago"
