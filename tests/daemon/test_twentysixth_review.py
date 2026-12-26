"""What the twenty-sixth full review found (PREMIUM_PASS.md, BK)."""

from __future__ import annotations

import asyncio
from datetime import datetime
from pathlib import Path

import pytest

from agent.fastpath import clock_name
from cloud_relay_client import CloudRelayClient, Status
from daemon.test_twelfth_scoring import Say, env, say
from support import AgentEnv

__all__ = ["env", "say"]  # fixtures


async def test_no_internet_from_the_start_is_told(tmp_path: Path) -> None:
    """Or the TV and the PC window go on showing a code that needs the internet."""
    from room import RoomStore

    told: list[Status] = []

    async def no_wait(seconds: float) -> None:
        await asyncio.sleep(0.01)

    client = CloudRelayClient(
        url="ws://127.0.0.1:9/nobody",
        store=RoomStore(tmp_path / "room.json"),
        service=None,  # type: ignore[arg-type]
        bus=None,  # type: ignore[arg-type]
        on_status=told.append,
        sleep=no_wait,
    )
    task = asyncio.create_task(client.run())
    for _ in range(600):
        if told:
            break
        await asyncio.sleep(0.01)
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    assert told == ["down"]


async def test_the_answer_names_the_timer_that_changed(say: Say) -> None:
    await say("remind me to go to sleep in 20 minutes")
    for words, message in (
        ("add 5 minutes to the go to sleep timer", "Added 5 minutes to the go to sleep timer"),
        ("make the go to sleep timer 30 minutes", "Go to sleep timer changed to 30 minutes"),
    ):
        assert (await say(words)).message == message
    await say("sleep timer 45 minutes")
    await say("sleep timer 90 minutes")
    more = await say("add 5 minutes to the 45 minutes sleep timer")
    assert more.message == "Added 5 minutes to the 45 minutes sleep timer"


async def test_how_long_is_left_on_a_sleep_timer_by_its_length(say: Say) -> None:
    await say("sleep timer 45 minutes")
    await say("sleep timer 90 minutes")
    left = await say("how long is left on the 45 minutes sleep timer")
    assert left.ok and left.message[:9] in ("Sleep: 44", "Sleep: 45")


@pytest.mark.parametrize(("answer", "minutes"), [("in 5", 5), ("in 15", 15), ("make it in 20", 20)])
async def test_in_five_is_no_hour_of_the_day(
    env: AgentEnv, say: Say, answer: str, minutes: int
) -> None:
    await say("set an alarm")
    assert (await say(answer)).message == f"Alarm in {minutes} minutes"


@pytest.mark.parametrize("label", ["7 p.m.", "7 o'clock", "7.30", "7:30"])
def test_an_alarm_written_in_any_way_can_move(label: str) -> None:
    assert clock_name(datetime(2026, 1, 1, 19, 5), label) == "7:05"
