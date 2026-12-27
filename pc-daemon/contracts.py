"""Canonical wire contracts: WebSocket/SSE envelopes shared by phone, relay and PC.

This module is the single source of truth. scripts/export_contracts.py exports its JSON
Schema to shared/contracts/envelope.schema.json for the PWA TypeScript codegen.
"""

from __future__ import annotations

import json
import os
import re
import time
from typing import Annotated, Any, Literal, get_args
from unicodedata import category

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, model_validator

PROTOCOL_VERSION = 1  # keep in sync with _EnvelopeBase.v
MAX_AUDIO_CHUNK_B64 = 24 * 1024
MAX_URL_LEN = 2000
NOT_WRITTEN = {"Cc", "Cf", "Cs", "Co", "Zl", "Zp"}  # Unicode: control, direction, line breaks

QuickAction = Literal[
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
    "volume_set",  # args: level 0-100 (the slider; applied at once, never queued)
    "seek_to",  # args: position_s >= 0 (the timeline slider; applied at once)
    "buy",  # opens where to buy on the TV (Store page or website); PC 1.0.0+, see RoomState.license
    "exit_fullscreen",  # PC 0.4.0+
    "duplicate_tab",  # PC 0.4.0+
    # PC 0.6.0+: owners only; shutdown waits SHUTDOWN_DELAY_S so it can be cancelled
    "pc_lock",
    "pc_sleep",
    "pc_shutdown",
    "pc_cancel_shutdown",
    "open_url",  # PC 0.6.0+, args: url (http/https) - "Share to TV" and the Open a link box
    # PC 0.8.0+, owners only: "Hand the remote to a friend". Answered at once with a pairing code
    # (CmdResultPayload.invite) for the phone to show as a QR or send as a link; never queued.
    "invite",
    # PC 0.9.0+ (capability "tab_list"): show or close one of the browser's tabs; args: tab_id
    # (RoomState.tabs). Applied at once, never queued.
    "tab_activate",
    "tab_close",
    # PC 0.9.0+ (capability "shared_buttons"), owners only: the TV's button gallery
    # (RoomState.shared_buttons). buttons_share args: buttons = a JSON array of SharedButtonDraft;
    # button_unshare args: button_id. Applied at once, never queued.
    "buttons_share",
    "button_unshare",
    # PC 1.0.0+ (capability "tab_reopen"): the page of a tab a phone closed a moment ago, in a new
    # tab; args: tab_id. The PC kept its full address: phones only see a shortened one.
    "tab_reopen",
    # PC 1.0.0+ (capability "timer_cancel"), args: timer_id (RoomState.timers).
    "timer_cancel",
    # PC 1.0.0+ (capability "timer_seen"), args: timer_id (RoomState.ringing): stop its bell.
    "timer_seen",
    # PC 1.0.0+ (capability "phone_roles"), owners only: make another phone an owner or a guest.
    # args: device_id (RoomState.devices), role. Applied at once, never queued.
    "set_role",
    # PC 1.0.0+ (capability "phone_remove"), args: device_id. A phone that forgets this TV takes
    # itself off its list; an owner's phone can take any other off. Applied at once.
    "phone_remove",
    # PC 1.0.0+ (capability "phone_names"), args: name. What this phone is called on this TV
    # ("Nick" instead of "iPhone 2"); "" is the phone's own name again. Applied at once.
    "set_name",
]

PointerAction = Literal[
    "click", "right_click", "middle_click", "double_click", "drag_start", "drag_end"
]
Modifier = Literal["ctrl", "alt", "shift"]
# One printable key or a named key. Dangerous ones (F4, Win, ...) are simply not expressible.
REMOTE_KEY_PATTERN = (
    r"^(?:[a-z0-9=\-]|enter|backspace|delete|tab|esc|space|left|right|up|down|home|end"
    r"|pageup|pagedown|f[1-9]|f1[0-2])$"
)


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class Empty(_Model):
    pass


# ----------------------------------------------------------------------------- room state


