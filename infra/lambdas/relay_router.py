"""$default route: pairing, command relay (phone -> PC) and fan-out broadcast (PC -> phones)."""

from __future__ import annotations

import datetime as dt
import logging
import re
import time
import uuid
from typing import Any

from common import auth
from common.apigw import Gateway
from common.budget import spend, too_fast
from common.ddb import Store
from common.models import (
    APP_KEYS,
    COMMAND_TYPES,
    DEVICE_ID_RE,
    FAIL_REASONS,
    HEX64_RE,
    IDEMPOTENT_TYPES,
    PC_BROADCAST_TYPES,
    PHONE_TYPES,
    QUICK_ACTIONS,
    RELAY_FEATURES,
    VETTED_FOLLOWUP_TYPES,
    EnvelopeError,
    build,
    parse_envelope,
    stamp_sender,
)
from common.presence import broadcast_presence, presence_message
from common.runtime import get_gateway, get_store, prewarm
from common.usage import day_key, day_start, fingerprint

log = logging.getLogger(__name__)

MAX_PAIR_FAILURES = 5
MIN_CODE_TTL_S, MAX_CODE_TTL_S = 30, 900  # contracts.PairCodePayload.expires_s
OK = {"statusCode": 200}


def _error(
    gw: Gateway,
    conn_id: str,
    room_id: str,
    code: str,
    message: str,
    retryable: bool = False,
    reply_to: str | None = None,
) -> None:
    payload = {"code": code, "message": message, "retryable": retryable}
    gw.send(conn_id, build("error", room_id, payload, reply_to))


def handler(event: dict[str, Any], context: Any = None) -> dict[str, Any]:
    conn_id: str = event["requestContext"]["connectionId"]
    if too_fast(conn_id):  # a client in a loop: drop it here, before it costs a database read
        return OK
    store, gw = get_store(), get_gateway(event)
    conn = store.get_connection(conn_id)
    if conn is None:  # expired TTL row or a race with $disconnect
        gw.close(conn_id)
        return OK
    room_id = str(conn["room_id"])
    source = conn.get("source")  # (connections made before this was kept have none)
    if source is not None and not spend(store, str(source), 2):  # this one, and what it causes
        text = "Today's free limit is used up. It works again tomorrow."
        _error(gw, conn_id, room_id, "daily_limit", text)
        gw.close(conn_id)
        return OK
    try:
        msg = parse_envelope(event.get("body") or "")
    except EnvelopeError as exc:
        _error(gw, conn_id, room_id, exc.code, exc.message)
        return OK
    if conn["role"] == "pc":
        _from_pc(store, gw, conn, room_id, msg)
    else:
        _from_phone(store, gw, conn, room_id, msg)
    return OK


# ---------------------------------------------------------------------------- PC


def _from_pc(
    store: Store, gw: Gateway, conn: dict[str, Any], room_id: str, msg: dict[str, Any]
) -> None:
    conn_id = str(conn["connection_id"])
    kind = msg["type"]
    if kind in PC_BROADCAST_TYPES:
        to = msg.get("to")
        if to is not None and (not isinstance(to, str) or not DEVICE_ID_RE.match(to)):
            _error(gw, conn_id, room_id, "bad_message", "to: a device id", reply_to=msg["id"])
            return  # never fall back to the whole room: it may be meant for one phone only
        phones = [
            c["connection_id"]
            for c in store.list_connections(room_id)
            if c.get("role") == "phone"
            and c.get("authed")
            and (to is None or c.get("device_id") == to)
        ]
        if len(phones) > 1 and conn.get("source") is not None:
            spend(store, str(conn["source"]), len(phones) - 1)  # a copy each
        gw.broadcast(phones, stamp_sender(msg, room_id, "pc"))
        if kind == "cmd.result" and not conn.get("reports_results"):
            _count_result(store, msg["payload"])  # a PC sharing usage counts its own
    elif kind == "state.sync":  # the PC's hello after (re)connecting
        if msg["payload"].get("reports_results") is True:
            store.mark_reports_results(conn_id)
        key = auth.derive_room_key(store.master_key(), room_id)
        gw.send(
            conn_id,
            build("room.key", room_id, {"key": key, "key_id": auth.key_id(key)}, msg["id"]),
        )
        gw.send(conn_id, presence_message(store, room_id))
        if msg["payload"].get("relay_info") is True:  # older PCs do not ask, and would not parse it
            gw.send(
                conn_id, build("relay.info", room_id, {"features": list(RELAY_FEATURES)}, msg["id"])
            )
    elif kind == "device.revoke":
        _revoke(store, gw, conn_id, room_id, msg)
    elif kind == "room.delete":
        _delete_room(store, gw, conn_id, room_id, msg)
    elif kind == "pair.code":
        _register_code(store, gw, conn_id, room_id, msg)
    elif kind == "usage.report":
        _usage_report(store, room_id, msg["payload"])  # no reply: it costs a message
    elif kind == "ping":
        gw.send(conn_id, build("pong", room_id, {}, msg["id"]))
    elif kind not in ("pong", "keepalive"):  # keepalive: normally answered by API Gateway
        _error(
            gw,
            conn_id,
            room_id,
            "forbidden_type",
            f"{kind} is not accepted from the PC",
            reply_to=msg["id"],
        )


