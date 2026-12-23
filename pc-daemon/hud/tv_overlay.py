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

import design
from brand import APP_NAME
from hud.qr import qr_matrix
from hud.viewmodel import HudFrame, HudViewModel, QrCard, ToastItem
from look import font, load_fonts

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
# Windows' icon font (check, cross, info); plain symbols where it is missing
TOAST_GLYPHS = {"ok": ("\ue73e", "\u2713"), "error": ("\ue711", "\u2715"), "info": ("", "i")}
# Everything stands on this: nearly solid, so it reads over a snow scene as well as a dark one
CARD_BG = QColor(design.SURFACE)
CARD_BG.setAlpha(242)
CARD_EDGE = QColor(design.KEY_2)
TEXT = QColor(design.FG)
TEXT_2 = QColor(design.FG_2)
LAMP = QColor(design.ACCENT)
TOAST_H = 88
TOAST_IN_S = 0.22  # fade and slide in
TOAST_OUT_S = 0.3  # fade out before it expires
SEMI = QFont.Weight.DemiBold
WHITE = QColor(255, 255, 255)
INK = QColor(design.CANVAS)

# QR card geometry in px at 1080p (scaled by screen height). Big on purpose: it must scan from the
# sofa, and it disappears as soon as someone is paired.
QR_CARD = 420
QR_MARGIN = design.TV_MARGIN
QR_PAD = 24
QR_CAPTION = 60
QR_CODE_LINE = 48  # "or type the code K7QM-4XPA" under the caption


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
        load_fonts()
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

    def _card(self, p: QPainter, rect: QRectF, radius: float, s: float) -> None:
        p.setBrush(CARD_BG)
        p.setPen(QPen(CARD_EDGE, max(1.0, 1.5 * s)))
        p.drawRoundedRect(rect, radius, radius)

    def _paint_status(self, p: QPainter, frame: HudFrame, s: float) -> None:
        """Top left: how the connection is, and under it what the app is busy with."""
        head, body = font(design.TV_LABEL * s, SEMI), font(design.TV_LABEL * s)
        pad, dot, gap = 22 * s, 14 * s, 14 * s
        line = QFontMetrics(head).height()
        text_w = QFontMetrics(head).horizontalAdvance(frame.status)
        if frame.progress:
            text_w = max(text_w, QFontMetrics(body).horizontalAdvance(frame.progress))
        text_w = min(text_w, int(self.width() * 0.5))
        x = y = design.TV_MARGIN * s
        h = line * (2 if frame.progress else 1) + 2 * 12 * s
        self._card(p, QRectF(x, y, pad * 2 + dot + gap + text_w, h), design.RADIUS_CARD * s, s)
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(TONES[frame.tone])
        p.drawEllipse(QRectF(x + pad, y + 12 * s + (line - dot) / 2, dot, dot))
        rows = [(head, TEXT, frame.status)]
        if frame.progress:
            rows.append((body, TEXT_2, frame.progress))
        for i, (face, color, text) in enumerate(rows):
            p.setFont(face)
            p.setPen(color)
            fits = QFontMetrics(face).elidedText(text, Qt.TextElideMode.ElideRight, int(text_w) + 1)
            row = QRectF(x + pad + dot + gap, y + 12 * s + i * line, text_w + 4, line)
            p.drawText(row, Qt.AlignmentFlag.AlignVCenter, fits)

    def _toast_font(self, s: float) -> QFont:
        return font(design.TV_TEXT * s, SEMI)

    def toast_layout(self, toasts: tuple[ToastItem, ...]) -> list[tuple[QRectF, QRectF, str]]:
        """Each toast's card and badge (circle) rects at rest, and the text that fits."""
        s = self._scale()
        metrics = QFontMetrics(self._toast_font(s))
        h, pad, badge, gap = TOAST_H * s, 20 * s, 48 * s, 18 * s
        widest = self.width() * 0.6
        out: list[tuple[QRectF, QRectF, str]] = []
        y = design.TV_MARGIN * s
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
            for i in range(6, 0, -1):  # a soft shadow under the card, for any picture behind
                spread = i * 3 * s
                p.setBrush(QColor(0, 0, 0, 10))
                p.drawRoundedRect(
                    card.adjusted(-spread, -spread + 6 * s, spread, spread + 6 * s),
                    radius + spread,
                    radius + spread,
                )
            self._card(p, card, radius, s)
            color = TOAST_COLORS[toast.kind]
            p.setPen(Qt.PenStyle.NoPen)
            p.setBrush(QColor(design.KEY))
            p.drawRoundedRect(badge, design.RADIUS_KEY * s, design.RADIUS_KEY * s)
            glyph, plain = TOAST_GLYPHS[toast.kind]
            fluent = bool(self._icons and glyph)
            icon = QFont(self._icons or "") if fluent else font(0, QFont.Weight.Bold)
            icon.setPixelSize(max(8, int((25 if fluent else 30) * s)))
            p.setFont(icon)
            p.setPen(color)
            p.drawText(badge, Qt.AlignmentFlag.AlignCenter, glyph if fluent else plain)
            p.setFont(face)
            p.setPen(TEXT)
            text_rect = QRectF(
                badge.right() + 18 * s, card.y(), card.right() - badge.right(), card.height()
            )
            p.drawText(text_rect, Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignLeft, text)
            p.restore()

    def _paint_timers(self, p: QPainter, frame: HudFrame, s: float) -> None:
        """Top right: each timer's name, and its time in the lamp's colour."""
        name_font, time_font = font(design.TV_LABEL * s), font(design.TV_TEXT * s, SEMI)
        margin = design.TV_MARGIN * s
        y, h, pad, gap = margin, 72 * s, 24 * s, 18 * s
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
            y += h + 12 * s

    def _paint_qr(self, p: QPainter, card: QrCard, s: float) -> None:
        layout = self.qr_layout()
        if layout is None:
            return
        rect, module = layout
        card_rect = self._qr_card_rect()
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(WHITE)
        p.drawRoundedRect(card_rect, design.RADIUS_SHEET * s, design.RADIUS_SHEET * s)
        p.setBrush(INK)
        for r, row in enumerate(self._matrix(card.url)):
            for c, dark in enumerate(row):
                if dark:
                    p.drawRect(rect.x() + c * module, rect.y() + r * module, module, module)
        p.setPen(INK)
        p.setFont(font(design.TV_CAPTION * s, QFont.Weight.Bold))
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
            p.setFont(font(design.TV_LABEL * s, SEMI))  # read from the sofa, typed on a phone
            p.drawText(line, Qt.AlignmentFlag.AlignCenter, f"or type the code  {card.code}")