class NowPlaying(_Model):
    title: str
    source: Literal["youtube", "ytmusic", "other"] = "other"
    is_playing: bool = False
    position_s: float = 0.0
    duration_s: float = 0.0
    thumbnail_url: str | None = None
    app: str | None = Field(default=None, max_length=40)  # PC 0.6.0+: "Spotify" (not the TV tab)


TAB_ID_PATTERN = r"^[A-Za-z0-9_-]{1,64}$"
MAX_TABS = 25  # the whole room state must fit one 30 KB relay frame


class TabEntry(_Model):
    """One of the browser's open tabs, for the phone's tab list (PC 0.9.0+, "tab_list")."""

    id: str = Field(pattern=TAB_ID_PATTERN)
    title: str = Field(default="", max_length=120)
    url: str = Field(default="", max_length=300)  # trimmed: no query outside media sites
    active: bool = False  # the tab on screen


class TabInfo(_Model):
    """The web page the TV shows, so a phone can open it too ("Watch on this phone")."""

    url: str = Field(max_length=2048)
    title: str = Field(default="", max_length=300)
    saved: bool = False  # it is among the saved pages (the phones see its address shortened)


class TimerInfo(_Model):
    timer_id: str
    label: str
    ends_at: float
    action: str = "notify"
    alarm: bool = False  # set for a time of the day, also when it has a name of its own


class DevicePresence(_Model):
    device_id: str
    name: str
    online: bool
    last_seen: float
    role: Literal["owner", "guest"] = "owner"  # PC 1.0.0+; guests have no touchpad/keys/settings
    hue: int | None = Field(default=None, ge=0, lt=360)  # its colour on every phone and the TV


ReplyStyle = Literal["jarvis", "friendly", "brief"]
ReplyVoice = Literal["british_male", "british_female", "us_male", "us_female"]


class VoiceState(_Model):
    """This TV's spoken-reply preferences (saved on the PC, so every phone sees the same)."""

    enabled: bool = True
    style: ReplyStyle = "jarvis"
    voice: ReplyVoice = "british_male"
    buttons: bool = False  # also speak after button taps (spoken commands always do)
    engine: Literal["elevenlabs", "edge", "windows", "none"] = "none"  # what speaks right now


class BrowserState(_Model):
    """Browsing preferences saved on the PC."""

    adblock: bool = True  # close ad popups / block redirects from third-party sites


SHARED_BUTTON_ID_PATTERN = r"^sb_[A-Za-z0-9]{4,24}$"
MAX_SHARED_BUTTONS = 24  # with the tabs and saved pages, the room state still fits one frame
MAX_SHARE_ARG = 12_000  # the buttons_share JSON: 24 buttons of a 200-character command fit


class SharedButtonDraft(_Model):
    """One of a phone's own buttons, as it shares it: a keyboard shortcut or a command."""

    label: str = Field(default="", max_length=40)
    kind: Literal["key", "say"]
    key: str | None = Field(default=None, pattern=REMOTE_KEY_PATTERN)
    mods: list[Modifier] = Field(default_factory=list, max_length=3)
    text: str | None = Field(default=None, min_length=1, max_length=200)

    @model_validator(mode="after")
    def _one_kind(self) -> SharedButtonDraft:
        if self.kind == "key" and (self.key is None or self.text is not None):
            raise ValueError("a shortcut has a key and no text")
        if self.kind == "say" and (
            self.text is None or not self.text.strip() or self.key or self.mods
        ):
            raise ValueError("a command has text and no keys")
        return self


class SharedButton(SharedButtonDraft):
    """A button in this TV's gallery (PC 0.9.0+, "shared_buttons"): every phone of the TV sees
    it and can copy it into its own buttons. Tapping it runs as the tapping phone, with that
    phone's rights."""

    id: str = Field(pattern=SHARED_BUTTON_ID_PATTERN)
    by: str = Field(default="", max_length=64)  # the name of the phone that shared it


