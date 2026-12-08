"""Start Armrest when you log in to the Mac.

The signed app registers itself with SMAppService (macOS 13+; it then shows in System Settings
> General > Login Items, where the person can turn it off). Older systems, and a copy run from
source, get a per-user LaunchAgent instead: ~/Library/LaunchAgents/app.armrest.agent.plist.
"""

from __future__ import annotations

import logging
import plistlib
import sys
from pathlib import Path
from typing import Any

log = logging.getLogger(__name__)

LABEL = "app.armrest.agent"


def agent_plist(program: list[str]) -> bytes:
    return plistlib.dumps(
        {
            "Label": LABEL,
            "ProgramArguments": program,
            "RunAtLoad": True,
            "KeepAlive": False,  # the app supervises itself; quitting from the menu stays quit
            "ProcessType": "Interactive",
            "LimitLoadToSessionType": "Aqua",  # only in a real login, never over SSH
        }
    )


def agent_path(home: Path | None = None) -> Path:
    return (home or Path.home()) / "Library" / "LaunchAgents" / f"{LABEL}.plist"


def _program() -> list[str]:
    if getattr(sys, "frozen", False):
        return [sys.executable]
    return [sys.executable, str(Path(__file__).resolve().parent.parent / "app_entry.py")]


def _service() -> Any:
    if sys.platform != "darwin" or not getattr(sys, "frozen", False):
        return None
    try:
        from ServiceManagement import SMAppService
    except ImportError:
        return None
    return SMAppService.mainAppService()


def is_enabled(home: Path | None = None) -> bool:
    service = _service()
    if service is not None:
        return int(service.status()) == 1  # SMAppServiceStatusEnabled
    return agent_path(home).exists()


def set_enabled(enabled: bool, home: Path | None = None) -> bool:
    """Turn starting at login on or off; returns the new state."""
    service = _service()
    if service is not None:
        ok, err = (
            service.registerAndReturnError_ if enabled else service.unregisterAndReturnError_
        )(None)
        if not ok:
            log.warning("login item change failed: %s", err)
        return is_enabled(home)
    path = agent_path(home)
    if enabled:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(agent_plist(_program()))
    else:
        path.unlink(missing_ok=True)
    return path.exists()
