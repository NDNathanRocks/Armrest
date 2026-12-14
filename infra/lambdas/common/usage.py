"""Anonymous usage counts for the owner's dashboard (stats_api.py, dashboard/index.html).

Only totals are kept: one row per UTC day, ISO week and month, holding counters such as
"commands sent" or "phones that opened the app". Nothing in a row says which room, phone, IP or
command it came from.

Counting each home or phone once per day, week and month needs to remember who was already
counted. That is a marker row holding a one-way fingerprint (a truncated salted SHA-256) of
the room or device id, never the id itself. It expires a couple of days after its period ends;
week and month markers are kept one period longer, so a home active again this week can be
told from a new one ("returning", the retention rate), and are then gone.

Rows live in the idempotency table (pk + ttl, like the rate-limit counters): "stats#..." and
"seen#..." keys can never meet "<room_id>#<key>" idempotency keys (room ids have no "#" and
"stats" and "seen" are shorter than any room id).

Counting must never break the relay: every write here swallows and logs its own errors.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import logging
import re
import time
from collections.abc import Callable, Iterable
from typing import Any

from botocore.exceptions import ClientError

log = logging.getLogger(__name__)

STATS_TTL_S = 800 * 24 * 3600  # two years of history, for year-on-year growth
MARKER_GRACE_S = 2 * 24 * 3600
# How long past its period a marker lives: through the next period for weeks and months, to see
# who comes back (retention); a day marker is only for counting once.
_DAY_S = 24 * 3600
MARKER_KEEP_S = {
    "d": MARKER_GRACE_S,
    "w": 7 * _DAY_S + MARKER_GRACE_S,
    "m": 31 * _DAY_S + MARKER_GRACE_S,
}
# Kinds whose week / month return is counted as "returning_<kind>".
RETAINED = frozenset({"home_using"})
_NAME = re.compile(r"^[a-z0-9_]{1,48}$")
_SALT = "armrest-usage-v1|"
_MEMO_MAX = 20_000
PERIODS = ("d", "w", "m")


def day_key(ts: float) -> str:
    return dt.datetime.fromtimestamp(ts, dt.UTC).strftime("%Y-%m-%d")


def week_key(ts: float) -> str:
    year, week, _ = dt.datetime.fromtimestamp(ts, dt.UTC).isocalendar()
    return f"{year}-W{week:02d}"


def month_key(ts: float) -> str:
    return dt.datetime.fromtimestamp(ts, dt.UTC).strftime("%Y-%m")


def period_end(period: str, ts: float) -> int:
    """Unix time at which the day / ISO week / month holding ``ts`` ends."""
    day = dt.datetime.fromtimestamp(ts, dt.UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    if period == "d":
        end = day + dt.timedelta(days=1)
    elif period == "w":
        end = day + dt.timedelta(days=7 - day.weekday())
    else:
        first = day.replace(day=1)
        end = (first + dt.timedelta(days=32)).replace(day=1)
    return int(end.timestamp())


def period_key(period: str, ts: float) -> str:
    return {"d": day_key, "w": week_key, "m": month_key}[period](ts)


def previous_key(period: str, ts: float) -> str:
    """The key of the period before the one holding ``ts`` (last week, last month)."""
    day = dt.datetime.fromtimestamp(ts, dt.UTC)
    if period == "d":
        return day_key((day - dt.timedelta(days=1)).timestamp())
    if period == "w":
        return week_key((day - dt.timedelta(days=7)).timestamp())
    return month_key((day.replace(day=1) - dt.timedelta(days=1)).timestamp())


def day_start(day: str) -> float:
    """Noon UTC of a "YYYY-MM-DD" day: a time safely inside it."""
    return dt.datetime.strptime(day, "%Y-%m-%d").replace(hour=12, tzinfo=dt.UTC).timestamp()


def fingerprint(ident: str) -> str:
    return hashlib.sha256((_SALT + ident).encode()).hexdigest()[:20]


def safe_name(name: str) -> str | None:
    """A counter name, or None if it would not be a tidy, bounded attribute name."""
    name = name.lower().replace(".", "_").replace("-", "_")
    return name if _NAME.match(name) else None


class Usage:
    def __init__(self, table: Any, clock: Callable[[], float] = time.time) -> None:
        self._table = table
        self._clock = clock
        # Markers this container already wrote: a busy room is counted with one write a day,
        # not one per command.
        self._memo: set[str] = set()

    # ------------------------------------------------------------------ writing

    def add(self, counters: dict[str, int], at: float | None = None) -> None:
        """Add to the counters of today (or of the day holding ``at``), e.g. {"cmd_button": 1}."""
        self._add(f"stats#d#{day_key(self._clock() if at is None else at)}", counters)

    def seen(
        self, kind: str, ident: str, periods: Iterable[str] = PERIODS, at: float | None = None
    ) -> None:
        """Count ``ident`` once per period as ``active_<kind>`` (homes, phones...), for now or
        for the periods holding ``at``. For RETAINED kinds, a week or month whose ``ident`` was
        also active the period before counts as ``returning_<kind>`` too."""
        now = self._clock() if at is None else at
        fp = fingerprint(f"{kind}|{ident}")
        for period in periods:
            key = period_key(period, now)
            marker = f"seen#{period}#{key}#{kind}#{fp}"
            if marker in self._memo:
                continue
            try:
                self._table.put_item(
                    Item={"pk": marker, "ttl": period_end(period, now) + MARKER_KEEP_S[period]},
                    ConditionExpression="attribute_not_exists(pk)",
                )
                first = True
            except ClientError as err:
                first = False
                if err.response.get("Error", {}).get("Code") != "ConditionalCheckFailedException":
                    log.warning("usage marker failed: %s", err)
                    continue
            except Exception:  # noqa: BLE001 - counting must never break the relay
                log.warning("usage marker failed", exc_info=True)
                continue
            if len(self._memo) >= _MEMO_MAX:
                self._memo.clear()
            self._memo.add(marker)
            if first:
                counters = {f"active_{kind}": 1}
                if kind in RETAINED and period != "d" and self._was_seen(period, now, kind, fp):
                    counters[f"returning_{kind}"] = 1
                self._add(f"stats#{period}#{key}", counters)

    def once(self, name: str, keep_s: int) -> bool:
        """True the first time ``name`` (already anonymous) is claimed within ``keep_s``; False
        after that, or if the claim fails (then nothing is counted twice)."""
        try:
            self._table.put_item(
                Item={"pk": f"once#{name}", "ttl": int(self._clock()) + keep_s},
                ConditionExpression="attribute_not_exists(pk)",
            )
            return True
        except Exception:  # noqa: BLE001 - counting must never break the relay
            return False

    def _was_seen(self, period: str, ts: float, kind: str, fp: str) -> bool:
        marker = f"seen#{period}#{previous_key(period, ts)}#{kind}#{fp}"
        try:
            return "Item" in self._table.get_item(Key={"pk": marker})
        except Exception:  # noqa: BLE001 - counting must never break the relay
            log.warning("usage retention lookup failed", exc_info=True)
            return False

    def _add(self, pk: str, counters: dict[str, int]) -> None:
        names: dict[str, str] = {}
        values: dict[str, Any] = {":ttl": int(self._clock()) + STATS_TTL_S}
        parts: list[str] = []
        for i, (raw, n) in enumerate(counters.items()):
            name = safe_name(raw)
            if name is None or not n:
                continue
            names[f"#c{i}"] = name
            values[f":c{i}"] = int(n)
            parts.append(f"#c{i} :c{i}")
        if not parts:
            return
        names["#t"] = "ttl"
        try:
            self._table.update_item(
                Key={"pk": pk},
                UpdateExpression=f"ADD {', '.join(parts)} SET #t = if_not_exists(#t, :ttl)",
                ExpressionAttributeNames=names,
                ExpressionAttributeValues=values,
            )
        except Exception:  # noqa: BLE001 - counting must never break the relay
            log.warning("usage count failed", exc_info=True)

    # ------------------------------------------------------------------ reading

    def read(self, period: str, keys: list[str]) -> dict[str, dict[str, int]]:
        """Counters for each period key ("2026-12-13", "2026-W50", "2026-12"); {} if none."""
        out: dict[str, dict[str, int]] = {k: {} for k in keys}
        for start in range(0, len(keys), 100):  # BatchGetItem takes 100 keys at a time
            request = {
                "Keys": [{"pk": f"stats#{period}#{k}"} for k in keys[start : start + 100]],
                "ConsistentRead": True,
            }
            pending: dict[str, Any] = {self._table.name: request}
            while pending:
                resp = self._table.meta.client.batch_get_item(RequestItems=pending)
                for item in resp.get("Responses", {}).get(self._table.name, []):
                    key = str(item["pk"]).split("#", 2)[2]
                    out[key] = {
                        str(name): int(value)
                        for name, value in item.items()
                        if name not in ("pk", "ttl")
                    }
                pending = resp.get("UnprocessedKeys") or {}
        return out


def recent_keys(period: str, count: int, now: float) -> list[str]:
    """The last ``count`` period keys, oldest first, ending with the current one."""
    keys: list[str] = []
    cursor = dt.datetime.fromtimestamp(now, dt.UTC)
    while len(keys) < count:
        key = period_key(period, cursor.timestamp())
        if not keys or keys[-1] != key:
            keys.append(key)
        cursor -= dt.timedelta(days=1)
    return keys[::-1]