def parse_shared_drafts(raw: str) -> list[SharedButtonDraft]:
    """The buttons_share argument: 1 to MAX_SHARED_BUTTONS drafts, or ValueError."""
    if len(raw) > MAX_SHARE_ARG:
        raise ValueError("too many buttons at once")
    try:
        items = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ValueError("buttons must be a JSON array") from exc
    if not isinstance(items, list) or not 1 <= len(items) <= MAX_SHARED_BUTTONS:
        raise ValueError(f"share 1 to {MAX_SHARED_BUTTONS} buttons")
    return [SharedButtonDraft.model_validate(item) for item in items]


class Bookmark(_Model):
    """A page saved with "Save this page"; tapping it opens it in the current tab."""

    id: str = Field(min_length=1, max_length=32, pattern=r"^[A-Za-z0-9_-]+$")
    title: str = Field(max_length=120)
    url: str = Field(max_length=2000)


class LicenseState(_Model):
    """Shown while the app is not fully licensed (absent = paid, or a PC older than 1.0.0)."""

    status: Literal["trial", "expired"]
    days_left: int | None = None


AgentKind = Literal["windows", "mac", "extension"]
# What an agent can do; the phone shows a control only when its capability is listed. Unknown
# names from a newer agent are ignored by an older phone. Keep in step with
# web-remote/src/utils/capabilities.ts (the legacy set for PCs that send no list).
Capability = Literal[
    "media",  # play/pause, seek, next/prev in the TV browser
    "sliders",  # volume and timeline sliders
    "system_volume",  # volume is the computer's (else the page's)
    "app_media",  # Spotify, Apple Music & co, not only the browser
    "apps",  # the streaming apps row (open YouTube, Netflix ...)
    "tabs",  # new/next/previous/close/duplicate tab, back/forward/reload
    "fullscreen",
    "subtitles",
    "speed",
    "skip_ad",
    "scroll",
    "share",  # open_url: "Share to TV" and the Open a link box
    "assistant",  # free-form requests understood by the AI (else fixed phrases only)
    "voice_audio",  # recorded speech is sent to the agent (else on-device dictation only)
    "voice_replies",  # spoken replies on the TV
    "touchpad",  # the whole computer's pointer
    "keyboard",  # the whole computer's keyboard
    "page_pointer",  # a pointer inside the browser tab only
    "page_keyboard",  # typing into the browser tab only
    "ordered_typing",  # input.key and input.text may carry run + seq, and are typed in that order
    "power",  # lock, sleep, shut down
    "display_sleep",
    "tv_qr",  # show/hide the QR code on the TV
    "invite",  # hand the remote to a friend
    "remove_guests",  # a new QR code also cuts off guest phones; "remove every other phone"
    "tab_list",  # RoomState.tabs and the tab_activate / tab_close buttons
    "tab_reopen",  # the tab_reopen button: undo closing a tab
    "shared_buttons",  # RoomState.shared_buttons and the buttons_share / button_unshare buttons
    "phone_remove",  # the phone_remove button: a phone leaves, or an owner takes one off the list
    "phone_names",  # the set_name button: a phone says whose it is
    "phone_roles",  # the set_role button: an owner's phone makes another an owner or a guest
    "bookmarks",
    "timers",
    "timer_cancel",  # the timer_cancel button: stop a timer before it ends
    "timer_back",  # "bring back the timer with 299 seconds: Pasta" undoes cancelling one
    "timer_seen",  # RoomState.ringing and the timer_seen button: one answer stops every bell
    "adblock",
    "panic",
]


class AgentInfo(_Model):
    """Which kind of agent this TV runs, and what it can do (PC 0.8.0+, every agent)."""

    kind: AgentKind
    name: str = Field(default="", max_length=60)  # "Chrome on Mac", "Armrest for Windows"
    capabilities: list[Capability] = Field(default_factory=list, max_length=64)


