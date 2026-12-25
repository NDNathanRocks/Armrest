"""Read and change %APPDATA%\\Armrest\\config.env without losing anything the user wrote.

Only the settings listed in FIELDS are offered in the window. Saving rewrites the one active
``ARMREST_NAME=value`` line of each changed setting (or appends it), keeps every comment and every
other line, and replaces the file atomically. An emptied setting is removed, so the app default
applies.

Files from before the rename (0.5.0) say ``CJ_NAME``. Those lines are read as ``ARMREST_NAME`` and
keep their name when changed, so an older app installed over this one still finds them. Where a
file has both, ``ARMREST_`` wins, as it does for the app (config.py).
"""

from __future__ import annotations

import contextlib
import os
import re
import tempfile
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from datafiles import read_user_text

Kind = Literal["bool", "choice", "text", "secret", "number"]
_ACTIVE = re.compile(r"^\s*((?:ARMREST|CJ)_[A-Z0-9_]+)\s*=\s*(.*?)\s*$")
_PREFIX = "ARMREST_"
_LEGACY_PREFIX = "CJ_"


def canonical(name: str) -> str:
    """``CJ_X`` (before 0.5.0) and ``ARMREST_X`` are the same setting."""
    if name.startswith(_LEGACY_PREFIX):
        return _PREFIX + name[len(_LEGACY_PREFIX) :]
    return name


@dataclass(frozen=True)
class Field:
    name: str  # ARMREST_...
    label: str
    kind: Kind
    default: str
    help: str = ""
    choices: tuple[tuple[str, str], ...] = ()  # (value, label)
    section: str = "General"
    prefix: str = ""  # expected start of a key (a hint, not enforced: providers change formats)
    minimum: float | None = None
    maximum: float | None = None


FIELDS: tuple[Field, ...] = (
    Field(
        "ARMREST_GEMINI_API_KEY",
        "Google AI key (free)",
        "secret",
        "",
        section="In your own words",
        prefix="AIza",
        help="With it Armrest understands whatever you say, not only the short commands. Google "
        "gives you one for free: sign in at aistudio.google.com/apikey, copy it, paste it here.",
    ),
    Field(
        "ARMREST_ROUTER_PROVIDER",
        "Who works out what you mean",
        "choice",
        "auto",
        section="In your own words",
        choices=(
            ("auto", "Automatic: whichever is set up and free"),
            ("groq", "Groq, then the others"),
            ("ollama", "Only this PC (private)"),
            ("gemini", "Google Gemini, then the others"),
        ),
    ),
    Field(
        "ARMREST_STT_DEVICE",
        "Speech recognition runs on",
        "choice",
        "auto",
        section="Voice",
        choices=(("auto", "Automatic"), ("cuda", "NVIDIA graphics card"), ("cpu", "Processor")),
    ),
    Field(
        "ARMREST_GROQ_API_KEY",
        "Groq key (optional)",
        "secret",
        "",
        section="Voice",
        prefix="gsk_",
        help="Groq is a second free service, for when Google is busy. It also turns speech into "
        "text on a PC without a graphics card. Get a key at console.groq.com/keys.",
    ),
    Field(
        "ARMREST_ELEVENLABS_API_KEY",
        "ElevenLabs key",
        "secret",
        "",
        section="Voice",
        help="Optional: natural spoken replies (its free plan has a monthly allowance).",
    ),
    Field(
        "ARMREST_SUBTITLE_LANG",
        "Subtitle language",
        "text",
        "en",
        section="Voice",
        help='Two-letter code used by "turn on subtitles": en, fr, es...',
    ),
    Field(
        "ARMREST_REMOTE_INPUT",
        "Phones may use the touchpad and keyboard",
        "bool",
        "true",
        section="Phones",
        help="Turn off to limit phones to media and browser commands.",
    ),
    Field(
        "ARMREST_HUD_SCREEN_INDEX",
        "Show the QR code and messages on",
        "number",
        "0",
        section="TV",
        help="The screen that is your TV.",
        minimum=0,
        maximum=15,
    ),
    Field(
        "ARMREST_HUD_BADGE_HIDE_S",
        "Hide the TV status pill after (seconds)",
        "number",
        "10",
        section="TV",
        help="0 keeps it on screen.",
        minimum=0,
        maximum=3600,
    ),
    Field(
        "ARMREST_UPDATE_CHECK",
        "Tell me when a new version is out",
        "bool",
        "true",
        section="Privacy",
    ),
    Field(
        "ARMREST_CRASH_REPORTS",
        "Send anonymous crash reports",
        "bool",
        "false",
        section="Privacy",
        help="Only the error and where it happened: no names, addresses or what you watch.",
    ),
    Field(
        "ARMREST_SHARE_USAGE",
        "Share anonymous usage totals",
        "bool",
        "true",
        section="Privacy",
        help="How many commands phones send over your Wi-Fi each day, as plain counts: no names, "
        "phone ids or what you watch.",
    ),
)
BY_NAME = {f.name: f for f in FIELDS}


