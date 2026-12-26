"""Saved pages ("Save this page"): a short list kept on the PC and shown on every phone."""

from __future__ import annotations

import contextlib
import json
import logging
import re
import secrets
from collections.abc import Callable
from pathlib import Path
from urllib.parse import urlparse

from pydantic import ValidationError

from agent.fastpath import straight
from contracts import Bookmark
from datafiles import atomic_write_text, read_saved

log = logging.getLogger(__name__)

MAX_BOOKMARKS = 100
# Every phone gets the list, inside one relay frame shared with the tabs and shared buttons.
MAX_TOTAL_BYTES = 16 * 1024
MAX_URL = 2000
_WORDS = re.compile(r"[^\W_]+")
_FILLER = {"the", "my", "page", "bookmark", "saved", "one", "a"}


class CannotSave(ValueError):
    """Why a page was not saved, in words for the person who asked."""


def _tokens(text: str) -> set[str]:
    return set(_WORDS.findall(text.lower()))


def _size(item: Bookmark) -> int:
    return len(item.model_dump_json().encode("utf-8")) + 1


class BookmarkStore:
    """``bookmarks.json``. A missing or damaged file means an empty list."""

    def __init__(
        self,
        path: Path | None = None,
        on_change: Callable[[list[Bookmark]], None] | None = None,
    ) -> None:
        self._path = path
        self._on_change = on_change or (lambda _items: None)
        self._unread = False  # the file is there but could not be read
        self._items = self._load()

    def items(self) -> list[Bookmark]:
        return [*self._items]

    def shown(self) -> list[Bookmark]:
        """What the phones list: the newest that fit. A longer list from an older version is kept
        whole on the PC, where every page still opens by name."""
        left, fits = MAX_TOTAL_BYTES, list[Bookmark]()
        for item in reversed(self._items):
            left -= _size(item)
            if left < 0:
                break
            fits.append(item)
        return fits[::-1]

    def add(self, title: str, url: str) -> tuple[Bookmark, bool]:
        """Save a page; returns (bookmark, created). Saving the same URL again just renames it."""
        if urlparse(url).scheme not in ("http", "https"):
            raise CannotSave("I can only save web pages")
        name = " ".join(title.split())[:120] or urlparse(url).hostname or "Saved page"
        for i, old in enumerate(self._items):
            if old.url == url:
                self._items[i] = old.model_copy(update={"title": name})
                self._changed()
                return self._items[i], False
        if len(url) > MAX_URL:  # cut short, it would open something else
            raise CannotSave("That page's address is too long to save")
        item = Bookmark(id=secrets.token_hex(3), title=name, url=url)
        items = [*self._items, item][-MAX_BOOKMARKS:]
        if sum(map(_size, items)) > MAX_TOTAL_BYTES:
            raise CannotSave("There's no room for another saved page. Remove one first")
        self._items = items
        self._changed()
        return item, True

    def has(self, url: str) -> bool:
        return any(b.url == url for b in self._items)

    def remove(self, bookmark_id: str) -> Bookmark | None:
        gone = next((b for b in self._items if b.id == bookmark_id), None)
        if gone is not None:
            self._items = [b for b in self._items if b.id != bookmark_id]
            self._changed()
        return gone

    def find(self, query: str) -> Bookmark | None:
        """An id, or the saved page whose title/site contains all the words said."""
        q = straight(query).strip().lower()
        if not q:
            return None
        for b in self._items:
            if b.id == q:
                return b
        want = _tokens(q) - _FILLER
        if not want:
            return None
        best: tuple[int, Bookmark] | None = None
        for b in self._items:
            have = _tokens(b.title) | _tokens(urlparse(b.url).hostname or "")
            if want <= have and (best is None or len(have) < best[0]):
                best = (len(have), b)  # the tightest match wins
        if best is not None:
            return best[1]
        # scripts written without spaces: "映画" inside "映画ランキング"
        return next((b for b in reversed(self._items) if q in straight(b.title).lower()), None)

    # ------------------------------------------------------------------ storage

    def _changed(self) -> None:
        self._save()
        self._on_change(self.shown())

    def _load(self) -> list[Bookmark]:
        self._unread = False
        if self._path is not None:
            with contextlib.suppress(OSError, ValueError, ValidationError, TypeError):
                try:
                    raw = json.loads(read_saved(self._path))
                except PermissionError:
                    self._unread = True
                    return []
                return [Bookmark.model_validate(b) for b in raw][-MAX_BOOKMARKS:]
        return []

    def _rejoin(self) -> bool:
        """After a file that could not be read: read it now and add to it, never write over it."""
        earlier = self._load()
        if self._unread:
            log.warning("%s still cannot be read: not saved", self._path)
            return False
        mine = {b.url for b in self._items}
        self._items = [*(b for b in earlier if b.url not in mine), *self._items][-MAX_BOOKMARKS:]
        return True

    def _save(self) -> None:
        if self._path is None or (self._unread and not self._rejoin()):
            return
        try:
            atomic_write_text(self._path, json.dumps([b.model_dump() for b in self._items]))
        except OSError:
            log.warning("could not save bookmarks", exc_info=True)
