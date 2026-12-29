"""Cloud client tests against an in-process fake relay (real websockets, no AWS)."""

from __future__ import annotations

import asyncio
import datetime as dt
import json
import socket
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from websockets.asyncio.server import ServerConnection, serve
from websockets.exceptions import ConnectionClosed
from websockets.http11 import Request, Response

from cloud_relay_client import (
    MAX_FRAME_BYTES,
    CloudRelayClient,
    Status,
    backoff_delay,
    fit_frame,
    refused_delay,
    until_tomorrow,
)
from contracts import (
    CmdButton,
    CmdText,
    DevicePresence,
    ErrorMsg,
    InputText,
    PairCodeOk,
    Presence,
    PresencePayload,
    RelayInfo,
    RoomDeleted,
    RoomKey,
    RoomState,
    StateSnapshot,
    StateSync,
    dump_message,
    envelope,
    parse_message,
)
from event_bus import EventBus
from executors.base import ActionResult
from pair_codes import PairCodes, code_hash
from room import RoomStore
from service import CommandService
from support import AgentEnv
from timers import TimerService
from usage_report import WifiUsage


# --------------------------------------------------------------------------- backoff
def test_backoff_is_full_jitter_exponential_and_capped() -> None:
    assert backoff_delay(0, rng=lambda: 1.0) == 1.0
    assert backoff_delay(3, rng=lambda: 1.0) == 8.0
    assert backoff_delay(10, rng=lambda: 1.0) == 60.0  # capped
    assert backoff_delay(500, rng=lambda: 1.0) == 60.0  # no overflow
    assert backoff_delay(4, rng=lambda: 0.5) == 8.0
    assert backoff_delay(5, rng=lambda: 0.0) == 0.5  # never a hot loop


def test_backoff_stays_within_bounds_over_many_draws() -> None:
    for attempt in range(12):
        ceiling = min(60.0, 2.0**attempt)
        draws = [backoff_delay(attempt) for _ in range(200)]
        assert all(0.5 <= d <= max(0.5, ceiling) for d in draws)
        assert len({round(d, 3) for d in draws}) > 20  # actually jittered, not constant


# --------------------------------------------------------------------------- fake relay
@dataclass
class FakeRelay:
    url: str = ""
    connections: list[ServerConnection] = field(default_factory=list)
    headers_seen: list[dict[str, str]] = field(default_factory=list)
    paths_seen: list[str] = field(default_factory=list)
    received: list[dict[str, Any]] = field(default_factory=list)
    reject_with: int | None = None
    room_key: str = "relay-issued-room-key"
    confirm_delete: bool = True
    knows_codes: bool = True
    features: list[str] | None = None  # relay.info answer (None: a relay before 0.8.0)

    async def handler(self, ws: ServerConnection) -> None:
        self.connections.append(ws)
        try:
            async for raw in ws:
                msg = json.loads(raw)
                self.received.append(msg)
                if msg["type"] == "state.sync":  # PC hello -> key + presence, like relay_router
                    key = envelope(RoomKey, msg["room_id"], {"key": self.room_key, "key_id": "k1"})
                    await ws.send(dump_message(key))
                    if self.features is not None and msg["payload"].get("relay_info"):
                        info = envelope(RelayInfo, msg["room_id"], {"features": self.features})
                        await ws.send(dump_message(info))
                elif msg["type"] == "room.delete" and self.confirm_delete:
                    done = envelope(RoomDeleted, msg["room_id"], {}, reply_to=msg["id"])
                    await ws.send(dump_message(done))
                elif msg["type"] == "pair.code":
                    if self.knows_codes:
                        payload = {"code_hash": msg["payload"]["code_hash"]}
                        ok = envelope(PairCodeOk, msg["room_id"], payload, reply_to=msg["id"])
                    else:  # a relay from before 0.6.0
                        payload = {"code": "forbidden_type", "message": "no"}
                        ok = envelope(ErrorMsg, msg["room_id"], payload, reply_to=msg["id"])
                    await ws.send(dump_message(ok))
        except ConnectionClosed:
            pass  # the PC dropped mid-reply (e.g. the test cancelled it)
        finally:
            self.connections.remove(ws)

    def gate(self, ws: ServerConnection, request: Request) -> Response | None:
        self.headers_seen.append({k.lower(): v for k, v in request.headers.items()})
        self.paths_seen.append(request.path)
        if self.reject_with:
            return ws.respond(self.reject_with, "nope\n")
        return None

    def types(self) -> list[str]:
        return [m["type"] for m in self.received]

    async def push(self, message: Any) -> None:
        for ws in list(self.connections):
            await ws.send(dump_message(message))

    async def drop_all(self) -> None:
        for ws in list(self.connections):
            await ws.close()


