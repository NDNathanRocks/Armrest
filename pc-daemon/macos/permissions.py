"""The Accessibility permission: what lets Armrest move the pointer, type and press keys on a Mac.

macOS asks the person once (System Settings > Privacy & Security > Accessibility). Without it,
input events are dropped silently, so the app checks before every input action and shows a
clear way to fix it. The person can turn it off at any time; the check is cheap and live.
"""

from __future__ import annotations

import ctypes
import subprocess
import sys
from functools import cache

SETTINGS_URL = "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
_AS = "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices"


@cache
def _lib() -> ctypes.CDLL | None:
    if sys.platform != "darwin":
        return None
    try:
        lib = ctypes.cdll.LoadLibrary(_AS)
    except OSError:
        return None
    lib.AXIsProcessTrusted.restype = ctypes.c_bool
    return lib


def accessibility_trusted() -> bool:
    """True when this app may post input events. Always True off a Mac (nothing to ask)."""
    if sys.platform != "darwin":
        return True
    lib = _lib()
    return bool(lib and lib.AXIsProcessTrusted())


def request_accessibility() -> bool:
    """Ask macOS to show its Accessibility prompt (once per app); returns the current state."""
    if sys.platform != "darwin":
        return True
    try:
        from ApplicationServices import (
            AXIsProcessTrustedWithOptions,
            kAXTrustedCheckOptionPrompt,
        )

        return bool(AXIsProcessTrustedWithOptions({kAXTrustedCheckOptionPrompt: True}))
    except ImportError:
        open_accessibility_settings()
        return accessibility_trusted()


def open_accessibility_settings() -> None:
    """Open System Settings at Privacy & Security > Accessibility."""
    if sys.platform == "darwin":
        subprocess.Popen(["open", SETTINGS_URL])  # noqa: S603, S607 - fixed system URL
