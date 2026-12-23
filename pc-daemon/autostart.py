"""Start the app when the user signs in to Windows: the same per-user Run entry the installer's
"Start when I sign in" box writes, so the installer and the Settings page agree.

Only the installed app (a packaged exe on Windows) offers it: a source copy has no exe to start.
"""

from __future__ import annotations

import contextlib
import logging
import sys
from pathlib import Path

from brand import APP_NAME

log = logging.getLogger(__name__)

RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
# Task Manager and Windows Settings switch an entry off here and leave the Run entry in place.
APPROVED_KEY = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
VALUE_NAME = APP_NAME  # installer/Armrest.iss writes and removes the same value


def supported() -> bool:
    return sys.platform == "win32" and bool(getattr(sys, "frozen", False))


def command(exe: Path | None = None) -> str:
    return f'"{exe or Path(sys.executable)}"'


def enabled() -> bool:
    if not supported():
        return False
    import winreg

    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY) as key:
            value, _kind = winreg.QueryValueEx(key, VALUE_NAME)
    except OSError:
        return False
    return bool(str(value).strip()) and not _switched_off_in_windows()


def _switched_off_in_windows() -> bool:
    import winreg

    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, APPROVED_KEY) as key:
            state, _kind = winreg.QueryValueEx(key, VALUE_NAME)
    except OSError:
        return False
    return isinstance(state, bytes) and bool(state) and state[0] % 2 == 1  # odd: switched off


def _clear_switched_off() -> None:
    """The user turned the switch on here: Windows' own "disabled" note no longer holds."""
    import winreg

    if _switched_off_in_windows():
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, APPROVED_KEY, 0, winreg.KEY_SET_VALUE) as key:
            winreg.DeleteValue(key, VALUE_NAME)


def set_enabled(on: bool) -> bool:
    """Turn starting at sign-in on or off; False when Windows refused (or it is not offered)."""
    if not supported():
        return False
    import winreg

    try:
        with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, RUN_KEY, 0, winreg.KEY_SET_VALUE) as key:
            if on:
                winreg.SetValueEx(key, VALUE_NAME, 0, winreg.REG_SZ, command())
                _clear_switched_off()
            else:
                with contextlib.suppress(FileNotFoundError):
                    winreg.DeleteValue(key, VALUE_NAME)
    except OSError:
        log.warning("could not change starting at sign-in", exc_info=True)
        return False
    log.info("start at sign-in: %s", "on" if on else "off")
    return True
