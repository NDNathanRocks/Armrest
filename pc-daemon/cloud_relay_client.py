"""Resilient WebSocket client from the PC daemon to the AWS relay.

Reconnects forever with full-jitter exponential backoff. On every (re)connect it says hello,
receives the room key, and pushes a fresh state snapshot so phones resync instantly.
"""

from __future__ import annotations

import asyncio
import contextlib
import datetime as dt
import json
import logging
import random
import time
from collections.abc import Awaitable, Callable
from typing import Literal
from urllib.parse import urlencode

from pydantic import ValidationError
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed, InvalidStatus, WebSocketException

from contracts import (
    AudioBegin,
    AudioChunk,
    AudioEnd,
    CmdButton,
    CmdText,
    DeviceRevoke,
    ErrorMsg,
    InputKey,
    InputPointer,
    InputText,
    Message,
    PairCode,
    PairCodeOk,
    Ping,
    Presence,
    RelayInfo,
    RoomDelete,
    RoomDeleted,
    RoomKey,
    StateSync,
    UsageReport,
    dump_message,
    envelope,
    parse_message,
)
from event_bus import EventBus
from pair_codes import PairCodes
from relay_diet import RelayDiet
from room import RoomStore
from service import CommandService
from telemetry import Telemetry
from usage_report import WifiUsage

log = logging.getLogger(__name__)

Status = Literal["up", "down", "rejected"]
MAX_FRAME_BYTES = 30 * 1024  # API Gateway frame limit is 32 KB; keep headroom
# Everything a phone may send that the service handles. A test checks this against
# contracts.PHONE_TO_SERVER_TYPES: a type missing here is silently dropped (touchpad and
# keyboard were, until that test existed).
PHONE_MESSAGES = (
    CmdButton,
    CmdText,
    InputPointer,
    InputKey,
    InputText,
    AudioBegin,
    AudioChunk,
    AudioEnd,
    StateSync,
)
# PC -> relay messages the relay itself acts on: sent even when no phone is online.
RELAY_CONTROL_TYPES = frozenset({"device.revoke", "room.delete"})
# A phone's message is at most 32 KB, but the relay writes "\u00e9" for "é": six bytes for two, or
# for one of an emoji's halves. One that grew must not end the connection for everyone.
MAX_INCOMING = 256 * 1024
# Buttons answered only once the browser did
SLOW_BUTTONS = frozenset({"seek_to", "tab_activate", "tab_close", "tab_reopen"})
# The lists a phone can do without the end of, and the end it misses least: the oldest saved
# pages, the tabs furthest from the one on screen, the last shared buttons.
TRIMMABLE = {"bookmarks": 0, "tabs": -1, "shared_buttons": -1}


def fit_frame(data: str) -> str:
    """Room state small enough for one relay frame. An oversize frame makes the relay drop the
    whole connection, so many long saved pages would cut off every phone away from home."""
    if len(data.encode("utf-8")) <= MAX_FRAME_BYTES:
        return data
    msg = json.loads(data)
    if msg["type"] not in ("state.snapshot", "state.patch"):
        return data

    def size(value: object) -> int:
        return len(json.dumps(value, ensure_ascii=False).encode("utf-8"))

    lists = {k: v for k in TRIMMABLE if isinstance(v := msg["payload"].get(k), list) and v}
    sizes = {k: size(v) for k, v in lists.items()}
    over = size(msg) - MAX_FRAME_BYTES
    while over > 0 and any(lists.values()):
        longest = max(sizes, key=lambda k: sizes[k])
        gone = size(lists[longest].pop(TRIMMABLE[longest])) + 1
        sizes[longest] -= gone
        over -= gone
    playing = msg["payload"].get("now_playing")
    if over > 0 and isinstance(playing, dict):  # a picture is the next least missed
        msg["payload"]["now_playing"] = {**playing, "thumbnail_url": None}
    log.warning("room state trimmed to fit the relay")
    return json.dumps(msg, ensure_ascii=False, separators=(",", ":"))


def backoff_delay(
    attempt: int,
    *,
    base: float = 1.0,
    cap: float = 60.0,
    floor: float = 0.5,
    rng: Callable[[], float] = random.random,
) -> float:
    """Full-jitter exponential backoff: uniform(0, min(cap, base * 2^attempt)), at least floor."""
    ceiling = min(cap, base * 2.0 ** min(attempt, 30))
    return max(floor, rng() * ceiling)


REFUSED_BASE_S = 60.0
REFUSED_CAP_S = 900.0
KEEPALIVE = '{"type":"keepalive"}'


