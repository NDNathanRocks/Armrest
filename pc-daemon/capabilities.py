"""What this agent tells the phone it can do (RoomState.agent, 0.8.0+).

The phone shows a control only when its capability is listed, so a Mac, a Windows PC and the
browser extension can all drive the same phone app. Windows and Mac run this same Python core,
so they share one list; the extension builds its own (browser-extension/src/agent/capabilities.ts).
"""

from __future__ import annotations

import sys
from typing import get_args

from contracts import AgentInfo, AgentKind, Capability

# Only the browser extension works inside one tab; the desktop app drives the whole computer.
PAGE_ONLY: frozenset[Capability] = frozenset({"page_pointer", "page_keyboard"})
DESKTOP: tuple[Capability, ...] = tuple(c for c in get_args(Capability) if c not in PAGE_ONLY)


def agent_kind(platform: str = sys.platform) -> AgentKind:
    return "mac" if platform == "darwin" else "windows"


def agent_name(kind: AgentKind) -> str:
    return {"mac": "Armrest for Mac", "windows": "Armrest for Windows"}.get(kind, "Armrest")


def desktop_agent(*, tv_overlay: bool = True, platform: str = sys.platform) -> AgentInfo:
    """The desktop app's capabilities; without a TV overlay there is no QR to show or hide."""
    caps = [c for c in DESKTOP if tv_overlay or c not in ("tv_qr", "remove_guests")]
    kind = agent_kind(platform)
    return AgentInfo(kind=kind, name=agent_name(kind), capabilities=caps)
