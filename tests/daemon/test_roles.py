"""Owner and guest phones (plan 5H): the PC enforces what a guest may do."""

from __future__ import annotations

import asyncio
import time
from pathlib import Path

import pytest

from agent.policy import GUEST_REFUSAL, guest_refusal
from contracts import (
    DevicePresence,
    ErrorMsg,
    InputPointer,
    InputPointerPayload,
    envelope,
)
from event_bus import EventBus
from roles import RoleStore
from service import CommandService
from support import AgentEnv
from timers import TimerService


def test_roles_are_saved_and_default_to_owner(tmp_path: Path) -> None:
    store = RoleStore(tmp_path / "roles.json")
    assert store.role("d1") == "owner"
    assert store.set_role("d1", "guest") and not store.set_role("d1", "guest")
    assert RoleStore(tmp_path / "roles.json").role("d1") == "guest"
    store.forget("d1")
    assert RoleStore(tmp_path / "roles.json").role("d1") == "owner"


def test_a_broken_roles_file_means_everyone_is_an_owner(tmp_path: Path) -> None:
    (tmp_path / "roles.json").write_text("not json", encoding="utf-8")
    assert RoleStore(tmp_path / "roles.json").role("d1") == "owner"


def test_guests_may_not_change_the_pc_or_type() -> None:
    for op, args in [
        ("press_key", {"key": "f11"}),
        ("type", {"text": "hi"}),
        ("qr_control", {"action": "reset"}),
        ("browser_pref", {"adblock": False}),
        ("voice_pref", {"enabled": False}),
        ("bookmark", {"action": "remove", "name": "x"}),
    ]:
        assert guest_refusal([(op, args)]) == GUEST_REFUSAL, op
    for op, args in [
        ("media_key", {"key": "pause"}),
        ("navigate", {"url": "https://www.netflix.com/"}),
        ("bookmark", {"action": "open", "name": "x"}),
        ("seek", {"delta_s": 10}),
    ]:
        assert guest_refusal([(op, args)]) is None, op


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
    env.deps.is_guest = lambda d: service.roles.role(d) == "guest"
    return service


async def test_a_guest_gets_no_touchpad_and_every_phone_sees_the_role(
    env: AgentEnv, tmp_path: Path
) -> None:
    service = service_for(env, tmp_path)
    service.set_cloud_devices(
        [DevicePresence(device_id="g1", name="Guest phone", online=True, last_seen=0)]
    )
    move = envelope(InputPointer, "r1", InputPointerPayload(dx=5, dy=0))
    assert await service.handle_envelope(move, "g1") == []  # an owner moves the mouse
    service.set_role("g1", "guest")
    assert service.state.state.devices[0].role == "guest"
    replies = await service.handle_envelope(move, "g1")
    assert isinstance(replies[0], ErrorMsg) and replies[0].payload.code == "guest"


async def test_the_agent_refuses_a_guests_settings_change(env: AgentEnv, tmp_path: Path) -> None:
    from command_queue import CommandRequest

    service = service_for(env, tmp_path)
    service.set_role("g1", "guest")
    runner = env.runner()
    refused = await runner.run(
        CommandRequest(
            command_id="c1",
            idempotency_key="k1",
            device_id="g1",
            kind="text",
            text="turn off pop-up protection",
        )
    )
    assert not refused.ok and refused.message == GUEST_REFUSAL
    allowed = await runner.run(
        CommandRequest(
            command_id="c2", idempotency_key="k2", device_id="g1", kind="text", text="pause"
        )
    )
    assert allowed.ok


def phone(device_id: str, *, online: bool = True, last_seen: float = 1.0) -> DevicePresence:
    return DevicePresence(device_id=device_id, name=device_id, online=online, last_seen=last_seen)


def test_the_first_phone_is_the_owner_and_later_ones_are_guests(tmp_path: Path) -> None:
    store = RoleStore(tmp_path / "roles.json")
    store.meet([])  # a new PC: the relay lists no phones yet
    store.meet(["mine"])
    store.meet(["mine", "friend"])  # a friend scans the QR on the TV
    assert (store.role("mine"), store.role("friend")) == ("owner", "guest")
    assert store.role("stranger") == "guest"  # one the PC has not met yet is no owner either
    again = RoleStore(tmp_path / "roles.json")
    assert (again.role("mine"), again.role("friend")) == ("owner", "guest")


