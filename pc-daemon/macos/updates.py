"""Updates on a Mac: Sparkle, the standard updater for Mac apps outside the App Store.

The signed .app carries Sparkle.framework in Contents/Frameworks, and its Info.plist names the
appcast (SUFeedURL) and the EdDSA public key updates must be signed with (SUPublicEDKey). Sparkle
then checks daily, shows its own "A new version is available" window, verifies the download's
signature, and installs it in place: settings, the room and the TV profile in
~/Library/Application Support are never touched (the same rule as the Windows installer).

A copy run from source has no framework: nothing happens, and the plain update check is used.
"""

from __future__ import annotations

import logging
import sys
from pathlib import Path
from typing import Any

log = logging.getLogger(__name__)

_controller: Any = None  # kept alive for the life of the app (Sparkle holds it weakly)


def framework_path(executable: str | None = None) -> Path:
    """Contents/Frameworks/Sparkle.framework next to Contents/MacOS/<app>."""
    exe = Path(executable or sys.executable).resolve()
    return exe.parent.parent / "Frameworks" / "Sparkle.framework"


def available(executable: str | None = None) -> bool:
    return sys.platform == "darwin" and framework_path(executable).is_dir()


def start() -> bool:
    """Start Sparkle (main thread). True when the app updates itself through Sparkle."""
    global _controller
    if _controller is not None:
        return True
    if not available():
        return False
    try:
        import objc

        objc.loadBundle("Sparkle", globals(), bundle_path=str(framework_path()))
        controller_class = objc.lookUpClass("SPUStandardUpdaterController")
        _controller = (
            controller_class.alloc().initWithStartingUpdater_updaterDelegate_userDriverDelegate_(
                True, None, None
            )
        )
    except Exception:  # noqa: BLE001 - an updater problem must never stop the remote
        log.warning("Sparkle did not start", exc_info=True)
        return False
    return True


def check_now() -> None:
    """The menu's "Check for Updates...": Sparkle shows the result itself."""
    if _controller is not None:
        _controller.checkForUpdates_(None)
