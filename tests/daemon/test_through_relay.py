"""End to end through the real relay code (tests/local_relay.py): a phone pairs with each kind
of agent, sends a command and sees the answer; a guest never sees an invite code."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

import pytest
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed

from cloud_relay_client import CloudRelayClient
from contracts import new_id
from event_bus import EventBus
from local_relay import LocalRelay
from pair_codes import PairCodes
from room import RoomStore
from service import CommandService
from support import AgentEnv
from timers import TimerService


@pytest.fixture(scope="module")
def relay() -> Iterator[LocalRelay]:
    with LocalRelay() as running:
        yield running


def frame(type_: str, payload: dict[str, Any], room_id: str = "") -> str:
    return json.dumps(
        {
            "v": 1,
            "type": type_,
            "id": new_id(),
            "ts": 0,
            "room_id": room_id,
            "from": "",
            "payload": payload,
        }
    )


async def receive(ws: ClientConnection, type_: str, timeout: float = 5.0) -> dict[str, Any]:
    async with asyncio.timeout(timeout):
        while True:
            msg: dict[str, Any] = json.loads(await ws.recv())
            if msg["type"] == type_:
                return msg


@asynccontextmanager
async def desktop_agent(
    relay: LocalRelay, env: AgentEnv, path: Path
) -> AsyncIterator[CommandService]:
    store = RoomStore(path / "room.json")
    store.load_or_create()
    service = CommandService(
        room_id=store.identity.room_id,
        bus=(bus := EventBus()),
        runner=env.runner(),
        browser=env.browser,
        os_ctl=env.os,
        telemetry=env.telemetry,
        timers=TimerService(lambda info: asyncio.sleep(0)),
        mode="cloud",
        state_poll_s=3600,
    )
    await service.start()
    codes = PairCodes()
    client = CloudRelayClient(
        url=relay.url, store=store, service=service, bus=bus, pair_codes=codes, ping_interval_s=3600
    )
    service.invite_code = lambda: codes.invite(need_relay=True)
    service.on_revoke = lambda device_id: store.add_revoked([device_id])
    service.reconnect_for_test = client.reconnect  # type: ignore[attr-defined]
    task = asyncio.create_task(client.run())
    async with asyncio.timeout(5):
        while not service.relay_unicast:  # registered the room; hello answered with relay.info
            await asyncio.sleep(0.02)
    try:
        yield service
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def pair_phone(
    relay: LocalRelay, room_id: str, secret: str, name: str
) -> tuple[ClientConnection, str]:
    ws = await connect(f"{relay.url}?{urlencode({'room': room_id, 'pair': '1'})}")
    await ws.send(frame("pair.request", {"room_secret": secret, "device_name": name}, room_id))
    granted = await receive(ws, "pair.granted")
    await ws.close()
    token = granted["payload"]["device_token"]
    phone = await connect(f"{relay.url}?{urlencode({'room': room_id, 'token': token})}")
    await phone.send(frame("state.sync", {}, room_id))
    return phone, str(granted["payload"]["device_id"])


async def test_a_phone_pairs_with_the_desktop_agent_and_gets_answers(
    relay: LocalRelay, env: AgentEnv, tmp_path: Path
) -> None:
    async with desktop_agent(relay, env, tmp_path):
        ident = RoomStore(tmp_path / "room.json").load_or_create()
        phone, _ = await pair_phone(relay, ident.room_id, ident.room_secret, "Pixel")
        snapshot = await receive(phone, "state.snapshot")
        assert snapshot["payload"]["agent"]["kind"] in {"windows", "mac"}
        assert "touchpad" in snapshot["payload"]["agent"]["capabilities"]
        cmd = {"command_id": "c1", "idempotency_key": "k1", "action": "play_pause", "args": {}}
        await phone.send(frame("cmd.button", cmd, ident.room_id))
        result = await receive(phone, "cmd.result")
        assert result["payload"]["command_id"] == "c1" and result["from"] == "pc"
        await phone.close()


async def test_an_invite_code_reaches_only_the_owner_that_asked(
    relay: LocalRelay, env: AgentEnv, tmp_path: Path
) -> None:
    async with desktop_agent(relay, env, tmp_path) as service:
        ident = RoomStore(tmp_path / "room.json").load_or_create()
        owner, _ = await pair_phone(relay, ident.room_id, ident.room_secret, "Owner")
        guest, guest_id = await pair_phone(relay, ident.room_id, ident.room_secret, "Guest")
        service.set_role(guest_id, "guest")
        ask = {"command_id": "inv", "idempotency_key": "k-inv", "action": "invite", "args": {}}
        async with asyncio.timeout(10):
            while True:  # the first answer may be "one moment" while the relay confirms the code
                await owner.send(
                    frame("cmd.button", {**ask, "idempotency_key": new_id()}, ident.room_id)
                )
                result = await receive(owner, "cmd.result")
                if result["payload"].get("invite"):
                    break
                await asyncio.sleep(0.2)
        code = result["payload"]["invite"]["code"]
        with pytest.raises(TimeoutError):  # the guest never sees it
            while True:
                msg = await receive(guest, "cmd.result", timeout=1.0)
                assert code not in json.dumps(msg)
        await owner.close()
        await guest.close()


async def test_an_agent_without_headers_logs_in_with_subprotocols(
    relay: LocalRelay, tmp_path: Path
) -> None:
    """The browser extension's way in: the same room a desktop agent would open."""
    ident = RoomStore(tmp_path / "room.json").load_or_create()
    offered = ["armrest.v1", f"k.{ident.pc_key}", f"h.{ident.room_secret_hash}"]
    url = f"{relay.url}?{urlencode({'room': ident.room_id, 'role': 'pc'})}"
    async with connect(url, subprotocols=offered) as agent:  # type: ignore[arg-type]
        assert agent.subprotocol == "armrest.v1"
        await agent.send(frame("state.sync", {"relay_info": True}, ident.room_id))
        info = await receive(agent, "relay.info")
        assert "unicast" in info["payload"]["features"]
        phone, _ = await pair_phone(relay, ident.room_id, ident.room_secret, "Pixel")
        await phone.send(
            frame(
                "cmd.button",
                {"command_id": "c", "idempotency_key": new_id(), "action": "next", "args": {}},
                ident.room_id,
            )
        )
        forwarded = await receive(agent, "cmd.button")
        assert forwarded["from"].startswith("dev-")
        await phone.close()


async def test_a_removed_guest_is_cut_off_even_when_the_link_drops_at_once(
    relay: LocalRelay, env: AgentEnv, tmp_path: Path
) -> None:
    """ "New QR code, remove guests" removes them and reconnects straight away: the relay must
    still hear it, or the guest's socket and its 180-day token would go on working."""
    async with desktop_agent(relay, env, tmp_path) as service:
        ident = RoomStore(tmp_path / "room.json").load_or_create()
        owner, _ = await pair_phone(relay, ident.room_id, ident.room_secret, "Owner")
        guest, guest_id = await pair_phone(relay, ident.room_id, ident.room_secret, "Guest")
        await receive(guest, "state.snapshot")
        async with asyncio.timeout(5):
            while len(service.state.state.devices) < 2:
                await asyncio.sleep(0.02)
        service.set_role(guest_id, "guest")
        assert service.remove_guests() == 1
        await service.reconnect_for_test()  # type: ignore[attr-defined]
        with pytest.raises(ConnectionClosed):
            async with asyncio.timeout(10):
                while True:
                    await guest.recv()
        assert [d.name for d in service.state.state.devices] == ["Owner"]
        await owner.close()