def _revoke(store: Store, gw: Gateway, conn_id: str, room_id: str, msg: dict[str, Any]) -> None:
    """Owner action: refuse the device from now on and drop its live connections."""
    device_id = msg["payload"].get("device_id")
    if not isinstance(device_id, str) or not DEVICE_ID_RE.match(device_id):
        _error(gw, conn_id, room_id, "bad_message", "device_id required", reply_to=msg["id"])
        return
    if not store.revoke_device(room_id, device_id):
        _error(gw, conn_id, room_id, "unknown_device", "No such device", reply_to=msg["id"])
        return
    for conn in store.list_connections(room_id):
        if conn.get("device_id") == device_id:
            # API Gateway closes without a code of ours: say why first, or the phone tries for ever
            _error(gw, str(conn["connection_id"]), room_id, "revoked", "This phone was removed")
            gw.close(str(conn["connection_id"]))
    broadcast_presence(store, gw, room_id)


def _register_code(
    store: Store, gw: Gateway, conn_id: str, room_id: str, msg: dict[str, Any]
) -> None:
    """The PC shows a short pairing code under its QR: remember its hash for a while."""
    payload = msg["payload"]
    code_hash, expires_s = payload.get("code_hash"), payload.get("expires_s")
    if (
        not isinstance(code_hash, str)
        or not HEX64_RE.match(code_hash)
        or not isinstance(expires_s, int)
        or isinstance(expires_s, bool)
        or not MIN_CODE_TTL_S <= expires_s <= MAX_CODE_TTL_S
    ):
        _error(gw, conn_id, room_id, "bad_message", "code_hash and expires_s", reply_to=msg["id"])
        return
    ts = msg.get("ts")
    sent_at = float(ts) if isinstance(ts, (int, float)) and 0 <= ts < 1e11 else 0.0
    if not store.put_pair_code(code_hash, room_id, expires_s, sent_at):
        _error(gw, conn_id, room_id, "code_taken", "Pick another code", reply_to=msg["id"])
        return
    gw.send(conn_id, build("pair.code.ok", room_id, {"code_hash": code_hash}, msg["id"]))


def _delete_room(
    store: Store, gw: Gateway, conn_id: str, room_id: str, msg: dict[str, Any]
) -> None:
    """Owner action ("delete my cloud data"): remove the room, its phones and connections.

    The PC is told first (its own record goes too), then every phone is disconnected; a phone
    that reconnects is refused as an unknown room and asks to pair again.
    """
    live = store.delete_room(room_id)
    gw.send(conn_id, build("room.deleted", room_id, {}, msg["id"]))
    for other in live:
        if other != conn_id:
            gw.close(other)
    log.info("room deleted on request")


# -------------------------------------------------------------------------- phone


