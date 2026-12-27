"""CommandService: the daemon's brain between transports and the agent.

Transports (cloud relay client, LAN WebSocket, HTTP /api/command) hand it validated envelopes;
it owns the room state, audio reassembly + STT, the command queue and event publication.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import contextlib
import logging
import re
import time
import uuid
from collections.abc import Awaitable, Callable, Coroutine
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol
from urllib.parse import urlsplit, urlunsplit

from pydantic import BaseModel

from activity import ActivityLog
from agent.fastpath import clock_text
from agent.graph import AgentRunner
from agent.policy import url_allowed
from capabilities import desktop_agent
from command_queue import CommandQueue, CommandRequest, Priority, SubmitAck
from contracts import (
    MAX_TABS,
    PHONE_TO_SERVER_TYPES,
    TAB_ID_PATTERN,
    AgentProgress,
    AgentProgressPayload,
    AudioBegin,
    AudioChunk,
    AudioEnd,
    CmdAck,
    CmdAckPayload,
    CmdButton,
    CmdResult,
    CmdResultPayload,
    CmdText,
    DevicePresence,
    DeviceRevoke,
    ErrorMsg,
    ErrorPayload,
    InputKey,
    InputPointer,
    InputText,
    Invite,
    Message,
    NowPlaying,
    Pong,
    RoomState,
    SharedButton,
    StatePatch,
    StateSnapshot,
    TabEntry,
    TabInfo,
    TimerInfo,
    envelope,
    parse_shared_drafts,
)
from event_bus import EventBus
from executors.base import ActionResult, Browser, OSController
from media_sessions import AppMedia, MediaApps
from remote_input import key_combo_allowed, sanitize_typed_text
from roles import Role, RoleStore
from shared_buttons import GalleryFull, SharedButtonStore
from stt_engine import STTEngine, STTError
from telemetry import Telemetry
from timers import TimerService
from typing_order import TypingOrder
from usage_report import WifiUsage, app_key
from version import __version__

log = logging.getLogger(__name__)

MAX_AUDIO_BYTES = 2 * 1024 * 1024
MAX_AUDIO_PER_DEVICE = 2
MAX_AUDIO_TOTAL = 8
MAX_CONCURRENT_STT = 2
AUDIO_TTL_S = 30.0
AUDIO_GRACE_S = 4.0  # how long a recording may still be missing parts after audio.end arrived
# The refresh after each command runs on the command worker: a browser that stops answering must
# cost the next command a few seconds, never stop it (phones would say "No answer from the PC").
STATE_REFRESH_TIMEOUT_S = 8.0
SIDE_READ_TIMEOUT_S = 2.0  # what only adds to the picture: other players, the list of tabs
# While a phone watches: how often to glance at Edge's tab list for a change worth a refresh
TAB_WATCH_S = 1.5
# A phone that holds the mouse button down and then says nothing (app killed, Wi-Fi gone without a
# goodbye) lets it go after this long; a drag in progress sends moves many times a second.
DRAG_SILENCE_S = 20.0
# A guest phone away this long is removed (it can pair again from the TV's QR if it is back).
GUEST_EXPIRE_S = 24 * 3600


def shareable_url(url: str) -> str | None:
    """The TV page's address as every phone of the room (guests too, via the relay) may see it,
    for "Watch on this phone". A login or reset link can carry secrets, so this keeps scheme, host
    and path only: no user:password@, no #fragment (where sign-in tokens go), and the ?query only
    on the media sites (YouTube needs ?v=), never on other sites (?code=, ?token=...)."""
    try:
        parts = urlsplit(url)
        host = parts.hostname
        port = parts.port
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not host:
        return None
    netloc = f"{host}:{port}" if port else host
    bare = urlunsplit((parts.scheme, netloc, parts.path, "", ""))
    query = (
        parts.query if url_allowed(urlunsplit((parts.scheme, netloc, parts.path, "", ""))) else ""
    )
    shared = urlunsplit((parts.scheme, netloc, parts.path, query, "")) if query else bare
    return shared if len(shared) <= 2048 else None


class RoomStateStore:
    """Authoritative RoomState; every change publishes a merge-patch with a bumped rev."""

    def __init__(
        self, bus: EventBus, room_id: str, mode: Literal["cloud", "lan"] = "cloud"
    ) -> None:
        self._bus = bus
        self._room_id = room_id
        self._state = RoomState(mode=mode)

    @property
    def state(self) -> RoomState:
        return self._state

    def snapshot_message(self) -> StateSnapshot:
        return envelope(StateSnapshot, self._room_id, self._state)

    def update(self, **fields: Any) -> bool:
        current = self._state.model_dump()
        changed = {k: v for k, v in fields.items() if current.get(k) != _plain(v)}
        if not changed:
            return False
        rev = self._state.rev + 1
        self._state = RoomState.model_validate(
            {**current, **{k: _plain(v) for k, v in changed.items()}, "rev": rev}
        )
        patch = {k: _plain(v) for k, v in changed.items()} | {"rev": rev}
        self._bus.publish(envelope(StatePatch, self._room_id, patch))
        return True


async def _later(delay_s: float, then: Callable[[], Awaitable[None]]) -> None:
    await asyncio.sleep(delay_s)
    await then()


def _picture_url(url: str | None) -> str | None:
    """A picture's address for the phones. Some pages put the whole picture in it ("data:"): that
    alone is more than one relay message may hold, and phones could not show it anyway."""
    return url if url and len(url) <= 2000 and url.startswith(("https://", "http://")) else None


def _addressable(device_id: str) -> bool:
    """A relay device id ("dev-..."): "to" must match the contract's pattern."""
    return bool(re.fullmatch(r"[A-Za-z0-9_-]{1,64}", device_id))


def _plain(value: Any) -> Any:
    if isinstance(value, BaseModel):
        return value.model_dump()
    if isinstance(value, list):
        return [_plain(v) for v in value]
    return value


class LicenceGate(Protocol):
    """What the service needs from licensing.LicenceManager."""

    def allows(self) -> bool: ...
    def refusal(self) -> str: ...
    def buy(self) -> str: ...


class TokenBucket:
    """Per-key rate limiter: burst immediate actions, refilled at rate per second."""

    def __init__(
        self, rate: float, burst: float, clock: Callable[[], float] = time.monotonic
    ) -> None:
        self._rate, self._burst, self._clock = rate, burst, clock
        self._state: dict[str, tuple[float, float]] = {}

    def allow(self, key: str) -> bool:
        now = self._clock()
        tokens, last = self._state.get(key, (self._burst, now))
        tokens = min(self._burst, tokens + (now - last) * self._rate)
        if tokens < 1:
            self._state[key] = (tokens, now)
            return False
        self._state[key] = (tokens - 1, now)
        if len(self._state) > 1024:  # forget idle keys: bounded memory
            self._state = {k: v for k, v in self._state.items() if now - v[1] < 60}
        return True


@dataclass
class _AudioBuffer:
    """One phone's recording. The cloud relay handles every message in its own Lambda call, so
    begin / chunks / end can arrive in any order: the buffer fills from whichever comes first
    and the recording is processed once all three parts are present."""

    device_id: str
    started: float
    idempotency_key: str = ""
    mime: str = ""
    begun: bool = False  # audio.begin seen
    asked_by: str | None = None  # the id of audio.begin: what an error about it answers
    refused: tuple[str, str] | None = None  # error code and words: later parts are ignored
    expected: int | None = None  # total_chunks from audio.end, once seen
    duration_ms: int = 0
    deadline: asyncio.TimerHandle | None = None  # fires if parts are still missing after end
    chunks: dict[int, bytes] = field(default_factory=dict)
    size: int = 0


