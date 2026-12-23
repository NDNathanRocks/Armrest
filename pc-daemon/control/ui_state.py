"""Small per-user facts about the window itself: has the welcome wizard been completed, and
where was the window last?"""

from __future__ import annotations

import base64
import binascii
import contextlib
import json
from pathlib import Path


class UiState:
    def __init__(self, path: Path) -> None:
        self.path = path

    def _load(self) -> dict[str, object]:
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        return data if isinstance(data, dict) else {}

    @property
    def setup_done(self) -> bool:
        return self._load().get("setup_done") is True

    def mark_setup_done(self) -> None:
        self._set("setup_done", True)

    @property
    def window_geometry(self) -> bytes | None:
        text = self._load().get("window_geometry")
        if not isinstance(text, str):
            return None
        try:
            return base64.b64decode(text, validate=True)
        except (binascii.Error, ValueError):
            return None

    def save_window_geometry(self, geometry: bytes) -> None:
        with contextlib.suppress(OSError):  # a convenience: never stops the window closing
            self._set("window_geometry", base64.b64encode(geometry).decode("ascii"))

    @property
    def update_notified(self) -> str | None:
        value = self._load().get("update_notified")
        return value if isinstance(value, str) else None

    def mark_update_notified(self, version: str) -> None:
        with contextlib.suppress(OSError):
            self._set("update_notified", version)

    def _set(self, key: str, value: object) -> None:
        data = self._load()
        data[key] = value
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps(data), encoding="utf-8")


FRESH_ROOM_S = 24 * 3600


def needs_welcome(state: UiState, paired_phones: int, room_age_s: float) -> bool:
    """Show the wizard on a fresh install only. The phone list fills in only once the relay
    answers, so an older room (made by an earlier version, or a day ago) counts as set up."""
    return not state.setup_done and paired_phones == 0 and room_age_s < FRESH_ROOM_S
