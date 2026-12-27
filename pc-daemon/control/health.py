"""What the Status page shows: one row per part of the app, in words a buyer understands.

``Health`` is filled in by the daemon as things happen (the brain warm-up, the speech model
loading); ``rows`` turns it and a few live checks into the lines on screen, each with the fix
the window offers.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

Tone = Literal["good", "warn", "bad"]
Fix = Literal[
    "open_browser", "brain_setup", "brain_key", "reconnect", "buy", "enter_key", "accessibility"
]


@dataclass
class Health:
    brain_state: str = "checking"  # brain.BrainStatus.state, or "checking"
    brain_detail: str = ""
    gemini_key: bool = False
    groq_key: bool = False
    speech: Literal["loading", "ready", "failed", "off"] = "loading"
    speech_detail: str = ""
    notes: list[str] = field(default_factory=list)


LOOK = "Needs a look"  # a row for what has no name of its own


@dataclass(frozen=True)
class Row:
    name: str
    tone: Tone
    text: str
    fix: Fix | None = None
    fix_label: str = ""


def rows(
    health: Health,
    *,
    relay: str | None,  # "up" | "down" | "rejected" | None (no relay configured)
    browser_ok: bool,
    licence_status: str,
    licence_days: int | None,
    licence_source: str,
    phones_online: int,
    browser_name: str = "Microsoft Edge",
    accessibility: bool | None = None,  # a Mac's Accessibility permission; None elsewhere
) -> list[Row]:
    out: list[Row] = [Row(LOOK, "warn", note) for note in health.notes]
    if accessibility is False:
        out.append(
            Row(
                "Accessibility",
                "bad",
                "Not allowed: the touchpad, keyboard and power buttons can't work.",
                "accessibility",
                "Allow",
            )
        )
    elif accessibility:
        out.append(Row("Accessibility", "good", "Allowed: the touchpad and keyboard work."))
    if relay is None:
        out.append(Row("Internet", "warn", "Not set up: phones work on this Wi-Fi only."))
    elif relay == "up":
        out.append(Row("Internet", "good", "Connected: phones work from anywhere."))
    elif relay == "rejected":
        out.append(
            Row("Internet", "bad", "The phone service refused this PC.", "reconnect", "Try again")
        )
    else:
        out.append(
            Row(
                "Internet",
                "warn",
                "Not connected. Phones on this Wi-Fi still work.",
                "reconnect",
                "Reconnect",
            )
        )

    if browser_ok:
        out.append(Row("TV browser", "good", f"{browser_name} is ready."))
    else:
        short = browser_name.removeprefix("Microsoft ").removeprefix("Google ")
        out.append(
            Row(
                "TV browser",
                "bad",
                f"{short} is not running.",
                "open_browser",
                "Open the TV browser",
            )
        )

    state = health.brain_state
    if state == "checking":
        out.append(Row("AI helper", "warn", "Starting..."))
    elif state in ("ready", "cloud"):
        out.append(Row("AI helper", "good", health.brain_detail or "Ready."))
    elif health.gemini_key or health.groq_key:
        keys = [
            name for name, on in (("Gemini", health.gemini_key), ("Groq", health.groq_key)) if on
        ]
        plural = "s" if len(keys) > 1 else ""
        out.append(Row("AI helper", "good", f"Using your {' and '.join(keys)} key{plural}."))
    else:
        missing = {
            "not_installed": "No AI is set up yet: buttons work, free-form commands do not.",
            "not_running": "The local AI (Ollama) is not running.",
            "model_missing": "The local AI model is not downloaded yet.",
        }.get(state, health.brain_detail or "Not ready.")
        out.append(Row("AI helper", "bad", missing, "brain_key", "Set up AI"))

    speech = {
        "loading": Row("Voice", "warn", "Loading the speech model..."),
        "ready": Row("Voice", "good", health.speech_detail or "Ready."),
        "failed": Row(
            "Voice",
            "bad",
            health.speech_detail or "Voice can't start. Restart the app, or add a free Groq key.",
            "brain_key",
            "Open Settings",
        ),
        "off": Row("Voice", "warn", "No speech recognition configured."),
    }[health.speech]
    out.append(speech)

    if licence_status == "active":
        text = {"dev": "Developer build.", "preview": "Free preview."}.get(
            licence_source, "Licensed."
        )
        out.append(Row("Licence", "good", text))
    elif licence_status == "trial":
        s = "s" if licence_days != 1 else ""
        days = f"{licence_days} day{s} left" if licence_days is not None else "trial"
        fix: Fix = "enter_key" if licence_source == "trial" else "buy"
        out.append(Row("Licence", "warn", f"Free trial: {days}.", fix, "Buy or enter a key"))
    else:
        out.append(Row("Licence", "bad", "The free trial has ended.", "buy", "Buy"))

    phones = f"{phones_online} connected now" if phones_online else "None connected right now"
    out.append(Row("Phones", "good" if phones_online else "warn", phones + "."))
    return out


def at_a_glance(rows: list[Row]) -> tuple[str, str, float]:
    """The whole page in one line, what to do about it, and how brightly the room is lit."""
    trouble = [row for row in rows if row.tone != "good"]
    if not trouble:
        return "Everything works", "Sit back: your phone is the remote.", 1.0
    named = len(trouble) < 3 and all(row.name != LOOK for row in trouble)
    names = " and ".join(row.name for row in trouble) if named else ""
    count = f"{len(trouble)} things need" if len(trouble) > 1 else "One thing needs"
    where = f"See {names} below." if names else "The rows below say what and how."
    return f"{count} a look", where, 0.25 if any(row.tone == "bad" for row in trouble) else 0.6
