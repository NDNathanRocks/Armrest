from __future__ import annotations

import asyncio

import pytest

from agent.memory import ConversationMemory
from command_queue import CommandRequest
from contracts import CmdButtonPayload, CmdResultPayload, TimerInfo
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

    async def say(n: int, words: str = "cancel the timer") -> tuple[bool, str]:
        result = await env.runner().run(
            _command(
                command_id=f"s{n}",
                idempotency_key=f"t{n}",
                kind="text",
                text=words,
            )
        )
        return result.ok, result.message

    assert await say(1, "cancel all timers") == (True, "Timers cancelled")
    assert timers.list() == []
    assert await say(2) == (False, "There is no timer to cancel.")


async def test_cancel_the_timer_asks_which_when_several_run() -> None:
    env = make_env()
    timers = env.deps.timers = TimerService(lambda info: asyncio.sleep(0))
    runner = env.runner()

    async def say(n: int, words: str) -> CmdResultPayload:
        return await runner.run(
            _command(command_id=f"c{n}", idempotency_key=f"k{n}", kind="text", text=words)
        )

    said = [
        (await say(1, "set a pasta timer for 12 minutes")).message,
        (await say(2, "sleep timer 90 minutes")).message,
        (await say(3, "timer 1 minute")).message,
    ]
    assert said == [
        "Pasta timer set for 12 minutes",
        "Sleep timer: pausing in 1 hour 30 minutes",
        "Timer set for 1 minute",
    ]
    asked = await say(4, "cancel the timer")
    assert asked.ok and asked.ask is not None and asked.ask.question == "Which timer?"
    assert asked.ask.choices == [
        "Cancel the 1 minute timer",  # the next to go off first
        "Cancel the Pasta timer",
        "Cancel the sleep timer",
        "Cancel all timers",
    ]
    assert len(timers.list()) == 3  # asking stops nothing
    for n, choice in enumerate(asked.ask.choices[1:3]):
        assert (await say(10 + n, choice)).message == "Timer cancelled"
    assert [t.label for t in timers.list()] == ["1 minute"]
    gone = await say(20, "cancel the pasta timer")
    assert not gone.ok and gone.message == "There is no pasta timer."
    assert (
        await say(21, "cancel the timer")
    ).ok and timers.list() == []  # the only one: no question


async def test_the_sleep_timer_is_not_any_timer() -> None:
    env = make_env()
    timers = env.deps.timers = TimerService(lambda info: asyncio.sleep(0))
    runner = env.runner()

    async def say(n: int, words: str) -> CmdResultPayload:
        return await runner.run(
            _command(command_id=f"c{n}", idempotency_key=f"k{n}", kind="text", text=words)
        )

    await say(1, "set a pasta timer for 12 minutes")
    none = await say(2, "cancel the sleep timer")
    assert (none.ok, none.message) == (False, "There is no sleep timer.")
    one = await say(3, "set a sleep timer for 1 hour and 30 minutes")
    assert one.message == "Sleep timer: pausing in 1 hour 30 minutes"
    assert [(t.label, t.action) for t in timers.list()] == [
        ("Pasta", "notify"),
        ("1 hour 30 minutes", "pause"),
    ]
    assert (await say(4, "cancel the sleep timer")).ok
    await say(5, "sleep timer 20")
    await say(6, "sleep timer 40")
    asked = await say(7, "cancel the sleep timer")
    assert asked.ask is not None and len(asked.ask.choices) == 3
    assert (await say(8, "cancel all sleep timers")).ok
    assert [t.label for t in timers.list()] == ["Pasta"]
    await timers.shutdown()


