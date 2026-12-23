"""The app's own typeface for the PC window and the TV overlay, from the files it ships with.

The colours and sizes are in design.py, generated from shared/design/tokens.json."""

from __future__ import annotations

import logging
from pathlib import Path

from PySide6.QtGui import QFont, QFontDatabase

from config import resource_root
from design import FONT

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


def font(px: float, weight: QFont.Weight = QFont.Weight.Normal) -> QFont:
    made = QFont()
    made.setFamilies(list(FAMILIES))
    made.setPixelSize(max(8, int(px)))
    made.setWeight(weight)
    return made
