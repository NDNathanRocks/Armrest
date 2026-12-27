"""One visitor cannot use the relay up for everybody (common/budget.py)."""

from __future__ import annotations

from typing import Any

import pytest

import connect_handler
import relay_router
from common import budget
from infra_support import PC_HEADERS, ROOM, World, msg


@pytest.fixture(autouse=True)
def small_share(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(budget, "MESSAGES_PER_SOURCE_PER_DAY", 60)
    monkeypatch.setattr(budget, "BATCH", 10)
    monkeypatch.setattr(budget, "_unwritten", {})


def connect(world: World, cid: str, ip: str, room: str = ROOM) -> int:
    ev: dict[str, Any] = world.event(
        cid, queryStringParameters={"room": room, "role": "pc"}, headers=PC_HEADERS
    )
    ev["requestContext"]["identity"] = {"sourceIp": ip}
    return int(connect_handler.handler(ev, None)["statusCode"])


def test_a_flood_from_one_address_is_cut_off_and_stays_out(world: World) -> None:
    assert connect(world, "bad", "198.51.100.7") == 200
    for _ in range(100):
        world.send("bad", msg("ping", {}))
    answers = world.api.to("bad", "pong")
    assert len(answers) < 40 and "bad" in world.api.closed
    assert world.api.to("bad", "error")[-1]["payload"]["code"] == "rate_limited"
    assert connect(world, "bad-2", "198.51.100.7", "another-room-1") == 429


def test_others_are_not_touched_by_it(world: World) -> None:
    connect(world, "bad", "198.51.100.7", "flooding-room-1")
    for _ in range(100):
        world.send("bad", msg("ping", {}))
    assert connect(world, "good", "203.0.113.9") == 200
    world.api.sent.clear()
    world.send("good", msg("ping", {}))
    assert len(world.api.to("good", "pong")) == 1


def test_a_new_day_a_new_share(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    assert budget.spend(world.store, "198.51.100.7", 61) is False
    assert budget.spent(world.store, "198.51.100.7")
    later = world.store._clock() + budget.DAY_S
    monkeypatch.setattr(world.store, "_clock", lambda: later)
    assert not budget.spent(world.store, "198.51.100.7")


def test_zero_means_no_limit(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(budget, "MESSAGES_PER_SOURCE_PER_DAY", 0)
    assert budget.spend(world.store, "198.51.100.7", 10_000)
    assert not budget.spent(world.store, "198.51.100.7")


def test_an_ipv6_home_is_one_source() -> None:
    assert budget.source_of("2001:db8:1:2::1") == budget.source_of("2001:db8:1:2:ffff::9")
    assert budget.source_of("2001:db8:1:3::1") != budget.source_of("2001:db8:1:2::1")
    assert budget.source_of("198.51.100.7") == "198.51.100.7"


def test_connections_from_before_keep_working(world: World) -> None:
    world.connect_pc()  # no source address known
    for _ in range(100):
        world.send("pc-1", msg("ping", {}))
    assert len(world.api.to("pc-1", "pong")) == 100
    assert relay_router.OK == {"statusCode": 200}
