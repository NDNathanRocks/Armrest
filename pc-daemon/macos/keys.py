"""Key names (the contract's, as the phone sends them) to macOS key codes and modifier flags.

Shortcuts the phone sends as Ctrl+<key> (new tab, find, copy...) are Command+<key> on a Mac, so
"ctrl" maps to Command. The real Control key is reachable as "control" for the rare case that
needs it. Codes are the ANSI layout's (Carbon's kVK_* constants).
"""

from __future__ import annotations

KEY_CODES: dict[str, int] = {
    "a": 0x00, "s": 0x01, "d": 0x02, "f": 0x03, "h": 0x04, "g": 0x05, "z": 0x06, "x": 0x07,
    "c": 0x08, "v": 0x09, "b": 0x0B, "q": 0x0C, "w": 0x0D, "e": 0x0E, "r": 0x0F, "y": 0x10,
    "t": 0x11, "1": 0x12, "2": 0x13, "3": 0x14, "4": 0x15, "6": 0x16, "5": 0x17, "=": 0x18,
    "9": 0x19, "7": 0x1A, "-": 0x1B, "8": 0x1C, "0": 0x1D, "o": 0x1F, "u": 0x20, "i": 0x22,
    "[": 0x21, "]": 0x1E, "p": 0x23, "l": 0x25, "j": 0x26, "k": 0x28, "n": 0x2D, "m": 0x2E,
    "enter": 0x24, "tab": 0x30, "space": 0x31, "backspace": 0x33, "esc": 0x35,
    "delete": 0x75, "home": 0x73, "end": 0x77, "pageup": 0x74, "pagedown": 0x79,
    "left": 0x7B, "right": 0x7C, "down": 0x7D, "up": 0x7E,
    "f1": 0x7A, "f2": 0x78, "f3": 0x63, "f4": 0x76, "f5": 0x60, "f6": 0x61,
    "f7": 0x62, "f8": 0x64, "f9": 0x65, "f10": 0x6D, "f11": 0x67, "f12": 0x6F,
}  # fmt: skip

# CGEventFlags
FLAG_SHIFT = 0x00020000
FLAG_CONTROL = 0x00040000
FLAG_OPTION = 0x00080000
FLAG_COMMAND = 0x00100000

MOD_FLAGS: dict[str, int] = {
    "shift": FLAG_SHIFT,
    "ctrl": FLAG_COMMAND,  # Windows' Ctrl shortcuts are Command shortcuts on a Mac
    "control": FLAG_CONTROL,
    "alt": FLAG_OPTION,
    "cmd": FLAG_COMMAND,
}

# NX_KEYTYPE_* for the media keys (posted as NSSystemDefined events, subtype 8)
MEDIA_KEYS: dict[str, int] = {
    "vol_up": 0,
    "vol_down": 1,
    "mute": 7,
    "play_pause": 16,
    "next": 17,
    "prev": 18,
}


def key_code(name: str) -> int | None:
    return KEY_CODES.get(name.lower())


def mod_flags(mods: tuple[str, ...] | list[str]) -> int:
    flags = 0
    for mod in mods:
        flags |= MOD_FLAGS.get(mod.lower(), 0)
    return flags


def media_event_data(key: int, down: bool) -> int:
    """data1 of the NSSystemDefined event macOS's own media keys post."""
    return (key << 16) | ((0xA if down else 0xB) << 8)


# Command is far more powerful on a Mac than Ctrl on Windows: Cmd+Q quits apps, Cmd+Space opens
# Spotlight (and so anything), Cmd+Tab switches apps, Cmd+H / Cmd+M hide windows, Cmd+Shift+3/4/5
# capture the screen. So a phone's Ctrl (= Command) chord is refused unless it is one of these
# browser and editing shortcuts. This is on top of remote_input.key_combo_allowed (no Ctrl+Alt).
COMMAND_KEYS = frozenset(
    {
        "t", "w", "n", "f", "l", "r", "c", "v", "x", "a", "z", "d", "g", "y",  # tabs, find, edit
        "=", "-", "0",  # zoom
        "left", "right", "up", "down", "enter", "backspace", "delete",
    }
)  # fmt: skip


# The phone's one-tap browser keys are Windows chords. On a Mac the same jobs have other keys, and
# Ctrl+Tab must not become Command+Tab (the app switcher).
SAME_JOB: dict[tuple[str, frozenset[str]], tuple[str, tuple[str, ...]]] = {
    ("tab", frozenset({"ctrl"})): ("tab", ("control",)),
    ("tab", frozenset({"ctrl", "shift"})): ("tab", ("control", "shift")),
    ("left", frozenset({"alt"})): ("[", ("cmd",)),  # Back
    ("right", frozenset({"alt"})): ("]", ("cmd",)),  # Forward
    ("f11", frozenset()): ("f", ("control", "cmd")),  # full screen; F11 shows the desktop
}


def same_job(key: str, mods: tuple[str, ...] | list[str]) -> tuple[str, tuple[str, ...]] | None:
    """The Mac chord for one of the phone's Windows browser chords, or None."""
    return SAME_JOB.get((key.lower(), frozenset(m.lower() for m in mods)))


def mac_chord_allowed(key: str, mods: tuple[str, ...] | list[str]) -> bool:
    held = {m.lower() for m in mods}
    if held & {"cmd", "control"}:  # never from a phone: only "ctrl" maps to Command
        return False
    if "ctrl" in held:
        return "alt" not in held and key.lower() in COMMAND_KEYS
    return True