@pytest.fixture
async def relay() -> AsyncIterator[FakeRelay]:
    fake = FakeRelay()
    async with serve(fake.handler, "127.0.0.1", 0, process_request=fake.gate) as server:
        port = next(iter(server.sockets)).getsockname()[1]
        fake.url = f"ws://127.0.0.1:{port}/prod"
        yield fake


@dataclass
class Rig:
    client: CloudRelayClient
    service: CommandService
    store: RoomStore
    statuses: list[Status]
    sleeps: list[float]
    task: asyncio.Task[None]
    codes: PairCodes


async def until(cond: Callable[[], bool], timeout: float = 5.0) -> None:
    async with asyncio.timeout(timeout):
        while not cond():
            await asyncio.sleep(0.01)


@pytest.fixture
async def rig(relay: FakeRelay, env: AgentEnv, tmp_path: Path) -> AsyncIterator[Rig]:
    bus = EventBus()
    timers = TimerService(lambda info: asyncio.sleep(0))
    store = RoomStore(tmp_path / "room.json")
    store.load_or_create()
    service = CommandService(
        room_id=store.identity.room_id,
        bus=bus,
        runner=env.runner(),
        browser=env.browser,
        os_ctl=env.os,
        telemetry=env.telemetry,
        timers=timers,
        mode="lan",
        state_poll_s=3600,
    )
    await service.start()
    statuses: list[Status] = []
    sleeps: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)
        await asyncio.sleep(0.02)

    codes = PairCodes()
    client = CloudRelayClient(
        url=relay.url,
        store=store,
        service=service,
        bus=bus,
        on_status=statuses.append,
        sleep=fake_sleep,
        rng=lambda: 1.0,
        stable_after_s=0.2,
        ping_interval_s=3600,
        pair_codes=codes,
    )
    task = asyncio.create_task(client.run())
    yield Rig(client, service, store, statuses, sleeps, task, codes)
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    await service.stop()


# --------------------------------------------------------------------------- behavior
async def test_handshake_credentials_hello_and_snapshot(rig: Rig, relay: FakeRelay) -> None:
    await until(lambda: "state.snapshot" in relay.types())
    ident = rig.store.identity
    h = relay.headers_seen[0]
    assert h["authorization"] == f"Bearer {ident.pc_key}"
    assert h["x-room-secret-hash"] == ident.room_secret_hash
    assert f"room={ident.room_id}" in relay.paths_seen[0] and "role=pc" in relay.paths_seen[0]
    assert ident.room_secret not in str(relay.paths_seen) + str(
        relay.headers_seen
    )  # never sent raw
    assert relay.types()[:2] == ["state.sync", "state.snapshot"]  # hello first, then full state
    assert rig.statuses == ["up"]


async def test_the_hello_asks_what_the_relay_supports(rig: Rig, relay: FakeRelay) -> None:
    await until(lambda: "state.snapshot" in relay.types())
    assert relay.received[0]["payload"] == {"relay_info": True, "reports_results": False}
    assert rig.service.relay_unicast is False  # an older relay never answers: assume broadcast


async def test_a_relay_that_can_address_one_phone_says_so(rig: Rig, relay: FakeRelay) -> None:
    await until(lambda: "state.snapshot" in relay.types())
    relay.features = ["unicast", "agent_subprotocol", "something_newer"]
    await relay.connections[0].close()  # reconnects and says hello again
    await until(lambda: rig.service.relay_unicast)


async def test_room_key_from_relay_is_persisted(rig: Rig, relay: FakeRelay) -> None:
    await until(lambda: rig.store.identity.room_key is not None)
    assert rig.store.identity.room_key == "relay-issued-room-key"
    assert RoomStore(rig.store._path).load_or_create().room_key == "relay-issued-room-key"  # noqa: SLF001


async def test_phone_command_runs_and_results_flow_back(rig: Rig, relay: FakeRelay) -> None:
    await until(lambda: "state.snapshot" in relay.types())
    cmd = envelope(
        CmdButton,
        rig.store.identity.room_id,
        {"command_id": "c1", "idempotency_key": "k1", "action": "next"},
        from_="dev-9",
    )
    await relay.push(cmd)
    await until(lambda: "cmd.result" in relay.types())
    ack = next(m for m in relay.received if m["type"] == "cmd.ack")
    assert ack["payload"]["command_id"] == "c1" and ack["payload"]["status"] == "accepted"
    assert next(m for m in relay.received if m["type"] == "cmd.result")["payload"]["ok"] is True
    assert "agent.progress" in relay.types()