def read_values(path: Path) -> dict[str, str]:
    """Active settings in the file by their ARMREST_ name (the last line wins, and an ARMREST_
    line beats a CJ_ one, as for the app itself)."""
    try:
        lines = read_user_text(path).splitlines()
    except OSError:
        return {}
    legacy: dict[str, str] = {}
    values: dict[str, str] = {}
    for line in lines:
        m = _ACTIVE.match(line)
        if m:
            target = legacy if m[1].startswith(_LEGACY_PREFIX) else values
            target[canonical(m[1])] = _unquote(m[2])
    return {**legacy, **values}


def current(path: Path) -> dict[str, str]:
    """Every offered setting with its value, or its default when the file does not set it."""
    found = read_values(path)
    return {f.name: _as_saved_here(f, found.get(f.name, f.default)) for f in FIELDS}


def _as_saved_here(field: Field, value: str) -> str:
    """On and off as this window writes them: by hand "1", "yes" and "On" mean the same to the app,
    and saving another setting must not turn them off."""
    if field.kind != "bool":
        return value
    word = value.strip().lower()
    if word in ("true", "1", "yes", "on", "t", "y"):
        return "true"
    return "false" if word in ("false", "0", "no", "off", "f", "n") else field.default


def validate(name: str, value: str) -> str | None:
    """A problem to show next to the field, or None when the value is fine."""
    field = BY_NAME[name]
    value = value.strip()
    if field.kind == "bool" and value not in ("true", "false"):
        return "Choose on or off."
    if field.kind == "choice" and value not in {v for v, _ in field.choices}:
        return "Choose one of the options."
    if field.kind == "number":
        try:
            number = float(value)
        except ValueError:
            return "Enter a number."
        if field.minimum is not None and number < field.minimum:
            return f"At least {field.minimum:g}."
        if field.maximum is not None and number > field.maximum:
            return f"At most {field.maximum:g}."
    if field.kind == "secret" and value and (" " in value or len(value) < 8):
        return "That does not look like a key: paste it again."
    if name == "ARMREST_SUBTITLE_LANG" and not re.fullmatch(r"[a-z]{2}", value):
        return "Use a two-letter language code, like en or fr."
    return None


def save(path: Path, changes: Mapping[str, str]) -> list[str]:
    """Write the changed settings. Returns the names that changed (empty = nothing to do)."""
    for name, value in changes.items():
        if name not in BY_NAME:
            raise KeyError(name)
        problem = validate(name, value) if value.strip() else None
        if problem:
            raise ValueError(f"{name}: {problem}")
    try:
        lines = read_user_text(path).splitlines()
    except FileNotFoundError:
        lines = []
    before = current(path)
    changed = [n for n, v in changes.items() if before[n] != v.strip()]
    if not changed:
        return []
    out: list[str] = []
    written: set[str] = set()
    for line in lines:
        m = _ACTIVE.match(line)
        name = canonical(m[1]) if m else ""
        if m and name in changed:
            if name in written:
                continue  # a duplicate line (or the same setting under both names): written once
            written.add(name)
            value = changes[name].strip()
            if value:
                out.append(f"{m[1]}={_quote(value)}")  # the line keeps its own name
            continue
        out.append(line)
    for name in changed:
        value = changes[name].strip()
        if name not in written and value:
            out.append(f"{name}={_quote(value)}")
    _write_atomic(path, "\n".join(out) + "\n")
    return changed


def _quote(value: str) -> str:
    return f'"{value}"' if re.search(r"[\s#\"']", value) else value


def _unquote(value: str) -> str:
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        return value[1:-1]
    return value.split(" #", 1)[0].strip()


def _write_atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".config-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
        os.replace(tmp, path)
    except OSError:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise
