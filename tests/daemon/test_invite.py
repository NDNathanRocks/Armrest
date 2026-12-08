"""Hand the remote to a friend (PC 0.8.0): an owner's phone shows the TV's pairing code."""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest

from agent.fastpath import plan_button
from contracts import (
    CmdButton,
    CmdButtonPayload,
    CmdResult,
    DevicePresence,
    ErrorMsg,
    envelope,
)
from event_bus import EventBus
from pair_codes import CODE_TTL_S, PairCodes, code_hash
from roles import RoleStore
from service import CommandService
from support import AgentEnv
from timers import TimerService


class Clock:
    def __init__(self) -> None:
        self.now = 1_000_000.0

    def __call__(self) -> float:
        return self.now


def codes_with(clock: Clock, *sequence: str) -> PairCodes:
    pending = list(sequence)
    return PairCodes(clock=clock, new_code=lambda: pending.pop(0))


def service_for(env: AgentEnv, tmp_path: Path) -> CommandService:
    service = CommandService(
        room_id="r1",
        bus=EventBus(),
        runner=env.runner(),
        browser=env.browser,
        os_ctl=env.os,
        telemetry=env.telemetry,
        timers=TimerService(lambda info: asyncio.sleep(0)),
        mode="lan",
    )
    service.roles = RoleStore(tmp_path / "roles.json")
    return service


def invite_msg() -> CmdButton:
    return envelope(
        CmdButton,
        "r1",
        CmdButtonPayload(command_id="c1", idempotency_key="k1", action="invite", args={}),
    )


def test_a_cloud_invite_waits_for_the_relay_and_has_seconds_left() -> None:
    clock = Clock()
    codes = codes_with(clock, "K7QM4XPA")
    assert codes.invite(need_relay=True) is None  # the relay has not stored it yet
    codes.confirm(code_hash("K7QM4XPA"))
    clock.now += 60
    assert codes.invite(need_relay=True) == ("K7QM4XPA", CODE_TTL_S - 60)
    assert codes.invite(need_relay=False) == ("K7QM4XPA", CODE_TTL_S - 60)


def test_a_used_code_is_never_offered_again() -> None:
    codes = codes_with(Clock(), "AAAA2222", "BBBB3333")
    first = codes.invite(need_relay=False)
    assert first is not None and codes.check(first[0])  # the friend paired with it
    second = codes.invite(need_relay=False)
    assert second is not None and second[0] == "BBBB3333"


async def test_an_owner_gets_the_code_only_in_the_reply(env: AgentEnv, tmp_path: Path) -> None:
    service = service_for(env, tmp_path)
    service.invite_code = lambda: ("K7QM4XPA", 540)
    replies = await service.handle_envelope(invite_msg(), "owner-phone")
    assert len(replies) == 1 and isinstance(replies[0], CmdResult)
    result = replies[0].payload
    assert result.ok and result.command_id == "c1"
    assert result.invite is not None and result.invite.code == "K7QM4XPA"
    assert result.invite.expires_s == 540
    assert "K7QM" not in result.message  # an older phone's toast must not spell the code out


async def test_not_ready_yet_says_so(env: AgentEnv, tmp_path: Path) -> None:
    service = service_for(env, tmp_path)
    service.invite_code = lambda: None
    replies = await service.handle_envelope(invite_msg(), "owner-phone")
    assert isinstance(replies[0], CmdResult)
    assert not replies[0].payload.ok and replies[0].payload.invite is None


async def test_a_guest_cannot_invite(env: AgentEnv, tmp_path: Path) -> None:
    service = service_for(env, tmp_path)
    service.invite_code = lambda: ("K7QM4XPA", 540)
    service.set_role("g1", "guest")
    replies = await service.handle_envelope(invite_msg(), "g1")
    assert isinstance(replies[0], ErrorMsg) and replies[0].payload.code == "guest"


async def test_no_code_goes_through_the_relay_while_a_guest_is_connected(
    env: AgentEnv, tmp_path: Path
) -> None:
    # every relay reply reaches every phone: a guest would see the code and re-pair as an owner
    service = service_for(env, tmp_path)
    service.invite_code = lambda: ("K7QM4XPA", 540)
    service.set_role("g1", "guest")
    service.set_cloud_devices(
        [
            DevicePresence(device_id="owner-phone", name="Mine", online=True, last_seen=0),
            DevicePresence(device_id="g1", name="Guest", online=True, last_seen=0),
        ]
    )
    replies = await service.handle_envelope(invite_msg(), "owner-phone")
    assert isinstance(replies[0], ErrorMsg) and replies[0].payload.code == "guest_present"
    assert "K7QM" not in replies[0].model_dump_json()
    # the guest left: the owner gets the code
    service.set_cloud_devices(
        [
            DevicePresence(device_id="owner-phone", name="Mine", online=True, last_seen=0),
            DevicePresence(device_id="g1", name="Guest", online=False, last_seen=0),
        ]
    )
    replies = await service.handle_envelope(invite_msg(), "owner-phone")
    assert isinstance(replies[0], CmdResult) and replies[0].payload.invite is not None


def test_the_agent_never_plans_an_invite() -> None:
    with pytest.raises(ValueError):
        plan_button("invite")


def test_losing_owner_rights_replaces_the_code(env: AgentEnv, tmp_path: Path) -> None:
    # a code shown to a phone before it was revoked or made a guest must stop working
    codes = codes_with(Clock(), "AAAA2222", "BBBB3333", "CCCC4444")
    service = service_for(env, tmp_path)
    service.on_access_lost = codes.rotate
    service.invite_code = lambda: codes.invite(need_relay=False)
    assert service.invite_code() == ("AAAA2222", CODE_TTL_S)
    service.set_role("p2", "guest")
    assert not codes.check("AAAA2222")
    service.revoke_device("p2")
    current = codes.invite(need_relay=False)
    assert current is not None and current[0] == "CCCC4444"


async def test_a_relay_that_can_address_one_phone_gets_the_code_even_with_a_guest(
    env: AgentEnv, tmp_path: Path
) -> None:
    service = service_for(env, tmp_path)
    service.invite_code = lambda: ("K7QM4XPA", 540)
    service.set_role("g1", "guest")
    service.set_cloud_devices(
        [DevicePresence(device_id="g1", name="Guest", online=True, last_seen=0)]
    )
    service.relay_unicast = True
    (reply,) = await service.handle_envelope(invite_msg(), "dev-owner")
    assert isinstance(reply, CmdResult) and reply.payload.invite is not None
    assert reply.to == "dev-owner"  # the relay delivers it to the asker only
