"""Qt widgets with the behaviour the Control Center needs and Qt does not give by default."""

from __future__ import annotations

import time

from PySide6.QtCore import QEvent, QObject, Qt, QTimer, Signal
from PySide6.QtGui import QFocusEvent, QKeyEvent, QMouseEvent, QWheelEvent
from PySide6.QtWidgets import QListWidget, QSlider, QStyle, QStyleOptionSlider, QWidget

KEYS_SETTLE_MS = 250  # several arrow presses are one choice
HOLD_S = 1.5  # after a choice, the room's older value may still arrive


class PageList(QListWidget):
    """The sidebar. Its focus ring shows for the keyboard only: the chosen page is already lit."""

    def _by_keys(self, on: bool) -> None:
        if bool(self.property("keys")) != on:
            self.setProperty("keys", on)
            self.style().unpolish(self)
            self.style().polish(self)

    def focusInEvent(self, event: QFocusEvent) -> None:  # noqa: N802 - Qt API
        reasons = (Qt.FocusReason.TabFocusReason, Qt.FocusReason.BacktabFocusReason)
        self._by_keys(event.reason() in reasons)
        super().focusInEvent(event)

    def keyPressEvent(self, event: QKeyEvent) -> None:  # noqa: N802 - Qt API
        self._by_keys(True)
        super().keyPressEvent(event)

    def mousePressEvent(self, event: QMouseEvent) -> None:  # noqa: N802 - Qt API
        self._by_keys(False)
        super().mousePressEvent(event)


class ChoiceSlider(QSlider):
    """A slider the user sets by dragging, clicking anywhere on the track, or the keyboard.

    ``chosen`` carries the value once the user has settled on it. ``show_value`` displays what the
    TV reports: it never counts as a choice, and waits while the user is choosing."""

    chosen = Signal(int)

    def __init__(self, name: str, parent: QWidget | None = None) -> None:
        super().__init__(Qt.Orientation.Horizontal, parent)
        self.setAccessibleName(name)
        self._showing = False
        self._held_until = 0.0
        self._settle = QTimer(self)
        self._settle.setSingleShot(True)
        self._settle.setInterval(KEYS_SETTLE_MS)
        self._settle.timeout.connect(self._choose)
        self.valueChanged.connect(self._changed)
        self.sliderReleased.connect(self._choose)

    def busy(self) -> bool:
        return self.isSliderDown() or self._settle.isActive() or time.monotonic() < self._held_until

    def release_hold(self) -> None:
        self._held_until = 0.0

    def show_value(self, value: int) -> None:
        if self.busy():
            return
        self._showing = True
        self.setValue(value)
        self._showing = False

    def _changed(self, _value: int) -> None:
        if not self._showing and not self.isSliderDown():
            self._settle.start()

    def _choose(self) -> None:
        self._settle.stop()
        self._held_until = time.monotonic() + HOLD_S
        self.chosen.emit(self.value())

    # Qt moves one page step for a click on the track; people expect it to go there

    def _value_at(self, x: float) -> int:
        option = QStyleOptionSlider()
        self.initStyleOption(option)
        handle = self.style().subControlRect(
            QStyle.ComplexControl.CC_Slider, option, QStyle.SubControl.SC_SliderHandle, self
        )
        room = max(1, self.width() - handle.width())
        return QStyle.sliderValueFromPosition(
            self.minimum(), self.maximum(), round(x - handle.width() / 2), room
        )

    def mousePressEvent(self, event: QMouseEvent) -> None:  # noqa: N802 - Qt API
        if event.button() != Qt.MouseButton.LeftButton:
            event.ignore()
            return
        self.setSliderDown(True)
        self.setSliderPosition(self._value_at(event.position().x()))
        event.accept()

    def mouseMoveEvent(self, event: QMouseEvent) -> None:  # noqa: N802 - Qt API
        if self.isSliderDown():
            self.setSliderPosition(self._value_at(event.position().x()))

    def mouseReleaseEvent(self, event: QMouseEvent) -> None:  # noqa: N802 - Qt API
        if event.button() == Qt.MouseButton.LeftButton and self.isSliderDown():
            self.setSliderDown(False)  # emits sliderReleased

    def wheelEvent(self, event: QWheelEvent) -> None:  # noqa: N802 - Qt API
        event.ignore()  # scrolling the page must not change the volume


class WheelGuard(QObject):
    """Lets the page scroll when the pointer passes over a list or number box."""

    def eventFilter(self, watched: QObject, event: QEvent) -> bool:  # noqa: N802 - Qt API
        if event.type() == QEvent.Type.Wheel:
            event.ignore()
            return True
        return super().eventFilter(watched, event)
