"""Every agent tells the phone what it can do (RoomState.agent, 0.8.0)."""

from __future__ import annotations

from typing import get_args

from capabilities import desktop_agent
from contracts import Capability, RoomState


def test_the_desktop_app_lists_everything_but_the_page_only_controls() -> None:
    agent = desktop_agent(tv_overlay=True, platform="win32")
    assert agent.kind == "windows" and agent.name == "Armrest for Windows"
    assert "touchpad" in agent.capabilities and "power" in agent.capabilities
    assert "page_pointer" not in agent.capabilities
    assert set(agent.capabilities) == set(get_args(Capability)) - {"page_pointer", "page_keyboard"}


def test_no_overlay_no_qr_and_a_mac_says_so() -> None:
    agent = desktop_agent(tv_overlay=False, platform="darwin")
    assert agent.kind == "mac" and "tv_qr" not in agent.capabilities


def test_the_state_carries_it_and_older_states_still_parse() -> None:
    state = RoomState(agent=desktop_agent(platform="win32"))
    assert RoomState.model_validate_json(state.model_dump_json()).agent == state.agent
    assert RoomState.model_validate({"pc_online": True}).agent is None
