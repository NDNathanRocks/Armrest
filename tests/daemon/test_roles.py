"""Owner and guest phones (plan 5H): the PC enforces what a guest may do."""

from __future__ import annotations

import asyncio
import time
from pathlib import Path

import pytest

from agent.policy import GUEST_REFUSAL, guest_refusal
from config import Settings
from contracts import (
    CmdButton,
    CmdButtonPayload,
    CmdResult,
    DevicePresence,
    ErrorMsg,
    InputKey,
    InputKeyPayload,
    InputPointer,
    InputPointerPayload,
    Message,
    envelope,
    new_id,
)
from event_bus import EventBus
from executors.base import ActionResult
from main import build_runtime
from roles import RoleStore
from service import THIS_PC, CommandService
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


def test_a_browser_on_the_pc_does_not_freeze_the_list(env: AgentEnv, tmp_path: Path) -> None:
    """Away for a day it counted as a guest to remove, each time, and nobody joining was shown."""
    service = service_for(env, tmp_path)
    service.set_cloud_devices([phone("mine")])
    service.device_connected("local", "Edge")
    service.device_disconnected("local")
    service._devices["local"] = service._devices["local"].model_copy(update={"last_seen": 1.0})
    assert service.expire_guests() == 0
    service.set_cloud_devices([phone("mine"), phone("friend")])
    assert "friend" in {d.device_id for d in service.state.state.devices}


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


def test_the_pc_itself_is_never_a_guest(env: AgentEnv, tmp_path: Path) -> None:
    service = service_for(env, tmp_path)
    service.set_cloud_devices([phone("mine")])
    service.set_cloud_devices([phone("mine"), phone("friend")])
    assert service.is_guest("friend") and not service.is_guest("mine")
    assert not service.is_guest(THIS_PC) and not service.is_guest("local")


async def test_a_command_typed_at_the_pc_may_do_what_an_owner_may(tmp_path: Path) -> None:
    rt = build_runtime(Settings(_env_file=None), dry_run=True)  # type: ignore[call-arg]
    service = rt.service
    service.roles = RoleStore(tmp_path / "roles.json")
    service.set_cloud_devices([])
    service.set_cloud_devices([phone("mine")])
    await service.start()
    try:
        await service.local_command(text="lock the pc")
        async with asyncio.timeout(10):
            while not (service.activity.entries() and service.activity.entries()[0].done):
                await asyncio.sleep(0.02)
        entry = service.activity.entries()[0]
        assert entry.ok and entry.outcome != GUEST_REFUSAL
    finally:
        await service.stop()


def test_wifi_phones_are_known_and_removable_after_a_restart(env: AgentEnv, tmp_path: Path) -> None:
    before = service_for(env, tmp_path)
    before.set_cloud_devices([])
    before.device_connected("lan-old", "Old phone")
    before.device_connected("lan-mine", "Mine")
    before.set_role("lan-mine", "owner")
    after = service_for(env, tmp_path)
    revoked: list[str] = []
    after.on_revoke = revoked.append
    after.device_connected("lan-mine", "Mine")
    assert {(d.name, d.online) for d in after.state.state.devices} == {
        ("Old phone", False),
        ("Mine", True),
    }
    assert after.remove_other_phones("lan-mine") == 1 and revoked == ["lan-old"]
    assert [d.name for d in after.state.state.devices] == ["Mine"]
    assert RoleStore(tmp_path / "roles.json").everyone == {"lan-mine"}


def test_in_a_new_room_only_the_first_phone_is_an_owner(env: AgentEnv, tmp_path: Path) -> None:
    """Without the relay's list of paired phones too (Wi-Fi only)."""
    service = service_for(env, tmp_path)
    service.roles.set_role("someone", "owner")  # from the room before
    service.roles.start_over()
    told: list[tuple[str, str]] = []
    service.on_new_phone = lambda name, role: told.append((name, role))
    for i in (1, 2, 3):
        service.device_connected(f"lan-{i}", f"Phone {i}")
    assert told == [("Phone 1", "owner"), ("Phone 2", "guest"), ("Phone 3", "guest")]
    assert RoleStore(tmp_path / "roles.json").role("lan-1") == "owner"


