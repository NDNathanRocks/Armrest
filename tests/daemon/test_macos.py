"""The Mac platform layer's decisions, tested on any OS (PyObjC is only touched on a real Mac)."""

from __future__ import annotations

import asyncio
import plistlib
import subprocess
from collections.abc import Sequence
from pathlib import Path

import pytest

from control.health import Health, rows
from macos import os_controller
from macos.browsers import browser_name, find_browser
from macos.keychain import MAGIC, KeychainBox
from macos.keys import (
    FLAG_COMMAND,
    FLAG_CONTROL,
    FLAG_SHIFT,
    key_code,
    mac_chord_allowed,
    media_event_data,
    mod_flags,
)
from macos.login_item import LABEL, agent_path, agent_plist, set_enabled
from macos.media import APPS, MacMediaApps, command_script, parse, pick, read_script, seek_script
from macos.os_controller import VOLUME_READ, MacOS, parse_volume, volume_script
from wake import slept, watch_for_wake


def done(out: str = "", code: int = 0) -> subprocess.CompletedProcess[str]:
    return subprocess.CompletedProcess([], code, out, "")


# ---------------------------------------------------------------------------- keys
def test_windows_ctrl_shortcuts_become_command_shortcuts() -> None:
    assert mod_flags(("ctrl",)) == FLAG_COMMAND  # Ctrl+T on the phone = Cmd+T on a Mac
    assert mod_flags(("shift", "ctrl")) == FLAG_COMMAND | FLAG_SHIFT
    assert mod_flags(("win",)) == 0  # never a key the contract allows anyway
    assert key_code("T") == 0x11 and key_code("enter") == 0x24 and key_code("f12") == 0x6F
    assert key_code("printscreen") is None


def test_media_keys_post_what_the_keyboard_posts() -> None:
    assert media_event_data(16, True) == 0x100A00  # play/pause, key down
    assert media_event_data(16, False) == 0x100B00


@pytest.mark.parametrize(
    ("key", "mods", "ok"),
    [
        ("t", ("ctrl",), True),  # new tab
        ("f", ("ctrl",), True),
        ("t", ("ctrl", "shift"), True),  # reopen the closed tab
        ("q", ("ctrl",), False),  # quits the app
        ("q", ("ctrl", "shift"), False),  # logs out
        ("space", ("ctrl",), False),  # Spotlight: would open anything
        ("tab", ("ctrl",), False),  # app switcher
        ("h", ("ctrl",), False),
        ("m", ("ctrl",), False),
        ("3", ("ctrl", "shift"), False),  # screenshots
        ("5", ("ctrl", "shift"), False),
        ("esc", ("ctrl", "alt"), False),  # force quit
        ("a", ("cmd",), False),  # the contract never sends these; refuse them anyway
        ("a", ("control",), False),
        ("f", (), True),
        ("left", ("shift",), True),
    ],
)
def test_command_shortcuts_are_limited_to_browser_and_editing_keys(
    key: str, mods: tuple[str, ...], ok: bool
) -> None:
    assert mac_chord_allowed(key, mods) is ok


async def test_a_refused_shortcut_is_never_pressed() -> None:
    result = await MacOS(run=lambda args: done()).press_key("q", ("ctrl",))
    assert not result.ok and "can't be pressed" in (result.error or "")


# ---------------------------------------------------------------------------- volume, power
def test_volume_goes_through_the_system_output() -> None:
    assert volume_script(150)[-1] == "set volume output volume 100 without output muted"
    assert parse_volume("45, false\n") == (45, False)
    assert parse_volume("0, true") == (0, True)
    assert parse_volume("missing value, missing value") == (0, False)

    calls: list[list[str]] = []

    def run(args: Sequence[str]) -> subprocess.CompletedProcess[str]:
        calls.append(list(args))
        return done("30, false")

    mac = MacOS(run=run)
    assert asyncio.run(mac.get_volume()) == (30, False)
    assert calls == [VOLUME_READ]
    assert asyncio.run(mac.set_volume(55)).ok
    assert calls[-1] == volume_script(55)


async def test_a_shutdown_waits_a_minute_and_can_be_cancelled() -> None:
    mac = MacOS(run=lambda args: done())
    assert (await mac.power("cancel_shutdown")).fallback_reason == "nothing_to_cancel"
    assert (await mac.power("shutdown")).ok
    assert mac._shutdown is not None
    assert (await mac.power("cancel_shutdown")).ok
    assert mac._shutdown is None


