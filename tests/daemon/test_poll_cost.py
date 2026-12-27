"""The PC polls the browser often only while a phone is watching (relay messages cost money)."""

from __future__ import annotations

import asyncio

import pytest

from contracts import DevicePresence
from event_bus import EventBus
from service import CommandService, _picture_url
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


def _watched_service(env: AgentEnv, **kw: object) -> CommandService:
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
        **kw,  # type: ignore[arg-type]
    )
    svc.set_cloud_devices(
        [DevicePresence(device_id="dev-1", name="Ann", online=True, last_seen=1.0)]
    )
    return svc


async def test_a_tab_switch_reaches_the_phone_without_waiting_for_the_next_poll(
    env: AgentEnv, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The user opened a tab by hand or a new song started: the phone hears within a moment,
    not at the next full refresh (10 s); while nothing changes, no extra refresh happens."""
    import service as service_mod

    monkeypatch.setattr(service_mod, "TAB_WATCH_S", 0.02)
    shown = ["tab1|https://www.youtube.com/watch?v=1|Video"]

    async def signature() -> str:
        return shown[0]

    env.browser.tab_signature = signature  # type: ignore[attr-defined]
    svc = _watched_service(env)
    polls: list[int] = []
    real = svc.refresh_state

    async def counting() -> None:
        polls.append(1)
        await real()

    svc.refresh_state = counting  # type: ignore[method-assign]
    await svc.start()
    try:
        await asyncio.sleep(0.2)
        assert len(polls) == 1  # nothing changed: only the start-up refresh
        shown[0] = "tab2|https://music.youtube.com/|Song - YouTube Music"
        await asyncio.sleep(0.2)
        assert len(polls) == 2
    finally:
        await svc.stop()


async def test_edge_playing_shows_even_when_the_tv_tab_cannot_say(env: AgentEnv) -> None:
    """The tab we read has nothing playing, but Edge tells Windows it plays a song."""
    from media_sessions import AppMedia

    class Apps:
        async def current(self) -> None:
            return None

        async def tv_browser(self) -> AppMedia:
            return AppMedia(
                app_id="MSEdge", app="Msedge", title="Blinding Lights", artist="The Weeknd",
                is_playing=True, position_s=12.0, duration_s=200.0, can_seek=True,
            )  # fmt: skip

    svc = _watched_service(env, media_apps=Apps())
    await svc.refresh_state()
    shown = svc.state.state.now_playing
    assert shown is not None and shown.is_playing
    assert shown.title == "Blinding Lights · The Weeknd" and shown.app is None


def test_the_shared_tab_address_never_carries_secrets() -> None:
    """Every phone of the room (guests too) sees it: no login tokens, passwords or fragments."""
    from service import shareable_url

    assert shareable_url("https://www.youtube.com/watch?v=abc&list=x#t=3") == (
        "https://www.youtube.com/watch?v=abc&list=x"
    )  # a media site keeps what picks the video
    assert (
        shareable_url("https://bank.example/reset?token=SECRET#x") == "https://bank.example/reset"
    )
    assert shareable_url("https://u:p@site.example/a?code=1") == "https://site.example/a"
    assert shareable_url("https://app.example/#access_token=abc") == "https://app.example/"
    assert shareable_url("edge://settings") is None
    assert shareable_url("javascript:alert(1)") is None


async def test_one_failed_look_at_the_tv_does_not_end_the_state_poll(
    env: AgentEnv, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = CommandService(
        room_id="room1",
        bus=EventBus(),
        runner=env.runner(),
        browser=env.browser,
        os_ctl=env.os,
        telemetry=env.telemetry,
        timers=TimerService(lambda info: asyncio.sleep(0)),
        mode="lan",
        idle_poll_s=0.02,
    )
    calls = 0

    async def fails_once() -> None:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise OSError("disk full")

    monkeypatch.setattr(service, "refresh_state", fails_once)
    await service.start()
    async with asyncio.timeout(3):
        while calls < 3:
            await asyncio.sleep(0.01)
    await service.stop()


@pytest.mark.parametrize(
    ("page_says", "sent"),
    [
        ("https://i.ytimg.com/vi/x/hq.jpg", "https://i.ytimg.com/vi/x/hq.jpg"),
        ("data:image/png;base64," + "A" * 60_000, None),
        ("https://x/" + "a" * 3000, None),
        (None, None),
    ],
)
def test_only_a_real_picture_address_goes_to_the_phones(
    page_says: str | None, sent: str | None
) -> None:
    assert _picture_url(page_says) == sent
