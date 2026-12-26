"""The welcome wizard shown on a fresh install (plan 5G): five short steps, all skippable."""

from __future__ import annotations

import logging
import sys
from collections.abc import Callable

from PySide6.QtCore import QEasingCurve, QPointF, QRectF, Qt, QTimer, QVariantAnimation
from PySide6.QtGui import QColor, QPainter, QPixmap, QRadialGradient
from PySide6.QtWidgets import (
    QButtonGroup,
    QCheckBox,
    QComboBox,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QPushButton,
    QRadioButton,
    QVBoxLayout,
    QWizard,
    QWizardPage,
)

from brand import APP_NAME, GEMINI_KEY_URL, TAGLINE
from control import settings_file
from control.icons import icon_pixmap
from control.qt_common import STYLE, ControlBackend, app_icon, qr_pixmap, show_screen, spawn
from control.room import Room
from design import ACCENT, BAD, GOOD, INK
from look import load_fonts

log = logging.getLogger(__name__)


def _text(text: str, muted: bool = False) -> QLabel:
    label = QLabel(text)
    label.setTextFormat(Qt.TextFormat.PlainText)  # a phone's name is no HTML
    label.setWordWrap(True)
    if muted:
        label.setObjectName("muted")
    return label


def _browser() -> str:
    if sys.platform == "darwin":
        from config import get_settings
        from macos.browsers import browser_name

        return browser_name(get_settings().edge_path)
    return "Microsoft Edge"


def _page(title: str, subtitle: str) -> tuple[QWizardPage, QVBoxLayout]:
    """A page with a large title, a line under it, and the layout to fill."""
    page = QWizardPage()
    page.setAttribute(Qt.WidgetAttribute.WA_StyledBackground)  # or the lamplight is not painted
    page.setAccessibleName(title)
    layout = QVBoxLayout(page)
    layout.setContentsMargins(36, 28, 36, 12)
    layout.setSpacing(12)
    step = QLabel()  # "Step 2 of 5", once the wizard knows how many there are
    step.setObjectName("step")
    layout.addWidget(step)
    heading = _text(title)
    heading.setObjectName("title")
    layout.addWidget(heading)
    under = _text(subtitle, muted=True)
    under.setObjectName("subtitle")
    layout.addWidget(under)
    layout.addSpacing(10)
    return page, layout


