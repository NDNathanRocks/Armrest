"""Which browser plays on the TV on a Mac, and where its Armrest profile lives.

Armrest drives a Chromium browser over the DevTools protocol (the same code as on Windows), with
its own profile so the TV's sign-ins stay separate from the person's everyday browsing. Chrome
is the default on a Mac; Microsoft Edge, Brave and Chromium work the same way.
"""

from __future__ import annotations

from pathlib import Path

CANDIDATES = (
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
)


def find_browser(home: Path | None = None, exists: type[Path] = Path) -> Path:
    """The first installed browser (system-wide, then in ~/Applications); Chrome's path if none."""
    roots = [Path("/")] + [(home or Path.home())]
    for candidate in CANDIDATES:
        for root in roots:
            path = root / candidate.lstrip("/")
            if exists(path).exists():
                return path
    return Path(CANDIDATES[0])


def browser_name(path: Path) -> str:
    """'Google Chrome' from its executable path, for messages like 'Chrome did not start'."""
    for part in path.parts:
        if part.endswith(".app"):
            return part[: -len(".app")]
    return path.name