def refused_delay(times: int, *, rng: Callable[[], float] = random.random) -> float:
    """After the relay itself said no (429, 5xx, not our room) trying again soon cannot help and is
    how a small trouble becomes a flood: 1, 2, 4... up to 15 minutes, at least half of it."""
    return min(REFUSED_CAP_S, REFUSED_BASE_S * 2.0 ** min(times, 10)) * (0.5 + rng() / 2)


def until_tomorrow(now: dt.datetime, *, rng: Callable[[], float] = random.random) -> float:
    """Seconds until the relay counts anew (midnight UTC), and up to 10 minutes, not all at once."""
    midnight = (now + dt.timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    return (midnight - now).total_seconds() + rng() * 600


class CloudRelayClient:
    def __init__(
        self,
        *,
        url: str,
        store: RoomStore,
        service: CommandService,
        bus: EventBus,
        telemetry: Telemetry | None = None,
        on_status: Callable[[Status], None] | None = None,
        ping_interval_s: float = 240.0,
        keepalive_interval_s: float = 480.0,
        stable_after_s: float = 30.0,
        rng: Callable[[], float] = random.random,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        clock: Callable[[], float] = time.monotonic,
        pair_codes: PairCodes | None = None,
        wifi_usage: WifiUsage | None = None,
        report_every_s: float = 6 * 3600,
    ) -> None:
        self._url = url
        self._wifi_usage = wifi_usage
        self._reports_results = wifi_usage is not None and wifi_usage.enabled
        self._report_every_s = report_every_s
        # Set when this connection's relay says it takes usage reports (relay.info)
        self._takes_usage = asyncio.Event()
        self._codes = pair_codes
        self._revoke_said: dict[str, float] = {}  # phone id -> when its removal was repeated
        self._known_devices: set[str] | None = None  # phone ids at the last presence
        self._store = store
        self._service = service
        self._bus = bus
        self._telemetry = telemetry or Telemetry(None)
        self._on_status = on_status
        self._ping_interval_s = ping_interval_s
        self._keepalive_interval_s = keepalive_interval_s
        self._relay_keepalive = False  # this relay swallows keepalive frames (relay.info)
        self._used_up = False  # the relay said today's free limit is reached
        self._stable_after_s = stable_after_s
        self._rng = rng
        self._sleep = sleep
        self._clock = clock
        self.status: Status | None = None  # not known yet: a first try that fails is news
        self._ws: ClientConnection | None = None
        # From the relay's presence. None = not told yet (forward everything, to be safe).
        self.phones_online: bool | None = None
        self._deleted: asyncio.Future[None] | None = None  # waiting for room.deleted
        self._slow: set[asyncio.Task[None]] = set()

    def _set_status(self, status: Status) -> None:
        if status != self.status:
            self.status = status
            log.info("cloud relay: %s", status)
            if self._on_status is not None:
                self._on_status(status)

    # ------------------------------------------------------------------ lifecycle

    async def run(self) -> None:
        attempt = 0
        refused = 0  # times in a row the relay itself said no
        while True:
            started = self._clock()
            said_no = False
            reason, rejected = "closed", False
            try:
                await self._session()
            except asyncio.CancelledError:
                self._set_status("down")
                raise
            except InvalidStatus as exc:
                code = exc.response.status_code
                reason = f"handshake rejected ({code})"
                said_no = True
                if code in (401, 403):
                    rejected = True
                    self._set_status("rejected")  # wrong pc_key / room owned by another PC
            except (OSError, WebSocketException, TimeoutError) as exc:
                reason = f"{type(exc).__name__}"
            except Exception as exc:
                # Nothing else restarts this task: whatever went wrong, phones need the link back.
                reason = f"{type(exc).__name__}"
                log.exception("cloud relay session failed; reconnecting")
            if not rejected:
                self._set_status("down")
            if self._clock() - started >= self._stable_after_s:
                attempt = 0
            delay = backoff_delay(attempt, rng=self._rng)
            if self._used_up:
                self._used_up = False
                reason = "daily limit"
                delay = until_tomorrow(dt.datetime.now(dt.UTC), rng=self._rng)
            elif said_no:
                delay = refused_delay(refused, rng=self._rng)
            refused = refused + 1 if said_no else 0
            attempt += 1
            with self._telemetry.span(
                "relay.reconnect",
                attributes={
                    "cj.attempt": attempt,
                    "cj.delay_s": round(delay, 2),
                    "error.type": reason,
                },
            ):
                await self._sleep(delay)

    async def delete_room(self, timeout_s: float = 10.0) -> bool:
        """Ask the relay to forget this room and its phones; True once it confirms."""
        ws = self._ws
        if ws is None:
            return False
        self._deleted = asyncio.get_running_loop().create_future()
        await ws.send(dump_message(envelope(RoomDelete, self._store.identity.room_id, {})))
        try:
            await asyncio.wait_for(self._deleted, timeout_s)
        except TimeoutError:
            return False
        return True

    async def reconnect(self) -> None:
        """Drop the connection so the next one announces the current room secret (QR reset)."""
        ws, self._ws = self._ws, None
        if ws is not None:
            await ws.close()

    def _endpoint(self) -> str:
        sep = "&" if "?" in self._url else "?"
        return f"{self._url}{sep}{urlencode({'room': self._store.identity.room_id, 'role': 'pc'})}"

    async def _session(self) -> None:
        ident = self._store.identity
        headers = {
            "Authorization": f"Bearer {ident.pc_key}",
            "X-Room-Secret-Hash": ident.room_secret_hash,
        }
        room_id = ident.room_id
        async with connect(
            self._endpoint(), additional_headers=headers, open_timeout=10, max_size=MAX_INCOMING
        ) as ws:
            self._ws = ws
            self._revoke_said.clear()
            self.phones_online = None  # a new connection: wait for the relay's presence
            self._service.relay_unicast = False  # until this relay says otherwise (relay.info)
            self._takes_usage = asyncio.Event()
            self._relay_keepalive = False
            self._set_status("up")
            # hello -> room.key, presence and (relay 0.8.0+) relay.info
            # A PC sharing usage counts its own results: the relay then leaves them out of its own
            hello = {"relay_info": True, "reports_results": self._reports_results}
            await ws.send(dump_message(envelope(StateSync, room_id, hello)))
            await self._send_snapshot(ws)
            if self._codes is not None:
                loop = asyncio.get_running_loop()

                def register(code_hash: str, expires_s: int) -> None:
                    # called from the TV overlay's paint timer: send from the event loop
                    loop.call_soon_threadsafe(self._send_code, ws, room_id, code_hash, expires_s)

                self._codes.on_new = register
                self._codes.announce()  # a code shown before this connection
            tasks = [
                asyncio.create_task(self._receive(ws), name="relay-recv"),
                asyncio.create_task(self._forward_events(ws), name="relay-send"),
                asyncio.create_task(self._heartbeat(ws, room_id), name="relay-ping"),
            ]
            if self._wifi_usage is not None:
                tasks.append(
                    asyncio.create_task(self._report_usage(ws, room_id), name="relay-usage")
                )
            try:
                done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                for task in done:
                    task.result()  # re-raise the connection error that ended the session
            finally:
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)

    # ------------------------------------------------------------------ pumps

    def _send_code(
        self, ws: ClientConnection, room_id: str, code_hash: str, expires_s: int
    ) -> None:
        if ws is not self._ws:
            return  # that connection is gone; the next one announces the code itself
        msg = envelope(PairCode, room_id, {"code_hash": code_hash, "expires_s": expires_s})
        task = asyncio.ensure_future(ws.send(dump_message(msg)))
        task.add_done_callback(lambda t: t.exception() if not t.cancelled() else None)

    async def _send_snapshot(self, ws: ClientConnection) -> None:
        await self._send(ws, dump_message(self._service.state.snapshot_message()))

    async def _send(self, ws: ClientConnection, data: str) -> None:
        """Send, unless it is too big even when trimmed: that would cost every phone the link."""
        data = fit_frame(data)
        size = len(data.encode("utf-8"))
        if size > MAX_FRAME_BYTES:
            log.warning("dropping an oversize message (%d bytes)", size)
            return
        await ws.send(data)

    async def _heartbeat(self, ws: ClientConnection, room_id: str) -> None:
        """API Gateway drops connections idle for 10 minutes. A keepalive ends there: half as many
        messages as a ping, which is answered, and no Lambda. (A dead line shows by itself: the
        WebSocket library's own pings go unanswered.)"""
        while True:
            await asyncio.sleep(self._ping_interval_s)  # real time, independent of backoff
            if not self._relay_keepalive:
                await ws.send(dump_message(envelope(Ping, room_id, {})))
                continue
            await asyncio.sleep(max(0.0, self._keepalive_interval_s - self._ping_interval_s))
            await ws.send(KEEPALIVE)

    async def _report_usage(self, ws: ClientConnection, room_id: str) -> None:
        """Send the Wi-Fi usage totals (usage_report.py) now and every few hours, if this relay
        takes them. Each report is marked sent once handed to the socket: one lost to a dropped
        connection is not resent (the counts stay a little low rather than ever doubled)."""
        usage = self._wifi_usage
        assert usage is not None
        await self._takes_usage.wait()
        while True:
            for report in usage.pending():
                await ws.send(dump_message(envelope(UsageReport, room_id, report.model_dump())))
                usage.sent(report)
            await asyncio.sleep(self._report_every_s)  # real time, independent of backoff

    async def _forward_events(self, ws: ClientConnection) -> None:
        diet = RelayDiet()
        loop = asyncio.get_running_loop()
        catch_up_at: float | None = None  # when to send the state that was held back
        async with self._bus.subscribe() as queue:
            while True:
                try:
                    left = None if catch_up_at is None else max(0.0, catch_up_at - loop.time())
                    event = await asyncio.wait_for(queue.get(), left)
                except TimeoutError:
                    catch_up_at = None
                    if self.phones_online is not False:
                        diet.wait_s()
                        diet.forget()
                        await self._send_snapshot(ws)
                    continue
                if self._bus.consume_lag(queue):  # events were dropped: resync the phones
                    await self._send_snapshot(ws)
                if self.phones_online is False and event.type not in RELAY_CONTROL_TYPES:
                    # Nobody would receive it, and the relay is paid per message. A phone that
                    # connects asks for the full state (state.sync) anyway.
                    diet.forget()
                    catch_up_at = None
                    continue
                if event.type == "state.patch":
                    patch = json.loads(event.data)["payload"]
                    if catch_up_at is not None or diet.plays_on(patch):
                        continue  # (what is held back goes out whole in a moment)
                    if wait := diet.wait_s():
                        catch_up_at = loop.time() + wait
                        continue
                    diet.told(patch)
                await self._send(ws, event.data)

    async def _answer(self, ws: ClientConnection, msg: Message, device_id: str) -> None:
        try:
            replies = await self._service.handle_envelope(msg, device_id)
        except Exception:  # one bad message must not cost every phone its connection
            log.exception("handling %s from a phone failed", msg.type)
            return
        for reply in replies:
            await self._send(ws, dump_message(reply))

    async def _answer_slow(self, ws: ClientConnection, msg: CmdButton) -> None:
        with contextlib.suppress(ConnectionClosed):  # the link went meanwhile: _receive sees it
            await self._answer(ws, msg, msg.from_)

    async def _receive(self, ws: ClientConnection) -> None:
        async for raw in ws:
            try:
                msg = parse_message(raw)
            except ValidationError:
                log.warning("ignoring malformed message from relay")
                continue
            if isinstance(msg, RoomKey):
                self._store.set_room_key(msg.payload.key)
            elif isinstance(msg, RelayInfo):
                self._service.relay_unicast = "unicast" in msg.payload.features
                self._relay_keepalive = "keepalive" in msg.payload.features
                if "usage_report" in msg.payload.features:
                    self._takes_usage.set()
            elif isinstance(msg, RoomDeleted):
                if self._deleted is not None and not self._deleted.done():
                    self._deleted.set_result(None)
            elif isinstance(msg, PairCodeOk):
                if self._codes is not None:
                    self._codes.confirm(msg.payload.code_hash)
            elif isinstance(msg, Presence):
                self.phones_online = any(d.online for d in msg.payload.devices)
                ids = {d.device_id for d in msg.payload.devices}
                known = self._known_devices
                if self._codes is not None and known is not None and ids - known:
                    self._codes.rotate()  # a phone just paired: that code is used up
                self._known_devices = ids
                if msg.payload.revoked:
                    self._store.add_revoked(msg.payload.revoked)  # keep LAN auth in step
                    for device_id in msg.payload.revoked:
                        self._service.revoked.add(device_id)
                for device_id in sorted(ids & self._service.revoked):
                    if time.monotonic() - self._revoke_said.get(device_id, -60.0) < 5.0:
                        continue  # said on this connection a moment ago: its answer is on the way
                    self._revoke_said[device_id] = time.monotonic()
                    # removed while the link was down (or just before it dropped): the relay never
                    # heard, and would keep the phone connected. Until its list agrees, say it again
                    gone = envelope(
                        DeviceRevoke, self._store.identity.room_id, {"device_id": device_id}
                    )
                    await ws.send(dump_message(gone))
                self._service.set_cloud_devices(msg.payload.devices)
            elif isinstance(msg, PHONE_MESSAGES):
                self.phones_online = True  # a phone is clearly there, even if presence lags
                if isinstance(msg, CmdButton) and msg.payload.action in SLOW_BUTTONS:
                    # up to 5 s with a page that does not answer: nobody else's keys wait for it
                    task = asyncio.create_task(self._answer_slow(ws, msg))
                    self._slow.add(task)
                    task.add_done_callback(self._slow.discard)
                else:
                    await self._answer(ws, msg, msg.from_)
            elif isinstance(msg, ErrorMsg):
                log.warning("relay error: %s %s", msg.payload.code, msg.payload.message)
                if msg.payload.code == "daily_limit":  # it closes the connection now
                    self._used_up = True