def _from_phone(
    store: Store, gw: Gateway, conn: dict[str, Any], room_id: str, msg: dict[str, Any]
) -> None:
    conn_id = str(conn["connection_id"])
    kind = msg["type"]
    if kind not in PHONE_TYPES:
        _error(
            gw,
            conn_id,
            room_id,
            "forbidden_type",
            f"{kind} is not accepted from phones",
            reply_to=msg["id"],
        )
        return
    if kind == "ping":
        gw.send(conn_id, build("pong", room_id, {}, msg["id"]))
        return
    if kind == "pong":
        return
    if kind == "pair.request":
        _pair(store, gw, conn, room_id, msg)
        return
    if not conn.get("authed"):
        _error(gw, conn_id, room_id, "unauthorized", "Pair this device first", reply_to=msg["id"])
        return
    device_id = str(conn["device_id"])
    if kind not in VETTED_FOLLOWUP_TYPES:  # audio parts follow an already-vetted audio.begin
        device = store.get_device(room_id, device_id)
        if device is None or device.get("revoked"):
            _error(gw, conn_id, room_id, "revoked", "This phone was removed", reply_to=msg["id"])
            gw.close(conn_id)
            return

    if kind == "state.sync":
        _maybe_refresh_token(store, gw, conn, room_id, device_id)
        gw.send(conn_id, presence_message(store, room_id))
        _forward_to_pc(store, gw, conn_id, room_id, device_id, msg)
        return
    if kind in COMMAND_TYPES:
        _command(store, gw, conn_id, room_id, device_id, msg)


def _pair(
    store: Store, gw: Gateway, conn: dict[str, Any], room_id: str, msg: dict[str, Any]
) -> None:
    conn_id = str(conn["connection_id"])
    payload = msg["payload"]
    secret, name, code = (
        payload.get("room_secret"),
        payload.get("device_name"),
        payload.get("pair_code"),
    )
    named = isinstance(name, str) and 0 < len(name) <= 64
    if code is not None:  # typed from the TV: one use, and only on the connection it opened
        expected = conn.get("pair_code_hash")
        valid = (
            named
            and isinstance(code, str)
            and isinstance(expected, str)
            and auth.equals(expected, auth.sha256_hex(_normal_code(code)))
            and store.get_room(room_id) is not None  # deleted since the code was shown
            and store.consume_pair_code(expected, room_id)
        )
        reason = "invalid_code"
    else:
        room = store.get_room(room_id)
        valid = (
            room is not None
            and isinstance(secret, str)
            and named
            and auth.equals(str(room["room_secret_hash"]), auth.sha256_hex(secret))
        )
        reason = "invalid_secret"
    if not valid:
        store.usage.add({"pair_failures": 1})
        failures = store.record_pair_failure(conn_id)
        gw.send(conn_id, build("pair.denied", room_id, {"reason": reason}, msg["id"]))
        if failures >= MAX_PAIR_FAILURES or code is not None:  # a code gets one try per socket
            gw.close(conn_id)
        return
    assert isinstance(name, str)
    device_id = f"dev-{uuid.uuid4().hex[:12]}"
    store.put_device(room_id, device_id, name)
    key = auth.derive_room_key(store.master_key(), room_id)
    token, exp = auth.mint_device_token(key, room_id, device_id, time.time())
    store.authenticate_connection(conn_id, device_id, exp)
    granted: dict[str, Any] = {"device_id": device_id, "device_token": token, "expires_at": exp}
    if code is not None:
        granted["room_id"] = room_id  # the phone only knew the code
    gw.send(conn_id, build("pair.granted", room_id, granted, msg["id"]))
    broadcast_presence(store, gw, room_id)
    store.usage.add({"new_phones": 1, "new_phones_by_code": int(code is not None)})
    store.usage.seen("phone", f"{room_id}/{device_id}")


def _normal_code(code: str) -> str:
    return "".join(ch for ch in code.upper() if ch.isalnum())