async def test_relay_stamped_sender_becomes_the_commanding_device(
    rig: Rig, relay: FakeRelay
) -> None:
    await until(lambda: "state.snapshot" in relay.types())
    cmd = envelope(
        CmdText,
        rig.store.identity.room_id,
        {"command_id": "c1", "idempotency_key": "k1", "text": "pause"},
        from_="dev-77",
    )
    await relay.push(cmd)
    await until(lambda: "cmd.result" in relay.types())
    spans = [r for r in rig.service.telemetry.recent() if r["name"] == "cmd.lifecycle"]
    assert spans[-1]["attributes"]["cj.device_id"] == "dev-77"


async def test_presence_updates_the_friends_list(rig: Rig, relay: FakeRelay) -> None:
    await until(lambda: "state.snapshot" in relay.types())
    presence = envelope(
        Presence,
        rig.store.identity.room_id,
        {
            "devices": [{"device_id": "dev-1", "name": "Ann", "online": True, "last_seen": 1.0}],
            "pc_online": True,
        },
        from_="relay",
    )
    await relay.push(presence)
    await until(lambda: [d.name for d in rig.service.state.state.devices] == ["Ann"])
    await until(lambda: "state.patch" in relay.types())  # change is pushed back out to phones


async def test_state_sync_from_a_phone_triggers_a_snapshot_reply(
    rig: Rig, relay: FakeRelay
) -> None:
    await until(lambda: "state.snapshot" in relay.types())
    before = relay.types().count("state.snapshot")
    await relay.push(envelope(StateSync, rig.store.identity.room_id, {}, from_="dev-1"))
    await until(lambda: relay.types().count("state.snapshot") > before)


async def test_service_errors_carry_the_original_message_id(rig: Rig, relay: FakeRelay) -> None:
    await until(lambda: "state.snapshot" in relay.types())
    stray_chunk = envelope(
        CmdText,
        rig.store.identity.room_id,
        {"command_id": "x", "idempotency_key": "k", "text": "t"},
        from_="dev-1",
    ).model_dump(by_alias=True)
    stray_chunk.update(
        type="audio.chunk",
        id="orig-id-1",
        payload={"command_id": "never-started", "seq": 0, "b64": "!!not base64!!"},
    )
    for ws in relay.connections:
        await ws.send(json.dumps(stray_chunk))
    await until(lambda: "error" in relay.types())
    err = next(m for m in relay.received if m["type"] == "error")
    assert err["reply_to"] == "orig-id-1" and err["payload"]["code"] == "bad_audio"
    assert isinstance(parse_message(json.dumps(err)), ErrorMsg)


async def test_reconnects_with_backoff_and_resyncs_after_a_drop(rig: Rig, relay: FakeRelay) -> None:
    await until(lambda: rig.statuses == ["up"])
    snapshots = relay.types().count("state.snapshot")
    await relay.drop_all()
    await until(lambda: rig.statuses[-2:] == ["down", "up"])
    await until(lambda: relay.types().count("state.snapshot") > snapshots)
    assert relay.types().count("state.sync") >= 2  # said hello again
    assert rig.sleeps and rig.sleeps[0] <= 1.0  # first retry uses the smallest ceiling


async def test_repeated_failures_back_off_exponentially_then_reset(
    rig: Rig, relay: FakeRelay
) -> None:
    await until(lambda: rig.statuses == ["up"])
    relay.reject_with = 503  # relay unavailable
    await relay.drop_all()
    await until(lambda: len(rig.sleeps) >= 8)
    # the drop is tried again at once; after that the relay itself said no, so minutes, not seconds
    assert rig.sleeps[0] <= 1.0
    assert rig.sleeps[1:7] == [60, 120, 240, 480, 900, 900]
    relay.reject_with = None
    await until(lambda: rig.statuses[-1] == "up")


async def test_rejected_credentials_are_reported_and_slow_retried(
    rig: Rig, relay: FakeRelay
) -> None:
    await until(lambda: rig.statuses == ["up"])
    relay.reject_with = 401
    await relay.drop_all()
    await until(lambda: "rejected" in rig.statuses)
    await until(lambda: len(rig.sleeps) >= 1)
    await until(lambda: 60.0 in rig.sleeps)  # straight to the slow cadence
    assert rig.client.status == "rejected"


async def test_unreachable_relay_never_crashes_the_client(env: AgentEnv, tmp_path: Path) -> None:
    store = RoomStore(tmp_path / "room.json")
    store.load_or_create()
    service = CommandService(
        room_id="r",
        bus=EventBus(),
        runner=env.runner(),
        browser=env.browser,
        os_ctl=env.os,
        telemetry=env.telemetry,
        timers=TimerService(lambda i: asyncio.sleep(0)),
        state_poll_s=3600,
    )
    with socket.socket() as probe:  # a port nothing listens on: refused immediately
        probe.bind(("127.0.0.1", 0))
        dead_port = probe.getsockname()[1]
    statuses: list[Status] = []
    sleeps: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)
        await asyncio.sleep(0.01)

    client = CloudRelayClient(
        url=f"ws://127.0.0.1:{dead_port}/prod",
        store=store,
        service=service,
        bus=service.bus,
        telemetry=env.telemetry,
        on_status=statuses.append,
        sleep=fake_sleep,
    )
    task = asyncio.create_task(client.run())
    # Windows takes ~2 s to refuse a loopback connect, so allow time for two retries
    await until(lambda: len(sleeps) >= 2, timeout=15)
    assert not task.done()  # still retrying, not crashed
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    assert "up" not in statuses and client.status == "down"
    spans = [r for r in env.telemetry.recent() if r["name"] == "relay.reconnect"]
    assert len(spans) >= 2 and spans[0]["attributes"]["cj.attempt"] == 1
    assert spans[0]["attributes"]["error.type"]  # records why it is retrying


async def test_heartbeat_pings_keep_the_connection_warm(
    relay: FakeRelay, env: AgentEnv, tmp_path: Path
) -> None:
    store = RoomStore(tmp_path / "room.json")
    store.load_or_create()
    service = CommandService(
        room_id="r",
        bus=EventBus(),
        runner=env.runner(),
        browser=env.browser,
        os_ctl=env.os,
        telemetry=env.telemetry,
        timers=TimerService(lambda i: asyncio.sleep(0)),
        state_poll_s=3600,
    )
    client = CloudRelayClient(
        url=relay.url, store=store, service=service, bus=service.bus, ping_interval_s=0.05
    )
    task = asyncio.create_task(client.run())
    await until(lambda: relay.types().count("ping") >= 2)
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


async def test_oversize_events_are_dropped_not_sent(rig: Rig, relay: FakeRelay) -> None:
    await until(lambda: "state.snapshot" in relay.types())
    huge = "x" * 40_000
    rig.service.state.update(
        timers=[{"timer_id": "t", "label": huge, "ends_at": 1.0, "action": "x"}]
    )
    await asyncio.sleep(0.2)
    assert all(len(json.dumps(m)) < 32 * 1024 for m in relay.received)
    assert rig.statuses == ["up"]  # connection survived


async def test_relay_revocation_list_is_enforced_locally_for_offline_use(
    rig: Rig, relay: FakeRelay
) -> None:
    await until(lambda: "state.snapshot" in relay.types())
    presence = envelope(
        Presence,
        rig.store.identity.room_id,
        {"devices": [], "pc_online": True, "revoked": ["dev-evicted"]},
        from_="relay",
    )
    await relay.push(presence)
    await until(lambda: "dev-evicted" in rig.store.identity.revoked)
    assert "dev-evicted" in rig.service.revoked
    (err,) = await rig.service.handle_envelope(
        envelope(
            CmdText,
            rig.store.identity.room_id,
            {"command_id": "c", "idempotency_key": "k", "text": "pause"},
            from_="dev-evicted",
        ),
        "dev-evicted",
    )
    assert err.payload.code == "revoked"  # type: ignore[union-attr]
    assert RoomStore(rig.store._path).load_or_create().revoked == {"dev-evicted"}  # noqa: SLF001


async def test_owner_revocation_is_forwarded_to_the_relay(rig: Rig, relay: FakeRelay) -> None:
    await until(lambda: "state.snapshot" in relay.types())
    rig.service.revoke_device("dev-gone")
    await until(lambda: "device.revoke" in relay.types())
    sent = next(m for m in relay.received if m["type"] == "device.revoke")
    assert sent["payload"] == {"device_id": "dev-gone"}


def _presence(room_id: str, *, online: bool) -> Any:
    device = {"device_id": "dev-1", "name": "Ann", "online": online, "last_seen": 1.0}
    return envelope(Presence, room_id, {"devices": [device], "pc_online": True}, from_="relay")


async def test_nothing_is_broadcast_while_no_phone_is_online(rig: Rig, relay: FakeRelay) -> None:
    """The relay is paid per message: an idle TV must not stream state to nobody."""
    room = rig.store.identity.room_id
    await until(lambda: "state.snapshot" in relay.types())
    await relay.push(_presence(room, online=False))
    await until(lambda: rig.client.phones_online is False)
    before = len(relay.received)
    rig.service.state.update(volume=17)
    rig.service.state.update(volume=18)
    await asyncio.sleep(0.2)
    assert relay.types()[before:] == []
    rig.service.revoke_device("dev-gone")  # the relay itself acts on this: always sent
    await until(lambda: "device.revoke" in relay.types())

    await relay.push(_presence(room, online=True))  # a phone arrives: updates flow again
    await until(lambda: rig.client.phones_online is True)
    rig.service.state.update(volume=40)
    await until(lambda: any(m["payload"].get("volume") == 40 for m in relay.received[before:]))