class RoomState(_Model):
    pc_online: bool = False
    mode: Literal["cloud", "lan"] = "cloud"
    now_playing: NowPlaying | None = None
    tab: TabInfo | None = None  # the web page on the TV (None: none, or a PC without it)
    tabs: list[TabEntry] = Field(default_factory=list, max_length=MAX_TABS)  # the shown one first
    volume: int = Field(default=50, ge=0, le=100)
    muted: bool = False
    timers: list[TimerInfo] = Field(default_factory=list)
    ringing: list[TimerInfo] = Field(default_factory=list)  # ran out, and nobody has answered yet
    queue_depth: int = 0
    driver: str | None = None
    devices: list[DevicePresence] = Field(default_factory=list)
    daemon_version: str = ""  # the PC app version: the phone hides controls an older PC lacks
    update_available: str | None = None  # newer released version, if the daily check found one
    screen_off: bool = False  # turned off from a phone, and nobody has touched the PC since
    remote_input: bool = True  # touchpad/keyboard allowed (ARMREST_REMOTE_INPUT on the PC)
    voice: VoiceState = Field(default_factory=VoiceState)
    browser: BrowserState = Field(default_factory=BrowserState)
    bookmarks: list[Bookmark] = Field(default_factory=list, max_length=100)
    shared_buttons: list[SharedButton] = Field(default_factory=list, max_length=MAX_SHARED_BUTTONS)
    license: LicenseState | None = None
    agent: AgentInfo | None = None  # absent: a Windows PC older than 0.8.0 (phone uses the version)
    rev: int = 0


# ----------------------------------------------------------------------------- payloads


class PairRequestPayload(_Model):
    room_secret: str = ""  # from the QR; empty when pairing with a typed code
    device_name: str = Field(max_length=64)
    # The short code under the QR (PC/relay 0.6.0+), e.g. "K7QM4XPA"; see pair_codes.py.
    pair_code: str | None = Field(default=None, pattern=r"^[A-Za-z0-9-]{8,9}$")


class PairGrantedPayload(_Model):
    device_id: str
    device_token: str
    expires_at: float
    room_id: str | None = None  # set when pairing by code: the phone did not know its room


class PairCodePayload(_Model):
    """PC -> relay: accept this pairing code (only its SHA-256) for a while."""

    code_hash: str = Field(pattern=r"^[0-9a-f]{64}$")
    expires_s: int = Field(ge=30, le=900)


UsageName = Annotated[str, Field(pattern=r"^[a-z0-9_]{1,48}$")]
UsageCount = Annotated[int, Field(ge=0, le=100_000)]


class UsageReportPayload(_Model):
    """PC -> relay (relay feature "usage_report"): anonymous totals of what phones did over the
    home Wi-Fi, which the relay never sees, so the owner's stats count every home (usage_report.py).

    Increments since the last report for one UTC day: "commands", "cmd_button", "cmd_text",
    "cmd_voice", "b_<action>" per button, "phones" (phones first seen that day), "touchpad" and
    "keyboard" (1 the first time that day). No ids, names or contents. ``report_id`` makes a
    resent report count once. Off with ARMREST_SHARE_USAGE=false.
    """

    report_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    day: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    counts: dict[UsageName, UsageCount] = Field(max_length=64)


class PairCodeOkPayload(_Model):
    code_hash: str = Field(pattern=r"^[0-9a-f]{64}$")


class PairDeniedPayload(_Model):
    reason: str


