"""MacOS: the OSController for a Mac (what executors/os_controller.WindowsOS is on Windows).

- input: Quartz events (CGEventPost), which need the Accessibility permission; without it
  macOS drops them silently, so every input call checks first and says how to fix it;
- media keys: the same NSSystemDefined events the keyboard's own media keys post;
- volume: the system output volume (osascript's "volume settings", which is CoreAudio's);
- power: lock (Ctrl+Cmd+Q), sleep and display sleep (pmset), shut down via System Events,
  after a minute's grace that "cancel the shutdown" stops;
- keep awake: caffeinate, tied to this process so it can never outlive the app.

Blocking work runs in a thread; nothing here imports PyObjC until it is used.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import subprocess
import sys
import time
from collections.abc import Callable, Iterator, Sequence

from agent.policy import key_allowed
from executors.base import SHUTDOWN_DELAY_S, ActionResult, MediaKey, PowerAction
from macos import permissions
from macos.keys import (
    FLAG_COMMAND,
    FLAG_CONTROL,
    MEDIA_KEYS,
    key_code,
    mac_chord_allowed,
    media_event_data,
    mod_flags,
    same_job,
)

log = logging.getLogger(__name__)

SLEEP_AFTER_S = 3.0  # long enough for the reply to reach the phone first
NEEDS_ACCESS = (
    "Armrest needs the Accessibility permission on this Mac to move the pointer and type. "
    "Open Armrest on the Mac and choose Allow."
)
SCROLL_LINES = 3  # lines per notch, like one wheel click

Runner = Callable[[Sequence[str]], "subprocess.CompletedProcess[str]"]


def _run_cmd(args: Sequence[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(list(args), capture_output=True, text=True, timeout=10, check=False)  # noqa: S603


def volume_script(level: int) -> list[str]:
    level = max(0, min(100, int(level)))
    return ["osascript", "-e", f"set volume output volume {level} without output muted"]


VOLUME_READ = ["osascript", "-e", "get {output volume, output muted} of (get volume settings)"]


def parse_volume(out: str) -> tuple[int, bool]:
    """'45, false' -> (45, False). A Mac with no adjustable output says 'missing value'."""
    parts = [p.strip() for p in out.strip().split(",")]
    level = int(parts[0]) if parts and parts[0].isdigit() else 0
    return level, len(parts) > 1 and parts[1] == "true"


def utf16_len(text: str) -> int:
    """macOS counts text in UTF-16 units, where an emoji is two; Python counts it as one."""
    return len(text.encode("utf-16-le")) // 2


def utf16_chunks(text: str, size: int) -> Iterator[str]:
    """``text`` in pieces of at most ``size`` UTF-16 units, never splitting a character."""
    chunk = ""
    for ch in text:
        if utf16_len(chunk) + utf16_len(ch) > size:
            yield chunk
            chunk = ""
        chunk += ch
    if chunk:
        yield chunk


class MacOS:
    def __init__(self, run: Runner = _run_cmd) -> None:
        if sys.platform != "darwin" and run is _run_cmd:
            raise RuntimeError("MacOS requires macOS")
        self._run_cmd = run
        self._shutdown: asyncio.TimerHandle | None = None
        self._caffeinate: subprocess.Popen[bytes] | None = None
        self._dragging = False
        self._off_since: float | None = None  # when we turned the screen off

    async def _run(self, fn: Callable[[], ActionResult]) -> ActionResult:
        try:
            return await asyncio.to_thread(fn)
        except Exception as exc:
            log.exception("os action failed")
            return ActionResult(False, "os", f"{type(exc).__name__}: {exc}")

    def _input(self, fn: Callable[[], ActionResult]) -> Callable[[], ActionResult]:
        """Input needs Accessibility: say so plainly instead of silently doing nothing."""

        def guarded() -> ActionResult:
            if not permissions.accessibility_trusted():
                return ActionResult(False, "os", NEEDS_ACCESS, "accessibility")
            return fn()

        return guarded

    # ------------------------------------------------------------------ media and volume

    async def press_media_key(self, key: MediaKey) -> ActionResult:
        code = MEDIA_KEYS[key]

        def press() -> ActionResult:
            from AppKit import NSEvent
            from Quartz import CGEventPost, kCGHIDEventTap

            for down in (True, False):
                make = NSEvent.otherEventWithType_location_modifierFlags_timestamp_windowNumber_context_subtype_data1_data2_  # noqa: E501
                event = make(
                    14,
                    (0, 0),
                    0xA00 if down else 0xB00,
                    0,
                    0,
                    None,
                    8,
                    media_event_data(code, down),
                    -1,
                )
                CGEventPost(kCGHIDEventTap, event.CGEvent())
            return ActionResult(True, "os")

        return await self._run(press)

    async def set_volume(self, level: int) -> ActionResult:
        def apply() -> ActionResult:
            done = self._run_cmd(volume_script(level))
            return ActionResult(done.returncode == 0, "os", done.stderr.strip()[:200] or None)

        return await self._run(apply)

    async def get_volume(self) -> tuple[int, bool]:
        done = await asyncio.to_thread(self._run_cmd, VOLUME_READ)
        return parse_volume(done.stdout)

    # ------------------------------------------------------------------ pointer and keys

    def _mouse_pos(self) -> tuple[float, float]:
        from Quartz import CGEventCreate, CGEventGetLocation

        loc = CGEventGetLocation(CGEventCreate(None))
        return float(loc.x), float(loc.y)

    def _mouse(self, kind: str, x: float, y: float, clicks: int = 1) -> None:
        import Quartz

        types = {
            "move": Quartz.kCGEventMouseMoved,
            "drag": Quartz.kCGEventLeftMouseDragged,
            "left_down": Quartz.kCGEventLeftMouseDown,
            "left_up": Quartz.kCGEventLeftMouseUp,
            "right_down": Quartz.kCGEventRightMouseDown,
            "right_up": Quartz.kCGEventRightMouseUp,
            "other_down": Quartz.kCGEventOtherMouseDown,
            "other_up": Quartz.kCGEventOtherMouseUp,
        }
        button = {"right": Quartz.kCGMouseButtonRight, "other": Quartz.kCGMouseButtonCenter}.get(
            kind.split("_")[0], Quartz.kCGMouseButtonLeft
        )
        event = Quartz.CGEventCreateMouseEvent(None, types[kind], (x, y), button)
        if clicks > 1:
            Quartz.CGEventSetIntegerValueField(event, Quartz.kCGMouseEventClickState, clicks)
        Quartz.CGEventPost(Quartz.kCGHIDEventTap, event)

    def _key(self, code: int, flags: int) -> None:
        import Quartz

        for down in (True, False):
            event = Quartz.CGEventCreateKeyboardEvent(None, code, down)
            Quartz.CGEventSetFlags(event, flags)
            Quartz.CGEventPost(Quartz.kCGHIDEventTap, event)

    async def click(self, x: int, y: int) -> ActionResult:
        def do_click() -> ActionResult:
            self._mouse("move", x, y)
            self._mouse("left_down", x, y)
            self._mouse("left_up", x, y)
            return ActionResult(True, "os", observed={"x": x, "y": y})

        return await self._run(self._input(do_click))

    async def move_to(self, x: int, y: int) -> ActionResult:
        def move() -> ActionResult:
            self._mouse("move", x, y)
            return ActionResult(True, "os")

        return await self._run(self._input(move))

    async def move_rel(self, dx: int, dy: int) -> ActionResult:
        def move() -> ActionResult:
            x, y = self._mouse_pos()
            # macOS keeps the pointer on the screens by itself
            self._mouse("drag" if self._dragging else "move", x + dx, y + dy)
            return ActionResult(True, "os")

        return await self._run(self._input(move))

    async def scroll(self, notches: int) -> ActionResult:
        def wheel() -> ActionResult:
            import Quartz

            # macOS: positive = content moves down (wheel up); the phone says positive = down
            event = Quartz.CGEventCreateScrollWheelEvent(
                None, Quartz.kCGScrollEventUnitLine, 1, -int(notches) * SCROLL_LINES
            )
            Quartz.CGEventPost(Quartz.kCGHIDEventTap, event)
            return ActionResult(True, "os")

        return await self._run(self._input(wheel))

    async def mouse_action(self, action: str) -> ActionResult:
        plans: dict[str, list[tuple[str, int]]] = {
            "click": [("left_down", 1), ("left_up", 1)],
            "double_click": [("left_down", 1), ("left_up", 1), ("left_down", 2), ("left_up", 2)],
            "right_click": [("right_down", 1), ("right_up", 1)],
            "middle_click": [("other_down", 1), ("other_up", 1)],
            "drag_start": [("left_down", 1)],
            "drag_end": [("left_up", 1)],
        }
        plan = plans.get(action)
        if plan is None:
            return ActionResult(False, "os", f"unknown mouse action: {action}")

        def act() -> ActionResult:
            x, y = self._mouse_pos()
            for kind, clicks in plan:
                self._mouse(kind, x, y, clicks)
            self._dragging = action == "drag_start"
            return ActionResult(True, "os")

        return await self._run(self._input(act))

    async def key_combo(self, *keys: str) -> ActionResult:
        if not key_allowed("+".join(keys)):  # second line of defence behind the agent policy
            return ActionResult(False, "os", "key combination is not allowed")
        *mods, key = keys
        return await self.press_key(key, tuple(mods))

    async def press_key(self, key: str, mods: tuple[str, ...]) -> ActionResult:
        translated = same_job(key, mods)
        if translated is not None:
            key, mods = translated
        elif not mac_chord_allowed(key, mods):  # Cmd+Q, Cmd+Space, Cmd+Tab... (macos/keys.py)
            return ActionResult(
                False, "os", "That shortcut can't be pressed from the phone", "not_allowed"
            )
        elif key.lower() == "tab" and "alt" in {m.lower() for m in mods}:
            return ActionResult(
                False,
                "os",
                "Switching windows from the phone isn't possible on a Mac",
                "not_allowed",
            )
        code = key_code(key)
        if code is None:
            return ActionResult(False, "os", f"unknown key: {key}")

        def press() -> ActionResult:
            self._key(code, mod_flags(mods))
            return ActionResult(True, "os")

        return await self._run(self._input(press))

    async def type_text(self, text: str) -> ActionResult:
        def type_() -> ActionResult:
            import Quartz

            for line_no, line in enumerate(text.split("\n")):
                if line_no:
                    self._key(0x24, 0)  # Return
                for chunk in utf16_chunks(line, 20):  # macOS takes up to 20 units per event
                    for down in (True, False):
                        event = Quartz.CGEventCreateKeyboardEvent(None, 0, down)
                        Quartz.CGEventKeyboardSetUnicodeString(event, utf16_len(chunk), chunk)
                        Quartz.CGEventPost(Quartz.kCGHIDEventTap, event)
            return ActionResult(True, "os")

        return await self._run(self._input(type_))

    # ------------------------------------------------------------------ display and power

    async def sleep_display(self) -> ActionResult:
        def off() -> ActionResult:
            done = self._run_cmd(["pmset", "displaysleepnow"])
            self._off_since = time.monotonic() if done.returncode == 0 else None
            return ActionResult(done.returncode == 0, "os")

        return await self._run(off)

    async def wake_display(self) -> ActionResult:
        def on() -> ActionResult:
            self._off_since = None
            done = self._run_cmd(["caffeinate", "-u", "-t", "1"])  # as if someone were there
            return ActionResult(done.returncode == 0, "os")

        return await self._run(on)

    def display_off(self) -> bool:
        if self._off_since is not None:
            import Quartz

            idle = Quartz.CGEventSourceSecondsSinceLastEventType(
                Quartz.kCGEventSourceStateCombinedSessionState, Quartz.kCGAnyInputEventType
            )
            if idle < time.monotonic() - self._off_since - 1:
                self._off_since = None  # a key or the mouse: it is on again
        return self._off_since is not None

    async def power(self, action: PowerAction) -> ActionResult:
        if action == "lock":

            def lock() -> ActionResult:
                self._key(0x0C, FLAG_COMMAND | FLAG_CONTROL)  # Ctrl+Cmd+Q: Lock Screen
                return ActionResult(True, "os")

            return await self._run(self._input(lock))
        loop = asyncio.get_running_loop()
        if action == "sleep":
            loop.call_later(SLEEP_AFTER_S, self._spawn, ["pmset", "sleepnow"])
            return ActionResult(True, "os")
        if action == "cancel_shutdown":
            if self._shutdown is None:
                return ActionResult(
                    False, "os", "There is no shutdown to cancel", "nothing_to_cancel"
                )
            self._shutdown.cancel()
            self._shutdown = None
            return ActionResult(True, "os")
        if self._shutdown is None:
            self._shutdown = loop.call_later(SHUTDOWN_DELAY_S, self._shut_down)
        return ActionResult(True, "os")

    def _shut_down(self) -> None:
        self._shutdown = None  # from here on it cannot be cancelled
        self._spawn(["osascript", "-e", 'tell application "System Events" to shut down'])

    def _spawn(self, args: list[str]) -> None:
        with contextlib.suppress(OSError):
            subprocess.Popen(
                args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
            )  # noqa: S603

    def keep_awake(self, enabled: bool) -> None:
        if enabled and self._caffeinate is None:
            with contextlib.suppress(OSError):
                # -d display, -i idle sleep; -w: ends by itself when this process ends
                self._caffeinate = subprocess.Popen(  # noqa: S603
                    ["caffeinate", "-d", "-i", "-w", str(os.getpid())],  # noqa: S607
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
        elif not enabled and self._caffeinate is not None:
            self._caffeinate.terminate()
            self._caffeinate = None