async def test_delete_room_waits_for_the_relays_confirmation(rig: Rig, relay: FakeRelay) -> None:
    await until(lambda: "state.snapshot" in relay.types())
    assert await rig.client.delete_room() is True
    assert "room.delete" in relay.types()
    relay.confirm_delete = False  # an older relay never answers: report it, do not hang
    assert await rig.client.delete_room(timeout_s=0.2) is False


async def test_a_phone_message_counts_as_a_phone_online(rig: Rig, relay: FakeRelay) -> None:
    room = rig.store.identity.room_id
    await until(lambda: "state.snapshot" in relay.types())
    await relay.push(_presence(room, online=False))
    await until(lambda: rig.client.phones_online is False)
    cmd = {"command_id": "c1", "idempotency_key": "k1", "action": "next"}
    await relay.push(envelope(CmdButton, room, cmd, from_="dev-1"))  # presence arrived late
    await until(lambda: "cmd.result" in relay.types())
    assert rig.client.phones_online is True


# --------------------------------------------------------------------------- phone message types
def test_cloud_client_forwards_every_phone_message_type_the_contract_defines() -> None:
    """A type added to the contract but not to the cloud client is silently dropped (it was:
    touchpad/keyboard worked on the LAN and in service tests but never over the relay)."""
    from cloud_relay_client import PHONE_MESSAGES
    from contracts import PHONE_TO_SERVER_TYPES

    forwarded = {cls.model_fields["type"].default for cls in PHONE_MESSAGES}
    handled_elsewhere = {"pair.request", "ping", "pong"}  # relay-level, never reach the service
    assert forwarded == PHONE_TO_SERVER_TYPES - handled_elsewhere


async def test_touchpad_keyboard_and_text_typing_reach_the_pc_over_the_relay(
    rig: Rig, relay: FakeRelay
) -> None:
    from contracts import InputKey, InputPointer, InputText

    await until(lambda: "state.snapshot" in relay.types())
    room = rig.store.identity.room_id
    os_ctl = rig.service._os  # noqa: SLF001
    await relay.push(
        envelope(InputPointer, room, {"dx": 7, "dy": -2, "action": "click"}, from_="dev-1")
    )
    await relay.push(envelope(InputKey, room, {"key": "left", "mods": ["alt"]}, from_="dev-1"))
    await relay.push(envelope(InputText, room, {"text": "hello"}, from_="dev-1"))
    await until(lambda: os_ctl.typed == ["hello"])  # type: ignore[attr-defined]
    assert os_ctl.pointer_log == [("move", 7, -2), ("action", "click")]  # type: ignore[attr-defined]
    assert os_ctl.pressed == [("left", ("alt",))]  # type: ignore[attr-defined]


# --------------------------------------------------------------------------- pairing codes
async def test_the_tv_shows_a_code_once_the_relay_has_it(rig: Rig, relay: FakeRelay) -> None:
    await until(lambda: "state.snapshot" in relay.types())
    assert rig.codes.shown(need_relay=True) is None  # asked for: registered, not confirmed yet
    await until(lambda: "pair.code" in relay.types())
    sent = next(m for m in relay.received if m["type"] == "pair.code")
    shown = await _wait_shown(rig.codes)
    assert sent["payload"] == {"code_hash": code_hash(shown), "expires_s": 600}
    assert shown.replace("-", "") not in json.dumps(relay.received)  # only the hash travels


async def test_an_old_relay_means_no_code_on_the_tv(rig: Rig, relay: FakeRelay) -> None:
    relay.knows_codes = False
    await until(lambda: "state.snapshot" in relay.types())
    rig.codes.shown(need_relay=True)
    await until(lambda: "pair.code" in relay.types())
    await asyncio.sleep(0.1)
    assert rig.codes.shown(need_relay=True) is None
    assert rig.codes.shown(need_relay=False) is not None  # the LAN can still use it


async def test_a_new_phone_uses_the_code_up(rig: Rig, relay: FakeRelay) -> None:
    room = rig.store.identity.room_id
    await until(lambda: "state.snapshot" in relay.types())
    await relay.push(_presence(room, online=True))  # the phones already paired
    first = await _wait_shown(rig.codes)
    friend = {"device_id": "dev-2", "name": "Bo", "online": True, "last_seen": 1.0}
    old = {"device_id": "dev-1", "name": "Ann", "online": True, "last_seen": 1.0}
    await relay.push(envelope(Presence, room, {"devices": [old, friend], "pc_online": True}))
    await until(lambda: rig.codes.shown(need_relay=False) != first)
    assert await _wait_shown(rig.codes) != first
    hashes = [m["payload"]["code_hash"] for m in relay.received if m["type"] == "pair.code"]
    assert len(set(hashes)) == 2