async def test_a_typed_answer_belongs_to_the_question() -> None:
    env = make_env()
    env.deps.memory = ConversationMemory()
    timers = env.deps.timers = TimerService(lambda info: asyncio.sleep(0))
    runner = env.runner()

    async def say(n: int, words: str) -> CmdResultPayload:
        return await runner.run(
            _command(command_id=f"c{n}", idempotency_key=f"k{n}", kind="text", text=words)
        )

    assert (await say(1, "set a sleep timer")).ask is not None
    assert (await say(2, "45 minutes")).message == "Sleep timer: pausing in 45 minutes"
    assert (await say(3, "45 minutes")).message == "Timer set for 45 minutes"  # nothing was asked
    assert (await say(4, "volume")).ask is not None
    assert (await say(5, "35")).message == "Volume 35%"
    assert (await say(6, "volume 400 and pause")).ask is not None
    assert (await say(7, "pause")).message == "Paused"  # not an answer: what it says
    await say(8, "set a pasta timer for 12 minutes")
    assert (await say(9, "cancel the timer")).ask is not None
    assert (await say(10, "the pasta one")).message == "Timer cancelled"
    assert sorted(t.action for t in timers.list()) == ["notify", "pause"]
    await timers.shutdown()


async def test_a_retry_repeats_only_what_did_not_work() -> None:
    env = make_env()
    timers = env.deps.timers = TimerService(lambda info: asyncio.sleep(0))
    env.browser.fail_verify_times = 1
    done = await env.runner().run(
        _command(
            command_id="c",
            idempotency_key="k",
            kind="text",
            text="play and set a sleep timer for 30 minutes",
        )
    )
    assert done.ok and env.browser.calls.count("media:play") == 2
    assert len(timers.list()) == 1
    await timers.shutdown()


@pytest.mark.parametrize("args", [{}, {"timer_id": ""}, {"timer_id": 3}, {"timer_id": "a", "x": 1}])
def test_the_cancel_button_names_one_timer(args: dict[str, object]) -> None:
    with pytest.raises(ValueError, match="timer_id"):
        CmdButtonPayload.model_validate(
            {"command_id": "c", "idempotency_key": "k", "action": "timer_cancel", "args": args}
        )


async def test_which_timer_is_asked_first_and_any_way_of_saying_its_length_answers() -> None:
    env = make_env()
    timers = env.deps.timers = TimerService(lambda info: asyncio.sleep(0))
    env.deps.memory = ConversationMemory()
    runner = env.runner()
    count = iter(range(100))

    async def say(words: str) -> CmdResultPayload:
        n = next(count)
        return await runner.run(
            _command(command_id=f"c{n}", idempotency_key=f"k{n}", kind="text", text=words)
        )

    async def left(answer: str, first: str = "cancel the timer") -> list[tuple[str, str]]:
        timers.cancel_all()
        for words in ("sleep timer 30 minutes", "timer for 30 minutes", "timer 60 minutes"):
            await say(words)
        env.os.keys.clear()
        asked = await say(first)
        assert asked.ask is not None and asked.ask.choices == [
            "Cancel the sleep timer",
            "Cancel the 30 minutes timer",
            "Cancel the 60 minutes timer",
            "Cancel all timers",
        ]
        assert len(timers.list()) == 3 and env.os.keys == []  # nothing is done yet
        await say(answer)
        return [(t.label, t.action) for t in timers.list()]

    sleep, half, hour = ("30 minutes", "pause"), ("30 minutes", "notify"), ("60 minutes", "notify")
    assert await left("30 minute", "pause and cancel the timer") == [sleep, hour]
    assert await left("the thirty minute one") == [sleep, hour]
    assert await left("1 hour", "cancel the timer and set a timer for 5 minutes") == [sleep, half]
    assert await left("the first one") == [half, hour]
    assert await left("45 minutes") == [sleep, half, hour]  # none of them, and no new one
    assert (await say("timer 0")).message == "A timer needs some time to run."


async def test_a_key_that_does_one_of_two_things_is_spoken_as_it_went() -> None:
    env = make_env()
    spoken: list[str | None] = []

    class Voice:
        def announce(self, *, spoken: str | None, **_: object) -> None:
            heard.append(spoken)

    heard = spoken
    env.deps.voice = Voice()  # type: ignore[assignment]
    runner = env.runner()
    for n, words in enumerate(("what's playing", "pause", "restart")):
        done = await runner.run(
            _command(command_id=f"v{n}", idempotency_key=f"v{n}", kind="text", text=words)
        )
    assert spoken == ["Nothing is playing right now", None, None]
    assert done.message == "From the start"
