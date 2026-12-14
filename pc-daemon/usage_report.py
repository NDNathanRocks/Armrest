"""Anonymous Wi-Fi usage totals for the owner's stats.

Phones on the home Wi-Fi talk to this PC directly, so the cloud relay never sees what they do,
and the owner's stats would miss every home that mostly uses Wi-Fi. This counts, per UTC day,
what phones did over the Wi-Fi (local_api.py) and sends the totals through the relay a few times
a day (cloud_relay_client.py) as contracts.UsageReport.

What is sent: counts only ("commands: 40", "b_play_pause: 25", "phones: 2"). Never phone ids or
names, what was typed or said, page addresses or titles. Phones are told apart for "phones" by a
salted hash kept in the local file only. ARMREST_SHARE_USAGE=false turns it off (nothing is then
counted or sent).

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
import secrets
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from contracts import (
    AudioBegin,
    CmdButton,
    CmdText,
    InputKey,
    InputPointer,
    InputText,
    Message,
    UsageReportPayload,
)

log = logging.getLogger(__name__)

KEEP_DAYS = 8
MAX_COUNT = 100_000  # the relay ignores anything bigger


def _day(ts: float) -> str:
    return dt.datetime.fromtimestamp(ts, dt.UTC).strftime("%Y-%m-%d")


class WifiUsage:
    def __init__(
        self, path: Path | None, enabled: bool = True, clock: Callable[[], float] = time.time
    ) -> None:
        self._path = path
        self.enabled = enabled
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

    # ------------------------------------------------------------------ reporting

    def pending(self) -> list[UsageReportPayload]:
        """What the relay has not heard yet: one report per day with something new."""
        if not self.enabled:
            return []
        out: list[UsageReportPayload] = []
        with self._lock:
            self._prune()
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
            data = json.loads(self._path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}, None
        if not isinstance(data, dict):
            return {}, None
        days = data.get("days")
        good = {
            day: row
            for day, row in (days.items() if isinstance(days, dict) else [])
            if isinstance(row, dict)
            and all(isinstance(row.get(k), dict) for k in ("counts", "sent", "flags"))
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