# The PC's own Control Center window, when it sends commands like a phone (the owner, at the PC).
THIS_PC = "this-pc"
# How often a phone hears that its touchpad or keyboard does nothing
INPUT_TOLD_S = 10.0
# How long typing that arrived early waits for the key before it (typing_order.py).
TYPING_WAIT_S = 0.3
# The answer to a command that also drops the relay link (a new QR code) needs a moment to get
# through the relay before the link goes; else the phone waits for it in vain.
ANSWER_GRACE_S = 1.0
# Commands from this computer itself: the window above, and its own programs on the loopback
# address (local_api). Phones cannot claim these ids: theirs come from the relay or lan_auth.
AT_THE_PC = frozenset({THIS_PC, "local"})
SLEEP_TIMER = "timer"  # main.py: what a timer that ran out presses
SHOP_AGAIN_S = 10.0


TAB_ACTIONS = {
    "tab_activate": "activate_tab",
    "tab_close": "close_tab_by_id",
    "tab_reopen": "open_tab",
}
CLOSED_TABS_KEPT = 10


def tab_name(tab: TabEntry | None) -> str:
    title = (tab.title if tab is not None else "").strip()
    return "the tab" if not title else title if len(title) <= 40 else f"{title[:39].rstrip()}…"


class CommandService:
    def __init__(
        self,
        *,
        room_id: str,
        bus: EventBus,
        runner: AgentRunner,
        browser: Browser,
        os_ctl: OSController,
        telemetry: Telemetry,
        timers: TimerService,
        stt: STTEngine | None = None,
        mode: Literal["cloud", "lan"] = "cloud",
        state_poll_s: float = 10.0,
        idle_poll_s: float = 60.0,
        remote_input: bool = True,
        media_apps: MediaApps | None = None,
    ) -> None:
        self.room_id = room_id
        self.bus = bus
        self.state = RoomStateStore(bus, room_id, mode)
        self.telemetry = telemetry
        self._runner = runner
        runner.set_progress(self.progress)
        self._browser = browser
        self._os = os_ctl
        self._apps = media_apps
        self._stt = stt
        self._timers = timers
        self._poll_s = state_poll_s
        self._idle_poll_s = idle_poll_s
        self._poll_wake = asyncio.Event()
        self._refresh_no = 0  # refreshes overlap: the last one begun has the last word
        self._refresh_shown = 0
        self._volume_set_at = 0  # refreshes begun before this one read an older volume
        self.queue = CommandQueue(self._run_command, on_result=self._on_result)
        self._audio: dict[tuple[str, str], _AudioBuffer] = {}  # (device_id, command_id)
        self._limiter = TokenBucket(rate=4.0, burst=12.0)
        self._input_told: dict[str, float] = {}  # phone -> when it last heard input is failing
        self._input_limiter = TokenBucket(rate=60.0, burst=150.0)  # touchpad is chatty by design
        self._slider_limiter = TokenBucket(rate=12.0, burst=30.0)  # a drag sends many values
        self._typing: dict[str, TypingOrder[InputKey | InputText]] = {}  # phone -> its keys
        self._typing_wait: dict[str, asyncio.TimerHandle] = {}
        self._after_answer: list[Callable[[], Awaitable[None]]] = []
        self._seek_lock = asyncio.Lock()  # seeks run beside other messages, one at a time
        self._input_lock = asyncio.Lock()
        self._typing_locks: dict[str, asyncio.Lock] = {}  # phone -> one batch of keys at a time
        self.remote_input_enabled = remote_input
        self.licence: LicenceGate | None = None  # set by main; None = always licensed (tests)
        self.is_saved: Callable[[str], bool] = lambda _url: False  # set by main (bookmarks.py)
        self._closed_tabs: dict[str, str] = {}  # tab id -> address, for "Undo"; never saved
        self._listed_tabs: dict[str, str] = {}  # ...and of those open when last looked
        self.roles = RoleStore(None)  # owner/guest phones; main gives it a file
        self.shared_buttons = SharedButtonStore(None)  # the TV's gallery; main gives it a file
        self.use_shared_buttons(self.shared_buttons)
        self.state.update(
            remote_input=remote_input,
            daemon_version=__version__,
            agent=desktop_agent(tv_overlay=False),  # main turns tv_qr on with the overlay
        )
        self._stt_slots = asyncio.Semaphore(MAX_CONCURRENT_STT)
        self._devices: dict[str, DevicePresence] = {}
        self._sockets: dict[str, int] = {}  # open Wi-Fi sockets per phone (two while it reconnects)
        self._dragging: str | None = None  # the phone holding the left mouse button down
        self._drag_timer: asyncio.TimerHandle | None = None
        self._letting_go: asyncio.Task[None] | None = None
        self._cloud_devices: list[DevicePresence] = []
        self.revoked: set[str] = set()
        self._shop_opened = -SHOP_AGAIN_S
        # Counts what phones do over the Wi-Fi for the owner's stats (set by main; None: off)
        self.wifi_usage: WifiUsage | None = None
        self.activity = ActivityLog()  # recent commands for the Control Center (memory only)
        self.on_revoke: Callable[[str], None] = lambda _device_id: None
        # A phone lost owner rights (revoked, or made a guest): main replaces the pairing code so
        # one it may have been shown before stops working.
        self.on_access_lost: Callable[[], None] = lambda: None
        self.on_activity: Callable[[], None] = lambda: None  # any phone message (HUD wake-up)
        self.on_level: Callable[[str], None] = lambda _text: None  # a slider's new value (HUD)
        # "Hand the remote to a friend": the live pairing code and its seconds left, or None
        # while the relay has not confirmed a fresh one. Set by main (pair_codes.PairCodes).
        self.invite_code: Callable[[], tuple[str, int] | None] | None = None
        # The relay can address one phone (relay.info "unicast", 0.8.0+): then an invite code goes
        # to the phone that asked only. Set by the relay client on every (re)connect.
        self.relay_unicast = False
        self.on_qr_toggle: Callable[[], bool] | None = None  # set when a TV overlay exists
        self.on_open_ui: Callable[[str], None] | None = None  # opens the PC Control Center
        # a phone paired for the first time (name, "owner" | "guest"): the PC says so, once
        self.on_new_phone: Callable[[str, str], None] = lambda _name, _role: None
        self._bg: set[asyncio.Task[None]] = set()
        self._poller: asyncio.Task[None] | None = None

    # ------------------------------------------------------------------ lifecycle

    async def start(self) -> None:
        await self.queue.start()
        self.state.update(pc_online=True)
        self._poller = asyncio.create_task(self._poll_state(), name="state-poller")

    async def stop(self) -> None:
        if self._poller is not None:
            self._poller.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._poller
        self._end_drag(self._dragging)
        if self._letting_go is not None:
            await asyncio.wait({self._letting_go}, timeout=2.0)
        for key in list(self._audio):
            self._drop_audio(key)
        for task in list(self._bg):
            task.cancel()
        await asyncio.gather(*self._bg, return_exceptions=True)
        await self.queue.stop()
        await self._timers.shutdown()
        self._os.keep_awake(False)
        self.state.update(pc_online=False)

    def progress(self, command_id: str, node: str, status: str, detail: str) -> None:
        self.bus.publish(
            envelope(
                AgentProgress,
                self.room_id,
                AgentProgressPayload(
                    command_id=command_id, node=node, status=status, detail=detail
                ),
            )
        )

    # ------------------------------------------------------------------ devices

    def is_guest(self, device_id: str) -> bool:
        return device_id not in AT_THE_PC and self.roles.role(device_id) == "guest"

    def set_role(self, device_id: str, role: Role) -> None:
        """Make a phone an owner or a guest (Control Center); every phone sees it at once."""
        if self.roles.set_role(device_id, role):
            if role == "guest":
                self.on_access_lost()
                self._end_drag(device_id)
            self._push_devices()

    def revoke_device(self, device_id: str) -> None:
        """Cut a phone off everywhere: LAN sockets, offline tokens and (via the bus) the relay."""
        if device_id in AT_THE_PC:  # the PC can always control itself: there is nothing to cut off
            return
        self.revoked.add(device_id)
        self.roles.forget(device_id)
        try:
            self.on_revoke(device_id)
        except Exception:  # noqa: BLE001 - the rest of cutting it off must still happen
            log.warning("a removed phone could not be recorded", exc_info=True)
        self.on_access_lost()
        self._end_drag(device_id)
        self._forget_typing(device_id)
        self._devices.pop(device_id, None)
        self._cloud_devices = [d for d in self._cloud_devices if d.device_id != device_id]
        self._push_devices()
        self.bus.publish(envelope(DeviceRevoke, self.room_id, {"device_id": device_id}))

    def set_cloud_devices(self, devices: list[DevicePresence]) -> None:
        """Relay presence is authoritative for cloud-paired phones (it lists every one)."""
        # A removal the relay has not carried out yet (cloud_relay_client sends it again): gone here
        devices = [d for d in devices if d.device_id not in self.revoked]
        self._cloud_devices = devices
        for d in devices:
            if not d.online and not self._sockets.get(d.device_id):
                self._end_drag(d.device_id)
        fresh = self.roles.strangers(d.device_id for d in devices)
        self.roles.meet(d.device_id for d in devices)
        self._announce(fresh, {d.device_id: d.name for d in devices})
        if not self.expire_guests():
            self._push_devices()

    def device_connected(self, device_id: str, name: str) -> None:
        if device_id not in AT_THE_PC:  # a browser tab on the PC itself is nobody's phone
            fresh = self.roles.strangers([device_id])
            self.roles.meet([device_id], every_phone=False)
            self._announce(fresh, {device_id: name})
        self._sockets[device_id] = self._sockets.get(device_id, 0) + 1
        now = time.time()
        self._devices[device_id] = DevicePresence(
            device_id=device_id, name=name, online=True, last_seen=now
        )
        self._remember_wifi(device_id, name, now)
        self._push_devices()

    def _remember_wifi(self, device_id: str, name: str, now: float) -> None:
        if device_id.startswith("lan-") and device_id not in self.revoked:
            self.roles.saw_on_wifi(device_id, name, now)

    def _announce(self, fresh: list[str], names: dict[str, str]) -> None:
        for device_id in fresh:
            try:
                name = self.roles.label(device_id, names.get(device_id) or "A phone")
                self.on_new_phone(name, self.roles.role(device_id))
            except Exception:  # noqa: BLE001 - a notification must never break pairing
                log.warning("new phone notice failed", exc_info=True)

    def _known_devices(self) -> list[DevicePresence]:
        cloud = {d.device_id for d in self._cloud_devices}
        lan = [d for d in self._devices.values() if d.device_id not in cloud]
        away = [  # paired over this Wi-Fi, not seen since the app started
            DevicePresence(device_id=i, name=name, online=False, last_seen=seen)
            for i, (name, seen) in self.roles.wifi_phones.items()
            if i not in self._devices and i not in self.revoked
        ]
        return [  # two phones that both say "iPhone" are told apart, and keep their names
            d.model_copy(update={"name": self.roles.label(d.device_id, d.name)})
            if d.device_id not in AT_THE_PC
            else d
            for d in [*self._cloud_devices, *lan, *away]
        ]

    def remove_guests(self) -> int:
        """Cut off every guest phone (after friends leave). Owners' phones keep working."""
        ids = {
            d.device_id for d in self._known_devices() if self.roles.role(d.device_id) == "guest"
        }
        ids |= self.roles.guests  # a guest the relay has not listed this session
        ids -= AT_THE_PC  # a browser on the PC itself is nobody's phone
        for device_id in sorted(ids):
            self.revoke_device(device_id)
        return len(ids)

    def remove_other_phones(self, keep: str) -> int:
        """Cut off every phone but ``keep`` (the owner's phone asking): a clean slate."""
        ids = {d.device_id for d in self._known_devices()} | self.roles.everyone
        ids -= AT_THE_PC | {keep}
        for device_id in sorted(ids):
            self.revoke_device(device_id)
        if keep and keep not in AT_THE_PC:  # asked for at the PC: the next phone is the owner
            self.roles.set_role(keep, "owner")
        return len(ids)

    def expire_guests(self, now: float | None = None) -> int:
        """A guest phone that has been away for GUEST_EXPIRE_S is removed: a friend who visited
        once does not keep the remote for ever."""
        cutoff = (time.time() if now is None else now) - GUEST_EXPIRE_S
        stale = [
            d.device_id
            for d in self._known_devices()
            if not d.online
            and 0 < d.last_seen < cutoff
            and d.device_id not in AT_THE_PC  # cannot be removed: it counted as removed for ever
            and self.roles.role(d.device_id) == "guest"
        ]
        for device_id in stale:
            log.info("guest phone %s away for a day: removed", device_id[:8])
            self.revoke_device(device_id)
        return len(stale)

    def device_disconnected(self, device_id: str) -> None:
        """One of the phone's sockets closed. A phone that changed Wi-Fi opens the new one before
        the old one is noticed dead, so it is offline only once the last has gone."""
        left = self._sockets.pop(device_id, 1) - 1
        if left > 0:
            self._sockets[device_id] = left
            return
        self._forget_typing(device_id)
        self._end_drag(device_id)
        if device_id in self._devices:
            now = time.time()
            self._devices[device_id] = self._devices[device_id].model_copy(
                update={"online": False, "last_seen": now}
            )
            self._remember_wifi(device_id, self._devices[device_id].name, now)
            self._push_devices()

    def _track_drag(self, action: str | None, device_id: str) -> None:
        """Remember who holds the mouse button; every message from them keeps the drag alive."""
        if action == "drag_start":
            self._dragging = device_id
        elif action is not None and self._dragging == device_id:
            self._dragging = None  # let go, or a click, which ends with the button up as well
        if self._dragging not in (device_id, None):
            return
        if self._drag_timer is not None:
            self._drag_timer.cancel()
            self._drag_timer = None
        if self._dragging is not None:
            loop = asyncio.get_running_loop()
            self._drag_timer = loop.call_later(DRAG_SILENCE_S, self._end_drag, device_id)

    def _end_drag(self, device_id: str | None) -> None:
        """The phone holding the mouse button down is gone: let the button go."""
        if device_id is None or self._dragging != device_id:
            return
        self._dragging = None
        if self._drag_timer is not None:
            self._drag_timer.cancel()
            self._drag_timer = None

        async def let_go() -> None:
            async with self._input_lock:
                await self._os.mouse_action("drag_end")

        self._letting_go = asyncio.create_task(let_go(), name="let-go-of-mouse")
        self._bg.add(self._letting_go)
        self._letting_go.add_done_callback(self._bg.discard)

    def _push_devices(self) -> None:
        merged = [
            d.model_copy(
                update={
                    "role": "guest" if self.is_guest(d.device_id) else "owner",
                    "hue": None if d.device_id in AT_THE_PC else self.roles.hue(d.device_id),
                }
            )
            for d in self._known_devices()
        ]
        was_watched = self.phones_online
        self.state.update(devices=merged)
        if self.phones_online and not was_watched:
            self._poll_wake.set()  # fresh position/volume for the phone that just arrived

    # ------------------------------------------------------------------ inbound

    async def handle_envelope(self, msg: Message, device_id: str) -> list[Message]:
        """Process one phone->PC envelope. Returns replies for the sender only."""
        replies = await self._dispatch(msg, device_id)
        # Errors carry the id they answer so a phone can ignore errors meant for its friends.
        return [
            # ("to": the relay then gives it to that phone only)
            r.model_copy(
                update={"reply_to": msg.id, "to": device_id if _addressable(device_id) else None}
            )
            if isinstance(r, ErrorMsg) and r.reply_to is None
            else r
            for r in replies
        ]

    def _buy(self) -> str:
        """Open the shop page on the TV. Any phone may ask, so tapping on opens no second page."""
        if self.licence is None:
            return "Already licensed."
        now = time.monotonic()
        if now - self._shop_opened < SHOP_AGAIN_S:
            return "The shop page is already open on the TV."
        self._shop_opened = now
        return self.licence.buy()

    async def _dispatch(self, msg: Message, device_id: str) -> list[Message]:
        if device_id in self.revoked:
            return [self._error("revoked", "This phone was removed")]
        if msg.type not in PHONE_TO_SERVER_TYPES:
            return [self._error("forbidden_type", f"{msg.type} is not accepted from phones")]
        if msg.type == "ping":
            return [envelope(Pong, self.room_id, {}, reply_to=msg.id)]
        self.on_activity()
        if msg.type == "state.sync":
            return [self.state.snapshot_message()]
        if isinstance(msg, CmdButton) and msg.payload.action == "buy":
            self._publish_result(msg.payload.command_id, True, self._buy(), device_id)
            return []
        if isinstance(msg, CmdButton) and msg.payload.action == "phone_remove":
            return self._handle_leave(
                msg.payload.command_id, str(msg.payload.args["device_id"]), device_id
            )
        if self.licence is not None and not self.licence.allows():
            return [self._error("trial_ended", self.licence.refusal())]
        if isinstance(msg, CmdButton) and msg.payload.action == "invite":
            return self._invite(msg.payload.command_id, device_id)
        if isinstance(msg, CmdButton):
            button = msg.payload
            if button.action in ("volume_set", "seek_to"):
                return await self._handle_slider(button.action, button.args, device_id)
            if button.action in ("buttons_share", "button_unshare"):
                return self._handle_shared(button.command_id, button.action, button.args, device_id)
            if button.action == "set_role":
                return self._handle_role(button.command_id, button.args, device_id)
            if button.action == "set_name":
                return self._handle_name(button.command_id, str(button.args["name"]), device_id)
            if button.action in ("tab_activate", "tab_close", "tab_reopen"):
                return await self._handle_tab(
                    button.command_id, button.action, str(button.args["tab_id"]), device_id
                )
            self.submit(
                CommandRequest(
                    command_id=button.command_id,
                    idempotency_key=button.idempotency_key,
                    device_id=device_id,
                    kind="button",
                    action=button.action,
                    args=button.args,
                )
            )
        elif isinstance(msg, CmdText):
            typed = msg.payload
            self.submit(
                CommandRequest(
                    command_id=typed.command_id,
                    idempotency_key=typed.idempotency_key,
                    device_id=device_id,
                    kind="text",
                    text=typed.text,
                )
            )
        elif isinstance(msg, InputKey | InputText):
            return await self._handle_typing(msg, device_id)
        elif isinstance(msg, InputPointer):
            return await self._handle_input(msg, device_id)
        elif isinstance(msg, AudioBegin):
            return self._audio_begin(msg, device_id)
        elif isinstance(msg, AudioChunk):
            return self._audio_chunk(msg, device_id)
        elif isinstance(msg, AudioEnd):
            return self._audio_end(msg, device_id)
        return []

    def use_shared_buttons(self, store: SharedButtonStore) -> None:
        """The TV's button gallery (main gives one kept in a file); every phone sees it."""
        self.shared_buttons = store

        def changed(items: list[SharedButton]) -> None:
            self.state.update(shared_buttons=items)

        store.on_change = changed
        changed(store.items())

    def _handle_shared(
        self,
        command_id: str,
        action: str,
        args: dict[str, str | int | float | bool],
        device_id: str,
    ) -> list[Message]:
        """Share buttons with every phone of this TV, or take one back. Owners only: a guest must
        not be able to slip a button named "Pause" that does something else onto the others'
        phones. Every phone sees the new gallery through the room state."""
        if self.is_guest(device_id):
            return [self._error("guest", "Only the TV owner's phones can share buttons.")]
        if not self._limiter.allow(device_id):
            return [self._error("rate_limited", "Slow down", retryable=True)]
        if action == "button_unshare":
            gone = self.shared_buttons.remove(str(args["button_id"]))
            self._publish_result(
                command_id,
                True,
                "Removed from this TV" if gone else "Already removed",
                device_id,
            )
            return []
        by = next((d.name for d in self._known_devices() if d.device_id == device_id), "")
        try:
            added, known = self.shared_buttons.share(parse_shared_drafts(str(args["buttons"])), by)
        except GalleryFull as full:
            self._publish_result(command_id, False, str(full), device_id)
            return []
        if added == 0:
            message = "Already on this TV" if known else "Those shortcuts can't be shared"
        else:
            message = f"Shared {added} button{'s' if added != 1 else ''} with every phone here"
        self._publish_result(command_id, added > 0 or known > 0, message, device_id)
        return []

    def _handle_role(
        self, command_id: str, args: dict[str, str | int | float | bool], device_id: str
    ) -> list[Message]:
        """An owner's phone makes another phone an owner or a guest. Not itself: the last owner
        could otherwise lock everyone out by a slip of the thumb."""
        if self.is_guest(device_id):
            return [self._error("guest", "Only the TV owner's phones can do that.")]
        if not self._limiter.allow(device_id):
            return [self._error("rate_limited", "Slow down", retryable=True)]
        other = next(
            (d for d in self._known_devices() if d.device_id == args["device_id"]),
            None,
        )
        if other is None or other.device_id == device_id:
            self._publish_result(
                command_id, False, "That phone isn't connected to this TV any more", device_id
            )
            return []
        role: Role = "owner" if args["role"] == "owner" else "guest"
        self.set_role(other.device_id, role)
        self._publish_result(
            command_id,
            True,
            f"{other.name} is now {'an owner' if role == 'owner' else 'a guest'}",
            device_id,
        )
        return []

    def _handle_name(self, command_id: str, name: str, device_id: str) -> list[Message]:
        """Any phone names itself, never another. Two of one name are told apart as before."""
        if not self._limiter.allow(device_id):
            return [self._error("rate_limited", "Slow down", retryable=True)]
        phone = next((d for d in self._known_devices() if d.device_id == device_id), None)
        if phone is None or device_id in AT_THE_PC:
            return [self._error("not_a_phone", "Only a paired phone has a name here.")]
        self.roles.call(device_id, name)
        self._push_devices()
        label = next(d.name for d in self._known_devices() if d.device_id == device_id)
        said = f"You're {label} here now"
        payload = CmdResultPayload(command_id=command_id, ok=True, message=said, by=device_id)
        reply = envelope(CmdResult, self.room_id, payload)  # friends see the name, not this
        return [reply.model_copy(update={"to": device_id}) if _addressable(device_id) else reply]

    def _handle_leave(self, command_id: str, leaving: str, device_id: str) -> list[Message]:
        """A phone that forgets this TV takes itself off the list; an owner's phone can take off
        any other, for the ones nobody has any more."""
        if leaving != device_id and self.is_guest(device_id):
            return [self._error("guest", "Only the TV owner's phones can do that.")]
        if not self._limiter.allow(device_id):
            return [self._error("rate_limited", "Slow down", retryable=True)]
        phone = next((d for d in self._known_devices() if d.device_id == leaving), None)
        if phone is None or leaving in AT_THE_PC:
            self._publish_result(command_id, True, "That phone is already gone", device_id)
            return []
        self.revoke_device(leaving)
        self._publish_result(command_id, True, f"{phone.name} removed", device_id)
        return []

    async def _handle_tab(
        self, command_id: str, action: str, tab_id: str, device_id: str
    ) -> list[Message]:
        """The phone's tab list: show or close a tab at once (Edge's own endpoints answer even
        while a page is busy), then send the new list straight away."""
        if not self._slider_limiter.allow(device_id):
            return [self._error("rate_limited", "Slow down", retryable=True)]
        name = TAB_ACTIONS[action]
        run = getattr(self._browser, name, None)
        if run is None:
            what = "bring tabs back" if action == "tab_reopen" else "list its tabs"
            return [self._error("unsupported", f"This TV can't {what}.")]
        tab = next((t for t in self.state.state.tabs if t.id == tab_id), None)
        target, said = tab_id, f"Showing {tab_name(tab)}"
        closing = ""
        if action == "tab_close":
            closing, said = await self._full_address(tab_id), f"Closed {tab_name(tab)}"
        elif action == "tab_reopen":
            if tab_id not in self._closed_tabs:
                await self._open_tabs()  # closed by words a moment ago: perhaps not noticed yet
            target, said = self._closed_tabs.pop(tab_id, ""), "The tab is back"
            if not target:
                self._publish_result(
                    command_id, False, "That tab can't be brought back.", device_id
                )
                return []
        try:
            # bringing a tab back may have to start the browser first
            result = await asyncio.wait_for(run(target), 20.0 if action == "tab_reopen" else 5.0)
        except Exception:
            log.warning("%s failed", name, exc_info=True)
            result = ActionResult(False, "dom", "The browser isn't answering.", "no_browser")
        kept = closing if result.ok else (target if action == "tab_reopen" else "")
        if kept:  # closed just now, or not brought back: Undo can (still) be tapped
            self._keep_closed(tab_id, kept)
        self._publish_result(
            command_id, result.ok, said if result.ok else (result.error or ""), device_id
        )
        tabs = await self._open_tabs()
        if tabs is not None:
            self.state.update(tabs=tabs)
        self._poll_wake.set()  # the new page's title, playing state and address
        return []

    async def reopen_last_tab(self) -> ActionResult:
        """ "Reopen the tab": the one closed last, by whomever."""
        await self._open_tabs()  # closed a moment ago: perhaps not noticed yet
        if not self._closed_tabs:
            return ActionResult(False, "dom", "There is no closed tab to bring back.", "no_tab")
        tab_id, url = self._closed_tabs.popitem()
        done = await self._browser.open_tab(url)  # type: ignore[attr-defined]
        if not done.ok:
            self._keep_closed(tab_id, url)
        return done  # type: ignore[no-any-return]

    def _keep_closed(self, tab_id: str, url: str) -> None:
        self._closed_tabs[tab_id] = url
        while len(self._closed_tabs) > CLOSED_TABS_KEPT:
            self._closed_tabs.pop(next(iter(self._closed_tabs)))

    async def _full_address(self, tab_id: str) -> str:
        """A web tab's whole address, kept on this PC only: the phones' list has it shortened."""
        with contextlib.suppress(Exception):
            listed = await asyncio.wait_for(self._browser.tab_list(), 2.0)  # type: ignore[attr-defined]
            url = next((t["url"] for t in listed or [] if t["id"] == tab_id), "")
            return url if url.startswith(("https://", "http://")) else ""
        return ""

    async def _handle_slider(
        self, action: str, args: dict[str, str | int | float | bool], device_id: str
    ) -> list[Message]:
        """The volume and timeline sliders: applied at once, not queued behind the agent, with no
        spoken or written reply (a drag would otherwise announce every step)."""
        if not self._slider_limiter.allow(device_id):
            return [self._error("rate_limited", "Slow down", retryable=True)]
        if action == "volume_set":
            level = round(float(args["level"]))
            result = await self._os.set_volume(level)
            if not result.ok:
                return [self._error("volume_failed", "The PC has no sound output right now")]
            self._volume_set_at = self._refresh_no
            self.state.update(volume=level, muted=False)
            self.on_level(f"Volume {level}%")
            return []
        position = float(args["position_s"])
        async with self._seek_lock:  # in the order the slider sent them
            shown = self.state.state.now_playing
            if shown is not None and shown.app and self._apps is not None:
                result = await self._apps.seek_to(position)  # the timeline belongs to Spotify & co
            else:
                result = await self._browser.seek_to(position)
        if not result.ok:
            message = result.error if result.fallback_reason == "unsupported" else None
            return [self._error("seek_failed", message or "There is nothing here to seek in")]
        self.on_level(clock_text(position))
        await self.refresh_state()
        return []

    async def _handle_typing(self, msg: InputKey | InputText, device_id: str) -> list[Message]:
        """Keys and text in the order they were typed, however the relay delivered them."""
        run, seq = msg.payload.run, msg.payload.seq
        if run is None or seq is None:  # an older phone app: as they come
            return await self._handle_input(msg, device_id)
        line = self._typing.setdefault(device_id, TypingOrder())
        due = line.arrive(run, seq, msg)
        self._watch_typing(device_id, line)
        return await self._type(due, device_id)

    async def _type(self, due: list[InputKey | InputText], device_id: str) -> list[Message]:
        replies: list[Message] = []
        # what was held goes out as one piece: a key arriving meanwhile comes after all of it
        async with self._typing_locks.setdefault(device_id, asyncio.Lock()):
            for msg in due:
                for reply in await self._handle_input(msg, device_id):
                    to = device_id if _addressable(device_id) else None
                    replies.append(reply.model_copy(update={"reply_to": msg.id, "to": to}))
        return replies

    def _watch_typing(self, device_id: str, line: TypingOrder[InputKey | InputText]) -> None:
        """While something waits for an earlier key, a clock runs; when it ends, type anyway."""
        if not line.waiting:
            self._stop_typing_wait(device_id)
        elif device_id not in self._typing_wait:
            loop = asyncio.get_running_loop()
            self._typing_wait[device_id] = loop.call_later(
                TYPING_WAIT_S, self._typing_overdue, device_id, line
            )

    def _stop_typing_wait(self, device_id: str) -> None:
        timer = self._typing_wait.pop(device_id, None)
        if timer is not None:
            timer.cancel()

    def _typing_overdue(self, device_id: str, line: TypingOrder[InputKey | InputText]) -> None:
        self._typing_wait.pop(device_id, None)

        async def type_it(due: list[InputKey | InputText]) -> None:
            for reply in await self._type(due, device_id):
                self.bus.publish(reply)

        self._spawn(type_it(line.give_up()))

    def _spawn(self, work: Coroutine[Any, Any, None]) -> None:
        task = asyncio.create_task(work)
        self._bg.add(task)
        task.add_done_callback(self._bg.discard)

    def _forget_typing(self, device_id: str) -> None:
        self._stop_typing_wait(device_id)
        self._typing.pop(device_id, None)
        lock = self._typing_locks.get(device_id)
        if lock is not None and not lock.locked():
            del self._typing_locks[device_id]

    def after_answer(self, then: Callable[[], Awaitable[None]]) -> None:
        """Do this once the running command's result has had time to reach the phone."""
        self._after_answer.append(then)

    async def _handle_input(
        self, msg: InputPointer | InputKey | InputText, device_id: str
    ) -> list[Message]:
        """Touchpad / keyboard: applied immediately (never queued behind the agent)."""
        if not self.remote_input_enabled:
            return [self._error("input_disabled", "Remote input is turned off on this PC")]
        if self.is_guest(device_id):
            return [self._error("guest", "Guests can't use the touchpad or keyboard.")]
        # letting go of the mouse button always gets through: refused, everything would be dragged
        lets_go = isinstance(msg, InputPointer) and msg.payload.action == "drag_end"
        if not self._input_limiter.allow(device_id) and not lets_go:
            return [self._error("rate_limited", "Slow down", retryable=True)]
        os_ctl = self._os
        async with self._input_lock:  # keep one phone's gesture in order, never interleaved
            if isinstance(msg, InputPointer):
                move = msg.payload
                self._track_drag(move.action, device_id)
                result = ActionResult(True, "os")
                if move.dx or move.dy:
                    result = await os_ctl.move_rel(move.dx, move.dy)
                if result.ok and move.scroll:
                    result = await os_ctl.scroll(move.scroll)
                if result.ok and move.action:
                    result = await os_ctl.mouse_action(move.action)
            elif isinstance(msg, InputKey):
                chord = msg.payload
                if not key_combo_allowed(chord.key, chord.mods):
                    name = "+".join([*chord.mods, chord.key])
                    return [self._error("key_not_allowed", f"{name} is blocked")]
                result = await os_ctl.press_key(chord.key, tuple(chord.mods))
            else:
                text = sanitize_typed_text(msg.payload.text)
                result = await os_ctl.type_text(text) if text else ActionResult(True, "os")
        return [] if result.ok else self._input_refused(result, device_id)

    def _input_refused(self, result: ActionResult, device_id: str) -> list[Message]:
        """The pointer or a key did nothing: the phone says why, not once per finger movement."""
        if result.fallback_reason == "not_allowed":  # this one key, so said each time
            return [self._error("key_not_allowed", result.error or "That key is blocked")]
        now = time.monotonic()
        if now - self._input_told.get(device_id, -INPUT_TOLD_S) < INPUT_TOLD_S:
            return []
        self._input_told[device_id] = now
        log.warning("remote input failed: %s", result.error)
        needs_access = result.fallback_reason == "accessibility" and result.error
        text = needs_access or "The TV did not accept that. A system window may be in the way."
        return [self._error("input_failed", text)]

    def _who(self, device_id: str) -> str:
        if device_id == THIS_PC:
            return "This PC"
        if device_id == SLEEP_TIMER:
            return "Sleep timer"
        name = next((d.name for d in self._known_devices() if d.device_id == device_id), "")
        return name or "A phone"

    async def local_command(
        self,
        *,
        action: str | None = None,
        args: dict[str, str | int | float | bool] | None = None,
        text: str | None = None,
    ) -> str | None:
        """A button or typed command from the PC's own window, run like a phone's (the owner's).
        Returns why it was refused, or None when it was accepted (the result follows on the bus
        and in the activity log)."""
        if self.licence is not None and not self.licence.allows():
            return self.licence.refusal()
        command_id = uuid.uuid4().hex
        if text is not None:
            text = text.strip()[:500]
            if not text:
                return "Type what the TV should do"
            req = CommandRequest(
                command_id=command_id,
                idempotency_key=command_id,
                device_id=THIS_PC,
                kind="text",
                text=text,
            )
        else:
            if action in ("volume_set", "seek_to"):
                replies = await self._handle_slider(action, args or {}, THIS_PC)
                errors = [r for r in replies if isinstance(r, ErrorMsg)]
                return errors[0].payload.message if errors else None
            req = CommandRequest(
                command_id=command_id,
                idempotency_key=command_id,
                device_id=THIS_PC,
                kind="button",
                action=action,  # type: ignore[arg-type]  # QuickAction, checked by the model
                args=args or {},
            )
        ack = self.submit(req)
        return "Slow down a little" if ack.status == "rejected" else None

    def submit(self, req: CommandRequest) -> SubmitAck:
        if req.effective_priority() != Priority.EMERGENCY and not self._limiter.allow(
            req.device_id
        ):
            ack = SubmitAck(command_id=req.command_id, status="rejected", reason="rate_limited")
        else:
            ack = self.queue.submit(req)
        if ack.status != "duplicate":  # a retried press is answered from cache: one line
            who = self._who(req.device_id)
            # a sleep timer pauses the film with the Stop button's action; nobody pressed Stop
            action = (
                "pause" if req.device_id == SLEEP_TIMER and req.action == "panic" else req.action
            )
            self.activity.started(req.command_id, who, req.kind, action, req.text)
        if ack.status == "rejected":
            why = "Too many commands at once" if ack.reason == "rate_limited" else "The TV is busy"
            self.activity.finished(req.command_id, False, why, None, 0.0)
        self.bus.publish(
            envelope(
                CmdAck,
                self.room_id,
                CmdAckPayload(
                    command_id=req.command_id,
                    status=ack.status,
                    position=ack.position,
                    reason=ack.reason,
                ),
            )
        )
        if ack.status == "duplicate" and ack.cached_result is not None:
            self.bus.publish(envelope(CmdResult, self.room_id, ack.cached_result))
        self._sync_queue_state()
        return ack

    def _error(
        self, code: str, message: str, retryable: bool = False, reply_to: str | None = None
    ) -> Message:
        return envelope(
            ErrorMsg,
            self.room_id,
            ErrorPayload(code=code, message=message, retryable=retryable),
            reply_to=reply_to,
        )

    # ------------------------------------------------------------------ audio

    def _gc_audio(self) -> None:
        now = time.monotonic()
        for key in [k for k, b in self._audio.items() if now - b.started > AUDIO_TTL_S]:
            self._drop_audio(key)

    def _drop_audio(self, key: tuple[str, str]) -> _AudioBuffer | None:
        buf = self._audio.pop(key, None)
        if buf is not None and buf.deadline is not None:
            buf.deadline.cancel()
        return buf

    def _audio_slot(self, device_id: str, command_id: str) -> _AudioBuffer:
        """The sender's buffer for this recording, created by whichever part arrives first.

        Buffers are namespaced by sender so one phone can never touch another phone recording,
        and capped so a flood of audio parts cannot exhaust memory (oldest are dropped first).
        """
        key = (device_id, command_id)
        buf = self._audio.get(key)
        if buf is None:
            self._gc_audio()
            mine = [k for k in self._audio if k[0] == device_id]
            while len(mine) >= MAX_AUDIO_PER_DEVICE:
                self._drop_audio(mine.pop(0))
            while len(self._audio) >= MAX_AUDIO_TOTAL:
                self._drop_audio(next(iter(self._audio)))
            buf = self._audio[key] = _AudioBuffer(device_id, time.monotonic())
        return buf

    def _audio_progress(self, key: tuple[str, str]) -> None:
        """Process the recording once begin, every chunk and end are in; else wait (bounded)."""
        buf = self._audio.get(key)
        if buf is None or buf.expected is None or buf.refused:
            return  # audio.end not seen yet: nothing to decide
        # (the count first: "expected" is whatever the phone said, and may be enormous)
        complete = len(buf.chunks) == buf.expected and all(
            i in buf.chunks for i in range(buf.expected)
        )
        if buf.begun and complete:
            self._drop_audio(key)
            audio = b"".join(buf.chunks[i] for i in range(buf.expected))
            self._spawn(self._transcribe_and_submit(key[1], buf, audio, buf.duration_ms))
        elif buf.deadline is None:  # late parts get a grace period before we give up
            buf.deadline = asyncio.get_running_loop().call_later(
                AUDIO_GRACE_S, self._audio_expired, key
            )

    def _audio_expired(self, key: tuple[str, str]) -> None:
        if self._drop_audio(key) is not None:
            self._publish_result(key[1], False, "Recording was incomplete, try again", key[0])

    def _audio_begin(self, msg: AudioBegin, device_id: str) -> list[Message]:
        p = msg.payload
        if self._stt is None:
            return [self._error("stt_unavailable", "Voice is not available on this PC")]
        buf = self._audio_slot(device_id, p.command_id)
        if buf.refused and buf.asked_by is None:  # a bad part overtook this: now it has an asker
            buf.asked_by = msg.id
            return self._refused(buf)
        if buf.refused:  # the same command recorded afresh
            self._drop_audio((device_id, p.command_id))
            buf = self._audio_slot(device_id, p.command_id)
        buf.idempotency_key, buf.mime, buf.begun = p.idempotency_key, p.mime, True
        buf.asked_by = msg.id
        self.bus.publish(
            envelope(
                CmdAck, self.room_id, CmdAckPayload(command_id=p.command_id, status="accepted")
            )
        )
        self._audio_progress((device_id, p.command_id))
        return []

    def _audio_chunk(self, msg: AudioChunk, device_id: str) -> list[Message]:
        p = msg.payload
        key = (device_id, p.command_id)
        buf = self._audio_slot(device_id, p.command_id)
        if buf.refused:
            return []
        try:
            data = base64.b64decode(p.b64, validate=True)
        except (binascii.Error, ValueError):
            return self._refuse_audio(buf, "bad_audio", "The recording arrived damaged")
        buf.size += len(data)
        if buf.size > MAX_AUDIO_BYTES:
            return self._refuse_audio(buf, "too_large", "Recording too long")
        buf.chunks[p.seq] = data
        self._audio_progress(key)
        return []

    def _refuse_audio(self, buf: _AudioBuffer, code: str, why: str) -> list[Message]:
        buf.refused = (code, why)
        buf.chunks.clear()
        if buf.deadline is not None:
            buf.deadline.cancel()
        return self._refused(buf)

    def _refused(self, buf: _AudioBuffer) -> list[Message]:
        """Answers audio.begin, as phones do not keep track of the parts; before that has come,
        the bad part itself (handle_envelope fills in its id)."""
        if buf.refused is None:
            return []
        to = buf.device_id if _addressable(buf.device_id) else None
        error = self._error(*buf.refused, reply_to=buf.asked_by)
        return [error.model_copy(update={"to": to})]

    def _audio_end(self, msg: AudioEnd, device_id: str) -> list[Message]:
        p = msg.payload
        buf = self._audio_slot(device_id, p.command_id)
        buf.expected, buf.duration_ms = p.total_chunks, p.duration_ms
        self._audio_progress((device_id, p.command_id))
        return []

    async def _transcribe_and_submit(
        self, command_id: str, buf: _AudioBuffer, audio: bytes, duration_ms: int
    ) -> None:
        assert self._stt is not None
        self.progress(command_id, "stt", "start", "")
        try:
            async with self._stt_slots:  # bound GPU/API concurrency however many phones talk
                transcript = await self._stt.transcribe(audio, buf.mime, audio_ms=duration_ms)
        except STTError:
            self._publish_result(command_id, False, "I could not hear that.", buf.device_id)
            return
        self.progress(command_id, "stt", "done", transcript.text)
        if not transcript.text.strip():
            self._publish_result(command_id, False, "I did not hear anything.", buf.device_id)
            return
        self.submit(
            CommandRequest(
                command_id=command_id,
                idempotency_key=buf.idempotency_key,
                device_id=buf.device_id,
                kind="voice",
                text=transcript.text,
            )
        )

    def _invite(self, command_id: str, device_id: str) -> list[Message]:
        """A pairing code for this phone to show a friend. Owners only: guests let no one in.

        Through the relay every reply reaches all of this TV's phones, which already could read
        the same code off the TV; only the phone that asked shows it.
        """
        if self.is_guest(device_id):
            return [self._error("guest", "Only the TV owner's phones can invite someone.")]
        if not self._limiter.allow(device_id):
            return [self._error("rate_limited", "Slow down", retryable=True)]
        # An older relay sends every PC reply to every phone in the room. Owners could read the
        # TV's code anyway; a guest must not, or it could pair again as an owner. So through such
        # a relay no code goes out while a guest is connected. A 0.8.0+ relay delivers the reply
        # to the asker only ("to"), and on the LAN a reply only ever reaches its asker.
        guest_online = any(d.online and self.is_guest(d.device_id) for d in self._cloud_devices)
        if guest_online and not self.relay_unicast:
            return [
                self._error(
                    "guest_present",
                    "A guest phone is connected, so the code can't be sent to this phone. "
                    "Show the QR on the TV instead.",
                )
            ]
        got = self.invite_code() if self.invite_code is not None else None
        if got is None:
            payload = CmdResultPayload(
                command_id=command_id, ok=False, message="Getting a code, one moment..."
            )
        else:
            code, expires_s = got
            payload = CmdResultPayload(
                command_id=command_id,
                ok=True,
                message="Invite ready",
                tier_used="os",
                invite=Invite(code=code, expires_s=expires_s),
            )
        reply = envelope(CmdResult, self.room_id, payload)
        return [reply.model_copy(update={"to": device_id}) if _addressable(device_id) else reply]

    def _publish_result(self, command_id: str, ok: bool, message: str, by: str) -> None:
        self.bus.publish(
            envelope(
                CmdResult,
                self.room_id,
                CmdResultPayload(command_id=command_id, ok=ok, message=message, by=by),
            )
        )

    # ------------------------------------------------------------------ queue hooks

    async def _run_command(self, req: CommandRequest) -> CmdResultPayload:
        self._sync_queue_state()
        result = await self._runner.run(req)
        if req.kind in ("voice", "text") and req.text:
            result = result.model_copy(update={"heard": req.text[:500]})  # shown in the phone log
        return result

    async def _on_result(self, req: CommandRequest, result: CmdResultPayload) -> None:
        if req.device_id != SLEEP_TIMER:  # nobody's: what it has to say is for every phone
            result = result.model_copy(update={"by": req.device_id})
        self.bus.publish(envelope(CmdResult, self.room_id, result))
        waiting, self._after_answer = self._after_answer, []
        for then in waiting:
            self._spawn(_later(ANSWER_GRACE_S, then))
        self.activity.finished(
            result.command_id,
            result.ok,
            result.message,
            result.reason,
            result.latency_ms,
            heard=result.heard,
        )
        if self.wifi_usage is not None:  # the owner's anonymous stats (usage_report.py)
            room = self.state.state
            self.wifi_usage.result(
                result, app_key(room.now_playing, room.tab.url if room.tab else None)
            )
        await self.refresh_state()
        self._sync_queue_state()

    def _sync_queue_state(self) -> None:
        self.state.update(queue_depth=self.queue.depth, driver=self.queue.driver)

    # ------------------------------------------------------------------ state

    async def _volume_now(self) -> tuple[int, bool] | None:
        """None when there is nothing to read: the TV that carried the sound is off, say."""
        try:
            return await asyncio.wait_for(self._os.get_volume(), SIDE_READ_TIMEOUT_S)
        except Exception:
            log.debug("the volume could not be read; keeping the last one", exc_info=True)
            return None

    async def _app_media(self) -> AppMedia | None:
        if self._apps is None:
            return None
        try:
            return await asyncio.wait_for(self._apps.current(), SIDE_READ_TIMEOUT_S)
        except Exception:
            log.debug("the other players did not answer", exc_info=True)
            return None

    async def refresh_state(self) -> None:
        self._refresh_no += 1
        this = self._refresh_no
        try:
            async with asyncio.timeout(STATE_REFRESH_TIMEOUT_S):
                snap = await self._browser.snapshot()
        except TimeoutError:
            log.warning("state refresh gave up: the browser did not answer; keeping the last state")
            return
        except Exception:
            log.warning("state refresh failed", exc_info=True)
            return
        sound = await self._volume_now()
        playing = (
            NowPlaying(
                title=(snap.title or "Unknown")[:300],
                source=snap.source,
                is_playing=bool(snap.is_playing),
                position_s=round(snap.position_s),
                duration_s=round(snap.duration_s),
                thumbnail_url=_picture_url(snap.thumbnail_url),
            )
            if snap.is_playing is not None
            else None
        )
        if playing is None or not playing.is_playing:
            playing = await self._edge_media() or playing
        app = await self._app_media()
        if app is not None and (playing is None or (app.is_playing and not playing.is_playing)):
            # the TV tab has nothing (or is paused) while Spotify & co play: show the app
            playing = NowPlaying(
                title=app.display_title[:300],
                is_playing=app.is_playing,
                position_s=round(app.position_s),
                duration_s=round(app.duration_s) if app.can_seek else 0,
                app=app.app,
            )
        timers: list[TimerInfo] = self._timers.list()
        url = shareable_url(snap.url or "")
        saved = self.is_saved(snap.url or "")
        tab = TabInfo(url=url, title=(snap.title or "")[:300], saved=saved) if url else None
        tabs = await self._open_tabs()
        if this < self._refresh_shown:
            return  # one that began later is shown already: this one read an older screen
        self._refresh_shown = this
        self._os.keep_awake(bool(playing and playing.is_playing))  # no sleep mid-video
        changes: dict[str, Any] = {"now_playing": playing, "tab": tab, "timers": timers}
        changes["screen_off"] = self._os.display_off()
        if tabs is not None:
            changes["tabs"] = tabs
        if sound is not None and this > self._volume_set_at:
            changes["volume"], changes["muted"] = sound
        self.state.update(**changes)

    async def _open_tabs(self) -> list[TabEntry] | None:
        """The browser's tabs for the phone's tab list, the one on screen first; None when they
        cannot be read (then the phone keeps the list it has)."""
        read = getattr(self._browser, "tab_list", None)
        if read is None:
            return None
        try:
            listed = await asyncio.wait_for(read(), SIDE_READ_TIMEOUT_S)
        except Exception:
            return None
        if listed is None:
            return None
        now = {t["id"]: t["url"] for t in listed}
        adverts: set[str] = getattr(self._browser, "turned_away", set())
        for tab_id, url in self._listed_tabs.items():
            # "close the tab" said, or its cross on the PC: that can be undone too
            if (
                tab_id not in now
                and tab_id not in adverts
                and url.startswith(("https://", "http://"))
            ):
                self._keep_closed(tab_id, url)
        adverts.intersection_update({*self._listed_tabs, *now})  # the others are long gone
        self._listed_tabs = now
        tabs = []
        for i, t in enumerate(listed[:MAX_TABS]):
            if not re.match(TAB_ID_PATTERN, t["id"]):
                continue
            url = shareable_url(t["url"]) or ""
            if len(url) > 300:
                url = shareable_url(urlunsplit((*urlsplit(url)[:2], "", "", ""))) or ""
            tabs.append(TabEntry(id=t["id"], title=t["title"][:120], url=url, active=i == 0))
        return tabs

    async def _edge_media(self) -> NowPlaying | None:
        """Edge tells Windows what it plays, whichever tab that is in. When the TV tab shows
        nothing playing (it is busy and cannot answer, or the user moved to a tab we have not
        caught up with) but Edge plays something, show that rather than "nothing playing"."""
        read = getattr(self._apps, "tv_browser", None)
        if read is None:
            return None
        try:
            media = await asyncio.wait_for(read(), SIDE_READ_TIMEOUT_S)
        except Exception:
            return None
        if media is None or not media.is_playing:
            return None
        return NowPlaying(
            title=media.display_title[:300],
            is_playing=True,
            position_s=round(media.position_s),
            duration_s=round(media.duration_s),
        )

    @property
    def phones_online(self) -> bool:
        return any(d.online for d in self.state.state.devices)

    async def _signature(self) -> str | None:
        """What is on screen, cheaply: Edge's shown tab (address, title) and whether Edge plays.
        None when it cannot be read (then nothing is assumed to have changed)."""
        read = getattr(self._browser, "tab_signature", None)
        if read is None:
            return None
        try:
            tab = await asyncio.wait_for(read(), 2.0)
            edge = getattr(self._apps, "tv_browser", None)
            media = await asyncio.wait_for(edge(), 2.0) if edge is not None else None
        except Exception:
            return None
        if tab is None:
            return None
        playing = f"{media.title}|{media.is_playing}" if media is not None else ""
        return f"{tab}|{playing}"

    async def _poll_state(self) -> None:
        """A full refresh every few seconds while someone watches the phone, rarely when nobody
        does (the relay is paid per message). In between, while a phone watches, a cheap look at
        what Edge shows (TAB_WATCH_S) refreshes at once when the user switches or opens a tab, a
        new song starts or playback stops, so the phone is not up to 10 s behind. A phone
        coming online wakes the poller at once."""
        loop = asyncio.get_running_loop()
        while True:
            self._poll_wake.clear()  # first: a call for news during the refresh asks for another
            try:
                await self.refresh_state()
                self.expire_guests()  # presence alone may not arrive again for a day
            except Exception:  # a full disk, an app that hangs: nothing restarts this loop
                log.warning("state poll failed; trying again later", exc_info=True)
            seen = await self._signature() if self.phones_online else None
            due = loop.time() + (self._poll_s if self.phones_online else self._idle_poll_s)
            while (left := due - loop.time()) > 0:
                watching = self.phones_online and seen is not None
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(
                        self._poll_wake.wait(), min(left, TAB_WATCH_S) if watching else left
                    )
                    break  # woken: a phone arrived or a command asked for fresh state
                if watching:
                    now = await self._signature()
                    if now is not None and now != seen:
                        break
