"""The app's own typeface for the PC window and the TV overlay, from the files it ships with.

The colours and sizes are in design.py, generated from shared/design/tokens.json."""

from __future__ import annotations

import logging
from pathlib import Path

from PySide6.QtCore import QRectF, Qt
from PySide6.QtGui import QColor, QFont, QFontDatabase, QPainter

from config import resource_root
from design import ACCENT, CANVAS, FONT, INK

log = logging.getLogger(__name__)

ASSETS = resource_root() / "pc-daemon" / "assets"
# Used if the files are missing (and for letters the typeface does not have)
FALLBACK = ("Segoe UI Variable Text", "Segoe UI", "-apple-system", "Helvetica Neue")
FAMILIES = (FONT, *FALLBACK)


def asset(name: str) -> Path:
    return ASSETS / name


def load_fonts() -> None:
    """Make the typeface known to Qt. Needs a QApplication; later calls cost nothing."""
    if FONT in QFontDatabase.families():
        return
    for file in sorted((ASSETS / "fonts").glob("*.ttf")):
        if QFontDatabase.addApplicationFont(str(file)) < 0:
            log.warning("could not load the typeface file %s", file.name)


def paint_mark(p: QPainter, x: float, y: float, size: float) -> None:
    """The Armrest tile, as scripts/make_icons.py draws it: a lamp-lit remote on a dark room."""
    p.save()
    p.translate(x, y)
    p.setPen(Qt.PenStyle.NoPen)
    p.setBrush(QColor(CANVAS))
    p.drawRoundedRect(QRectF(0, 0, size, size), size * 0.225, size * 0.225)
    h = size * 0.74
    w = h * 0.54
    cx, y0 = size / 2, (size - h) / 2
    p.setBrush(QColor(ACCENT))
    p.drawRoundedRect(QRectF(cx - w / 2, y0, w, h), w * 0.3, w * 0.3)
    p.setBrush(QColor(INK))
    r = w * 0.24
    p.drawEllipse(QRectF(cx - r, y0 + h * 0.27 - r, 2 * r, 2 * r))
    r = w * 0.1
    for by in (y0 + h * 0.62, y0 + h * 0.8):
        for bx in (cx - w * 0.2, cx + w * 0.2):
            p.drawEllipse(QRectF(bx - r, by - r, 2 * r, 2 * r))
    p.restore()


def font(px: float, weight: QFont.Weight = QFont.Weight.Normal) -> QFont:
    made = QFont()
    made.setFamilies(list(FAMILIES))
    made.setPixelSize(max(8, int(px)))
    made.setWeight(weight)
    return made