class WelcomeWizard(QWizard):
    def __init__(self, backend: ControlBackend, on_finished: Callable[[], None]) -> None:
        super().__init__()
        self.backend = backend
        self._on_finished = on_finished
        self.setWindowTitle(f"Welcome to {APP_NAME}")
        self.setWindowIcon(app_icon())
        self.setWizardStyle(QWizard.WizardStyle.ModernStyle)
        for which, text in (
            (QWizard.WizardButton.BackButton, "Back"),
            (QWizard.WizardButton.NextButton, "Next"),
            (QWizard.WizardButton.CancelButton, "Set up later"),
        ):
            self.setButtonText(which, text)
        self.button(QWizard.WizardButton.NextButton).setProperty("lead", True)  # Qt keeps its names
        for last in (QWizard.WizardButton.NextButton, QWizard.WizardButton.FinishButton):
            self.button(last).setProperty("last", True)
        self.button(QWizard.WizardButton.CancelButton).setProperty("quiet", True)
        load_fonts()
        self.setStyleSheet(STYLE)
        self.setButtonLayout(  # leaving is on the far side, away from Next
            [
                QWizard.WizardButton.CancelButton,
                QWizard.WizardButton.Stretch,
                QWizard.WizardButton.BackButton,
                QWizard.WizardButton.NextButton,
                QWizard.WizardButton.FinishButton,
            ]
        )
        self.setOption(QWizard.WizardOption.NoBackButtonOnStartPage)
        self.setOption(QWizard.WizardOption.NoCancelButtonOnLastPage)  # Finish is right there
        self.room = Room()
        self.setSideWidget(self.room)
        self.resize(880, 560)
        self._paired_at_start = len(backend.devices())
        self._celebrated = False
        mac = [self._mac_access()] if sys.platform == "darwin" else []
        for page in (
            self._welcome(),
            *mac,
            self._streaming(),
            self._brain(),
            self._privacy(),
            self._pair(),
        ):
            number = self.addPage(page)
            if page in mac:
                self._login_page = number
        ids = self.pageIds()
        for number, page_id in enumerate(ids, 1):
            step = self.page(page_id).findChild(QLabel, "step")
            if step is not None:
                step.setText(f"Step {number} of {len(ids)}")
        frame = self.page(ids[0]).parentWidget()
        if frame is not None and (inside := frame.layout()) is not None:
            inside.setContentsMargins(0, 0, 0, 0)  # the lamplight reaches the window's edge
        self.currentIdChanged.connect(self._light_room)
        self._show_finish(paired=False)
        self.finished.connect(lambda _code: self.finish_setup())

    def _show_finish(self, *, paired: bool) -> None:
        """Bright, and called Finish, once there is something finished."""
        self.setButtonText(QWizard.WizardButton.FinishButton, "Finish" if paired else "Pair later")
        button = self.button(QWizard.WizardButton.FinishButton)
        button.setProperty("lead", paired)
        button.style().unpolish(button)
        button.style().polish(button)

    def _light_room(self, page_id: int) -> None:
        ids = self.pageIds()
        if page_id not in ids:
            return  # -1: closing
        behind = ids.index(page_id) / max(1, len(ids) - 1)
        self.room.show_done(1.0 if self._celebrated else 0.2 + 0.55 * behind)

    # ------------------------------------------------------------------ pages

    def _welcome(self) -> QWizardPage:
        page, layout = _page(f"Welcome to {APP_NAME}", TAGLINE)
        layout.addWidget(
            _text(
                f"{APP_NAME} turns any phone into a remote for this PC: voice, buttons, a touchpad "
                "and a keyboard, from the sofa or from anywhere. No accounts, no Wi-Fi setup. "
                "This takes about two minutes."
            )
        )
        layout.addWidget(_text("Which screen is your TV?"))
        self.screen_choice = QComboBox()
        current = settings_file.current(self.backend.config_path)["ARMREST_HUD_SCREEN_INDEX"]
        show_screen(self.screen_choice, current)
        layout.addWidget(self.screen_choice)
        layout.addStretch(1)
        return page

    def _mac_access(self) -> QWizardPage:
        """A Mac: the Accessibility permission (input) and starting at login."""
        from macos import login_item
        from macos.permissions import accessibility_trusted

        page, layout = _page(
            "Let your phone use this Mac",
            "macOS asks once. You can change it later in System Settings.",
        )
        layout.addWidget(
            _text(
                f"To move the pointer, type and press keys from your phone, {APP_NAME} needs the "
                "Accessibility permission. It only acts when one of your paired phones asks, "
                "and it never reads what is on the screen to send anywhere."
            )
        )
        button = QPushButton("Allow in System Settings")
        button.setAccessibleDescription("Opens the Accessibility list, where you switch Armrest on")
        self.access_note = _text("", muted=True)
        self.access_note.setAccessibleName("Accessibility permission status")

        def refresh() -> None:
            ok = accessibility_trusted()
            button.setVisible(not ok)
            self.access_note.setText(
                "Allowed. The touchpad and keyboard will work."
                if ok
                else "Not allowed yet. Switch Armrest on in the list, then come back here. "
                "Buttons and voice work without it."
            )

        def allow() -> None:
            self.backend.allow_accessibility()
            refresh()

        button.clicked.connect(allow)
        row = QHBoxLayout()
        row.addWidget(button)
        row.addStretch(1)
        layout.addLayout(row)
        layout.addWidget(self.access_note)
        self.start_at_login = QCheckBox(f"Start {APP_NAME} when I log in")
        self.start_at_login.setChecked(True)
        layout.addWidget(self.start_at_login)
        self._login_item = login_item
        timer = QTimer(page)
        timer.setInterval(1000)  # the switch is flipped in System Settings: follow it live
        timer.timeout.connect(refresh)
        timer.start()
        refresh()
        layout.addStretch(1)
        return page

    def _streaming(self) -> QWizardPage:
        page, layout = _page(
            "Sign in to your streaming sites",
            f"{APP_NAME} plays things in its own {_browser()} window on the TV.",
        )
        layout.addWidget(
            _text(
                "Open the TV browser and sign in to the sites you watch (YouTube, Netflix, "
                "Spotify...). You only do this once: the sign-ins are kept."
            )
        )
        button = QPushButton("Open the TV browser")
        self.browser_note = _text("", muted=True)
        button.clicked.connect(
            lambda: spawn(
                self.backend.open_browser(),
                lambda ok: self.browser_note.setText(
                    f"{_browser()} is open on the TV. Sign in there, then come back here."
                    if ok
                    else f"{_browser()} did not start. Is it installed?"
                ),
                lambda: self.browser_note.setText(f"{_browser()} did not start. Try again."),
            )
        )
        row = QHBoxLayout()
        row.addWidget(button)
        row.addStretch(1)
        layout.addLayout(row)
        layout.addWidget(self.browser_note)
        layout.addStretch(1)
        return page

    def _brain(self) -> QWizardPage:
        page, layout = _page(
            "Talk to it in your own words",
            "Buttons and short commands (\u201cpause\u201d, \u201cplay lofi\u201d) work right "
            "away. To understand anything you say, it needs the help of an AI. It's free.",
        )
        self.brain_group = QButtonGroup(page)
        self.brain_note = _text("", muted=True)
        self.use_gemini = QRadioButton("Use Google's (free, quick, needs a Google account)")
        self.use_local = QRadioButton("Use one on this PC (private, a 2-8 GB download)")
        self.use_none = QRadioButton("Not now (add it any time in Settings)")
        for i, radio in enumerate((self.use_gemini, self.use_local, self.use_none)):
            self.brain_group.addButton(radio, i)
            layout.addWidget(radio)
            if radio is self.use_gemini:
                row = QHBoxLayout()
                row.setContentsMargins(28, 0, 0, 6)
                self.gemini_key = QLineEdit()
                self.gemini_key.setEchoMode(QLineEdit.EchoMode.Password)
                self.gemini_key.setPlaceholderText("2. Paste it here")
                get = QPushButton("1. Copy a free key from Google")
                get.clicked.connect(lambda: self.backend.open_url(GEMINI_KEY_URL))
                row.addWidget(get)
                row.addWidget(self.gemini_key, 1)
                layout.addLayout(row)
            if radio is self.use_local:
                row = QHBoxLayout()
                row.setContentsMargins(28, 0, 0, 6)
                self.download_button = QPushButton("Start the download")
                self.download_button.clicked.connect(
                    lambda: self.brain_note.setText(self.backend.brain_setup())
                )
                self.download_button.setEnabled(False)
                radio.toggled.connect(self.download_button.setEnabled)
                row.addWidget(self.download_button)
                row.addStretch(1)
                layout.addLayout(row)
        existing = settings_file.current(self.backend.config_path)["ARMREST_GEMINI_API_KEY"]
        self.gemini_key.setText(existing)
        (self.use_gemini if existing else self.use_none).setChecked(True)
        layout.addWidget(self.brain_note)
        self.key_problem = _text("")
        self.key_problem.setStyleSheet(f"color: {BAD};")
        self.key_problem.setVisible(False)
        layout.addWidget(self.key_problem)
        self.gemini_key.textEdited.connect(self._key_edited)
        self.brain_group.buttonClicked.connect(lambda _b: self.key_problem.setVisible(False))
        layout.addStretch(1)
        self._brain_page = page
        return page

    def _key_edited(self, text: str) -> None:
        self.key_problem.setVisible(False)
        if text.strip():
            self.use_gemini.setChecked(True)  # whoever pastes a key wants it used

    def validateCurrentPage(self) -> bool:  # noqa: N802 - Qt's name
        """Next on the AI step: a key that is missing or cut short is said now, not discovered
        weeks later when a spoken command fails."""
        if self.currentPage() is self._brain_page and self.use_gemini.isChecked():
            key = self.gemini_key.text().strip()
            problem = (
                settings_file.validate("ARMREST_GEMINI_API_KEY", key)
                if key
                else "Paste your key here, or choose Not now."
            )
            if problem:
                self.key_problem.setText(problem)
                self.key_problem.setVisible(True)
                self.gemini_key.setFocus()
                return False
        return bool(super().validateCurrentPage())

    def _privacy(self) -> QWizardPage:
        page, layout = _page(
            "Your privacy", "Both are optional and can be changed later in Settings."
        )
        values = settings_file.current(self.backend.config_path)
        self.crash_reports = QCheckBox(
            "Send anonymous crash reports (only the error, never names or what you watch)"
        )
        self.crash_reports.setChecked(values["ARMREST_CRASH_REPORTS"] == "true")
        layout.addWidget(self.crash_reports)
        self.update_check = QCheckBox("Tell me when a new version is out")
        self.update_check.setChecked(values["ARMREST_UPDATE_CHECK"] == "true")
        self.update_check.setVisible(self.backend.channel != "store")
        layout.addWidget(self.update_check)
        layout.addStretch(1)
        return page

    def _pair(self) -> QWizardPage:
        page, outer = self._pair_page, _ = _page(
            "Pair your phone", "Scan the code with your phone's camera and open the link."
        )
        layout = QHBoxLayout()
        layout.setSpacing(24)
        outer.addLayout(layout)
        outer.addStretch(1)
        self.qr = QLabel()
        self.qr.setFixedSize(240, 240)
        self._qr_url: str | None = None
        self._draw_qr()
        layout.addWidget(self.qr)
        side = QVBoxLayout()
        self.pair_who = _text(
            "The first phone is yours. Friends can scan it too: they join as guests, with "
            "playback, volume, tabs and voice."
        )
        side.addWidget(self.pair_who)
        self.pair_note = _text("Waiting for a phone...", muted=True)
        side.addWidget(self.pair_note)
        side.addStretch(1)
        layout.addLayout(side, 1)
        self._pair_timer = QTimer(page)
        self._pair_timer.setInterval(1000)
        self._pair_timer.timeout.connect(self.check_paired)
        self._pair_timer.start()
        return page

    def _draw_qr(self) -> None:
        """The code of now: a new one from the tray, or the Wi-Fi address while the internet is
        down, replaces the one on screen."""
        url = self.backend.pairing_url()
        if url and url != self._qr_url:
            self._qr_url = url
            self.qr.setPixmap(qr_pixmap(url, 240))

    def check_paired(self) -> bool:
        if not self._celebrated:
            self._draw_qr()
        devices = self.backend.devices()
        if len(devices) > self._paired_at_start:
            if not self._celebrated:
                self._celebrated = True
                name = devices[-1].name or "your phone"
                for part, words in (
                    ("title", "You're all set"),
                    ("subtitle", f"{name} is now a remote for this PC."),
                ):
                    label = self._pair_page.findChild(QLabel, part)
                    if label is not None:
                        label.setText(words)
                self.pair_who.setText(
                    "Friends can join any time: the code is under Phones in this app, and they "
                    "come in as guests."
                )
                self.pair_note.setText("Try it: say \u201cplay lofi on YouTube\u201d.")
                self.pair_note.setStyleSheet(f"color: {GOOD}; font-size: 14pt; font-weight: 600;")
                self._celebrate()
                self._show_finish(paired=True)
                self.room.show_done(1.0)
            return True
        return False

    def _celebrate(self) -> None:
        """The moment it works: the code makes way for a lit tick that settles in."""
        side = self.qr.width()

        def draw(grown: object) -> None:
            d = side * 0.62 * float(str(grown))
            pix = QPixmap(side * 2, side * 2)
            pix.setDevicePixelRatio(2)
            pix.fill(Qt.GlobalColor.transparent)
            p = QPainter(pix)
            p.setRenderHint(QPainter.RenderHint.Antialiasing)
            p.setPen(Qt.PenStyle.NoPen)
            glow = QRadialGradient(QPointF(side / 2, side / 2), side / 2)
            lamp = QColor(ACCENT)
            for at, alpha in ((0.0, 90), (1.0, 0)):
                lamp.setAlpha(alpha)
                glow.setColorAt(at, lamp)
            p.setBrush(glow)
            p.drawEllipse(QRectF(0, 0, side, side))
            p.setBrush(QColor(ACCENT))
            p.drawEllipse(QRectF((side - d) / 2, (side - d) / 2, d, d))
            tick = d * 0.62
            p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
            at_ = QRectF((side - tick) / 2, (side - tick) / 2, tick, tick)
            source = icon_pixmap("check", INK, 96)
            p.drawPixmap(at_, source, QRectF(source.rect()))
            p.end()
            self.qr.setPixmap(pix)

        self.qr.setAccessibleName("Paired")
        self._pop = QVariantAnimation(self)
        self._pop.setStartValue(0.7)
        self._pop.setEndValue(1.0)
        self._pop.setDuration(420)
        self._pop.setEasingCurve(QEasingCurve.Type.OutBack)
        self._pop.valueChanged.connect(draw)
        self._pop.start()

    # ------------------------------------------------------------------ finish

    def choices(self) -> dict[str, str]:
        out = {
            "ARMREST_HUD_SCREEN_INDEX": str(self.screen_choice.currentData()),
            "ARMREST_CRASH_REPORTS": "true" if self.crash_reports.isChecked() else "false",
        }
        if self.backend.channel != "store":
            out["ARMREST_UPDATE_CHECK"] = "true" if self.update_check.isChecked() else "false"
        key = self.gemini_key.text().strip()
        if (
            self.use_gemini.isChecked()
            and key
            and settings_file.validate("ARMREST_GEMINI_API_KEY", key) is None
        ):
            out["ARMREST_GEMINI_API_KEY"] = key
        return out

    def finish_setup(self) -> list[str]:
        """Save what was chosen (also when the wizard is closed early), then restart if needed."""
        self._pair_timer.stop()
        if sys.platform == "darwin" and self.hasVisitedPage(self._login_page):  # seen, so chosen
            self._login_item.set_enabled(self.start_at_login.isChecked())
        try:
            changed = settings_file.save(self.backend.config_path, self.choices())
        except OSError:  # the app works without; Settings says why when tried there
            log.warning("the setup choices could not be saved", exc_info=True)
            changed = []
        self._on_finished()
        if changed:
            QTimer.singleShot(300, self.backend.restart)
        return changed
