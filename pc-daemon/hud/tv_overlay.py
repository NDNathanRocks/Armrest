"""Translucent, always-on-top, click-through TV overlay (PySide6).

Draws the pairing QR, toasts, timers and a status pill over whatever is on screen without ever
taking focus or mouse input. All content decisions live in HudViewModel; this file only paints.
"""

from __future__ import annotations

from PySide6.QtCore import QRect, QRectF, Qt, QTimer
from PySide6.QtGui import (
    QColor,
    QFont,
    QFontDatabase,
    QFontMetrics,
    QGuiApplication,
    QPainter,
    QPaintEvent,
    QPen,
)
from PySide6.QtWidgets import QWidget

from brand import APP_NAME
from hud.qr import qr_matrix
from hud.viewmodel import HudFrame, HudViewModel, QrCard, ToastItem

TONES = {"good": QColor(52, 211, 153), "warn": QColor(251, 191, 36), "bad": QColor(251, 113, 133)}
# Toasts: the phone's glassy dark card with a coloured badge (control/qt_common.py colours)
TOAST_COLORS = {
    "ok": QColor(52, 211, 153),
    "error": QColor(251, 113, 133),
    "info": QColor(139, 155, 255),
}
# Windows' icon font (check, cross, info); plain symbols where it is missing
TOAST_GLYPHS = {"ok": ("\ue73e", "\u2713"), "error": ("\ue711", "\u2715"), "info": ("", "i")}
TOAST_BG = QColor(20, 21, 28, 238)
TOAST_EDGE = QColor(255, 255, 255, 30)
TOAST_TEXT = QColor(236, 237, 243)
TOAST_H = 76
TOAST_IN_S = 0.22  # fade and slide in
TOAST_OUT_S = 0.3  # fade out before it expires
PILL_BG = QColor(11, 13, 18, 205)
WHITE = QColor(255, 255, 255)
INK = QColor(8, 10, 14)

