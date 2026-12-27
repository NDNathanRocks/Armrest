"""Other media apps on a Mac (Spotify, Music, TV, VLC): what is playing, and play/pause/next.

Windows has one list of media sessions; macOS's equivalent (MediaRemote) is private, so this
asks the apps that publish a scripting interface, through AppleScript, which is stable and
needs no extra permission beyond the one-time "Armrest wants to control Spotify" prompt.
An app that is not running is never launched: each script checks ``running`` first.
"""

from __future__ import annotations

import asyncio
import logging
import subprocess
from collections.abc import Callable, Sequence
from dataclasses import dataclass

from executors.base import ActionResult
from media_sessions import AppCommand, AppMedia

log = logging.getLogger(__name__)
SEP = "\x1f"  # unit separator: never in a track title


@dataclass(frozen=True)
class ScriptableApp:
    name: str  # the application's name for AppleScript
    label: str  # what the phone shows
    state: str  # expression for "playing" / "paused" / "stopped"
    track: str  # expression for the current track (an object with name/artist/duration)
    seconds: str  # duration unit: "ms" (Spotify) or "s"


APPS = (
    ScriptableApp("Spotify", "Spotify", "player state as string", "current track", "ms"),
    ScriptableApp("Music", "Music", "player state as string", "current track", "s"),
    ScriptableApp("TV", "Apple TV", "player state as string", "current track", "s"),
)
COMMANDS: dict[AppCommand, str] = {
    "play": "play",
    "pause": "pause",
    "play_pause": "playpause",
    "next": "next track",
    "prev": "previous track",
}


def read_script(app: ScriptableApp) -> str:
    return (
        f'if application "{app.name}" is running then\n'
        f'  tell application "{app.name}"\n'
        f"    set s to {app.state}\n"
        '    if s is "stopped" then return ""\n'
        f"    set t to {app.track}\n"
        f'    return s & "{SEP}" & (name of t) & "{SEP}" & (artist of t) & "{SEP}" & '
        f'(duration of t) & "{SEP}" & player position\n'
        "  end tell\n"
        "end if\n"
        'return ""'
    )


def _when_running(app: ScriptableApp, action: str) -> str:
    return f'if application "{app.name}" is running then tell application "{app.name}" to {action}'


def command_script(app: ScriptableApp, cmd: AppCommand) -> str:
    return _when_running(app, COMMANDS[cmd])


def seek_script(app: ScriptableApp, position_s: float) -> str:
    return _when_running(app, f"set player position to {max(0.0, position_s):.1f}")


def _number(text: str) -> float:
    try:
        return float(text.replace(",", "."))
    except ValueError:
        return 0.0


def parse(app: ScriptableApp, out: str) -> AppMedia | None:
    parts = out.strip().split(SEP)
    if len(parts) < 5 or not parts[1]:
        return None
    duration = _number(parts[3]) / (1000 if app.seconds == "ms" else 1)
    return AppMedia(
        app_id=app.name,
        app=app.label,
        title=parts[1][:300],
        artist=parts[2][:200],
        is_playing=parts[0] == "playing",
        position_s=max(0.0, _number(parts[4])),
        duration_s=max(0.0, duration),
        can_seek=duration > 0,
    )


Runner = Callable[[Sequence[str]], "subprocess.CompletedProcess[str]"]


def _osascript(args: Sequence[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["osascript", *args], capture_output=True, text=True, timeout=5, check=False
    )  # noqa: S603, S607


def _failed(why: str) -> subprocess.CompletedProcess[str]:
    return subprocess.CompletedProcess([], 1, "", why)


def pick(sessions: list[AppMedia]) -> AppMedia | None:
    """The one the phone shows: what is playing, else the most recently paused."""
    return next((s for s in sessions if s.is_playing), sessions[0] if sessions else None)


class MacMediaApps:
    def __init__(self, run: Runner = _osascript) -> None:
        self._run = run
        self._last: ScriptableApp | None = None

    async def _script(self, script: str) -> subprocess.CompletedProcess[str]:
        """Run one script. An app that does not answer in time (macOS may be asking "Armrest wants
        to control Spotify" on the TV) counts as an app that failed, no more."""
        try:
            return await asyncio.to_thread(self._run, ["-e", script])
        except (subprocess.SubprocessError, OSError) as exc:
            log.warning("a media app did not answer: %s", type(exc).__name__)
            return _failed("The app did not answer. Is the Mac asking for permission?")

    async def _all(self) -> list[tuple[ScriptableApp, AppMedia]]:
        found = []
        for app in APPS:
            done = await self._script(read_script(app))
            media = parse(app, done.stdout) if done.returncode == 0 else None
            if media is not None:
                found.append((app, media))
        return found

    async def current(self) -> AppMedia | None:
        found = await self._all()
        chosen = pick([m for _, m in found])
        self._last = next((a for a, m in found if m is chosen), None)
        return chosen

    async def command(self, cmd: AppCommand) -> ActionResult:
        if self._last is None:
            await self.current()
        if self._last is None:
            return ActionResult(False, "os", "No media app is playing", "no_session")
        done = await self._script(command_script(self._last, cmd))
        return ActionResult(done.returncode == 0, "os", done.stderr.strip()[:200] or None)

    async def seek_to(self, position_s: float) -> ActionResult:
        if self._last is None:
            await self.current()
        if self._last is None:
            return ActionResult(False, "os", "No media app is playing", "no_session")
        done = await self._script(seek_script(self._last, position_s))
        return ActionResult(done.returncode == 0, "os")