async def test_an_owner_can_make_another_phone_an_owner(env: AgentEnv, tmp_path: Path) -> None:
    """An iPhone's home-screen app pairs as a new phone, a guest: its owner says it is theirs."""
    service = service_for(env, tmp_path)
    service.set_cloud_devices([phone("safari")])
    service.set_cloud_devices([phone("safari"), phone("home"), phone("friend")])

    async def ask(sender: str, device_id: str, role: str) -> list[Message]:
        args: dict[str, str | int | float | bool] = {"device_id": device_id, "role": role}
        button = CmdButtonPayload(
            command_id=new_id(), idempotency_key=new_id(), action="set_role", args=args
        )
        return await service.handle_envelope(envelope(CmdButton, "r1", button), sender)

    refused = await ask("friend", "friend", "owner")
    assert isinstance(refused[0], ErrorMsg) and service.is_guest("friend")
    assert await ask("safari", "home", "owner") == []
    assert not service.is_guest("home") and service.is_guest("friend")
    await ask("safari", "safari", "guest")  # never itself
    assert not service.is_guest("safari")
    with pytest.raises(ValueError):
        CmdButtonPayload(
            command_id="c", idempotency_key="k", action="set_role", args={"device_id": "x"}
        )


async def test_a_phone_can_leave_and_an_owner_can_take_one_off(
    env: AgentEnv, tmp_path: Path
) -> None:
    """Forgetting the TV on a phone, or losing the phone, left it on everyone's list for ever."""
    service = service_for(env, tmp_path)
    service.set_cloud_devices([phone("safari")])
    service.set_cloud_devices([phone("safari"), phone("home"), phone("friend")])
    revoked: list[str] = []
    service.revoke_device = revoked.append  # type: ignore[method-assign]

    async def remove(sender: str, device_id: str) -> list[Message]:
        button = CmdButtonPayload(
            command_id=new_id(),
            idempotency_key=new_id(),
            action="phone_remove",
            args={"device_id": device_id},
        )
        return await service.handle_envelope(envelope(CmdButton, "r1", button), sender)

    refused = await remove("friend", "home")
    assert isinstance(refused[0], ErrorMsg) and revoked == []
    assert await remove("friend", "friend") == []  # itself: any phone may
    assert await remove("safari", "home") == []
    assert await remove("safari", "nobody") == []  # already gone: no error, nothing revoked
    assert revoked == ["friend", "home"]
    with pytest.raises(ValueError):
        CmdButtonPayload(command_id="c", idempotency_key="k", action="phone_remove", args={})


async def test_input_that_does_nothing_is_explained(env: AgentEnv, tmp_path: Path) -> None:
    """On a Mac without Accessibility every tap was lost without a word."""
    service = service_for(env, tmp_path)
    refusal = ActionResult(False, "os", "Allow Accessibility.", "accessibility")

    async def refuse(*_: object) -> ActionResult:
        return refusal

    for name in ("move_rel", "mouse_action", "press_key", "type_text"):
        setattr(service._os, name, refuse)
    move = envelope(InputPointer, "r1", InputPointerPayload(dx=5, dy=5))
    (told,) = await service.handle_envelope(move, "owner1")
    assert isinstance(told, ErrorMsg)
    assert (told.payload.code, told.payload.message) == ("input_failed", "Allow Accessibility.")
    assert await service.handle_envelope(move, "owner1") == []  # not once per finger movement
    refusal = ActionResult(False, "os", "Not that one", "not_allowed")
    key = envelope(InputKey, "r1", InputKeyPayload(key="q", mods=["ctrl"]))
    for _ in range(2):  # a refused key is news each time
        (told,) = await service.handle_envelope(key, "owner1")
        assert isinstance(told, ErrorMsg) and told.payload.code == "key_not_allowed"


def test_a_browser_tab_on_the_pc_is_not_the_first_phone(env: AgentEnv, tmp_path: Path) -> None:
    service = service_for(env, tmp_path)
    service.roles.start_over()
    service.device_connected("local", "This PC")
    service.device_connected("lan-1", "Phone")
    service.device_connected("lan-2", "Friend")
    assert not service.is_guest("lan-1") and service.is_guest("lan-2")
    assert not service.is_guest("local") and "local" not in service.roles.everyone


def test_the_old_rooms_phones_are_not_written_into_the_new_one(
    env: AgentEnv, tmp_path: Path
) -> None:
    service = service_for(env, tmp_path)
    service.device_connected("lan-old", "Old phone")
    service.roles.start_over()
    service.roles.close()  # as "Delete my cloud data" does, then the app restarts
    service.device_disconnected("lan-old")
    assert RoleStore(tmp_path / "roles.json").everyone == set()


def test_a_damaged_phone_name_does_not_make_guests_owners(tmp_path: Path) -> None:
    text = '{"guests": ["g"], "owners": ["o"], "wifi": {"g": "damaged"}}'
    (tmp_path / "roles.json").write_text(text, encoding="utf-8")
    store = RoleStore(tmp_path / "roles.json")
    assert store.role("g") == "guest" and store.role("o") == "owner" and not store.wifi_phones