# QR card geometry in px at 1080p (scaled by screen height). Big on purpose: it must scan from the
# sofa, and it disappears as soon as someone is paired.
QR_CARD = 420
QR_MARGIN = 48
QR_PAD = 24
QR_CAPTION = 60
QR_CODE_LINE = 44  # "or type the code K7QM-4XPA" under the caption
MUTED_INK = QColor(63, 63, 70)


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
        self._place_on_screen(screen_index)
        self._timer = QTimer(self)
        self._timer.setInterval(500)
        self._timer.timeout.connect(self.refresh)
        self._timer.start()
        # ~60 fps only while a toast is fading in or out; idle otherwise
        self._anim = QTimer(self)
        self._anim.setInterval(16)
        self._anim.timeout.connect(self._animate)
        families = set(QFontDatabase.families())
        self._icons = next(
            (f for f in ("Segoe Fluent Icons", "Segoe MDL2 Assets") if f in families), None
        )

    def _place_on_screen(self, index: int) -> None:
        screens = QGuiApplication.screens()
        screen = screens[index] if 0 <= index < len(screens) else QGuiApplication.primaryScreen()
        if screen is not None:
            self.setGeometry(screen.geometry())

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
            now - t.shown_at < TOAST_IN_S or t.expires_at - now < TOAST_OUT_S + 0.6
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
        lines = QR_CAPTION + (QR_CODE_LINE if card is not None and card.code else 0)
        outer, margin, caption = QR_CARD * s, QR_MARGIN * s, lines * s
        return QRectF(
            self.width() - margin - outer,
            self.height() - margin - outer - caption,
            outer,
            outer + caption,
        )

    def qr_layout(self) -> tuple[QRect, int] | None:
        """Rect (in widget pixels) that the QR modules occupy, and the pixel size of one module."""
        card = self._frame.qr
        if card is None:
            return None
        n = len(self._matrix(card.url))
        s = self._scale()
        outer, pad = int(QR_CARD * s), int(QR_PAD * s)
        area = outer - 2 * pad
        module = max(1, area // n)
        size = module * n
        rect = self._qr_card_rect()
        x = int(rect.x()) + pad + (area - size) // 2
        y = int(rect.y()) + pad + (area - size) // 2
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

    def _font(self, px: float, bold: bool = False) -> QFont:
        font = QFont("Segoe UI")
        font.setPixelSize(max(8, int(px)))
        font.setBold(bold)
        return font

    def _paint_status(self, p: QPainter, frame: HudFrame, s: float) -> None:
        p.setFont(self._font(16 * s, bold=True))
        metrics = QFontMetrics(p.font())
        text_w = metrics.horizontalAdvance(frame.status)
        pad, dot = int(12 * s), int(9 * s)
        h = int(34 * s)
        x, y = int(24 * s), int(20 * s)
        w = pad * 2 + dot + int(8 * s) + text_w
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(PILL_BG)
        p.drawRoundedRect(QRectF(x, y, w, h), h / 2, h / 2)
        p.setBrush(TONES[frame.tone])
        p.drawEllipse(QRectF(x + pad, y + (h - dot) / 2, dot, dot))
        p.setPen(WHITE)
        p.drawText(
            QRect(x + pad + dot + int(8 * s), y, text_w + 4, h),
            Qt.AlignmentFlag.AlignVCenter,
            frame.status,
        )
        if frame.progress:
            p.setFont(self._font(18 * s))
            p.setPen(QColor(186, 230, 253))
            p.drawText(x + pad, y + h + int(26 * s), frame.progress)

    def _toast_font(self, s: float) -> QFont:
        font = QFont("Segoe UI Variable Display")
        font.setFamilies(["Segoe UI Variable Display", "Segoe UI"])
        font.setPixelSize(max(8, int(27 * s)))
        font.setWeight(QFont.Weight.DemiBold)
        return font

    def toast_layout(self, toasts: tuple[ToastItem, ...]) -> list[tuple[QRectF, QRectF, str]]:
        """Each toast's card and badge (circle) rects at rest, and the text that fits."""
        s = self._scale()
        metrics = QFontMetrics(self._toast_font(s))
        h, pad, badge, gap = TOAST_H * s, 18 * s, 44 * s, 16 * s
        widest = self.width() * 0.6
        out: list[tuple[QRectF, QRectF, str]] = []
        y = 32 * s
        for toast in toasts:
            room = widest - pad * 2 - badge - gap - 10 * s
            text = metrics.elidedText(toast.text, Qt.TextElideMode.ElideRight, int(room))
            w = pad * 2 + badge + gap + metrics.horizontalAdvance(text) + 10 * s
            card = QRectF((self.width() - w) / 2, y, w, h)
            out.append((card, QRectF(card.x() + pad, y + (h - badge) / 2, badge, badge), text))
            y += h + 12 * s
        return out

    def _paint_toasts(self, p: QPainter, toasts: tuple[ToastItem, ...], s: float) -> None:
        now = self._vm.now()
        font = self._toast_font(s)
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
            radius = card.height() / 2
            p.setPen(Qt.PenStyle.NoPen)
            for i in range(6, 0, -1):  # a soft shadow under the card, for any picture behind
                spread = i * 3 * s
                p.setBrush(QColor(0, 0, 0, 10))
                p.drawRoundedRect(
                    card.adjusted(-spread, -spread + 6 * s, spread, spread + 6 * s),
                    radius + spread,
                    radius + spread,
                )
            p.setBrush(TOAST_BG)
            p.setPen(QPen(TOAST_EDGE, max(1.0, 1.2 * s)))
            p.drawRoundedRect(card, radius, radius)
            color = TOAST_COLORS[toast.kind]
            tint = QColor(color)
            tint.setAlpha(46)
            p.setPen(Qt.PenStyle.NoPen)
            p.setBrush(tint)
            p.drawEllipse(badge)
            glyph, plain = TOAST_GLYPHS[toast.kind]
            fluent = bool(self._icons and glyph)
            icon = QFont(self._icons or "") if fluent else self._font(0, bold=True)
            icon.setPixelSize(max(8, int((22 if fluent else 25) * s)))
            p.setFont(icon)
            p.setPen(color)
            p.drawText(badge, Qt.AlignmentFlag.AlignCenter, glyph if fluent else plain)
            p.setFont(font)
            p.setPen(TOAST_TEXT)
            text_rect = QRectF(
                badge.right() + 16 * s, card.y(), card.right() - badge.right(), card.height()
            )
            p.drawText(text_rect, Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignLeft, text)
            p.restore()

    def _paint_timers(self, p: QPainter, frame: HudFrame, s: float) -> None:
        y = int(30 * s)
        p.setFont(self._font(30 * s, bold=True))
        for row in frame.timers:
            text = f"{row.label}   {row.remaining}"
            w = QFontMetrics(p.font()).horizontalAdvance(text) + int(48 * s)
            h = int(56 * s)
            x = self.width() - int(36 * s) - w
            p.setPen(Qt.PenStyle.NoPen)
            p.setBrush(PILL_BG)
            p.drawRoundedRect(QRectF(x, y, w, h), h / 2, h / 2)
            p.setPen(QColor(125, 211, 252))
            p.drawText(QRect(x, y, w, h), Qt.AlignmentFlag.AlignCenter, text)
            y += h + int(12 * s)

    def _paint_qr(self, p: QPainter, card: QrCard, s: float) -> None:
        layout = self.qr_layout()
        if layout is None:
            return
        rect, module = layout
        card_rect = self._qr_card_rect()
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(WHITE)
        p.drawRoundedRect(card_rect, 24 * s, 24 * s)
        p.setBrush(INK)
        for r, row in enumerate(self._matrix(card.url)):
            for c, dark in enumerate(row):
                if dark:
                    p.drawRect(rect.x() + c * module, rect.y() + r * module, module, module)
        p.setPen(INK)
        p.setFont(self._font(26 * s, bold=True))
        code_h = QR_CODE_LINE * s if card.code else 0.0
        caption = QRect(
            int(card_rect.x()),
            int(card_rect.bottom() - (QR_CAPTION * s + code_h)),
            int(card_rect.width()),
            int(QR_CAPTION * s),
        )
        p.drawText(caption, Qt.AlignmentFlag.AlignCenter, card.caption)
        if card.code:
            line = QRect(
                int(card_rect.x()),
                int(card_rect.bottom() - code_h - 8 * s),
                int(card_rect.width()),
                int(code_h),
            )
            p.setPen(MUTED_INK)
            p.setFont(self._font(24 * s, bold=True))  # read from the sofa, typed on a phone
            p.drawText(line, Qt.AlignmentFlag.AlignCenter, f"or type the code  {card.code}")