async def test_input_without_accessibility_says_how_to_fix_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from macos import permissions

    monkeypatch.setattr(permissions, "accessibility_trusted", lambda: False)
    result = await MacOS(run=lambda args: done()).move_rel(5, 5)
    assert not result.ok and result.fallback_reason == "accessibility"
    assert "Accessibility" in (result.error or "")


async def test_blocked_key_combos_are_refused_before_anything_is_pressed() -> None:
    result = await MacOS(run=lambda args: done()).key_combo("alt", "f4")
    assert not result.ok


# ---------------------------------------------------------------------------- keychain
def test_room_secrets_are_sealed_with_a_keychain_key() -> None:
    vault: dict[str, str] = {}
    box = KeychainBox(get=lambda: vault.get("k"), put=lambda v: vault.__setitem__("k", v))
    sealed = box.seal(b'{"room_secret": "s"}')
    assert sealed.startswith(MAGIC) and b"room_secret" not in sealed
    assert box.open(sealed) == b'{"room_secret": "s"}'
    assert len(vault) == 1  # one key, made once
    box.seal(b"x")
    assert len(vault) == 1
    assert box.open(b'{"plain": 1}') == b'{"plain": 1}'  # a dev file from before the Keychain
    with pytest.raises(OSError, match="Keychain"):
        KeychainBox(get=lambda: None, put=lambda v: None).open(sealed)


def test_another_keychain_cannot_open_the_room() -> None:
    a: dict[str, str] = {}
    b: dict[str, str] = {}
    sealed = KeychainBox(get=lambda: a.get("k"), put=lambda v: a.__setitem__("k", v)).seal(b"x")
    other = KeychainBox(get=lambda: b.get("k"), put=lambda v: b.__setitem__("k", v))
    other.seal(b"y")
    with pytest.raises(Exception):  # noqa: B017, PT011 - cryptography's InvalidTag
        other.open(sealed)


# ---------------------------------------------------------------------------- login item
def test_starting_at_login_writes_and_removes_a_launch_agent(tmp_path: Path) -> None:
    plist = plistlib.loads(agent_plist(["/Applications/Armrest.app/Contents/MacOS/Armrest"]))
    assert plist["Label"] == LABEL and plist["RunAtLoad"] is True and plist["KeepAlive"] is False
    assert plist["LimitLoadToSessionType"] == "Aqua"
    assert set_enabled(True, home=tmp_path) is True
    assert agent_path(tmp_path).exists()
    assert set_enabled(False, home=tmp_path) is False
    assert not agent_path(tmp_path).exists()