async def test_removing_every_phone_from_the_pc_lets_the_next_one_be_the_owner(
    env: AgentEnv, tmp_path: Path
) -> None:
    """Typed in the PC's own window, the PC was kept as "the owner" and the next phone was only a
    guest: no phone could use the touchpad."""
    service = service_for(env, tmp_path)
    service.roles.start_over()
    service.device_connected("dev-a", "A")
    service.device_connected("dev-b", "B")
    service.remove_other_phones("this-pc")
    service.device_connected("dev-c", "C")
    assert service.roles.role("dev-c") == "owner"


def test_a_full_disk_does_not_stop_a_role_change(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = RoleStore(tmp_path / "roles.json")

    def full(path: Path, text: str) -> None:
        raise OSError("no space")

    monkeypatch.setattr("roles.atomic_write_text", full)
    assert store.set_role("dev-a", "guest")
    assert store.role("dev-a") == "guest"


async def test_removing_phones_never_locks_the_pc_itself_out(tmp_path: Path) -> None:
    """A browser tab on the PC shows up as "local", which is not an owner's phone."""
    service = build_runtime(Settings(_env_file=None), dry_run=True).service  # type: ignore[call-arg]
    service.roles = RoleStore(tmp_path / "roles.json")
    service.roles.start_over()
    mine = DevicePresence(device_id="own", name="Owner", online=True, last_seen=time.time())
    service.set_cloud_devices([mine])
    service.device_connected("local", "This browser")
    assert service.remove_guests() == 0
    assert service.remove_other_phones("own") == 0
    service.revoke_device("local")
    assert service.revoked == set()


def test_a_phone_keeps_its_name_when_another_like_it_joins_and_after_a_restart(
    tmp_path: Path,
) -> None:
    store = RoleStore(tmp_path / "roles.json")
    assert store.label("z", "iPhone") == "iPhone"
    assert store.label("a", "iPhone") == "iPhone 2"
    again = RoleStore(tmp_path / "roles.json")
    assert again.label("a", "iPhone") == "iPhone 2"
    again.forget("z")
    assert again.label("a", "iPhone") == "iPhone 2"  # the number is its name now
    assert again.label("b", " ") == "Phone"
    assert again.label("c", "iphone") == "iphone"  # free again since z is gone


def test_a_file_held_by_another_program_does_not_make_guests_owners(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "roles.json"
    path.write_text('{"guests": ["g"], "owners": ["o"]}', encoding="utf-8")
    real, held = Path.read_text, [True, True]

    def read_text(self: Path, *args: str, **kw: str) -> str:
        if self == path and held:
            held.pop()
            raise PermissionError(13, "in use by another program")
        return real(self, *args, **kw)

    monkeypatch.setattr("datafiles.READ_WAIT_S", 0)
    monkeypatch.setattr(Path, "read_text", read_text)
    store = RoleStore(path)
    assert not held and store.role("g") == "guest" and store.role("o") == "owner"


async def test_a_phone_says_whose_it_is(env: AgentEnv, tmp_path: Path) -> None:
    service = service_for(env, tmp_path)
    for i in ("a1", "b2"):
        service.device_connected(i, "iPhone")

    async def call(who: str, name: str) -> list[Message]:
        cmd = CmdButtonPayload(
            command_id="c", idempotency_key="k", action="set_name", args={"name": name}
        )
        return await service.handle_envelope(envelope(CmdButton, "r1", cmd), who)

    def names() -> list[str]:
        return [d.name for d in service.state.state.devices]

    assert names() == ["iPhone", "iPhone 2"]
    (said,) = await call("b2", "  Nick ")
    assert isinstance(said, CmdResult) and said.payload.message == "You're Nick here now"
    assert said.to == "b2"  # its friends see the name in the list
    await call("a1", "nick")
    assert sorted(names()) == ["Nick", "nick 2"]  # two of one name are told apart
    service.device_connected("b2", "iPhone")  # it still says "iPhone" when it comes back
    assert "Nick" in names()
    assert RoleStore(tmp_path / "roles.json").label("b2", "iPhone") == "Nick"
    await call("b2", "")
    assert "Nick" not in names() and "iPhone" in names()
    assert isinstance((await call("nobody", "Nick"))[0], ErrorMsg)
    for bad in ("x" * 41, "a\nb", "a\u202eb"):
        with pytest.raises(ValueError):
            CmdButtonPayload(
                command_id="c", idempotency_key="k", action="set_name", args={"name": bad}
            )