class CmdButtonPayload(_Model):
    command_id: str
    idempotency_key: str
    action: QuickAction
    args: dict[str, str | int | float | bool] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _slider_args(self) -> CmdButtonPayload:
        """The two slider actions carry one number each, open_url one web address; nothing else
        rides along."""
        if self.action == "buttons_share":
            raw = self.args.get("buttons")
            if set(self.args) != {"buttons"} or not isinstance(raw, str):
                raise ValueError("buttons_share needs only buttons")
            parse_shared_drafts(raw)
            return self
        if self.action == "button_unshare":
            button_id = self.args.get("button_id")
            if (
                set(self.args) != {"button_id"}
                or not isinstance(button_id, str)
                or not re.match(SHARED_BUTTON_ID_PATTERN, button_id)
            ):
                raise ValueError("button_unshare needs only button_id")
            return self
        if self.action == "set_role":
            device_id = self.args.get("device_id")
            if (
                set(self.args) != {"device_id", "role"}
                or self.args["role"] not in ("owner", "guest")
                or not isinstance(device_id, str)
                or not 0 < len(device_id) <= 64
            ):
                raise ValueError("set_role needs only device_id and role (owner or guest)")
            return self
        if self.action == "set_name":
            name = self.args.get("name")
            if set(self.args) != {"name"} or not isinstance(name, str) or len(name) > 40:
                raise ValueError("set_name needs only a name of at most 40 characters")
            # an emoji this Python does not know yet is a name all the same; a joiner makes one
            if any(category(c) in NOT_WRITTEN and c != "\u200d" for c in name):
                raise ValueError("a name is plain text")
            return self
        if self.action == "phone_remove":
            device_id = self.args.get("device_id")
            if (
                set(self.args) != {"device_id"}
                or not isinstance(device_id, str)
                or not 0 < len(device_id) <= 64
            ):
                raise ValueError("phone_remove needs only device_id")
            return self
        if self.action in ("timer_cancel", "timer_seen"):
            timer_id = self.args.get("timer_id")
            if (
                set(self.args) != {"timer_id"}
                or not isinstance(timer_id, str)
                or not 0 < len(timer_id) <= 64
            ):
                raise ValueError(f"{self.action} needs only timer_id")
            return self
        if self.action in ("tab_activate", "tab_close", "tab_reopen"):
            tab_id = self.args.get("tab_id")
            if (
                set(self.args) != {"tab_id"}
                or not isinstance(tab_id, str)
                or not re.match(TAB_ID_PATTERN, tab_id)
            ):
                raise ValueError(f"{self.action} needs only tab_id")
            return self
        if self.action == "open_url":
            url = self.args.get("url")
            if (
                set(self.args) != {"url"}
                or not isinstance(url, str)
                or len(url) > MAX_URL_LEN
                or not re.match(r"^https?://[^\s]+$", url, re.IGNORECASE)
            ):
                raise ValueError("open_url needs only url: an http(s) address")
            return self
        key = {"volume_set": "level", "seek_to": "position_s"}.get(self.action)
        if key is None:
            return self
        value = self.args.get(key)
        top = 100 if key == "level" else 86400 * 2
        if (
            set(self.args) != {key}
            or isinstance(value, bool)
            or not isinstance(value, int | float)
            or not 0 <= value <= top
        ):
            raise ValueError(f"{self.action} needs only {key} between 0 and {top}")
        return self


class CmdTextPayload(_Model):
    command_id: str
    idempotency_key: str
    text: str = Field(min_length=1, max_length=500)


class InputPointerPayload(_Model):
    """Relative touchpad movement. scroll is in wheel notches, positive = down."""

    dx: int = Field(default=0, ge=-400, le=400)
    dy: int = Field(default=0, ge=-400, le=400)
    scroll: int = Field(default=0, ge=-30, le=30)
    action: PointerAction | None = None


class InputKeyPayload(_Model):
    key: str = Field(pattern=REMOTE_KEY_PATTERN)
    mods: list[Modifier] = Field(default_factory=list, max_length=3)
    # Only sent to an agent with the "ordered_typing" capability (typing_order.py)
    run: str | None = Field(default=None, min_length=1, max_length=40)
    seq: int | None = Field(default=None, ge=0)


class InputTextPayload(_Model):
    text: str = Field(min_length=1, max_length=200)
    run: str | None = Field(default=None, min_length=1, max_length=40)
    seq: int | None = Field(default=None, ge=0)


class AudioBeginPayload(_Model):
    command_id: str
    idempotency_key: str
    mime: str
    sample_rate: int | None = None


