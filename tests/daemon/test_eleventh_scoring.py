"""What first-time users said that was refused, or answered with something untrue."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Coroutine
from pathlib import Path
from typing import Any

import pytest

from agent.graph import TERMINAL_REASONS
from command_queue import CommandRequest
from contracts import CmdButtonPayload, CmdResultPayload
from executors import fakes
from llm.base import LLMError
from roles import HUES, RoleStore
from support import AgentEnv, make_env
from timers import TimerService

Say = Callable[..., Coroutine[Any, Any, CmdResultPayload]]


@pytest.fixture
def env() -> AgentEnv:
    env = make_env()
    env.deps.timers = TimerService(lambda info: asyncio.sleep(0))
    return env


@pytest.fixture
def say(env: AgentEnv) -> Say:
    runner = env.runner()
    count = [0]

    async def run(words: str, device: str = "d") -> CmdResultPayload:
        count[0] += 1
        n = str(count[0])
        return await runner.run(
            CommandRequest(
                command_id=n, idempotency_key=n, device_id=device, kind="text", text=words
            )
        )

    return run


async def test_more_time_for_a_timer(env: AgentEnv, say: Say) -> None:
    timers = env.deps.timers
    assert timers is not None
    assert (await say("add 5 minutes to the timer")).message == "There is no timer running."
    await say("set a pasta timer for 10 minutes")
    before = timers.list()[0]
    assert (await say("add 5 minutes to the timer")).message == (
        "Added 5 minutes to the pasta timer"
    )
    after = timers.list()[0]
    assert after.timer_id == before.timer_id and after.label == before.label
    assert after.ends_at - before.ends_at == pytest.approx(300)
    await say("sleep timer 30 minutes")
    which = await say("add 5 minutes to the timer")
    assert which.ask is not None
    assert which.ask.choices == [
        "Add 5 minutes to the Pasta timer",
        "Add 5 minutes to the sleep timer",
    ]
    assert (await say(which.ask.choices[1])).message == "Added 5 minutes to the sleep timer"
    too_long = await say("add 24 hours to the pasta timer")
    assert not too_long.ok and "24 hours" in too_long.message
    missing = await say("add 5 minutes to the egg timer")
    assert missing.message == "There is no egg timer."


async def test_a_longer_timer_still_rings_once() -> None:
    fired: list[str] = []

    async def on_fire(info: Any) -> None:
        fired.append(info.label)

    svc = TimerService(on_fire)
    info = svc.start(0.001, "tea")  # 60 ms
    svc.extend(info.timer_id, 0.002)
    await asyncio.sleep(0.1)
    assert fired == []
    await asyncio.sleep(0.2)
    assert fired == ["tea"] and svc.list() == []


@pytest.mark.parametrize(
    ("words", "answer"),
    [
        ("open bbc.co.uk", "Opened bbc.co.uk"),
        ("remind me to turn off the oven in 10 minutes", "Timer set for 10 minutes: "),
        ("turn off the tv in 30 minutes", "Screen off in 30 minutes"),
    ],
)
async def test_plain_answers(say: Say, words: str, answer: str) -> None:
    result = await say(words)
    assert result.ok and result.message.startswith(answer)


async def test_a_moment_in_the_film(env: AgentEnv, say: Say) -> None:
    env.browser.snap = env.browser.snap.model_copy(
        update={"title": "Dune", "is_playing": True, "duration_s": 7200.0}
    )
    assert (await say("jump to 10:00")).message == "At 10:00"
    assert env.browser.snap.position_s == 600


async def test_what_is_not_understood_can_be_searched_for(env: AgentEnv, say: Say) -> None:
    env.router.replies = [LLMError("down")]
    lost = await say("the one with the talking raccoon")
    assert not lost.ok and lost.suggest is not None
    assert lost.suggest.text == "search youtube for the one with the talking raccoon"
    assert lost.suggest.label.startswith("Search YouTube for “the one with")
    assert len(lost.suggest.label) < 60


async def test_a_page_that_is_not_left_offers_to_leave_it(env: AgentEnv, say: Say) -> None:
    page = {"url": "https://www.bbc.co.uk/news", "duration_s": 60.0}  # with a video of its own
    env.browser.snap = env.browser.snap.model_copy(update=page)
    stayed = await say("play dune")
    assert not stayed.ok and stayed.message.startswith("I stayed on this page")
    assert stayed.suggest is not None and stayed.suggest.label == "Play “dune” on YouTube"
    assert (await say(stayed.suggest.text)).message == "Playing dune"


async def test_a_guest_is_told_whom_to_ask(env: AgentEnv, say: Say) -> None:
    env.deps.is_guest = lambda device_id: device_id == "guest"
    assert (await say("lock the pc", "guest")).message.startswith("Guests can't do that")
    env.deps.owner_name = lambda: "Ann"
    assert (await say("lock the pc", "guest")).message == "Guests can't do that. Ask Ann."


async def test_the_practice_tv_does_not_pretend() -> None:
    browser = fakes.PracticeBrowser()
    nothing = [
        await browser.seek(10),
        await browser.seek_to(60),
        await browser.set_speed(2, None),
        await browser.click_text("Skip Intro"),
    ]
    assert not any(r.ok for r in nothing) and all(r.error for r in nothing)
    assert nothing[-1].fallback_reason in TERMINAL_REASONS  # no second look that finds it
    await browser.search_and_play("dune", "youtube")
    assert (await browser.seek(10)).ok


def test_a_phone_keeps_its_colour(tmp_path: Path) -> None:
    path = tmp_path / "roles.json"
    roles = RoleStore(path)
    first = [roles.hue(f"d{n}") for n in range(len(HUES))]
    assert sorted(first) == sorted(HUES)  # as many phones as colours: all different
    roles.call("d1", "Ann")
    assert RoleStore(path).hue("d1") == first[1]
    roles.forget("d3")
    assert roles.hue("new") == first[3]  # the one that is free again


@pytest.mark.parametrize("name", ["Ann 👨‍👩‍👧", "Zoë", "李雷", "🫩"])
def test_any_written_name_will_do(name: str) -> None:
    CmdButtonPayload(command_id="c", idempotency_key="k", action="set_name", args={"name": name})