def test_phones_paired_before_an_update_stay_owners(tmp_path: Path) -> None:
    # roles.json as 0.8.0 and older wrote it: only guests were recorded, everyone else was an owner
    (tmp_path / "roles.json").write_text('{"guests": ["g"]}', encoding="utf-8")
    store = RoleStore(tmp_path / "roles.json")
    store.meet(["a"], every_phone=False)  # a phone on the LAN first: the others are still owners
    assert store.role("b") == "owner"
    store.meet(["a", "b", "g"])  # the relay's list of every paired phone
    assert [store.role(d) for d in ("a", "b", "g")] == ["owner", "owner", "guest"]
    store.meet(["a", "b", "g", "new"])
    assert RoleStore(tmp_path / "roles.json").role("new") == "guest"


def test_an_owner_can_promote_a_guest_and_a_removed_phone_comes_back_new(tmp_path: Path) -> None:
    store = RoleStore(tmp_path / "roles.json")
    store.meet(["mine"])
    store.meet(["mine", "partner"])
    assert store.set_role("partner", "owner")
    assert RoleStore(tmp_path / "roles.json").role("partner") == "owner"
    store.forget("partner")
    store.meet(["mine", "partner"])
    assert store.role("partner") == "guest"


async def test_a_new_qr_cuts_off_guests_and_keeps_owners(env: AgentEnv, tmp_path: Path) -> None:
    service = service_for(env, tmp_path)
    revoked: list[str] = []
    service.on_revoke = revoked.append
    service.set_cloud_devices([phone("mine")])
    service.set_cloud_devices(
        [phone("mine"), phone("friend"), phone("friend2", online=False, last_seen=time.time())]
    )
    assert service.remove_guests() == 2
    assert sorted(revoked) == ["friend", "friend2"]
    assert {d.device_id for d in service.state.state.devices} == {"mine"}
    move = envelope(InputPointer, "r1", InputPointerPayload(dx=5, dy=0))
    replies = await service.handle_envelope(move, "friend")
    assert replies and isinstance(replies[0], ErrorMsg)  # a removed phone is refused


def test_remove_every_other_phone_keeps_only_the_asker(env: AgentEnv, tmp_path: Path) -> None:
    service = service_for(env, tmp_path)
    revoked: list[str] = []
    service.on_revoke = revoked.append
    service.set_cloud_devices([phone("a"), phone("b")])  # both owners (adopted)
    service.set_cloud_devices([phone("a"), phone("b"), phone("c")])
    assert service.remove_other_phones("a") == 2
    assert sorted(revoked) == ["b", "c"] and service.roles.role("a") == "owner"


def test_a_guest_away_for_a_day_is_removed(
    env: AgentEnv, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import service as service_module

    now = 1_000_000.0
    monkeypatch.setattr(service_module.time, "time", lambda: now)
    day = service_module.GUEST_EXPIRE_S
    service = service_for(env, tmp_path)
    revoked: list[str] = []
    service.on_revoke = revoked.append
    service.set_cloud_devices([phone("mine")])
    service.set_cloud_devices(
        [
            phone("mine", online=False, last_seen=1.0),  # an owner is never expired
            phone("here", online=True, last_seen=1.0),  # a guest still connected stays
            phone("recent", online=False, last_seen=now - 60),
            phone("gone", online=False, last_seen=now - day - 1),
        ]
    )
    assert revoked == ["gone"]
    now += day  # later, with no new presence: the poller's check
    assert service.expire_guests() == 1 and revoked == ["gone", "recent"]


def test_the_pc_says_once_when_a_new_phone_pairs(env: AgentEnv, tmp_path: Path) -> None:
    service = service_for(env, tmp_path)
    told: list[tuple[str, str]] = []
    service.on_new_phone = lambda name, role: told.append((name, role))
    service.set_cloud_devices([phone("mine")])  # paired before: adopted, not news
    assert told == []
    friend = DevicePresence(
        device_id="friend", name="Sam's Pixel", online=True, last_seen=time.time()
    )
    service.set_cloud_devices([phone("mine"), friend])
    service.set_cloud_devices([phone("mine"), friend.model_copy(update={"online": False})])
    service.set_cloud_devices([phone("mine"), friend])  # back again: not new
    assert told == [("Sam's Pixel", "guest")]
    service.device_connected("lan1", "Jo's iPad")  # on this Wi-Fi only
    assert told[-1] == ("Jo's iPad", "guest")
    again = service_for(env, tmp_path)  # after a restart the PC still knows them
    again.on_new_phone = lambda name, role: told.append((name, role))
    again.set_cloud_devices([phone("mine"), friend])
    assert len(told) == 2


def test_a_failing_new_phone_notice_does_not_break_pairing(env: AgentEnv, tmp_path: Path) -> None:
    service = service_for(env, tmp_path)
    service.set_cloud_devices([phone("mine")])

    def broken(_name: str, _role: str) -> None:
        raise RuntimeError("no tray")

    service.on_new_phone = broken
    service.set_cloud_devices([phone("mine"), phone("new")])
    assert {d.device_id for d in service.state.state.devices} == {"mine", "new"}
