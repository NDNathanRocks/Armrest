"""Dependency-free envelope helpers for the relay Lambdas.

The canonical contract lives in pc-daemon/contracts.py (pydantic). Lambdas deliberately avoid
pydantic (smaller, faster cold starts); tests/infra/test_models_in_sync.py keeps the type sets
below identical to the contract.
"""

from __future__ import annotations

import json
import re
import time
import uuid
from typing import Any

PROTOCOL_VERSION = 1
MAX_FRAME_BYTES = 32 * 1024  # API Gateway WebSocket frame limit
ROOM_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
HEX64_RE = re.compile(r"^[0-9a-f]{64}$")
DEVICE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

# Phone -> relay/PC
PHONE_TYPES = frozenset(
    {
        "pair.request",
        "cmd.button",
        "cmd.text",
        "input.pointer",
        "input.key",
        "input.text",
        "audio.begin",
        "audio.chunk",
        "audio.end",
        "state.sync",
        "ping",
        "pong",
    }
)
# Commands that are forwarded to the PC (the phone must be authenticated)
COMMAND_TYPES = frozenset(
    {
        "cmd.button",
        "cmd.text",
        "input.pointer",
        "input.key",
        "input.text",
        "audio.begin",
        "audio.chunk",
        "audio.end",
    }
)
# Only these skip the per-message revocation read: they follow an audio.begin that was already
# vetted. Everything else (keyboard and mouse included) is re-checked on every message so a
# revoked phone fails closed even if the close of its socket was lost.
VETTED_FOLLOWUP_TYPES = frozenset({"audio.chunk", "audio.end"})
# Commands carrying an idempotency key that the relay de-duplicates
IDEMPOTENT_TYPES = frozenset({"cmd.button", "cmd.text", "audio.begin"})
# What this relay can do, told to an agent that asks in its hello (contracts.RelayInfo).
# unicast: a PC message with "to": <device_id> reaches that phone only.
# agent_subprotocol: an agent may log in with WebSocket subprotocols (browsers cannot set headers).
# keepalive: {"type":"keepalive"} frames are swallowed by API Gateway (template.yaml), no Lambda.
RELAY_FEATURES = ("unicast", "agent_subprotocol", "keepalive", "usage_report")
# Why a command failed (contracts.FailReason) and the kinds of app (pc-daemon/usage_report.APPS):
# the only names counted as fail_<reason> and app_<key>. tests/infra/test_models_in_sync.py checks
# both against the PC's lists.
FAIL_REASONS = frozenset(
    {
        "accessibility", "blocked", "cancelled", "click_failed", "cross_origin_iframe",
        "internal_error", "item_not_found", "no_browser", "no_media", "no_media_app",
        "no_search_bar", "no_session", "no_subtitle_control", "no_tab", "no_user_gesture",
        "not_understood", "nothing_to_cancel", "off_site", "selector_timeout", "timeout",
        "unsupported", "verify_failed", "vision_only", "vlm_not_found", "other",
    }
)  # fmt: skip
APP_KEYS = frozenset(
    {
        "ytmusic", "youtube", "netflix", "prime_video", "disney_plus", "hulu", "max", "apple_tv",
        "paramount", "peacock", "crunchyroll", "twitch", "spotify", "apple_music", "soundcloud",
        "deezer", "tidal", "plex", "jellyfin", "kodi", "vlc", "web", "desktop", "none",
    }
)  # fmt: skip
# The phone's buttons (contracts.QuickAction). Only these are counted by name in the usage totals,
# so a phone cannot fill the day's counters with made-up names. A newer action missing here is just
# not counted by name; tests/infra/test_models_in_sync.py says when to add it.
QUICK_ACTIONS = frozenset(
    {
        "play_pause",
        "next",
        "prev",
        "vol_up",
        "vol_down",
        "mute",
        "fullscreen",
        "skip_ad",
        "close_tab",
        "seek_fwd_10",
        "seek_back_10",
        "sleep_display",
        "show_qr",
        "panic",
        "back",
        "forward",
        "reload",
        "new_tab",
        "next_tab",
        "prev_tab",
        "scroll_up",
        "scroll_down",
        "subtitles",
        "volume_set",
        "seek_to",
        "buy",
        "exit_fullscreen",
        "duplicate_tab",
        "pc_lock",
        "pc_sleep",
        "pc_shutdown",
        "pc_cancel_shutdown",
        "open_url",
        "invite",
        "tab_activate",
        "tab_close",
        "tab_reopen",
        "buttons_share",
        "button_unshare",
        "set_role",
        "phone_remove",
        "set_name",
        "timer_cancel",
        "timer_seen",
    }
)
# PC -> every phone in the room (or one phone, with "to")
PC_BROADCAST_TYPES = frozenset(
    {"state.snapshot", "state.patch", "agent.progress", "cmd.ack", "cmd.result", "error"}
)


class EnvelopeError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def new_id() -> str:
    return str(uuid.uuid4())


def parse_envelope(raw: str) -> dict[str, Any]:
    if len(raw.encode("utf-8")) > MAX_FRAME_BYTES:
        raise EnvelopeError("too_large", "Message exceeds the 32 KB frame limit")
    try:
        msg = json.loads(raw)
    except (ValueError, RecursionError) as exc:  # nested thousands deep
        raise EnvelopeError("bad_message", "Message is not valid JSON") from exc
    if not isinstance(msg, dict):
        raise EnvelopeError("bad_message", "Message must be a JSON object")
    if msg.get("v") != PROTOCOL_VERSION:
        raise EnvelopeError("bad_version", "Unsupported protocol version")
    if not isinstance(msg.get("type"), str) or not isinstance(msg.get("id"), str):
        raise EnvelopeError("bad_message", "Message needs string type and id")
    if not isinstance(msg.get("payload"), dict):
        raise EnvelopeError("bad_message", "Message needs an object payload")
    return msg


def build(type_: str, room_id: str, payload: dict[str, Any], reply_to: str | None = None) -> str:
    return json.dumps(
        {
            "v": PROTOCOL_VERSION,
            "type": type_,
            "id": new_id(),
            "ts": time.time(),
            "room_id": room_id,
            "from": "relay",
            "reply_to": reply_to,
            "payload": payload,
        },
        separators=(",", ":"),
    )


def stamp_sender(msg: dict[str, Any], room_id: str, sender: str) -> str:
    """Overwrite client-supplied identity fields before forwarding."""
    forwarded = {**msg, "room_id": room_id, "from": sender}
    return json.dumps(forwarded, separators=(",", ":"))