def _maybe_refresh_token(
    store: Store, gw: Gateway, conn: dict[str, Any], room_id: str, device_id: str
) -> None:
    """Sliding expiry: hand a fresh 180-day token to devices that are active."""
    exp = float(conn.get("token_exp", 0))
    if exp - time.time() >= auth.REFRESH_WHEN_LEFT_S:
        return
    key = auth.derive_room_key(store.master_key(), room_id)
    token, new_exp = auth.mint_device_token(key, room_id, device_id, time.time())
    store.authenticate_connection(str(conn["connection_id"]), device_id, new_exp)
    gw.send(
        str(conn["connection_id"]),
        build(
            "pair.granted",
            room_id,
            {"device_id": device_id, "device_token": token, "expires_at": new_exp},
        ),
    )


def _forward_to_pc(
    store: Store, gw: Gateway, conn_id: str, room_id: str, device_id: str, msg: dict[str, Any]
) -> bool:
    room = store.get_room(room_id) or {}
    pc_conn = room.get("pc_connection_id")
    if pc_conn:
        delivery = gw.deliver(str(pc_conn), stamp_sender(msg, room_id, device_id))
        if delivery == "ok":
            return True
        if delivery == "failed":  # a hiccup on the way: the PC is still there, so keep its line
            text = "That didn't get through. Try it again."
            _error(gw, conn_id, room_id, "not_delivered", text, True, msg["id"])
            return False
        store.clear_pc_connection(room_id, str(pc_conn))
    _error(gw, conn_id, room_id, "pc_offline", "The PC is not connected", True, msg["id"])
    return False


def _command(
    store: Store, gw: Gateway, conn_id: str, room_id: str, device_id: str, msg: dict[str, Any]
) -> None:
    kind, payload = msg["type"], msg["payload"]
    key = payload.get("idempotency_key")
    if kind in IDEMPOTENT_TYPES:
        if not isinstance(key, str) or not key or len(key) > 128:
            _error(
                gw, conn_id, room_id, "bad_message", "idempotency_key required", reply_to=msg["id"]
            )
            return
        if not store.claim_idempotency(room_id, key):
            store.usage.add({"cmd_duplicates": 1})
            gw.send(
                conn_id,
                build(
                    "cmd.ack",
                    room_id,
                    {"command_id": str(payload.get("command_id", "")), "status": "duplicate"},
                    msg["id"],
                ),
            )
            return
    if not _forward_to_pc(store, gw, conn_id, room_id, device_id, msg):
        store.usage.add({"cmd_pc_offline": 1} if kind not in VETTED_FOLLOWUP_TYPES else {})
        if isinstance(key, str):
            store.release_idempotency(room_id, key)  # never delivered: allow the retry
        return
    _count_command(store, room_id, device_id, kind, payload)


# -------------------------------------------------------------------------- usage

# What each forwarded message counts as. Touchpad moves and keys arrive many times a second, so
# they only count which phones used the touchpad or keyboard that day; audio parts not at all.
_COMMAND_COUNTERS = {"cmd.button": "cmd_button", "cmd.text": "cmd_text", "audio.begin": "cmd_voice"}
_INPUT_KINDS = {
    "input.pointer": "touchpad_phone",
    "input.key": "keyboard_phone",
    "input.text": "keyboard_phone",
}


def _count_command(
    store: Store, room_id: str, device_id: str, kind: str, payload: dict[str, Any]
) -> None:
    if kind in _INPUT_KINDS:
        store.usage.seen(_INPUT_KINDS[kind], f"{room_id}/{device_id}", periods=("d",))
        return
    counter = _COMMAND_COUNTERS.get(kind)
    if counter is None:
        return
    counts = {"commands": 1, counter: 1}
    action = payload.get("action")
    if kind == "cmd.button" and isinstance(action, str) and action in QUICK_ACTIONS:
        counts[f"b_{action}"] = 1  # which buttons people use
    store.usage.add(counts)
    store.usage.seen("home_using", room_id)
    store.usage.seen("phone_using", f"{room_id}/{device_id}")


