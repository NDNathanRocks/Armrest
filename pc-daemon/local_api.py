"""Local FastAPI server: SSE event stream, HTTP command intake and the LAN WebSocket fallback.

/events must never be compressed or buffered: no GZip middleware, and every frame is flushed.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import re
import time
from collections import Counter
from collections.abc import AsyncIterator, Awaitable, Callable
from pathlib import Path
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, ValidationError
from starlette.requests import HTTPConnection

from command_queue import CommandRequest
from contracts import (
    CmdButtonPayload,
    ErrorMsg,
    ErrorPayload,
    PairDenied,
    PairDeniedPayload,
    PairGranted,
    PairGrantedPayload,
    PairRequest,
    QuickAction,
    dump_message,
    envelope,
    new_id,
    parse_message,
)
from event_bus import BusEvent
from guard import GuardMiddleware, names_this_pc
from service import CommandService
from telemetry import Telemetry

log = logging.getLogger(__name__)

LOOPBACK_HOSTS = {"127.0.0.1", "::1", "localhost", "testclient"}
SSE_HEADERS = {
    "Cache-Control": "no-cache, no-transform",
    "X-Accel-Buffering": "no",
    "Connection": "keep-alive",
}

# Maps a bearer/query token to a device id, or None when invalid.
TokenVerifier = Callable[[str], str | None]
# (room_secret, device_name) -> granted token, or None when the secret is wrong.
PairingFn = Callable[[str, str], PairGrantedPayload | None]
# "Delete my cloud data": None when done, else the reason it could not be.
DeleteCloudFn = Callable[[], Awaitable[str | None]]
MAX_PAIR_FAILURES = 5
# Anyone on the Wi-Fi can open a socket to pair. A phone sends its code at once, so one that has
# not paired in this time is closed, and one address may only have a few waiting.
PAIR_DEADLINE_S = 60.0
MAX_UNPAIRED_SOCKETS = 8
# Buttons whose answer needs the phone's own socket: not offered over plain HTTP.
SOCKET_ONLY_ACTIONS = frozenset({"invite", "buy"})


class ApiCommandBody(BaseModel):
    """Flat body for curl and the LAN PWA. Equivalent to a cmd.text / cmd.button envelope."""

    type: Literal["cmd.text", "cmd.button"]
    idempotency_key: str = Field(min_length=1, max_length=128)
    text: str | None = Field(None, min_length=1, max_length=500)
    action: QuickAction | None = None
    command_id: str | None = None


def _bearer(request: Request, token: str | None = Query(None)) -> str:
    """FastAPI dependency (module level so annotations resolve): token -> device id."""
    header = request.headers.get("authorization", "")
    supplied = header[7:] if header.lower().startswith("bearer ") else token
    authenticate: Callable[[str | None, str | None], str] = request.app.state.authenticate
    return authenticate(caller(request), supplied)


DeviceId = Annotated[str, Depends(_bearer)]


def caller(conn: HTTPConnection) -> str | None:
    """The caller's address, or None for a page on this PC that came in under a borrowed name
    (guard.names_this_pc): it gets no more trust than a phone without a token."""
    host = conn.client.host if conn.client else None
    if host in LOOPBACK_HOSTS and not names_this_pc(conn.headers.get("host", "")):
        return None
    return host


def _require_local(request: Request) -> None:
    """Owner-only actions: the request must really come from this PC (tokens are not enough)."""
    if caller(request) not in LOOPBACK_HOSTS:
        raise HTTPException(status_code=403, detail="only available on the PC itself")


Local = Annotated[None, Depends(_require_local)]  # module level so FastAPI can resolve it


def _revokes(event: BusEvent, device_id: str) -> bool:
    """True if this bus event is the owner revoking exactly this device."""
    if event.type != "device.revoke":
        return False
    try:
        return bool(json.loads(event.data)["payload"]["device_id"] == device_id)
    except (ValueError, KeyError, TypeError):
        return False


def _for_another(event: BusEvent, device_id: str | None) -> bool:
    """True if this event is addressed to one phone ("to"), and it is not this one."""
    if '"to"' not in event.data:  # nearly every event: no need to read it
        return False
    to = json.loads(event.data).get("to")
    return to is not None and to != device_id


UI_PAGES = frozenset({"Remote", "Status", "Activity", "Phones", "Settings", "Licence", "Help"})


async def _next_event(
    queue: asyncio.Queue[BusEvent], timeout_s: float, stopping: asyncio.Event | None
) -> BusEvent | None:
    """The next bus event; None once ``stopping`` is set; TimeoutError after ``timeout_s``."""
    if stopping is None:
        return await asyncio.wait_for(queue.get(), timeout_s)
    if stopping.is_set():
        return None
    getter = asyncio.ensure_future(queue.get())
    stopper = asyncio.ensure_future(stopping.wait())
    try:
        done, _ = await asyncio.wait(
            {getter, stopper}, timeout=timeout_s, return_when=asyncio.FIRST_COMPLETED
        )
    finally:
        for waiter in (getter, stopper):
            if not waiter.done():
                waiter.cancel()
    if getter in done:
        return getter.result()  # an event that arrived with the stop is still delivered
    if stopper in done:
        return None
    raise TimeoutError


def create_app(
    service: CommandService,
    telemetry: Telemetry,
    *,
    token_verifier: TokenVerifier | None = None,
    pairing: PairingFn | None = None,
    code_pairing: PairingFn | None = None,  # (typed code, device_name), see pair_codes.py
    trust_loopback: bool = True,
    allowed_origins: list[str] | None = None,
    keepalive_s: float = 15.0,
    static_dir: Path | None = None,
    delete_cloud: DeleteCloudFn | None = None,
    stopping: asyncio.Event | None = None,  # set when the app quits: event streams end at once
) -> FastAPI:
    app = FastAPI(title="Armrest daemon", docs_url=None, redoc_url=None, openapi_url=None)
    if allowed_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=allowed_origins,
            allow_methods=["GET", "POST"],
            allow_headers=["authorization", "content-type", "last-event-id"],
        )
    # Outermost layer (added last): reject cross-site and DNS-rebinding traffic first.
    app.add_middleware(GuardMiddleware, allowed_origins=allowed_origins or [])
    bus = service.bus

    def authenticate(host: str | None, token: str | None) -> str:
        """Loopback is trusted; everyone else needs a verified device token."""
        if token and token_verifier is not None:
            device = token_verifier(token)
            if device is not None:
                return device
        if trust_loopback and host in LOOPBACK_HOSTS:
            return "local"
        raise HTTPException(status_code=401, detail="invalid or missing token")

    app.state.authenticate = authenticate

    @app.get("/healthz")
    async def healthz() -> dict[str, object]:
        return {"ok": True, "queue_depth": service.queue.depth, "rev": service.state.state.rev}

    @app.get("/api/devices")
    async def devices(_: Local) -> dict[str, object]:
        state = service.state.state
        return {
            "devices": [d.model_dump() for d in state.devices],
            "revoked": sorted(service.revoked),
        }

    @app.post("/api/devices/{device_id}/revoke")
    async def revoke(device_id: str, _: Local) -> dict[str, object]:
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", device_id):
            raise HTTPException(status_code=422, detail="bad device id")
        service.revoke_device(device_id)
        return {"revoked": device_id}

    @app.post("/api/qr/toggle")
    async def toggle_qr(_: Local) -> dict[str, object]:
        """Show or hide the pairing QR on the TV (second launch of the app, tray menu)."""
        if service.on_qr_toggle is None:
            raise HTTPException(status_code=409, detail="no TV overlay")
        return {"shown": service.on_qr_toggle()}

    @app.post("/api/ui/open")
    async def open_ui(_: Local, page: str = "Status") -> dict[str, object]:
        """Open the Control Center on this PC (a second launch of the app, Start menu)."""
        if service.on_open_ui is None:
            raise HTTPException(status_code=409, detail="no window on this PC")
        if page not in UI_PAGES:
            raise HTTPException(status_code=422, detail="unknown page")
        service.on_open_ui(page)
        return {"opened": page}

    @app.post("/api/cloud/delete")
    async def cloud_delete(_: Local) -> dict[str, object]:
        """Forget this TV in the cloud and start over with a new room (all phones re-pair)."""
        if delete_cloud is None:
            raise HTTPException(status_code=409, detail="not available")
        problem = await delete_cloud()
        if problem is not None:
            raise HTTPException(status_code=502, detail=problem)
        return {"deleted": True}

    @app.get("/api/metrics")
    async def metrics(_: DeviceId) -> dict[str, object]:
        return telemetry.rollup()

    @app.post("/api/command", status_code=202)
    async def command(body: ApiCommandBody, device: DeviceId) -> dict[str, object]:
        if service.licence is not None and not service.licence.allows():
            raise HTTPException(402, service.licence.refusal())
        command_id = body.command_id or new_id()
        if body.type == "cmd.text":
            if not body.text:
                raise HTTPException(422, "text is required for cmd.text")
            req = CommandRequest(
                command_id=command_id,
                idempotency_key=body.idempotency_key,
                device_id=device,
                kind="text",
                text=body.text,
            )
        else:
            if body.action is None:
                raise HTTPException(422, "action is required for cmd.button")
            try:  # the sliders, tabs and links carry a value, which this flat body cannot
                CmdButtonPayload(
                    command_id=command_id, idempotency_key=body.idempotency_key, action=body.action
                )
            except ValidationError:
                raise HTTPException(422, f"{body.action} needs the WebSocket") from None
            if body.action in SOCKET_ONLY_ACTIONS:
                raise HTTPException(422, f"{body.action} needs the WebSocket")
            req = CommandRequest(
                command_id=command_id,
                idempotency_key=body.idempotency_key,
                device_id=device,
                kind="button",
                action=body.action,
            )
        ack = service.submit(req)  # publishes cmd.ack so SSE/WS listeners see it too
        return {"command_id": command_id, "status": ack.status, "position": ack.position}

    @app.get("/events")
    async def events(request: Request, device: DeviceId) -> StreamingResponse:
        last_header = request.headers.get("last-event-id", "")
        resume_from = int(last_header) if last_header.isdigit() else None

        async def stream() -> AsyncIterator[str]:
            async with bus.subscribe() as queue:
                snapshot = service.state.snapshot_message()
                seen = bus.last_seq  # the snapshot already reflects everything up to here
                yield BusEvent(seen, "state.snapshot", dump_message(snapshot)).to_sse()
                # only a reconnecting client wants history (a number from before the app restarted
                # is ahead of ours: following it would skip every event up to there)
                if resume_from is not None and resume_from <= seen:
                    seen = resume_from
                    for old in bus.replay_since(resume_from):
                        seen = old.seq
                        if not _for_another(old, device):
                            yield old.to_sse()
                while True:
                    try:
                        event = await _next_event(queue, keepalive_s, stopping)
                    except TimeoutError:
                        yield ": keepalive\n\n"
                        continue
                    if event is None:
                        return  # the app is quitting: end the stream so shutdown need not wait
                    if _revokes(event, device):
                        return  # this phone was removed: end its stream
                    if bus.consume_lag(queue):  # this client fell behind: events were dropped
                        fresh = service.state.snapshot_message()
                        yield BusEvent(bus.last_seq, "state.snapshot", dump_message(fresh)).to_sse()
                    if event.seq > seen:
                        seen = event.seq
                        if _for_another(event, device):
                            continue
                        yield event.to_sse()

        return StreamingResponse(stream(), media_type="text/event-stream", headers=SSE_HEADERS)

    unpaired: Counter[str] = Counter()  # address -> sockets still waiting to pair

    @app.websocket("/ws")
    async def lan_ws(ws: WebSocket) -> None:
        host = ws.client.host if ws.client else None
        device_id: str | None = None
        if pairing is not None and ws.query_params.get("pair") == "1":
            # An explicit ?pair=1 always runs the pairing flow, even from loopback: a browser on
            # the PC itself must be able to pair like any phone.
            pass
        else:
            try:
                device_id = authenticate(caller(ws), ws.query_params.get("token"))
            except HTTPException:
                await ws.close(code=4401)
                return
        waiting = device_id is None  # counts against its address until it pairs or closes
        address = host or "?"
        if waiting:
            if unpaired[address] >= MAX_UNPAIRED_SOCKETS:
                await ws.close(code=4429)
                return
            unpaired[address] += 1
        try:
            await ws.accept()
        except BaseException:
            if waiting:
                unpaired[address] -= 1
            raise
        deadline = time.monotonic() + PAIR_DEADLINE_S
        name = ws.query_params.get("name", "LAN phone")[:64]
        pump_task: asyncio.Task[None] | None = None
        failures = 0

        async def pump() -> None:
            async with bus.subscribe() as queue:
                await ws.send_text(dump_message(service.state.snapshot_message()))
                while True:
                    event = await queue.get()
                    if device_id is not None and _revokes(event, device_id):
                        await ws.close(code=4403)  # removed by the PC owner
                        return
                    if bus.consume_lag(queue):  # missed events: resend full state first
                        await ws.send_text(dump_message(service.state.snapshot_message()))
                    if not _for_another(event, device_id):
                        await ws.send_text(event.data)

        def start_session(did: str) -> None:
            nonlocal pump_task
            service.device_connected(did, name)
            pump_task = asyncio.create_task(pump())

        async def send_error(code: str, message: str, reply_to: str | None = None) -> None:
            payload = ErrorPayload(code=code, message=message)
            err = envelope(ErrorMsg, service.room_id, payload, reply_to=reply_to)
            await ws.send_text(dump_message(err))

        if device_id is not None:
            start_session(device_id)
        try:
            while True:
                if device_id is None:
                    try:
                        raw = await asyncio.wait_for(
                            ws.receive_text(), max(0.0, deadline - time.monotonic())
                        )
                    except TimeoutError:
                        await ws.close(code=4408)
                        return
                else:
                    raw = await ws.receive_text()
                try:
                    msg = parse_message(raw)
                except ValidationError:
                    await send_error("bad_message", "Invalid envelope")
                    continue
                if device_id is None:
                    # An unpaired socket may only prove the QR secret; nothing else is served.
                    if not isinstance(msg, PairRequest) or pairing is None:
                        await send_error("unauthorized", "Pair this device first", msg.id)
                        continue
                    code = msg.payload.pair_code
                    if code is not None:
                        granted = (
                            code_pairing(code, msg.payload.device_name) if code_pairing else None
                        )
                    else:
                        granted = pairing(msg.payload.room_secret, msg.payload.device_name)
                    if granted is None:
                        failures += 1
                        reason = "invalid_code" if code is not None else "invalid_secret"
                        denied = PairDeniedPayload(reason=reason)
                        denial = envelope(PairDenied, service.room_id, denied, reply_to=msg.id)
                        await ws.send_text(dump_message(denial))
                        if failures >= MAX_PAIR_FAILURES:
                            await ws.close(code=4403)
                            return
                        continue
                    device_id, name = granted.device_id, msg.payload.device_name
                    waiting = False
                    unpaired[address] -= 1
                    ok = envelope(PairGranted, service.room_id, granted, reply_to=msg.id)
                    await ws.send_text(dump_message(ok))
                    start_session(device_id)
                    continue
                if device_id in service.revoked:
                    await ws.close(code=4403)
                    return
                if service.wifi_usage is not None:
                    service.wifi_usage.record(msg, device_id)  # the relay never sees Wi-Fi use
                try:
                    replies = await service.handle_envelope(msg, device_id)
                except Exception:  # one bad message must not cost the phone its connection
                    log.exception("handling %s from a phone failed", msg.type)
                    continue
                for reply in replies:
                    await ws.send_text(dump_message(reply))
        except WebSocketDisconnect:
            pass
        finally:
            if waiting:
                unpaired[address] -= 1
            if pump_task is not None:
                pump_task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await pump_task
            if device_id is not None:
                service.device_disconnected(device_id)

    if static_dir is not None and static_dir.is_dir():
        app.mount("/", StaticFiles(directory=static_dir, html=True), name="pwa")
    return app
