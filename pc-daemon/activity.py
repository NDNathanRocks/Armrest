"""What phones (and this PC's own window) asked the TV to do lately, for the Control Center's
Activity page: who, what, and whether it worked, so "it didn't do anything" has an answer.

In memory only: never written to disk or sent anywhere, and gone when the app restarts.
"""

from __future__ import annotations

import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass

MAX_ENTRIES = 100

# How the buttons read in the list (the rest: "close_tab" -> "Close tab").
BUTTON_NAMES = {
    "play_pause": "Play / pause",
    "next": "Next",
    "prev": "Previous",
    "vol_up": "Volume up",
    "vol_down": "Volume down",
    "seek_fwd_10": "Forward 10 s",
    "seek_back_10": "Back 10 s",
    "skip_ad": "Skip ad",
    "show_qr": "Show the QR code",
    "panic": "Stop everything",
    "pc_lock": "Lock the PC",
    "pc_sleep": "Sleep the PC",
    "pc_shutdown": "Shut down the PC",
    "pc_cancel_shutdown": "Cancel the shutdown",
    "open_url": "Open a page",
    "sleep_display": "Turn the screen off",
}

# Why it failed, in words (contracts.FailReason); the result's own message is shown when it has one.
REASONS = {
    "no_media": "nothing was playing",
    "off_site": "the site isn't supported",
    "unsupported": "the app doesn't allow it",
    "not_understood": "it wasn't understood",
    "timeout": "it took too long",
    "item_not_found": "it wasn't found on the page",
    "vlm_not_found": "it wasn't found on screen",
    "no_media_app": "no media app was open",
    "no_browser": "the TV browser was closed",
    "no_tab": "no TV tab was open",
    "blocked": "a safety rule blocked it",
    "selector_timeout": "the page didn't respond",
    "cancelled": "it was cancelled",
    "internal_error": "the app hit an error",
    "accessibility": "macOS hasn't given the app permission",
    "click_failed": "the click didn't land",
    "cross_origin_iframe": "the player doesn't allow it",
    "no_search_bar": "no search box was found on the page",
    "no_session": "nothing was playing",
    "no_subtitle_control": "this player has no subtitle button",
    "no_user_gesture": "the page wants a real click first",
    "nothing_to_cancel": "there was nothing to stop",
    "verify_failed": "it didn't seem to work",
    "vision_only": "it needs the AI that reads the screen",
}


def describe(kind: str, action: str | None, text: str | None) -> str:
    if kind == "button" and action:
        return BUTTON_NAMES.get(action, action.replace("_", " ").capitalize())
    if text:
        return f"“{text[:120]}”"
    return "Voice command" if kind == "voice" else "Typed command"


@dataclass
class Entry:
    command_id: str
    at: float
    who: str
    kind: str  # button | text | voice
    what: str
    done: bool = False
    ok: bool = False
    message: str = ""
    reason: str | None = None
    latency_ms: float = 0.0

    @property
    def outcome(self) -> str:
        """ "Done", "Working on it…", or why it failed."""
        if not self.done:
            return "Working on it…"
        if self.ok:
            return self.message or "Done"
        why = REASONS.get(self.reason or "", "")
        return self.message or (f"Failed: {why}" if why else "Failed")


class ActivityLog:
    def __init__(self, clock: Callable[[], float] = time.time) -> None:
        self._entries: deque[Entry] = deque(maxlen=MAX_ENTRIES)
        self._clock = clock
        self.on_change: Callable[[], None] | None = None

    def started(
        self, command_id: str, who: str, kind: str, action: str | None, text: str | None
    ) -> None:
        if any(e.command_id == command_id for e in self._entries):
            return  # a resent command (same id) is one line
        self._entries.append(
            Entry(command_id, self._clock(), who, kind, describe(kind, action, text))
        )
        self._changed()

    def finished(
        self,
        command_id: str,
        ok: bool,
        message: str,
        reason: str | None,
        latency_ms: float,
        heard: str | None = None,
    ) -> None:
        for entry in reversed(self._entries):
            if entry.command_id == command_id:
                entry.done, entry.ok, entry.reason = True, ok, reason
                entry.message = message[:200]
                entry.latency_ms = latency_ms
                if heard and entry.kind == "voice":
                    entry.what = describe("voice", None, heard)
                self._changed()
                return

    def entries(self) -> list[Entry]:
        """Newest first."""
        return list(reversed(self._entries))

    def clear(self) -> None:
        self._entries.clear()
        self._changed()

    def _changed(self) -> None:
        if self.on_change is not None:
            self.on_change()