# ---------------------------------------------------------------------------- browsers
def test_the_tv_browser_is_whichever_chromium_browser_is_installed(tmp_path: Path) -> None:
    edge = tmp_path / "Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
    edge.parent.mkdir(parents=True)
    edge.write_text("")
    found = find_browser(home=tmp_path)
    assert found in (edge, Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"))
    assert browser_name(edge) == "Microsoft Edge"


# ---------------------------------------------------------------------------- media apps
def test_media_apps_are_read_without_ever_launching_one() -> None:
    spotify = APPS[0]
    script = read_script(spotify)
    assert script.startswith('if application "Spotify" is running then')
    assert command_script(spotify, "next").endswith('tell application "Spotify" to next track')
    assert seek_script(spotify, -3).endswith("set player position to 0.0")
    media = parse(spotify, "playing\x1fSo What\x1fMiles Davis\x1f562000\x1f12.5")
    assert media is not None and media.app == "Spotify" and media.is_playing
    assert media.duration_s == 562 and media.display_title == "So What · Miles Davis"
    music = parse(APPS[1], "paused\x1fBlue\x1fJoni\x1f185,5\x1f3")
    assert music is not None and music.duration_s == 185.5 and not music.is_playing
    assert parse(spotify, "") is None
    assert pick([music, media]) is media


async def test_media_commands_go_to_the_app_that_is_playing() -> None:
    sent: list[str] = []

    def run(args: Sequence[str]) -> subprocess.CompletedProcess[str]:
        script = args[-1]
        sent.append(script)
        if "Music" in script and "player state" in script:
            return done("playing\x1fBlue\x1fJoni\x1f185\x1f3")
        return done("")

    apps = MacMediaApps(run=run)
    now = await apps.current()
    assert now is not None and now.app == "Music"
    assert (await apps.command("play_pause")).ok
    assert sent[-1].endswith('tell application "Music" to playpause')


# ---------------------------------------------------------------------------- health
def test_the_status_page_shows_the_accessibility_permission_on_a_mac() -> None:
    kw = {
        "relay": "up",
        "browser_ok": True,
        "licence_status": "active",
        "licence_days": None,
        "licence_source": "preview",
        "phones_online": 1,
    }
    windows = rows(Health(), **kw)  # type: ignore[arg-type]
    assert not any(r.name == "Accessibility" for r in windows)
    denied = rows(Health(), accessibility=False, browser_name="Google Chrome", **kw)  # type: ignore[arg-type]
    row = next(r for r in denied if r.name == "Accessibility")
    assert row.tone == "bad" and row.fix == "accessibility"
    assert any(r.text == "Google Chrome is ready." for r in denied)


# ---------------------------------------------------------------------------- wake
def test_a_long_gap_between_ticks_means_the_computer_slept() -> None:
    assert not slept(100.0, 105.5)
    assert slept(100.0, 100.0 + 3600)


async def test_waking_up_replaces_the_relay_connection() -> None:
    times = iter([0.0, 5.0, 900.0, 905.0])
    woke: list[bool] = []

    async def on_wake() -> None:
        woke.append(True)

    task = asyncio.create_task(watch_for_wake(on_wake, clock=lambda: next(times), tick_s=0.001))
    for _ in range(100):
        await asyncio.sleep(0.005)
        if woke:
            break
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    assert woke == [True]


async def test_going_to_sleep_leaves_a_pending_shutdown_cancellable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(os_controller, "SLEEP_AFTER_S", 0.0)
    ran: list[list[str]] = []
    monkeypatch.setattr(os_controller.subprocess, "Popen", lambda args, **_: ran.append(args))
    mac = MacOS(run=lambda args: done())
    assert (await mac.power("shutdown")).ok and (await mac.power("sleep")).ok
    await asyncio.sleep(0.05)
    assert ran == [["pmset", "sleepnow"]]
    assert (await mac.power("cancel_shutdown")).ok


def test_typed_emoji_are_counted_as_macos_counts_them() -> None:
    text = "hi \U0001f600 ok" + "\U0001f44d" * 12
    chunks = list(os_controller.utf16_chunks(text, 20))
    assert "".join(chunks) == text
    assert all(os_controller.utf16_len(c) <= 20 for c in chunks)
    assert os_controller.utf16_len("hi \U0001f600 ok") == 8


@pytest.mark.parametrize(
    ("key", "mods", "pressed"),
    [
        ("tab", ("ctrl",), (0x30, FLAG_CONTROL)),  # Next tab, not the app switcher
        ("tab", ("ctrl", "shift"), (0x30, FLAG_CONTROL | FLAG_SHIFT)),
        ("left", ("alt",), (0x21, FLAG_COMMAND)),  # Back
        ("right", ("alt",), (0x1E, FLAG_COMMAND)),  # Forward
        ("f11", (), (0x03, FLAG_CONTROL | FLAG_COMMAND)),  # full screen
        ("r", ("ctrl",), (0x0F, FLAG_COMMAND)),
        ("tab", ("alt",), None),
    ],
)
async def test_the_phones_browser_keys_do_the_same_job_on_a_mac(
    monkeypatch: pytest.MonkeyPatch,
    key: str,
    mods: tuple[str, ...],
    pressed: tuple[int, int] | None,
) -> None:
    from macos import permissions

    monkeypatch.setattr(permissions, "accessibility_trusted", lambda: True)
    mac = MacOS(run=lambda args: done())
    seen: list[tuple[int, int]] = []
    monkeypatch.setattr(mac, "_key", lambda code, flags: seen.append((code, flags)))
    result = await mac.press_key(key, mods)
    assert seen == ([pressed] if pressed else []) and result.ok is bool(pressed)


async def test_a_media_app_that_does_not_answer_costs_nothing_else() -> None:
    """macOS asks "Armrest wants to control Spotify" and nobody clicks: osascript hangs."""

    def hangs(args: Sequence[str]) -> subprocess.CompletedProcess[str]:
        raise subprocess.TimeoutExpired(["osascript"], 5)

    apps = MacMediaApps(hangs)
    assert await apps.current() is None
    result = await apps.seek_to(3)
    assert not result.ok
