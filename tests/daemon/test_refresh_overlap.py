"""What the phones see comes from refreshes that overlap, and from a PC whose parts can fail."""

from __future__ import annotations

import asyncio

import pytest

from command_queue import CommandRequest
from event_bus import EventBus
from executors.base import ActionResult
from service import CommandService
from support import AgentEnv, make_env
from timers import TimerService


@pytest.fixture
def env() -> AgentEnv:
    return make_env()


def service_for(env: AgentEnv, **kw: object) -> CommandService:
    return CommandService(
        room_id="r1",
        bus=EventBus(),
        runner=env.runner(),
        browser=env.browser,
        os_ctl=env.os,
        telemetry=env.telemetry,
        timers=TimerService(lambda info: asyncio.sleep(0)),
        mode="lan",
        state_poll_s=3600,
        idle_poll_s=3600,
        **kw,  # type: ignore[arg-type]
    )


def on_screen(env: AgentEnv, title: str, playing: bool = True) -> None:
    env.browser.snap = env.browser.snap.model_copy(
        update={"title": title, "is_playing": playing, "url": "https://www.youtube.com/watch?v=x"}
    )


async def test_without_a_sound_output_the_rest_still_arrives(env: AgentEnv) -> None:
    """The TV that carried the sound is off: its volume cannot be read, the title can."""
    svc = service_for(env)
    on_screen(env, "Song 1")
    await svc.refresh_state()
    before = svc.state.state.volume

    async def gone() -> tuple[int, bool]:
        raise OSError("Element not found")

    async def refused(level: int) -> ActionResult:
        return ActionResult(False, "os", "OSError: Element not found")

    env.os.get_volume = gone  # type: ignore[method-assign]
    env.os.set_volume = refused  # type: ignore[method-assign]
    on_screen(env, "Song 2")
    await svc.refresh_state()
    shown = svc.state.state.now_playing
    assert shown is not None and shown.title == "Song 2"
    assert svc.state.state.volume == before
    (reply,) = await svc._handle_slider("volume_set", {"level": 80}, "dev-1")
    assert "no sound output" in reply.payload.message  # type: ignore[union-attr]
    for words in ("mute the tv", "set volume to 30"):  # said, not a "something went wrong"
        said = await env.runner().run(
            CommandRequest(
                command_id="c", idempotency_key=words, device_id="dev-1", kind="text", text=words
            )
        )
        assert not said.ok and "no sound output" in said.message, said.message


async def test_an_older_refresh_never_overwrites_a_newer_one(env: AgentEnv) -> None:
    svc = service_for(env)
    on_screen(env, "Film")
    reading, answer = asyncio.Event(), asyncio.Event()
    calls: list[int] = []

    async def tab_list() -> list[dict[str, str]]:
        calls.append(1)
        if len(calls) == 1:
            reading.set()
            await answer.wait()
        return []

    env.browser.tab_list = tab_list  # type: ignore[attr-defined]
    slow = asyncio.create_task(svc.refresh_state())
    await reading.wait()
    on_screen(env, "Film", playing=False)
    await svc.refresh_state()
    await svc._handle_slider("volume_set", {"level": 80}, "dev-1")
    answer.set()
    await slow
    shown = svc.state.state.now_playing
    assert shown is not None and shown.is_playing is False
    assert svc.state.state.volume == 80


async def test_a_volume_set_during_a_refresh_stays(env: AgentEnv) -> None:
    svc = service_for(env)
    reading, answer = asyncio.Event(), asyncio.Event()

    async def tab_list() -> list[dict[str, str]]:
        reading.set()
        await answer.wait()
        return []

    env.browser.tab_list = tab_list  # type: ignore[attr-defined]
    on_screen(env, "New film")
    refresh = asyncio.create_task(svc.refresh_state())
    await reading.wait()
    await svc._handle_slider("volume_set", {"level": 15}, "dev-1")
    answer.set()
    await refresh
    shown = svc.state.state.now_playing
    assert svc.state.state.volume == 15
    assert shown is not None and shown.title == "New film"  # only the volume was out of date


async def test_a_player_that_never_answers_costs_a_moment(
    env: AgentEnv, monkeypatch: pytest.MonkeyPatch
) -> None:
    import service as service_mod

    monkeypatch.setattr(service_mod, "SIDE_READ_TIMEOUT_S", 0.05)

    class Stuck:
        async def current(self) -> None:
            await asyncio.sleep(3600)

    svc = service_for(env, media_apps=Stuck())
    on_screen(env, "Film")
    await asyncio.wait_for(svc.refresh_state(), 2)
    assert svc.state.state.now_playing is not None


async def test_a_phone_that_arrives_during_a_poll_gets_its_own(env: AgentEnv) -> None:
    svc = service_for(env)
    polls: list[int] = []
    real, first, go = svc.refresh_state, asyncio.Event(), asyncio.Event()

    async def slow() -> None:
        polls.append(1)
        await real()
        if len(polls) == 1:
            first.set()
            await go.wait()

    svc.refresh_state = slow  # type: ignore[method-assign]
    await svc.start()
    try:
        await first.wait()
        svc._poll_wake.set()
        go.set()
        async with asyncio.timeout(3):
            while len(polls) < 2:
                await asyncio.sleep(0.01)
    finally:
        await svc.stop()
