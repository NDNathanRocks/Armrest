"""The PC polls the browser often only while a phone is watching (relay messages cost money)."""

from __future__ import annotations

import asyncio

import pytest

from contracts import DevicePresence
from event_bus import EventBus
from service import CommandService
from support import AgentEnv
from timers import TimerService


async def test_polls_slowly_with_no_phone_and_at_once_when_one_arrives(env: AgentEnv) -> None:
    service = CommandService(
        room_id="r1",
        bus=EventBus(),
        runner=env.runner(),
        browser=env.browser,
        os_ctl=env.os,
        telemetry=env.telemetry,
        timers=TimerService(lambda info: asyncio.sleep(0)),
        mode="lan",
        state_poll_s=0.05,
        idle_poll_s=3600,
    )
    polls: list[float] = []
    real = service.refresh_state

    async def counting() -> None:
        polls.append(asyncio.get_running_loop().time())
        await real()

    service.refresh_state = counting  # type: ignore[method-assign]
    await service.start()
    try:
        await asyncio.sleep(0.3)
        assert len(polls) == 1  # the start-up poll, then the long idle wait
        service.set_cloud_devices(
            [DevicePresence(device_id="dev-1", name="Ann", online=True, last_seen=1.0)]
        )
        await asyncio.sleep(0.3)
        assert len(polls) >= 4  # woken at once, then every 50 ms while watched
        service.set_cloud_devices([])
        await asyncio.sleep(0.15)  # one more fast wait may finish
        settled = len(polls)
        await asyncio.sleep(0.3)
        assert len(polls) == settled  # back to the idle cadence
    finally:
        await service.stop()


async def test_a_hung_browser_cannot_stall_the_state_poll_or_the_next_command(
    env: AgentEnv, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Refreshing the TV state after a command used to wait on the browser forever, so the
    queue never took the next command and phones saw 'No answer from the PC'."""
    import service as service_mod

    monkeypatch.setattr(service_mod, "STATE_REFRESH_TIMEOUT_S", 0.05)
    svc = CommandService(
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
    )

    async def hang() -> object:
        await asyncio.sleep(3600)
        return None

    env.browser.snapshot = hang  # type: ignore[method-assign]
    started = asyncio.get_running_loop().time()
    await asyncio.wait_for(svc.refresh_state(), 2)
    assert asyncio.get_running_loop().time() - started < 1
