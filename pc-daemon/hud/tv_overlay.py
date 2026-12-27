"""Translucent, always-on-top, click-through TV overlay (PySide6).

Draws the pairing QR, toasts, timers and a status pill over whatever is on screen without ever
taking focus or mouse input. All content decisions live in HudViewModel; this file only paints.
"""

from __future__ import annotations

import math
import re
from urllib.parse import urlsplit

from PySide6.QtCore import QPointF, QRect, QRectF, Qt, QTimer
from PySide6.QtGui import (
    QColor,
    QFont,
    QFontMetrics,
    QGuiApplication,
    QPainter,
    QPaintEvent,
    QPen,
    QRadialGradient,
)
from PySide6.QtWidgets import QWidget

import design
from brand import APP_NAME
from hud.qr import qr_matrix
from hud.viewmodel import TOAST_FADE_S as TOAST_OUT_S
from hud.viewmodel import HudFrame, HudViewModel, QrCard, ToastItem
from look import font, load_fonts, paint_mark

TONES = {
    "good": QColor(design.GOOD),
    "warn": QColor(design.WARN),
    "bad": QColor(design.BAD),
}
TOAST_COLORS = {
    "ok": QColor(design.GOOD),
    "error": QColor(design.BAD),
    "info": QColor(design.ACCENT),
}
# The marks in a toast's badge, drawn as strokes (in parts of the badge), thick enough for the sofa
TOAST_MARKS: dict[str, tuple[tuple[tuple[float, float], ...], ...]] = {
    "ok": (((0.27, 0.53), (0.43, 0.68), (0.74, 0.35)),),
    "error": (((0.32, 0.32), (0.68, 0.68)), ((0.68, 0.32), (0.32, 0.68))),
    "info": (((0.5, 0.46), (0.5, 0.72)), ((0.5, 0.29), (0.5, 0.291))),
}
# The pairing card is nearly solid. Notes let a little of the picture through, and still read over
# a snow scene as well as a dark one.
CARD_BG = QColor(design.SURFACE)
CARD_BG.setAlpha(242)
NOTE_BG = QColor(design.SURFACE)
NOTE_BG.setAlpha(214)
CARD_EDGE = QColor(design.KEY_2)
NOTE_EDGE = QColor(design.KEY_2)
NOTE_EDGE.setAlpha(110)
TEXT = QColor(design.FG)
TEXT_2 = QColor(design.FG_2)
LAMP = QColor(design.ACCENT)
TOAST_H = 60
MOMENT_H = 98  # a film starts, a friend sits down: two lines, in lamplight
MOMENT_S = 0.9  # how long the light takes to come up
TOAST_IN_S = 0.22  # fade and slide in
SEMI = QFont.Weight.DemiBold
WHITE = QColor(255, 255, 255)
INK = QColor(design.CANVAS)
DARK_INK = QColor(design.INK)
ROUND = Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin

# QR card geometry in px at 1080p (scaled by screen height). Big on purpose: it must scan from the
# sofa, and it disappears as soon as someone is paired.
QR_TILE = 480  # the white square the code stands on
QR_EDGE = 26  # the card around it
QR_CARD = QR_TILE + 2 * QR_EDGE
QR_MARGIN = design.TV_MARGIN
QR_PAD = 12  # on top of the code's own white border (hud/qr.py)
QR_HEAD = 138  # the app's name, and what this is for
QR_CAPTION = 72  # "Scan to pair"
QR_CODE_LINES = 180  # "No camera? Open", the address, and the code


