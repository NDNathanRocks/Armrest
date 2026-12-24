from __future__ import annotations

import asyncio

import pytest

from command_queue import CommandRequest
from contracts import CmdButtonPayload, TimerInfo
from support import make_env
from timers import TimerService


async def test_timer_fires_callback_and_clears_itself() -> None:
    fired: list[TimerInfo] = []
    changes = [0]

    async def on_fire(info: TimerInfo) -> None:
        fired.append(info)

    svc = TimerService(on_fire, on_change=lambda: changes.__setitem__(0, changes[0] + 1))
    info = svc.start(0.0005, "tiny", "pause")  # 30 ms
    assert svc.list() == [info] and changes[0] == 1
    await asyncio.sleep(0.1)
    assert [f.timer_id for f in fired] == [info.timer_id]
    assert fired[0].action == "pause"
    assert svc.list() == [] and changes[0] == 2


async def test_cancel_prevents_firing() -> None:
    fired: list[TimerInfo] = []

    async def on_fire(info: TimerInfo) -> None:
        fired.append(info)

    svc = TimerService(on_fire)
    info = svc.start(0.0005, "x")
    assert svc.cancel(info.timer_id) is True
    assert svc.cancel(info.timer_id) is False
    await asyncio.sleep(0.1)
    assert fired == []


async def test_list_is_sorted_by_end_time() -> None:
    svc = TimerService(lambda info: asyncio.sleep(0))
    late = svc.start(30, "late")
    soon = svc.start(5, "soon")
    assert [t.label for t in svc.list()] == ["soon", "late"]
    await svc.shutdown()
    assert svc.list() == [] and late.timer_id != soon.timer_id


@pytest.mark.parametrize("minutes", [0, -1, 24 * 60 + 1])
async def test_invalid_durations_rejected(minutes: float) -> None:
    svc = TimerService(lambda info: asyncio.sleep(0))
    with pytest.raises(ValueError):
        svc.start(minutes, "bad")


async def test_failing_callback_does_not_crash() -> None:
    async def boom(info: TimerInfo) -> None:
        raise RuntimeError("boom")

    svc = TimerService(boom)
    svc.start(0.0005, "x")
    await asyncio.sleep(0.1)
    assert svc.list() == []


async def test_a_timer_over_a_day_is_refused_in_words() -> None:
    env = make_env()
    env.deps.timers = TimerService(lambda info: asyncio.sleep(0))
    result = await env.runner().run(
        CommandRequest(
            command_id="c",
            idempotency_key="k",
            device_id="d",
            kind="text",
            text="set a timer for 30 hours",
        )
    )
    assert not result.ok and "24 hours" in result.message and "ValueError" not in result.message


def _command(**kw: object) -> CommandRequest:
    base = {"command_id": "c", "idempotency_key": "k", "device_id": "d"}
    return CommandRequest.model_validate({**base, **kw})


async def test_a_timer_can_be_cancelled_by_button_and_all_of_them_by_voice() -> None:
    env = make_env()
    timers = env.deps.timers = TimerService(lambda info: asyncio.sleep(0))
    first = timers.start(10, "10 minutes")
    timers.start(20, "20 minutes")
    timers.start(30, "30 minutes")

    async def press(n: int, timer_id: str) -> tuple[bool, str]:
        result = await env.runner().run(
            _command(
                command_id=f"c{n}",
                idempotency_key=f"k{n}",
                kind="button",
                action="timer_cancel",
                args={"timer_id": timer_id},
            )
        )
        return result.ok, result.message

    assert await press(1, first.timer_id) == (True, "Timer cancelled")
    assert [t.label for t in timers.list()] == ["20 minutes", "30 minutes"]
    assert await press(2, first.timer_id) == (False, "That timer is already over.")
    assert len(timers.list()) == 2  # an old button never stops the others

    async def say(n: int) -> tuple[bool, str]:
        result = await env.runner().run(
            _command(
                command_id=f"s{n}",
                idempotency_key=f"t{n}",
                kind="text",
                text="cancel the timer",
            )
        )
        return result.ok, result.message

    assert await say(1) == (True, "Timer cancelled")
    assert timers.list() == []
    assert await say(2) == (False, "There is no timer to cancel.")


@pytest.mark.parametrize("args", [{}, {"timer_id": ""}, {"timer_id": 3}, {"timer_id": "a", "x": 1}])
def test_the_cancel_button_names_one_timer(args: dict[str, object]) -> None:
    with pytest.raises(ValueError, match="timer_id"):
        CmdButtonPayload.model_validate(
            {"command_id": "c", "idempotency_key": "k", "action": "timer_cancel", "args": args}
        )
