"""Anonymous Wi-Fi usage totals for the owner's stats.

Phones on the home Wi-Fi talk to this PC directly, so the cloud relay never sees what they do,
and the owner's stats would miss every home that mostly uses Wi-Fi. This counts, per UTC day,
what phones did over the Wi-Fi (local_api.py) and sends the totals through the relay a few times
a day (cloud_relay_client.py) as contracts.UsageReport.

It also counts, for every command whichever way it came (service.py), how it ended: done or
failed, how fast, how it was carried out, the failure's fixed reason code (contracts.FailReason),
and which kind of app was in front ("app_netflix", from a fixed list: APPS); and once a day this
PC app's version. A PC that shares these tells the relay at hello (reports_results), and the
relay then leaves this PC's results out of its own counts.

What is sent: counts only ("commands: 40", "b_play_pause: 25", "fail_no_media: 2"). Never phone
ids or names, what was typed or said, page addresses or titles. Phones are told apart for "phones"
by a salted hash kept in the local file only. ARMREST_SHARE_USAGE=false turns it off (nothing is
then counted or sent).

Reports are increments since the last one, each with a random id the relay counts once, so a
report resent after a dropped connection is not counted twice. The file keeps the last 8 days;
a day the relay could not hear about in that time is dropped.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import logging
import os
import re
import secrets
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from contracts import (
    AudioBegin,
    CmdButton,
    CmdResultPayload,
    CmdText,
    InputKey,
    InputPointer,
    InputText,
    Message,
    NowPlaying,
    UsageReportPayload,
)
from datafiles import read_saved

log = logging.getLogger(__name__)

KEEP_DAYS = 8
MAX_COUNT = 100_000  # the relay ignores anything bigger


# The kinds of app counted by name ("app_<key>"); the relay accepts only these (it keeps the same
# list: infra/lambdas/common/models.py APP_KEYS). Matched on the app's or site's name.
APPS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("ytmusic", ("music.youtube", "youtube music")),
    ("youtube", ("youtube", "youtu.be")),
    ("netflix", ("netflix",)),
    ("prime_video", ("primevideo", "prime video", "amazon")),
    ("disney_plus", ("disney",)),
    ("hulu", ("hulu",)),
    ("max", ("max.com", "hbo")),
    ("apple_tv", ("tv.apple", "apple tv")),
    ("paramount", ("paramount",)),
    ("peacock", ("peacock",)),
    ("crunchyroll", ("crunchyroll",)),
    ("twitch", ("twitch",)),
    ("spotify", ("spotify",)),
    ("apple_music", ("music.apple", "apple music", "itunes")),
    ("soundcloud", ("soundcloud",)),
    ("deezer", ("deezer",)),
    ("tidal", ("tidal",)),
    ("plex", ("plex",)),
    ("jellyfin", ("jellyfin",)),
    ("kodi", ("kodi",)),
    ("vlc", ("vlc",)),
)
APP_KEYS = frozenset({key for key, _ in APPS} | {"web", "desktop", "none"})


def app_key(playing: NowPlaying | None, tab_url: str | None) -> str:
    """Which kind of app a command was for: a known name, else "web" / "desktop" / "none"."""
    names = []
    if playing is not None:
        names.append(playing.app or "")
        if playing.source == "ytmusic":
            return "ytmusic"
        if playing.source == "youtube":
            return "youtube"
    names.append((tab_url or "").lower())
    text = " ".join(n.lower() for n in names)
    for key, words in APPS:
        if any(w in text for w in words):
            return key
    if playing is not None and playing.app:
        return "desktop"
    return "web" if tab_url else "none"


def version_key(version: str) -> str | None:
    """ "0.9.0" as "ver_0_9_0"; None for a version the stats do not track (a dev build)."""
    parts = version.split(".")
    if len(parts) == 3 and all(p.isdigit() and len(p) <= 3 for p in parts):
        return "ver_" + "_".join(str(int(p)) for p in parts)
    return None


def _day(ts: float) -> str:
    return dt.datetime.fromtimestamp(ts, dt.UTC).strftime("%Y-%m-%d")


class WifiUsage:
    def __init__(
        self,
        path: Path | None,
        enabled: bool = True,
        clock: Callable[[], float] = time.time,
        version: str = "",
    ) -> None:
        self._path = path
        self.enabled = enabled
        self._version = version_key(version)
        self._clock = clock
        self._lock = threading.Lock()
        # {day: {"counts": {...}, "sent": {...}, "phones": [hash...]}}
        self._days, salt = self._load()
        self._salt = salt or secrets.token_hex(16)

    # ------------------------------------------------------------------ counting

    def record(self, msg: Message, device_id: str) -> None:
        """Count one message a phone sent over the Wi-Fi."""
        if not self.enabled:
            return
        counts: dict[str, int] = {}
        once: str | None = None
        if isinstance(msg, CmdButton):
            counts = {"commands": 1, "cmd_button": 1, f"b_{msg.payload.action}": 1}
        elif isinstance(msg, CmdText):
            counts = {"commands": 1, "cmd_text": 1}
        elif isinstance(msg, AudioBegin):
            counts = {"commands": 1, "cmd_voice": 1}
        elif isinstance(msg, InputPointer):
            once = "touchpad"
        elif isinstance(msg, InputKey | InputText):
            once = "keyboard"
        else:
            return
        with self._lock:
            day = self._day_row(_day(self._clock()))
            phone = hashlib.sha256(f"{self._salt}|{device_id}".encode()).hexdigest()[:16]
            if phone not in day["phones"]:
                day["phones"].append(phone)
                counts["phones"] = 1
            if once is not None and not day["flags"].get(once):
                day["flags"][once] = 1
                counts[once] = 1
            if not counts:
                return  # a touchpad stream: nothing new after its first move of the day
            for name, n in counts.items():
                day["counts"][name] = min(MAX_COUNT, day["counts"].get(name, 0) + n)
            self._save()

    def result(self, result: CmdResultPayload, app: str) -> None:
        """Count how one command ended (any way in): done or failed and why, speed, method, app."""
        if not self.enabled:
            return
        counts = {"results_ok" if result.ok else "results_failed": 1}
        if result.latency_ms > 0:
            ms = result.latency_ms
            counts["lat_under_1s" if ms < 1000 else "lat_under_3s" if ms < 3000 else "lat_slow"] = 1
        if result.ok and result.tier_used != "none":
            counts[f"tier_{result.tier_used}"] = 1
        if not result.ok:
            counts[f"fail_{result.reason or 'other'}"] = 1
        counts[f"app_{app if app in APP_KEYS else 'web'}"] = 1
        with self._lock:
            day = self._day_row(_day(self._clock()))
            for name, n in counts.items():
                day["counts"][name] = min(MAX_COUNT, day["counts"].get(name, 0) + n)
            self._save()

    # ------------------------------------------------------------------ reporting

    def pending(self) -> list[UsageReportPayload]:
        """What the relay has not heard yet: one report per day with something new (and, once a
        day, which version this PC runs)."""
        if not self.enabled:
            return []
        out: list[UsageReportPayload] = []
        with self._lock:
            self._prune()
            today = self._day_row(_day(self._clock()))
            if self._version and not today["flags"].get("version"):
                today["flags"]["version"] = 1
                today["counts"][self._version] = 1
                self._save()
            for day, row in sorted(self._days.items()):
                delta = {
                    name: n - row["sent"].get(name, 0)
                    for name, n in row["counts"].items()
                    if n > row["sent"].get(name, 0)
                }
                if delta:  # 64 names at most per report: the rest go in the next one
                    counts = dict(sorted(delta.items())[:64])
                    report_id = secrets.token_hex(16)
                    out.append(UsageReportPayload(report_id=report_id, day=day, counts=counts))
        return out

    def sent(self, report: UsageReportPayload) -> None:
        """The report is on its way: do not send these counts again."""
        with self._lock:
            row = self._days.get(report.day)
            if row is None:
                return
            for name, n in report.counts.items():
                row["sent"][name] = row["sent"].get(name, 0) + n
            self._save()

    # ------------------------------------------------------------------ storage

    def _day_row(self, day: str) -> dict[str, Any]:
        row = self._days.get(day)
        if row is None:
            row = self._days[day] = {"counts": {}, "sent": {}, "phones": [], "flags": {}}
            self._prune()
        return row

    def _prune(self) -> None:
        oldest = _day(self._clock() - KEEP_DAYS * 86400)
        for day in [d for d in self._days if d < oldest]:
            del self._days[day]

    def _load(self) -> tuple[dict[str, dict[str, Any]], str | None]:
        """The saved days and the phone-hash salt; nothing usable if the file is missing or bad."""
        if self._path is None:
            return {}, None
        try:
            data = json.loads(read_saved(self._path))
        except (OSError, ValueError):
            return {}, None
        if not isinstance(data, dict):
            return {}, None
        days = data.get("days")
        good = {
            day: row
            for day, row in (days.items() if isinstance(days, dict) else [])
            if re.fullmatch(r"\d{4}-\d{2}-\d{2}", day)
            and isinstance(row, dict)
            and all(isinstance(row.get(k), dict) for k in ("counts", "sent", "flags"))
            and all(type(n) is int for k in ("counts", "sent") for n in row[k].values())
            and isinstance(row.get("phones"), list)
        }
        salt = data.get("salt")
        return good, salt if isinstance(salt, str) else None

    def _save(self) -> None:
        if self._path is None:
            return
        try:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self._path.with_suffix(".tmp")
            tmp.write_text(json.dumps({"salt": self._salt, "days": self._days}), encoding="utf-8")
            os.replace(tmp, self._path)
        except OSError:
            log.warning("could not save the Wi-Fi usage totals", exc_info=True)
