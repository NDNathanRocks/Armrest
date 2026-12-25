"""This TV's button gallery: buttons one phone made (shortcuts, saved commands) shared with every
phone of the TV. Kept on the PC in ``shared_buttons.json``; phones copy them into their own list.

Only owner phones add or remove (service.py checks). A shared button runs as the phone that
taps it, with that phone's rights, so a guest copying a shortcut still cannot press keys.
"""

from __future__ import annotations

import contextlib
import json
import logging
import secrets
from collections.abc import Callable, Iterable
from pathlib import Path

from pydantic import ValidationError

from contracts import MAX_SHARED_BUTTONS, SharedButton, SharedButtonDraft
from datafiles import read_saved
from remote_input import key_combo_allowed

log = logging.getLogger(__name__)

MODS_ORDER = ("ctrl", "alt", "shift")


def signature(b: SharedButtonDraft) -> tuple[str, ...]:
    """What a button does: two buttons doing the same are one button in the gallery."""
    if b.kind == "say":
        return ("say", " ".join((b.text or "").lower().split()))
    return ("key", b.key or "", *[m for m in MODS_ORDER if m in b.mods])


class GalleryFull(ValueError):
    pass


class SharedButtonStore:
    """A missing or damaged file means an empty gallery."""

    def __init__(
        self,
        path: Path | None = None,
        on_change: Callable[[list[SharedButton]], None] | None = None,
    ) -> None:
        self._path = path
        self.on_change = on_change or (lambda _items: None)
        self._unread = False  # the file is there but could not be read
        self._items = self._load()

    def items(self) -> list[SharedButton]:
        return [*self._items]

    def share(self, drafts: Iterable[SharedButtonDraft], by: str) -> tuple[int, int]:
        """Add these buttons; returns (added, already there). One already in the gallery takes
        the new name. Shortcuts the PC would refuse to press are left out. Raises GalleryFull
        when nothing new fits."""
        added = known = 0
        items = [*self._items]
        full = False
        for draft in drafts:
            if draft.kind == "key" and not key_combo_allowed(draft.key or "", draft.mods):
                continue
            sig = signature(draft)
            at = next((i for i, b in enumerate(items) if signature(b) == sig), None)
            if at is not None:
                known += 1
                if draft.label and draft.label != items[at].label:
                    items[at] = items[at].model_copy(update={"label": draft.label})
                continue
            if len(items) >= MAX_SHARED_BUTTONS:
                full = True
                continue
            mods = [m for m in MODS_ORDER if m in draft.mods]
            items.append(
                SharedButton(
                    id=f"sb_{secrets.token_hex(5)}",
                    label=draft.label.strip(),
                    kind=draft.kind,
                    key=draft.key,
                    mods=mods,
                    text=draft.text.strip() if draft.text else None,
                    by=by[:64],
                )
            )
            added += 1
        if items != self._items:
            self._items = items
            self._changed()
        if full and added == 0:
            raise GalleryFull(
                f"This TV already has {MAX_SHARED_BUTTONS} shared buttons. Remove one first."
            )
        return added, known

    def remove(self, button_id: str) -> SharedButton | None:
        gone = next((b for b in self._items if b.id == button_id), None)
        if gone is not None:
            self._items = [b for b in self._items if b.id != button_id]
            self._changed()
        return gone

    # ------------------------------------------------------------------ storage

    def _changed(self) -> None:
        self._save()
        self.on_change(self.items())

    def _load(self) -> list[SharedButton]:
        self._unread = False
        if self._path is not None:
            with contextlib.suppress(OSError, ValueError, ValidationError, TypeError):
                try:
                    raw = json.loads(read_saved(self._path))
                except PermissionError:
                    self._unread = True
                    return []
                return [SharedButton.model_validate(b) for b in raw][:MAX_SHARED_BUTTONS]
        return []

    def _rejoin(self) -> bool:
        """After a file that could not be read: read it now and add to it, never write over it."""
        earlier = self._load()
        if self._unread:
            log.warning("%s still cannot be read: not saved", self._path)
            return False
        mine = {b.id for b in self._items}
        self._items = [*(b for b in earlier if b.id not in mine), *self._items][:MAX_SHARED_BUTTONS]
        return True

    def _save(self) -> None:
        if self._path is None or (self._unread and not self._rejoin()):
            return
        tmp = self._path.with_suffix(".tmp")
        try:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            data = [b.model_dump(exclude_none=True) for b in self._items]
            tmp.write_text(json.dumps(data), encoding="utf-8")
            tmp.replace(self._path)
        except OSError:
            log.warning("could not save the shared buttons", exc_info=True)