class AudioChunkPayload(_Model):
    command_id: str
    seq: int = Field(ge=0)
    b64: str = Field(max_length=MAX_AUDIO_CHUNK_B64)


class AudioEndPayload(_Model):
    command_id: str
    total_chunks: int = Field(ge=0)
    duration_ms: int = Field(ge=0)


class CmdAckPayload(_Model):
    command_id: str
    status: Literal["accepted", "queued", "duplicate", "rejected"]
    position: int | None = None
    # why a command was rejected: "rate_limited" (this phone is too fast) or "queue_full"
    reason: Literal["rate_limited", "queue_full"] | None = None


class AgentProgressPayload(_Model):
    command_id: str
    node: str
    status: str
    detail: str = ""


class Suggestion(_Model):
    """A one-tap follow-up offered with a failed result: the phone sends ``text`` as a command."""

    label: str = Field(max_length=60)
    text: str = Field(min_length=1, max_length=500)


class AskPrompt(_Model):
    """A question the assistant needs answered before it can act; the phone shows it as a card."""

    question: str = Field(min_length=1, max_length=300)
    choices: list[str] = Field(default_factory=list, max_length=6)
    listen: bool = False  # the phone should open its mic for the answer (voice commands only)
    expires_s: int = Field(default=60, ge=5, le=300)


class Invite(_Model):
    """A pairing code for a friend's phone (pair_codes.py): one use, gone after ``expires_s``."""

    code: str = Field(pattern=r"^[A-HJ-NP-Z2-9]{8}$")
    expires_s: int = Field(ge=1, le=900)


# Why a command failed, as a fixed code (never free text): counted in the owner's anonymous stats
# ("why commands fail") and mirrored by the relay (infra/lambdas/common/models.py FAIL_REASONS).
FailReason = Literal[
    "accessibility",
    "blocked",
    "cancelled",
    "click_failed",
    "cross_origin_iframe",
    "internal_error",
    "item_not_found",
    "no_browser",
    "no_media",
    "no_media_app",
    "no_search_bar",
    "no_session",
    "no_subtitle_control",
    "no_tab",
    "no_user_gesture",
    "not_understood",
    "nothing_to_cancel",
    "off_site",
    "selector_timeout",
    "timeout",
    "unsupported",
    "verify_failed",
    "vision_only",
    "vlm_not_found",
    "other",
]
FAIL_REASONS: frozenset[str] = frozenset(get_args(FailReason))


def fail_reason(code: str | None) -> FailReason:
    """A failure code as one of FailReason ("other" for anything new or unknown)."""
    return code if code in FAIL_REASONS else "other"  # type: ignore[return-value]


class CmdResultPayload(_Model):
    command_id: str
    ok: bool
    message: str
    tier_used: Literal["dom", "js", "vision", "os", "none"] = "none"
    latency_ms: float = 0.0
    heard: str = Field(default="", max_length=500)  # the words we acted on (voice / typed)
    detail: str = Field(
        default="", max_length=400
    )  # why it failed, for the phone's log ("answer": ok, told not done)
    suggest: Suggestion | None = None  # "no search bar here: open a new tab and search?"
    ask: AskPrompt | None = None  # a question for the user: the next thing they say answers it
    invite: Invite | None = None  # the answer to an "invite" button (PC 0.8.0+)
    reason: FailReason | None = None  # why it failed (PC 0.9.0+), for the anonymous stats
    # whose it was (PC 1.0.0+): the other phones say "Sam's iPhone: Paused", and keep quiet about
    # what went wrong on somebody else's
    by: str = Field(default="", max_length=64)


class PresencePayload(_Model):
    devices: list[DevicePresence]
    pc_online: bool = False
    revoked: list[str] = Field(
        default_factory=list, max_length=100
    )  # device ids, for offline LAN auth


class DeviceRevokePayload(_Model):
    device_id: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")


class RoomKeyPayload(_Model):
    """Per-room HS256 key the relay hands to the PC so it can verify device tokens offline."""

    key: str
    key_id: str


