"""The picture beside the setup's steps, and on the Status page: a dark living room that lights up
as they are done, first the lamp, then the TV, and the phone when it is paired. Drawn from
assets/room.svg, and lying down (the whole of it, for the Status page) from room-wide.svg."""

from __future__ import annotations

from PySide6.QtCore import QByteArray, QEasingCurve, QRectF, QVariantAnimation
from PySide6.QtGui import QPainter, QPainterPath, QPaintEvent
from PySide6.QtSvg import QSvgRenderer
from PySide6.QtWidgets import QWidget

from design import RADIUS_BED, RADIUS_CARD
from look import asset

WIDTH = 240
WIDE_GAP = 18
PARTS = ("lamp", "tv", "phone")
DIM = 0.12  # switched off, but there


def drawing(lit: dict[str, float], file: str = "room.svg") -> bytes:
    svg = asset(file).read_text(encoding="utf-8")
    for part in PARTS:
        svg = svg.replace(f'"{{{part}}}"', f'"{lit.get(part, DIM):.3f}"')
    return svg.encode()


def lights(done: float) -> dict[str, float]:
    """How brightly each part is lit when this share (0 to 1) of the setup is behind you."""
    begins = {"lamp": 0.0, "tv": 0.3, "phone": 0.8}
    return {p: DIM + (1 - DIM) * min(1.0, max(0.0, (done - begins[p]) / 0.2)) for p in PARTS}


class Room(QWidget):
    def __init__(self, *, wide: bool = False) -> None:
        super().__init__()
        self._wide = wide
        if not wide:
            self.setFixedWidth(WIDTH)
        self.setAccessibleName("")  # a picture: the steps say it all in words
        self._done = 0.0
        self._svg = QSvgRenderer(self)
        self._fade = QVariantAnimation(self)
        self._fade.setDuration(520)
        self._fade.setEasingCurve(QEasingCurve.Type.OutCubic)
        self._fade.valueChanged.connect(self._light)
        self._light(0.0)

    def show_done(self, share: float, *, at_once: bool = False) -> None:
        self._fade.stop()
        if at_once or not self.isVisible():
            self._light(share)
            return
        self._fade.setStartValue(self._done)
        self._fade.setEndValue(share)
        self._fade.start()

    def _light(self, share: object) -> None:
        self._done = float(str(share))
        file = "room-wide.svg" if self._wide else "room.svg"
        self._svg.load(QByteArray(drawing(lights(self._done), file)))
        self.update()

    def paintEvent(self, _event: QPaintEvent) -> None:  # noqa: N802 - Qt API
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        frame = QPainterPath()
        size = self._svg.viewBoxF().size()
        if self._wide:  # all of it, at the end of its card; the light goes on to the card's edge
            edge = QRectF(self.rect())
            frame.addRoundedRect(edge.adjusted(-2 * RADIUS_CARD, 0, 0, 0), RADIUS_CARD, RADIUS_CARD)
            painter.setClipPath(frame)
            w = float(self.width() - 2 * WIDE_GAP)
            h = w * size.height() / size.width()
            self._svg.render(painter, QRectF(WIDE_GAP, (self.height() - h) / 2, w, h))
            painter.end()
            return
        frame.addRoundedRect(QRectF(self.rect()), RADIUS_BED, RADIUS_BED)
        painter.setClipPath(frame)
        scale = max(self.width() / size.width(), self.height() / size.height())
        w, h = size.width() * scale, size.height() * scale
        # cover the panel; what is cut off is wall above the TV, never the phone
        self._svg.render(painter, QRectF((self.width() - w) / 2, self.height() - h, w, h))
        painter.end()
