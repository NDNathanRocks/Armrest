"""The window's icons: the phone's own shapes (web-remote/src/components/Icon.tsx), so both look
like one app, on Windows and on a Mac. A test keeps the two in step."""

from __future__ import annotations

from PySide6.QtCore import QByteArray, QRectF, Qt
from PySide6.QtGui import QIcon, QPainter, QPixmap
from PySide6.QtSvg import QSvgRenderer

FILL = 'fill="C"'
_CLOCK = '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/>'
_HELP = (
    '<circle cx="12" cy="12" r="8.5"/>'
    '<path d="M9.6 9.6a2.5 2.5 0 1 1 3.6 2.3c-.8.4-1.2.9-1.2 1.7M12 16.6h.01"/>'
)
SHAPES = {
    "play": f'<polygon points="7,5 19,12 7,19" {FILL}/>',
    "pause": f'<rect x="6" y="5" width="4" height="14" rx="1" {FILL}/>'
    f'<rect x="14" y="5" width="4" height="14" rx="1" {FILL}/>',
    "prev": f'<polygon points="19,5 9,12 19,19" {FILL}/><line x1="6" y1="5" x2="6" y2="19"/>',
    "next": f'<polygon points="5,5 15,12 5,19" {FILL}/><line x1="18" y1="5" x2="18" y2="19"/>',
    "back10": '<path d="M4 12.6a8 8 0 1 0 2.6-5.9M4 4v4.2h4.2"/>'
    '<path stroke-width="1.4" d="M9.6 11.6l1.2-1v5.2M14.2 10.6c1 0 1.6 1 1.6 2.6s-.6 2.6-1.6 '
    '2.6-1.6-1-1.6-2.6.6-2.6 1.6-2.6z"/>',
    "fwd10": '<path d="M20 12.6a8 8 0 1 1-2.6-5.9M20 4v4.2h-4.2"/>'
    '<path stroke-width="1.4" d="M8.6 11.6l1.2-1v5.2M13.2 10.6c1 0 1.6 1 1.6 2.6s-.6 2.6-1.6 '
    '2.6-1.6-1-1.6-2.6.6-2.6 1.6-2.6z"/>',
    "speakerHigh": '<path d="M4 10v4h4l5 4V6L8 10H4z"/>'
    '<path d="M16.5 9.5a3.5 3.5 0 0 1 0 5M19 7a7 7 0 0 1 0 10"/>',
    "speakerMute": '<path d="M4 10v4h4l5 4V6L8 10H4z"/><path d="M16.5 9.5l4 5M20.5 9.5l-4 5"/>',
    "tv": '<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8M12 17v4"/>',
    "phone": '<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
    "gear": '<circle cx="12" cy="12" r="3"/><path d="'
    "M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 "
    "0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-"
    "1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3"
    "-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 "
    "1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1"
    ".7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 "
    "0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 "
    "0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"
    '"/>',
    "check": '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    # only on the PC
    "pulse": '<path d="M3 12h4l2.5-6.5 4.5 13L16.5 12H21"/>',
    "clock": _CLOCK,
    "ticket": '<path d="M4 8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H6a2 2 '
    '0 0 1-2-2v-2a2 2 0 0 0 0-4z"/><path d="M14 9.5v5"/>',
    "help": _HELP,
}
PC_ONLY = frozenset({"pulse", "clock", "ticket", "help"})


def icon_pixmap(name: str, color: str, size: int, ratio: float = 2.0) -> QPixmap:
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" '
        'stroke="C" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'
        f"{SHAPES[name]}</svg>"
    ).replace('"C"', f'"{color}"')
    pix = QPixmap(round(size * ratio), round(size * ratio))
    pix.fill(Qt.GlobalColor.transparent)
    painter = QPainter(pix)
    QSvgRenderer(QByteArray(svg.encode())).render(painter, QRectF(pix.rect()))
    painter.end()
    pix.setDevicePixelRatio(ratio)
    return pix


def icon(name: str, color: str, size: int, *, selected: str | None = None) -> QIcon:
    made = QIcon(icon_pixmap(name, color, size))
    if selected:
        made.addPixmap(icon_pixmap(name, selected, size), QIcon.Mode.Selected)
    return made