class ErrorPayload(_Model):
    code: str
    message: str
    retryable: bool = False


# ----------------------------------------------------------------------------- envelopes


class _EnvelopeBase(_Model):
    v: Literal[1] = 1
    id: str
    ts: float
    room_id: str
    from_: str = Field(alias="from")
    reply_to: str | None = None
    # PC -> relay (relay 0.8.0+, see RelayInfo): deliver to this phone only, not the whole room.
    # An older relay ignores it and sends to every phone, so only rely on it after relay.info.
    to: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{1,64}$")


class PairRequest(_EnvelopeBase):
    type: Literal["pair.request"] = "pair.request"
    payload: PairRequestPayload


class PairGranted(_EnvelopeBase):
    type: Literal["pair.granted"] = "pair.granted"
    payload: PairGrantedPayload


class PairDenied(_EnvelopeBase):
    type: Literal["pair.denied"] = "pair.denied"
    payload: PairDeniedPayload


class CmdButton(_EnvelopeBase):
    type: Literal["cmd.button"] = "cmd.button"
    payload: CmdButtonPayload


class CmdText(_EnvelopeBase):
    type: Literal["cmd.text"] = "cmd.text"
    payload: CmdTextPayload


class InputPointer(_EnvelopeBase):
    type: Literal["input.pointer"] = "input.pointer"
    payload: InputPointerPayload


class InputKey(_EnvelopeBase):
    type: Literal["input.key"] = "input.key"
    payload: InputKeyPayload


class InputText(_EnvelopeBase):
    type: Literal["input.text"] = "input.text"
    payload: InputTextPayload


class AudioBegin(_EnvelopeBase):
    type: Literal["audio.begin"] = "audio.begin"
    payload: AudioBeginPayload


class AudioChunk(_EnvelopeBase):
    type: Literal["audio.chunk"] = "audio.chunk"
    payload: AudioChunkPayload


class AudioEnd(_EnvelopeBase):
    type: Literal["audio.end"] = "audio.end"
    payload: AudioEndPayload


class CmdAck(_EnvelopeBase):
    type: Literal["cmd.ack"] = "cmd.ack"
    payload: CmdAckPayload


class AgentProgress(_EnvelopeBase):
    type: Literal["agent.progress"] = "agent.progress"
    payload: AgentProgressPayload


class CmdResult(_EnvelopeBase):
    type: Literal["cmd.result"] = "cmd.result"
    payload: CmdResultPayload


class StateSnapshot(_EnvelopeBase):
    type: Literal["state.snapshot"] = "state.snapshot"
    payload: RoomState


class StatePatch(_EnvelopeBase):
    """JSON-merge-patch (RFC 7386) of RoomState; rev must be included."""

    type: Literal["state.patch"] = "state.patch"
    payload: dict[str, Any]


class StateSyncPayload(_Model):
    # An agent's hello asks the relay what it supports (answered with relay.info, 0.8.0+);
    # phones send {}.
    relay_info: bool = False
    # PC 0.9.0+ sharing usage totals: it counts every command's result itself (usage_report.py),
    # so the relay leaves this PC's results out of its own counts (no double counting).
    reports_results: bool = False


class StateSync(_EnvelopeBase):
    type: Literal["state.sync"] = "state.sync"
    payload: StateSyncPayload = Field(default_factory=StateSyncPayload)


RelayFeature = Literal["unicast", "agent_subprotocol"]


class RelayInfoPayload(_Model):
    """Relay -> agent: what this relay can do. Unknown names are ignored (newer relays)."""

    features: list[str] = Field(default_factory=list, max_length=32)


class RelayInfo(_EnvelopeBase):
    type: Literal["relay.info"] = "relay.info"
    payload: RelayInfoPayload


class Presence(_EnvelopeBase):
    type: Literal["presence"] = "presence"
    payload: PresencePayload