async def test_a_code_is_announced_again_after_a_reconnect(rig: Rig, relay: FakeRelay) -> None:
    await until(lambda: "state.snapshot" in relay.types())
    shown = await _wait_shown(rig.codes)
    count = relay.types().count("pair.code")
    await relay.drop_all()
    await until(lambda: relay.types().count("pair.code") > count)
    last = [m for m in relay.received if m["type"] == "pair.code"][-1]
    assert last["payload"]["code_hash"] == code_hash(shown)


async def _wait_shown(codes: PairCodes) -> str:
    shown: list[str] = []

    def ready() -> bool:
        code = codes.shown(need_relay=True)
        if code:
            shown.append(code)
        return bool(code)

    await until(ready)
    return shown[-1]


def test_pair_code_ok_is_a_relay_message() -> None:
    ok = parse_message(dump_message(envelope(PairCodeOk, "r", {"code_hash": "a" * 64})))
    assert isinstance(ok, PairCodeOk)


# --------------------------------------------------------------------------- Wi-Fi usage reports


def _usage_button(n: int) -> Any:
    payload = {"command_id": f"u{n}", "idempotency_key": f"u{n}", "action": "play_pause"}
    return envelope(CmdButton, "room-abcdef12", payload)


@pytest.fixture
async def client_with_usage(
    relay: FakeRelay,
    env: AgentEnv,
    tmp_path: Path,
) -> AsyncIterator[tuple[WifiUsage, list[float]]]:
    bus = EventBus()
    store = RoomStore(tmp_path / "room.json")
    store.load_or_create()
    service = CommandService(
        room_id=store.identity.room_id,
        bus=bus,
        runner=env.runner(),
        browser=env.browser,
        os_ctl=env.os,
        telemetry=env.telemetry,
        timers=TimerService(lambda info: asyncio.sleep(0)),
        mode="lan",
        state_poll_s=3600,
    )
    await service.start()
    t = [1_765_600_000.0]  # 2025-12-13
    usage = WifiUsage(None, clock=lambda: t[0])
    usage.record(_usage_button(1), "phone-a")
    client = CloudRelayClient(
        url=relay.url,
        store=store,
        service=service,
        bus=bus,
        rng=lambda: 1.0,
        sleep=lambda s: asyncio.sleep(0.02),  # reconnect at once
        ping_interval_s=3600,
        wifi_usage=usage,
        report_every_s=0.05,
    )
    task = asyncio.create_task(client.run())
    yield usage, t
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    await service.stop()


async def test_reports_go_to_a_relay_that_takes_them(
    relay: FakeRelay,
    client_with_usage: tuple[WifiUsage, list[float]],
) -> None:
    await until(lambda: "state.snapshot" in relay.types())  # connected once
    relay.features = ["unicast", "usage_report"]
    await relay.drop_all()  # reconnect: this time the relay says it takes reports
    await until(lambda: "usage.report" in relay.types())
    report: dict[str, Any] = next(m for m in relay.received if m["type"] == "usage.report")
    assert report["payload"]["day"] == "2025-12-13"
    assert report["payload"]["counts"]["commands"] == 1
    usage, _ = client_with_usage
    usage.record(
        _usage_button(2), "phone-a"
    )  # sent by the next round, a few hours later in real life
    await until(lambda: sum(m["type"] == "usage.report" for m in relay.received) >= 2)


async def test_an_older_relay_gets_no_reports(
    relay: FakeRelay,
    client_with_usage: tuple[WifiUsage, list[float]],
) -> None:
    await until(lambda: "state.snapshot" in relay.types())  # connected once
    relay.features = ["unicast"]
    await relay.drop_all()
    await until(lambda: relay.types().count("state.sync") >= 2)
    await asyncio.sleep(0.2)
    assert "usage.report" not in relay.types()


async def test_a_message_that_breaks_the_service_does_not_cut_phones_off(
    rig: Rig, relay: FakeRelay, monkeypatch: pytest.MonkeyPatch
) -> None:
    """One bad message must cost that message, not the PC's link to every phone."""
    await until(lambda: rig.statuses == ["up"])
    real, calls = rig.service.handle_envelope, 0

    async def breaks_once(msg: Any, device_id: str) -> list[Any]:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise RuntimeError("disk full")
        return await real(msg, device_id)

    monkeypatch.setattr(rig.service, "handle_envelope", breaks_once)
    for i in range(2):
        payload = {"command_id": f"c{i}", "idempotency_key": f"k{i}", "action": "next"}
        await relay.push(envelope(CmdButton, rig.store.identity.room_id, payload, from_="dev-9"))
    await until(lambda: "cmd.result" in relay.types())
    assert not rig.task.done() and rig.statuses == ["up"]  # not even a reconnect


