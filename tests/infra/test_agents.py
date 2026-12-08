"""Relay 0.8.0: agents that cannot set headers (the browser extension), and one-phone replies."""

from __future__ import annotations

import json

import contracts
from common import auth
from infra_support import PC_KEY, ROOM_SECRET, World, msg

SECRET_HASH = auth.sha256_hex(ROOM_SECRET)


def offered(*protocols: str) -> dict[str, str]:
    return {"Sec-WebSocket-Protocol": ", ".join(protocols)}


def test_an_extension_logs_in_with_subprotocols_and_the_answer_names_only_armrest(
    world: World,
) -> None:
    res = world.connect_pc(headers=offered("armrest.v1", f"k.{PC_KEY}", f"h.{SECRET_HASH}"))
    assert res["statusCode"] == 200
    # the browser needs one of its offers echoed back; never the key
    assert res["headers"] == {"Sec-WebSocket-Protocol": "armrest.v1"}
    # and it is the same room as the desktop app's headers would open
    assert world.connect_pc("pc-2")["statusCode"] == 200


def test_subprotocol_login_needs_the_right_key(world: World) -> None:
    assert world.connect_pc()["statusCode"] == 200  # the room exists
    wrong = world.connect_pc("pc-x", headers=offered("armrest.v1", "k.nope", f"h.{SECRET_HASH}"))
    assert wrong["statusCode"] == 401
    missing = world.connect_pc("pc-y", headers=offered("armrest.v1", f"h.{SECRET_HASH}"))
    assert missing["statusCode"] == 401
    unknown = world.connect_pc("pc-z", headers=offered("chat", f"k.{PC_KEY}", f"h.{SECRET_HASH}"))
    assert unknown["statusCode"] == 401  # only armrest.v1 carries credentials


def test_the_desktop_login_gets_no_subprotocol_header(world: World) -> None:
    assert "headers" not in world.connect_pc()


def test_an_agent_that_asks_hears_what_the_relay_supports(world: World) -> None:
    world.connect_pc()
    world.send("pc-1", msg("state.sync", {"relay_info": True}, "hello"))
    (info,) = world.api.to("pc-1", "relay.info")
    assert {"unicast", "agent_subprotocol"} <= set(info["payload"]["features"])
    parsed = contracts.parse_message(json.dumps(info))
    assert parsed.type == "relay.info" and parsed.reply_to == "hello"
    world.api.sent.clear()
    world.send("pc-1", msg("state.sync", {}, "old-hello"))  # an older PC: nothing it cannot parse
    assert world.api.to("pc-1", "relay.info") == []


def test_a_reply_with_to_reaches_that_phone_only(world: World) -> None:
    world.connect_pc()
    first = world.pair_phone("p1", "Owner")["device_id"]
    world.pair_phone("p2", "Guest")
    world.api.sent.clear()
    result = {"command_id": "c1", "ok": True, "message": "Invite ready"}
    world.send("pc-1", msg("cmd.result", result, "r1", to=first))
    assert len(world.api.to("p1", "cmd.result")) == 1
    assert world.api.to("p2", "cmd.result") == []
    world.send("pc-1", msg("cmd.result", result, "r2"))  # no "to": the whole room, as before
    assert len(world.api.to("p2", "cmd.result")) == 1


def test_a_bad_to_is_refused_not_broadcast(world: World) -> None:
    world.connect_pc()
    world.pair_phone("p1", "Owner")
    world.api.sent.clear()
    world.send("pc-1", msg("cmd.result", {"command_id": "c", "ok": True}, "r1", to="no such!"))
    assert world.api.to("p1") == []
    (err,) = world.api.to("pc-1", "error")
    assert err["payload"]["code"] == "bad_message"


def test_a_keepalive_that_reaches_the_router_is_ignored_quietly(world: World) -> None:
    world.connect_pc()
    world.send("pc-1", msg("keepalive", {}, "ka"))
    assert world.api.to("pc-1") == []