class DeviceRevoke(_EnvelopeBase):
    """PC -> relay: cut a phone off (live connections are closed, future tokens refused)."""

    type: Literal["device.revoke"] = "device.revoke"
    payload: DeviceRevokePayload


class RoomKey(_EnvelopeBase):
    type: Literal["room.key"] = "room.key"
    payload: RoomKeyPayload


class RoomDelete(_EnvelopeBase):
    """PC -> relay: forget this room (its phones and records). "Delete my cloud data"."""

    type: Literal["room.delete"] = "room.delete"
    payload: Empty = Field(default_factory=Empty)


class RoomDeleted(_EnvelopeBase):
    """Relay -> PC: the room and every phone record of it are gone."""

    type: Literal["room.deleted"] = "room.deleted"
    payload: Empty = Field(default_factory=Empty)


class PairCode(_EnvelopeBase):
    """PC -> relay (0.6.0+): register the short pairing code shown under the QR."""

    type: Literal["pair.code"] = "pair.code"
    payload: PairCodePayload


class UsageReport(_EnvelopeBase):
    """PC -> relay: Wi-Fi usage totals for the owner's stats (see UsageReportPayload)."""

    type: Literal["usage.report"] = "usage.report"
    payload: UsageReportPayload


class PairCodeOk(_EnvelopeBase):
    """Relay -> PC: the code is stored; the TV may show it."""

    type: Literal["pair.code.ok"] = "pair.code.ok"
    payload: PairCodeOkPayload


class Ping(_EnvelopeBase):
    type: Literal["ping"] = "ping"
    payload: Empty = Field(default_factory=Empty)


class Pong(_EnvelopeBase):
    type: Literal["pong"] = "pong"
    payload: Empty = Field(default_factory=Empty)


class ErrorMsg(_EnvelopeBase):
    type: Literal["error"] = "error"
    payload: ErrorPayload


Message = Annotated[
    PairRequest
    | PairGranted
    | PairDenied
    | CmdButton
    | CmdText
    | InputPointer
    | InputKey
    | InputText
    | AudioBegin
    | AudioChunk
    | AudioEnd
    | CmdAck
    | AgentProgress
    | CmdResult
    | StateSnapshot
    | StatePatch
    | StateSync
    | RelayInfo
    | Presence
    | RoomKey
    | RoomDelete
    | RoomDeleted
    | PairCode
    | PairCodeOk
    | UsageReport
    | DeviceRevoke
    | Ping
    | Pong
    | ErrorMsg,
    Field(discriminator="type"),
]

message_adapter: TypeAdapter[Message] = TypeAdapter(Message)

# Types a phone may send; the relay and PC must reject anything else from a phone.
PHONE_TO_SERVER_TYPES = frozenset(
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


def new_id() -> str:
    """UUIDv7 (time-ordered) as a canonical string."""
    ms = time.time_ns() // 1_000_000
    rand = int.from_bytes(os.urandom(10), "big")
    value = (ms & ((1 << 48) - 1)) << 80
    value |= 0x7 << 76
    value |= ((rand >> 68) & 0xFFF) << 64
    value |= 0b10 << 62
    value |= rand & ((1 << 62) - 1)
    h = f"{value:032x}"
    return f"{h[:8]}-{h[8:12]}-{h[12:16]}-{h[16:20]}-{h[20:]}"


def envelope[E: _EnvelopeBase](
    cls: type[E], room_id: str, payload: Any, *, from_: str = "pc", reply_to: str | None = None
) -> E:
    """Build an outgoing envelope with a fresh id and timestamp."""
    return cls.model_validate(
        {
            "id": new_id(),
            "ts": time.time(),
            "room_id": room_id,
            "from": from_,
            "reply_to": reply_to,
            "payload": payload,
        }
    )


def parse_message(raw: str | bytes) -> Message:
    return message_adapter.validate_json(raw)


def dump_message(msg: BaseModel) -> str:
    return msg.model_dump_json(by_alias=True)


def build_schema() -> dict[str, Any]:
    return message_adapter.json_schema(by_alias=True, mode="validation")