async def test_an_unexpected_error_in_the_session_is_retried(
    rig: Rig, relay: FakeRelay, monkeypatch: pytest.MonkeyPatch
) -> None:
    await until(lambda: rig.statuses == ["up"])
    monkeypatch.setattr(
        rig.store, "set_room_key", lambda _key: (_ for _ in ()).throw(ValueError("no room"))
    )
    monkeypatch.setattr(rig.client, "_heartbeat", None)  # the next session cannot even start
    await relay.drop_all()
    await until(lambda: len(rig.sleeps) >= 3)
    assert not rig.task.done()
    monkeypatch.undo()
    await until(lambda: rig.statuses[-1] == "up")


async def test_a_rejection_is_not_shown_for_ever_once_the_relay_is_just_unreachable(
    rig: Rig, relay: FakeRelay
) -> None:
    await until(lambda: rig.statuses == ["up"])
    relay.reject_with = 401
    await relay.drop_all()
    await until(lambda: rig.client.status == "rejected")
    relay.reject_with = 503
    await until(lambda: rig.client.status == "down")


async def test_a_removal_the_relay_missed_is_said_again(rig: Rig, relay: FakeRelay) -> None:
    await until(lambda: "state.snapshot" in relay.types())
    rig.service.revoked.add("gone")
    relay.received.clear()
    devices = [
        DevicePresence(device_id=i, name=i, online=True, last_seen=1.0) for i in ("gone", "here")
    ]
    presence = PresencePayload(devices=devices, pc_online=True)
    await relay.push(envelope(Presence, rig.store.identity.room_id, presence))
    await until(lambda: "device.revoke" in relay.types())
    sent = [m["payload"] for m in relay.received if m["type"] == "device.revoke"]
    assert sent == [{"device_id": "gone"}]
    await relay.push(envelope(Presence, rig.store.identity.room_id, presence))
    await asyncio.sleep(0.2)  # the same list again, before the relay has acted: not said twice
    assert relay.types().count("device.revoke") == 1
    assert [d.device_id for d in rig.service.state.state.devices] == ["here"]


def test_room_state_is_trimmed_to_one_relay_frame() -> None:
    pages = [
        {"id": f"p{i}", "title": "\u00e9" * 120, "url": "https://x.example/" + "a" * 1900}
        for i in range(100)
    ]
    tabs = [{"id": f"t{i}", "title": "T" * 120, "url": "u" * 300} for i in range(25)]
    state = RoomState.model_validate({"bookmarks": pages, "tabs": tabs, "volume": 33})
    data = fit_frame(dump_message(envelope(StateSnapshot, "r1", state)))
    assert len(data.encode()) <= MAX_FRAME_BYTES
    left = json.loads(data)["payload"]
    assert left["volume"] == 33
    assert left["bookmarks"][-1]["id"] == "p99" and left["tabs"][0]["id"] == "t0"
    parse_message(data)  # still a valid message
    small = dump_message(envelope(StateSnapshot, "r1", RoomState()))
    assert fit_frame(small) is small


