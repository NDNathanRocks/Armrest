"""Which operating-system layer this computer gets: WindowsOS and Windows media sessions, or the
Mac's (macos/). Everything above it (the agent, the service, the relay client) is shared."""

from __future__ import annotations

import sys

from executors.base import OSController
from media_sessions import MediaApps


def platform_os() -> OSController:
    if sys.platform == "darwin":
        from macos.os_controller import MacOS

        return MacOS()
    from executors.os_controller import WindowsOS

    return WindowsOS()


def platform_media_apps() -> MediaApps | None:
    if sys.platform == "darwin":
        from macos.media import MacMediaApps

        return MacMediaApps()
    from media_sessions import windows_media_sessions

    return windows_media_sessions()