class TvOverlay(QWidget):
    def __init__(self, vm: HudViewModel, screen_index: int = 0) -> None:
        super().__init__()
        self._vm = vm
        self._frame: HudFrame = vm.frame()
        self._matrices: dict[str, list[list[bool]]] = {}
        self.setWindowFlags(
            Qt.WindowType.FramelessWindowHint
            | Qt.WindowType.WindowStaysOnTopHint
            | Qt.WindowType.Tool
            | Qt.WindowType.WindowTransparentForInput
            | Qt.WindowType.WindowDoesNotAcceptFocus
            | Qt.WindowType.NoDropShadowWindowHint
        )
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground)
        self.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating)
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)
        self.setWindowTitle(f"{APP_NAME} HUD")
        self._screen_index = screen_index
        self._placed = QRect()
        self._place_on_screen()
        self._timer = QTimer(self)
        self._timer.setInterval(500)
        self._timer.timeout.connect(self._tick)
        self._timer.start()
        # ~60 fps only while a toast is fading in or out; idle otherwise
        self._anim = QTimer(self)
        self._anim.setInterval(16)
        self._anim.timeout.connect(self._animate)
        load_fonts()

    def _place_on_screen(self) -> None:
        """Cover the TV. Looked at on every tick: the app starts with Windows, often before the TV
        is on, and a TV switched on, unplugged or set to another resolution is another screen."""
        screens = QGuiApplication.screens()
        index = self._screen_index
        screen = screens[index] if 0 <= index < len(screens) else QGuiApplication.primaryScreen()
        if screen is None:
            return
        area = screen.geometry()
        if area != self._placed or self.screen() != screen:
            self._placed = area
            self.setGeometry(area)
            self.update()

    def _tick(self) -> None:
        self._place_on_screen()
        self.refresh()

    # ------------------------------------------------------------------ state

    def refresh(self) -> None:
        """Pull the latest frame; repaint only when something changed."""
        frame = self._vm.frame()
        if frame != self._frame:
            self._frame = frame
            self.update()
        if self._animating() and not self._anim.isActive():
            self._anim.start()

    def _animating(self) -> bool:
        now = self._vm.now()
        return any(
            now - t.shown_at < (MOMENT_S if t.moment else TOAST_IN_S)
            or t.expires_at - now < TOAST_OUT_S + 0.6
            for t in self._frame.toasts
        )

    def _animate(self) -> None:
        if not self._frame.toasts or not self._animating():
            self._anim.stop()
        self.refresh()
        self.update()

    # ------------------------------------------------------------------ layout (shared with tests)

    def _scale(self) -> float:
        return max(0.5, self.height() / 1080)

    def _qr_card_rect(self) -> QRectF:
        s = self._scale()
        card = self._frame.qr
        lines = QR_HEAD + QR_CAPTION + (QR_CODE_LINES if card is not None and card.code else 0)
        outer, margin, caption = QR_CARD * s, QR_MARGIN * s, lines * s
        return QRectF(
            self.width() - margin - outer,
            self.height() - margin - QR_TILE * s - caption,
            outer,
            QR_TILE * s + caption,
        )

    def qr_layout(self) -> tuple[QRect, int] | None:
        """Rect (in widget pixels) that the QR modules occupy, and the pixel size of one module."""
        card = self._frame.qr
        if card is None:
            return None
        n = len(self._matrix(card.url))
        s = self._scale()
        area = int((QR_TILE - 2 * QR_PAD) * s)
        module = max(1, area // n)
        size = module * n
        rect = self._qr_card_rect()
        x = int(rect.x() + (QR_EDGE + QR_PAD) * s) + (area - size) // 2
        y = int(rect.y() + (QR_HEAD + QR_PAD) * s) + (area - size) // 2
        return QRect(x, y, size, size), module

    def _matrix(self, url: str) -> list[list[bool]]:
        if url not in self._matrices:
            self._matrices = {url: qr_matrix(url)}  # keep a single entry: the URL rarely changes
        return self._matrices[url]

    # ------------------------------------------------------------------ painting

    def paintEvent(self, event: QPaintEvent) -> None:  # noqa: N802 - Qt override
        painter = QPainter(self)
        painter.setRenderHints(
            QPainter.RenderHint.Antialiasing | QPainter.RenderHint.TextAntialiasing
        )
        s = self._scale()
        frame = self._frame
        if frame.status_opacity > 0:
            painter.setOpacity(frame.status_opacity)
            self._paint_status(painter, frame, s)
            painter.setOpacity(1.0)
        self._paint_toasts(painter, frame.toasts, s)
        self._paint_timers(painter, frame, s)
        if frame.qr is not None:
            self._paint_qr(painter, frame.qr, s)
        painter.end()

    def _card(
        self, p: QPainter, rect: QRectF, radius: float, s: float, *, note: bool = True
    ) -> None:
        p.setBrush(NOTE_BG if note else CARD_BG)
        p.setPen(QPen(NOTE_EDGE if note else CARD_EDGE, max(1.0, (1 if note else 1.5) * s)))
        p.drawRoundedRect(rect, radius, radius)

    def _paint_status(self, p: QPainter, frame: HudFrame, s: float) -> None:
        """Top left: how the connection is, and under it what the app is busy with."""
        head, body = font(design.TV_LABEL * s), font(design.TV_LABEL * s)
        pad, dot, gap = 16 * s, 9 * s, 10 * s
        line = QFontMetrics(head).height()
        text_w = QFontMetrics(head).horizontalAdvance(frame.status)
        if frame.progress:
            text_w = max(text_w, QFontMetrics(body).horizontalAdvance(frame.progress))
        text_w = min(text_w, int(self.width() * 0.5))
        x = y = design.TV_MARGIN * s
        h = line * (2 if frame.progress else 1) + 2 * 8 * s
        self._card(p, QRectF(x, y, pad * 2 + dot + gap + text_w, h), design.RADIUS_CARD * s, s)
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(TONES[frame.tone])
        p.drawEllipse(QRectF(x + pad, y + 8 * s + (line - dot) / 2, dot, dot))
        rows = [(head, TEXT, frame.status)]
        if frame.progress:
            rows.append((body, TEXT_2, frame.progress))
        for i, (face, color, text) in enumerate(rows):
            p.setFont(face)
            p.setPen(color)
            fits = QFontMetrics(face).elidedText(text, Qt.TextElideMode.ElideRight, int(text_w) + 1)
            row = QRectF(x + pad + dot + gap, y + 8 * s + i * line, text_w + 4, line)
            p.drawText(row, Qt.AlignmentFlag.AlignVCenter, fits)

    def _toast_font(self, s: float) -> QFont:
        return font(design.TV_TEXT * s, SEMI)

    def _moment_font(self, s: float) -> QFont:
        return font(design.TV_TITLE * s, QFont.Weight.Bold)

    def toast_layout(self, toasts: tuple[ToastItem, ...]) -> list[tuple[QRectF, QRectF, str]]:
        """Each toast's card and badge (circle) rects at rest, and the text that fits."""
        s = self._scale()
        plain, big = QFontMetrics(self._toast_font(s)), QFontMetrics(self._moment_font(s))
        pad, gap = 14 * s, 13 * s
        widest = self.width() * 0.6
        out: list[tuple[QRectF, QRectF, str]] = []
        y = design.TV_MARGIN * s
        # one width for all: a stack of ragged cards reads as clutter from the sofa
        w = 0.0
        rows: list[tuple[str, float, float]] = []
        for t in toasts:
            moment = t.moment is not None
            metrics, h, badge = (
                (big, MOMENT_H * s, 64 * s) if moment else (plain, TOAST_H * s, 32 * s)
            )
            around = pad * 2 + badge + gap + 8 * s
            text = metrics.elidedText(
                t.name or t.text, Qt.TextElideMode.ElideRight, int(widest - around)
            )
            under = QFontMetrics(font(design.TV_CAPTION * s)).horizontalAdvance(t.detail)
            w = max(w, around + max(metrics.horizontalAdvance(text), under))
            rows.append((text, h, badge))
        for text, h, badge in rows:
            card = QRectF((self.width() - w) / 2, y, w, h)
            out.append((card, QRectF(card.x() + pad, y + (h - badge) / 2, badge, badge), text))
            y += h + 10 * s
        return out

    def _paint_toasts(self, p: QPainter, toasts: tuple[ToastItem, ...], s: float) -> None:
        now = self._vm.now()
        face = self._toast_font(s)
        for toast, (card, badge, text) in zip(toasts, self.toast_layout(toasts), strict=True):
            grow = min(1.0, max(0.0, (now - toast.shown_at) / TOAST_IN_S))
            fade = min(grow, max(0.0, (toast.expires_at - now) / TOAST_OUT_S))
            if fade <= 0:
                continue
            ease = 1 - (1 - grow) ** 3  # ease-out: quick, then settles
            dy = -14 * s * (1 - ease)
            p.save()
            p.setOpacity(fade)
            p.translate(0, dy)
            radius = design.RADIUS_CARD * s
            p.setPen(Qt.PenStyle.NoPen)
            for i in range(12, 0, -1):  # a soft shadow under the card, for any picture behind
                spread = i * s  # a pixel at a time: no steps to see on a bright picture
                p.setBrush(QColor(0, 0, 0, 2))
                p.drawRoundedRect(
                    card.adjusted(-spread, -spread + 6 * s, spread, spread + 6 * s),
                    radius + spread,
                    radius + spread,
                )
            self._card(p, card, radius, s)
            if toast.moment:
                up = min(1.0, max(0.0, (now - toast.shown_at) / MOMENT_S))
                self._paint_moment(p, toast, card, badge, text, 1 - (1 - up) ** 3, s)
                p.restore()
                continue
            color = TOAST_COLORS[toast.kind]
            p.setPen(Qt.PenStyle.NoPen)
            p.setBrush(QColor(design.KEY))
            p.drawRoundedRect(badge, design.RADIUS_KEY * s, design.RADIUS_KEY * s)
            p.setBrush(Qt.BrushStyle.NoBrush)
            p.setPen(QPen(color, 3.5 * s, Qt.PenStyle.SolidLine, *ROUND))
            for stroke in TOAST_MARKS[toast.kind]:
                side = badge.width()
                p.drawPolyline([badge.topLeft() + QPointF(x * side, y * side) for x, y in stroke])
            p.setFont(face)
            p.setPen(TEXT)
            text_rect = QRectF(
                badge.right() + 13 * s, card.y(), card.right() - badge.right(), card.height()
            )
            p.drawText(text_rect, Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignLeft, text)
            p.restore()

    def _paint_moment(
        self,
        p: QPainter,
        toast: ToastItem,
        card: QRectF,
        badge: QRectF,
        text: str,
        light: float,
        s: float,
    ) -> None:
        """The lamp comes up over a film that starts, or over the friend who has just joined, in
        the colour their phone has everywhere."""
        radius = design.RADIUS_CARD * s
        # out before the card's far side, and slowly: a pool of light has no edge
        glow = QRadialGradient(badge.center(), card.width() * (0.35 + 0.5 * light))
        for at, alpha in ((0.0, 90 * light), (0.3, 58 * light), (0.6, 20 * light), (1.0, 0.0)):
            shade = QColor(LAMP)
            shade.setAlpha(int(alpha))
            glow.setColorAt(at, shade)
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(glow)
        p.drawRoundedRect(card, radius, radius)
        if toast.moment == "film":
            p.setBrush(LAMP)
            p.drawRoundedRect(badge, design.RADIUS_KEY * s, design.RADIUS_KEY * s)
            side = badge.width()
            corners = ((0.38, 0.28), (0.74, 0.5), (0.38, 0.72))
            p.setPen(QPen(DARK_INK, 4 * s, Qt.PenStyle.SolidLine, *ROUND))
            p.setBrush(DARK_INK)
            p.drawPolygon([badge.topLeft() + QPointF(x * side, y * side) for x, y in corners])
        else:
            p.setBrush(phone_colour(toast.hue))
            p.drawEllipse(badge)
            p.setFont(font(design.TV_TEXT * s, QFont.Weight.Bold))
            p.setPen(WHITE)
            p.drawText(badge, Qt.AlignmentFlag.AlignCenter, initials(toast.name))
        left, wide = badge.right() + 13 * s, card.right() - badge.right()
        first, second = (
            QRectF(left, card.y() + 13 * s, wide, 28 * s),
            QRectF(left, card.y() + 41 * s, wide, 43 * s),
        )
        beside = Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignLeft
        p.setFont(font(design.TV_CAPTION * s))
        p.setPen(TEXT_2)
        p.drawText(first, beside, toast.detail)
        p.setFont(self._moment_font(s))
        p.setPen(TEXT)
        p.drawText(second, beside, text)

    def _paint_timers(self, p: QPainter, frame: HudFrame, s: float) -> None:
        """Top right: each timer's name, and its time in the lamp's colour."""
        name_font, time_font = font(design.TV_LABEL * s), font(design.TV_TEXT * s, SEMI)
        margin = design.TV_MARGIN * s
        y, h, pad, gap = margin, 50 * s, 17 * s, 13 * s
        for row in frame.timers:
            time_w = QFontMetrics(time_font).horizontalAdvance(row.remaining) + 4
            name_w = QFontMetrics(name_font).horizontalAdvance(row.label) + 4
            w = pad * 2 + name_w + gap + time_w
            card = QRectF(self.width() - margin - w, y, w, h)
            self._card(p, card, design.RADIUS_CARD * s, s)
            p.setFont(name_font)
            p.setPen(TEXT_2)
            p.drawText(
                QRectF(card.x() + pad, y, name_w, h), Qt.AlignmentFlag.AlignVCenter, row.label
            )
            p.setFont(time_font)
            p.setPen(LAMP)
            p.drawText(
                QRectF(card.right() - pad - time_w, y, time_w, h),
                Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignRight,
                row.remaining,
            )
            y += h + 10 * s

    def _paint_qr(self, p: QPainter, card: QrCard, s: float) -> None:
        layout = self.qr_layout()
        if layout is None:
            return
        rect, module = layout
        card_rect = self._qr_card_rect()
        x, w, y = card_rect.x(), card_rect.width(), card_rect.y()
        round_ = design.RADIUS_SHEET * s
        self._card(p, card_rect, round_, s, note=False)
        p.setPen(Qt.PenStyle.NoPen)
        lamp = QRadialGradient(QPointF(x + w / 2, y), w * 0.75)  # lamplight from above
        for at, alpha in ((0.0, 70), (1.0, 0)):
            shade = QColor(LAMP)
            shade.setAlpha(alpha)
            lamp.setColorAt(at, shade)
        p.setBrush(lamp)
        p.drawRoundedRect(card_rect, round_, round_)
        p.setBrush(WHITE)
        tile = QRectF(x + QR_EDGE * s, y + QR_HEAD * s, QR_TILE * s, QR_TILE * s)
        p.drawRoundedRect(tile, design.RADIUS_BED * s, design.RADIUS_BED * s)
        p.setBrush(INK)
        for r, row in enumerate(self._matrix(card.url)):
            for c, dark in enumerate(row):
                if dark:
                    p.drawRect(rect.x() + c * module, rect.y() + r * module, module, module)
        mid = Qt.AlignmentFlag.AlignCenter

        def line(top: float, height: float, face: QFont, text: str, ink: QColor = TEXT) -> None:
            p.setFont(face)
            p.setPen(ink)
            p.drawText(QRectF(x, top, w, height), mid, text)

        name = font(design.TV_QR_TEXT * s, QFont.Weight.Bold)
        mark, gap = 46 * s, 14 * s
        name_w = QFontMetrics(name).horizontalAdvance(APP_NAME) + 4
        left = x + (w - mark - gap - name_w) / 2
        paint_mark(p, left, y + 24 * s, mark)
        p.setFont(name)
        p.setPen(TEXT)
        beside = QRectF(left + mark + gap, y + 24 * s, name_w, mark)
        p.drawText(beside, Qt.AlignmentFlag.AlignVCenter, APP_NAME)
        line(y + 80 * s, 40 * s, font(design.TV_QR_LABEL * s), "Your phone is the remote", TEXT_2)
        y += (QR_HEAD + QR_TILE + 12) * s
        line(y, 48 * s, font(design.TV_QR_TEXT * s, QFont.Weight.Bold), card.caption)
        if card.code:  # no camera: the address and the code, both read from the sofa
            how = "No camera? Type this code at"
            line(y + 54 * s, 40 * s, font(design.TV_QR_CAPTION * s), how, TEXT_2)
            line(y + 96 * s, 46 * s, font(design.TV_QR_TEXT * s, SEMI), site_of(card.url))
            spaced = font(60 * s, QFont.Weight.Bold)
            spaced.setLetterSpacing(QFont.SpacingType.AbsoluteSpacing, 3 * s)
            line(y + 146 * s, 78 * s, spaced, card.code, LAMP)


def initials(name: str) -> str:
    """As on the phones (FriendsBar.tsx): "Sam's Pixel 2" is SP."""
    words = re.sub(r"[()\[\]{}\"'#.,]", " ", name).split()
    words = [w for w in words if not w.isdigit()] or words or ["?"]
    return (words[0][0] + (words[-1][0] if len(words) > 1 else "")).upper()


def phone_colour(hue: int) -> QColor:
    """The colour this phone has in everybody's list (phoneColour in FriendsBar.tsx)."""
    return _oklch(0.45, 0.11, hue)


def _oklch(light: float, chroma: float, hue: float) -> QColor:
    a, b = chroma * math.cos(math.radians(hue)), chroma * math.sin(math.radians(hue))
    lms = (
        (light + 0.3963377774 * a + 0.2158037573 * b) ** 3,
        (light - 0.1055613458 * a - 0.0638541728 * b) ** 3,
        (light - 0.0894841775 * a - 1.2914855480 * b) ** 3,
    )
    to_rgb = (
        (4.0767416621, -3.3077115913, 0.2309699292),
        (-1.2684380046, 2.6097574011, -0.3413193965),
        (-0.0041960863, -0.7034186147, 1.7076147010),
    )
    rgb = []
    for row in to_rgb:
        c = min(1.0, max(0.0, sum(k * v for k, v in zip(row, lms, strict=True))))
        rgb.append(12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055)
    return QColor.fromRgbF(*rgb)


def site_of(url: str) -> str:
    """The address to type: "armrest-app.pages.dev", or "192.168.1.20:8765" on the home network."""
    return urlsplit(url).netloc