async def test_the_answer_to_a_qr_reset_leaves_before_the_link_is_dropped(
    rig: Rig, relay: FakeRelay, env: AgentEnv, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("service.ANSWER_GRACE_S", 0.2)

    async def reset(action: str, device_id: str) -> ActionResult:
        rig.service.after_answer(rig.client.reconnect)  # as main.reset_qr(answering=True)
        return ActionResult(True, "os")

    env.deps.qr_action = reset
    await until(lambda: "state.snapshot" in relay.types())
    payload = {"command_id": "c1", "idempotency_key": "k-c1-1234", "text": "reset the qr code"}
    await relay.push(envelope(CmdText, "r", payload, from_="dev-1"))
    await until(lambda: relay.types().count("state.sync") == 2)
    types = relay.types()
    again = len(types) - 1 - types[::-1].index("state.sync")
    assert "cmd.result" in types[:again]


async def test_a_page_that_does_not_answer_holds_up_nobody_elses_keys(
    rig: Rig, relay: FakeRelay, env: AgentEnv, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked, answer = asyncio.Event(), asyncio.Event()

    async def stuck(position_s: float) -> ActionResult:
        asked.set()
        await answer.wait()
        return ActionResult(True, "dom")

    monkeypatch.setattr(env.browser, "seek_to", stuck)
    await until(lambda: "state.snapshot" in relay.types())
    seek = {
        "command_id": "c1",
        "idempotency_key": "k-c1-1234",
        "action": "seek_to",
        "args": {"position_s": 9},
    }
    await relay.push(envelope(CmdButton, "r", seek, from_="dev-1"))
    async with asyncio.timeout(2):
        await asked.wait()
    await relay.push(envelope(InputText, "r", {"text": "hi"}, from_="dev-1"))
    await until(lambda: env.os.typed == ["hi"], 2)
    answer.set()


def test_a_page_with_a_huge_picture_address_cannot_cost_the_connection() -> None:
    playing = {"title": "t", "thumbnail_url": "https://x/" + "a" * MAX_FRAME_BYTES}
    state = RoomState.model_validate({"now_playing": playing})
    data = fit_frame(dump_message(envelope(StateSnapshot, "r", state)))
    assert len(data.encode()) <= MAX_FRAME_BYTES
    assert json.loads(data)["payload"]["now_playing"]["title"] == "t"


# --------------------------------------------------------------------------- the relay is paid per message
def test_a_relay_that_says_no_is_left_alone_for_minutes() -> None:
    assert [refused_delay(n, rng=lambda: 1.0) for n in range(6)] == [60, 120, 240, 480, 900, 900]
    assert refused_delay(0, rng=lambda: 0.0) == 30  # never sooner, whatever the dice say
    assert refused_delay(500) <= 900


def test_after_the_daily_limit_it_waits_for_the_new_day() -> None:
    late = dt.datetime(2026, 12, 31, 23, 0, tzinfo=dt.UTC)
    assert until_tomorrow(late, rng=lambda: 0.0) == 3600
    assert until_tomorrow(late, rng=lambda: 1.0) == 4200  # not everybody at the same second


async def test_the_daily_limit_stops_the_reconnecting(rig: Rig, relay: FakeRelay) -> None:
    await until(lambda: rig.statuses == ["up"])
    room = rig.store.identity.room_id
    text = "Today's free limit is used up. It works again tomorrow."
    await relay.push(envelope(ErrorMsg, room, {"code": "daily_limit", "message": text}))
    await relay.drop_all()
    await until(lambda: len(rig.sleeps) >= 1)
    assert rig.sleeps[0] == pytest.approx(
        until_tomorrow(dt.datetime.now(dt.UTC), rng=lambda: 1.0), abs=5
    )


async def test_a_relay_that_swallows_keepalives_gets_those_and_no_pings(
    relay: FakeRelay, rig: Rig
) -> None:
    await until(lambda: rig.statuses == ["up"])
    rig.client._ping_interval_s, rig.client._keepalive_interval_s = 0.05, 0.1
    relay.features = ["keepalive"]
    before = len(relay.received)
    await relay.drop_all()
    await until(lambda: relay.types()[before:].count("keepalive") >= 2)
    assert "ping" not in relay.types()[before:]


def _film(at: float, **more: Any) -> dict[str, Any]:
    return {"title": "Film", "is_playing": True, "position_s": at, "duration_s": 7200, **more}


async def test_a_film_that_plays_on_is_not_sent_every_few_seconds(
    rig: Rig, relay: FakeRelay
) -> None:
    room = rig.store.identity.room_id
    await until(lambda: "state.snapshot" in relay.types())
    await relay.push(_presence(room, online=True))
    await until(lambda: rig.client.phones_online is True)

    await asyncio.sleep(0.3)  # the refresh a phone's arrival asks for writes the state as well
    before = len(relay.received)

    def positions() -> list[float]:
        patches = [m["payload"] for m in relay.received[before:] if m["type"] == "state.patch"]
        return [p["now_playing"]["position_s"] for p in patches if p.get("now_playing")]

    rig.service.state.update(now_playing=_film(100))
    await until(lambda: positions() == [100])
    rig.service.state.update(now_playing=_film(101))  # as the phone's own clock says
    rig.service.state.update(now_playing=_film(900))  # somebody jumped
    await until(lambda: positions() == [100, 900])
    rig.service.state.update(now_playing=_film(900, is_playing=False))  # paused: news
    await until(lambda: positions() == [100, 900, 900])


async def test_state_that_never_stops_changing_ends_in_the_right_state_with_few_messages(
    rig: Rig, relay: FakeRelay, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("relay_diet.EVERY_S", 0.3)
    room = rig.store.identity.room_id
    await until(lambda: "state.snapshot" in relay.types())
    await relay.push(_presence(room, online=True))
    await until(lambda: rig.client.phones_online is True)
    before = len(relay.received)
    for n in range(500):
        rig.service.state.update(volume=n % 100)
        if n % 50 == 0:
            await asyncio.sleep(0.01)

    def last_volume() -> int | None:
        told = [m["payload"]["volume"] for m in relay.received if "volume" in m["payload"]]
        return told[-1] if told else None

    await until(lambda: relay.types()[before:].count("state.snapshot") >= 1 and last_volume() == 99)
    assert len(relay.received) - before < 45