def _count_result(store: Store, payload: dict[str, Any]) -> None:
    ok = payload.get("ok")
    if not isinstance(ok, bool):
        return
    counts = {"results_ok" if ok else "results_failed": 1}
    latency = payload.get("latency_ms")
    if isinstance(latency, int | float) and not isinstance(latency, bool) and latency > 0:
        bucket = (
            "lat_under_1s" if latency < 1000 else "lat_under_3s" if latency < 3000 else "lat_slow"
        )
        counts[bucket] = 1
    tier = payload.get("tier_used")
    if isinstance(tier, str) and tier in ("dom", "js", "vision", "os"):
        counts[f"tier_{tier}"] = 1
    if not ok:
        reason = payload.get("reason")
        known = isinstance(reason, str) and reason in FAIL_REASONS
        counts[f"fail_{reason if known else 'other'}"] = 1
    store.usage.add(counts)


# ---------------------------------------------------------------------------- Wi-Fi usage
# The PC's anonymous totals of what phones did over the home Wi-Fi (contracts.UsageReportPayload),
# which never passes through here otherwise. Checked as strictly as a phone's message: a PC is a
# customer's machine, and its numbers go into the owner's dashboard.

_WIFI_COUNTERS = {
    "commands": "wifi_commands",
    "cmd_button": "wifi_cmd_button",
    "cmd_text": "wifi_cmd_text",
    "cmd_voice": "wifi_cmd_voice",
    "phones": "wifi_phones",
    "touchpad": "wifi_touchpad",
    "keyboard": "wifi_keyboard",
}
WIFI_REPORT_MAX_AGE_DAYS = 7
WIFI_REPORTS_PER_DAY = 200
WIFI_MAX_COUNT = 100_000
_REPORT_ID = re.compile(r"^[0-9a-f]{32}$")
# Counted under the same names the relay uses for its own (buttons, results), plus the PC's own:
# which apps commands were for, and its version (once a day).
_RESULT_NAMES = frozenset(
    {"results_ok", "results_failed", "lat_under_1s", "lat_under_3s", "lat_slow"}
    | {f"tier_{t}" for t in ("dom", "js", "vision", "os")}
)
_VERSION = re.compile(r"^ver_\d{1,2}_\d{1,3}_\d{1,3}$")


def _merged(name: str) -> bool:
    prefix, _, rest = name.partition("_")
    return (
        name in _RESULT_NAMES
        or (prefix == "b" and rest in QUICK_ACTIONS)
        or (prefix == "fail" and rest in FAIL_REASONS)
        or (prefix == "app" and rest in APP_KEYS)
        or bool(_VERSION.match(name))
    )


_DAY = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _usage_report(store: Store, room_id: str, payload: dict[str, Any]) -> None:
    report_id, day, counts = payload.get("report_id"), payload.get("day"), payload.get("counts")
    if not (isinstance(report_id, str) and _REPORT_ID.match(report_id)):
        return
    if not (isinstance(day, str) and _DAY.match(day)) or not isinstance(counts, dict):
        return
    if len(counts) > 64:
        return
    try:
        at = day_start(day)
        age = (dt.date.fromisoformat(day_key(time.time())) - dt.date.fromisoformat(day)).days
    except ValueError:
        return
    if not 0 <= age <= WIFI_REPORT_MAX_AGE_DAYS:
        return  # the future, or older than a week
    if store.bump_counter(f"usagerep#{room_id}", 86400) > WIFI_REPORTS_PER_DAY:
        return
    if not store.usage.once(f"wifi#{fingerprint(f'{room_id}|{report_id}')}", 10 * 86400):
        return  # this report was already counted
    out: dict[str, int] = {}
    for name, n in counts.items():
        if not isinstance(n, int) or isinstance(n, bool) or not 0 < n <= WIFI_MAX_COUNT:
            continue
        if name in _WIFI_COUNTERS:
            out[_WIFI_COUNTERS[name]] = n
        elif isinstance(name, str) and _merged(name):
            out[name] = 1 if name.startswith("ver_") else n  # the same totals as the relay's own
    if not out:
        return
    store.usage.add(out, at=at)
    if out.get("wifi_commands"):
        store.usage.seen("home_using", room_id, at=at)
        store.usage.seen("wifi_home", room_id, at=at)


prewarm()
