"""Ad-ridden sites: popups must not steal control, clicks must not redirect the TV."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest

from executors.edge_cdp import EdgeCDP, _first_in_frames, _safe_count, blocks_navigation


class FakePage:
    def __init__(self, url: str) -> None:
        self.url = url
        self.closed = False
        self.handlers: dict[str, Any] = {}

    def is_closed(self) -> bool:
        return self.closed

    def on(self, event: str, handler: Any) -> None:
        self.handlers[event] = handler

    async def close(self) -> None:
        self.closed = True


class FakeContext:
    def __init__(self, pages: list[FakePage]) -> None:
        self.pages = pages


class FakeBrowser:
    def __init__(self, pages: list[FakePage]) -> None:
        self.contexts = [FakeContext(pages)]

    def is_connected(self) -> bool:
        return True


def cdp_with(pages: list[FakePage], shown: list[FakePage] | None = None) -> EdgeCDP:
    """An EdgeCDP over fake tabs. `shown` is Edge's tab list, the tab shown last first; it is
    read at each call, so a test can reorder it as a user switching tabs would."""
    cdp = EdgeCDP("http://127.0.0.1:9222")
    cdp._browser = FakeBrowser(pages)
    cdp._pw = object()
    order = shown if shown is not None else []

    async def recent() -> list[str]:
        return [f"t{id(p)}" for p in order]

    async def target_id(page: Any) -> str:
        return f"t{id(page)}"

    cdp._recent_tabs = recent  # type: ignore[method-assign]
    cdp._target_id = target_id  # type: ignore[method-assign]
    return cdp


async def test_stays_on_the_original_tab_when_an_ad_popup_opens() -> None:
    tv, ad = FakePage("https://shows.example/#/tv/1"), FakePage("https://casino.example/")
    cdp = cdp_with([tv, ad])
    assert await cdp._page() is tv  # oldest web page, not the newest one
    ctx = cdp._browser.contexts[0]
    ctx.pages.append(FakePage("https://another-ad.example/"))
    assert await cdp._page() is tv  # and it stays there


async def test_prefers_a_media_tab_over_other_tabs() -> None:
    other, yt = FakePage("https://shows.example/"), FakePage("https://www.youtube.com/watch?v=1")
    assert await cdp_with([other, yt])._page() is yt


async def test_popups_opened_by_the_tracked_tab_are_closed() -> None:
    tv = FakePage("https://shows.example/")
    cdp = cdp_with([tv])
    await cdp._page()
    popup = FakePage("https://casino.example/")
    tv.handlers["popup"](popup)
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert popup.closed and not tv.closed


async def test_reselects_when_the_tracked_tab_is_closed() -> None:
    a, b = FakePage("https://a.example/"), FakePage("https://b.example/")
    cdp = cdp_with([a, b])
    assert await cdp._page() is a
    a.closed = True
    assert await cdp._page() is b


class FakeFrame:
    def __init__(self, result: Any = None, hang: bool = False, fail: bool = False) -> None:
        self._result, self._hang, self._fail = result, hang, fail

    async def evaluate(self, js: str, arg: Any = None) -> Any:
        if self._hang:
            await asyncio.sleep(3600)  # a frame whose script context never becomes ready
        if self._fail:
            raise RuntimeError("frame detached")
        return self._result


async def test_a_stuck_child_frame_cannot_stall_the_command() -> None:
    page = type("P", (), {})()
    page.frames = [FakeFrame(None), FakeFrame(hang=True), FakeFrame(fail=True), FakeFrame(True)]
    started = asyncio.get_running_loop().time()
    assert await _first_in_frames(page, "() => 1", frame_timeout_s=0.05) is True
    assert asyncio.get_running_loop().time() - started < 1


async def test_a_stuck_frame_cannot_stall_a_click_on_words() -> None:
    page = FakePage("https://a.example/")
    page.frames = [FakeFrame(hang=True), FakeFrame(None)]  # type: ignore[attr-defined]
    started = asyncio.get_running_loop().time()
    clicked = await cdp_with([page]).click_text("skip intro")
    assert (clicked.ok, clicked.fallback_reason) == (False, "text_not_found")
    assert asyncio.get_running_loop().time() - started < 4


class FakeLocator:
    def __init__(self, count: int | None) -> None:
        self._count = count  # None = the frame never answers

    async def count(self) -> int:
        if self._count is None:
            await asyncio.sleep(3600)
        return self._count or 0


async def test_locator_count_on_a_dead_frame_is_zero_not_a_hang() -> None:
    assert await _safe_count(FakeLocator(None), timeout_s=0.05) == 0
    assert await _safe_count(FakeLocator(2), timeout_s=0.05) == 2


@pytest.mark.parametrize(
    ("start", "target", "blocked"),
    [
        ("https://shows.example/#/tv/1", "https://shows.example/#/tv/2", False),
        ("https://shows.example/a", "https://shows.example/b?x=1", False),
        ("https://shows.example/", "https://casino.example/", True),
        ("https://www.youtube.com/results", "https://www.youtube.com/watch?v=1", False),
        ("https://shows.example/", "about:blank", False),
        ("https://shows.example/", "data:text/html,hi", False),
        ("https://shows.example/", "https://shows.example.evil.example/", True),
    ],
)
def test_navigation_rule(start: str, target: str, blocked: bool) -> None:
    assert blocks_navigation(start, target) is blocked


# ---- follow the tab on the TV, not the first one (switching tabs by hand or with the touchpad)


class ShownPage(FakePage):
    def __init__(self, url: str) -> None:
        super().__init__(url)
        self.context: Any = None
        self.fronted = 0

    async def bring_to_front(self) -> None:
        self.fronted += 1


async def test_commands_follow_the_tab_the_user_switched_to() -> None:
    first, second = ShownPage("https://www.youtube.com/watch?v=1"), ShownPage("https://b.example/")
    shown = [first, second]
    cdp = cdp_with([first, second], shown)
    assert await cdp._page() is first
    shown.reverse()  # the user clicked the other tab
    assert await cdp._page() is second
    assert cdp._page_ref is second  # and its popups are watched from now on
    assert "popup" in second.handlers


async def test_the_tab_on_screen_beats_a_media_tab_in_the_background() -> None:
    yt, docs = ShownPage("https://www.youtube.com/watch?v=1"), ShownPage("https://docs.example/")
    assert await cdp_with([yt, docs], [docs, yt])._page() is docs


async def test_keeps_the_tab_it_had_when_edge_cannot_say() -> None:
    a, b = ShownPage("https://a.example/"), ShownPage("https://b.example/")
    shown = [a, b]
    cdp = cdp_with([a, b], shown)
    assert await cdp._page() is a
    shown.clear()  # /json/list failed
    assert await cdp._page() is a


async def test_a_popup_being_judged_is_never_the_tab_we_control() -> None:
    tv = ShownPage("https://shows.example/")
    shown: list[FakePage] = [tv]
    cdp = cdp_with([tv], shown)
    await cdp._page()
    ad = ShownPage("https://casino.example/")
    cdp._browser.contexts[0].pages.append(ad)
    shown.insert(0, ad)  # Edge shows the ad tab for a moment
    cdp._judging.add(id(ad))
    assert await cdp._page() is tv


class TabContext:
    def __init__(self, pages: list[Any]) -> None:
        self.pages = pages

    async def new_page(self) -> Any:
        fresh = GotoPage()
        fresh.context = self
        self.pages.append(fresh)
        return fresh


class GotoPage(ShownPage):
    def __init__(self, url: str = "about:blank") -> None:
        super().__init__(url)
        self.visited: list[str] = []

    async def goto(self, url: str, **_: Any) -> None:
        self.visited.append(url)
        self.url = url


async def test_duplicate_tab_opens_the_same_page_and_shows_it() -> None:
    page = GotoPage("https://www.youtube.com/watch?v=abc")
    ctx = TabContext([page])
    page.context = ctx
    cdp = cdp_with([], [page])
    cdp._browser.contexts = [ctx]
    result = await cdp.browser_action("duplicate_tab")
    assert result.ok and len(ctx.pages) == 2
    copy = ctx.pages[1]
    assert copy.visited == ["https://www.youtube.com/watch?v=abc"] and copy.fronted == 1
    assert cdp._page_ref is copy


# ---------------------------------------------------------------- child-frame player probing


def test_ad_and_sign_in_frames_are_never_probed_for_a_player() -> None:
    from executors.edge_cdp import _frame_worth_probing

    assert _frame_worth_probing("https://player.vimeo.com/video/1")
    assert _frame_worth_probing("https://www.youtube-nocookie.com/embed/x")
    for url in (
        "about:blank",
        "https://googleads.g.doubleclick.net/pagead/ads",
        "https://imasdk.googleapis.com/js/core/bridge.html",
        "https://accounts.google.com/ServiceLogin",
        "https://tpc.googlesyndication.com/safeframe/1",
        "chrome-error://chromewebdata/",
    ):
        assert not _frame_worth_probing(url), url


async def test_frames_are_probed_together_and_a_stuck_frame_does_not_hold_the_rest() -> None:
    """Five frames at once must take about one probe, not five; a frame without a script context
    (an ad frame still loading) times out quietly and the player's frame still answers."""
    import asyncio
    import time

    from executors import edge_cdp
    from executors.edge_cdp import _frame_video_state

    class Frame:
        def __init__(self, url: str, answer: object, delay: float = 0.0) -> None:
            self.url, self.answer, self.delay = url, answer, delay

        async def evaluate(self, _js: str) -> object:
            await asyncio.sleep(self.delay)
            return self.answer

    class Page:
        def __init__(self, frames: list[Frame]) -> None:
            self.frames = frames

    player = {"is_playing": True, "position_s": 12.0, "duration_s": 300.0}
    page = Page(
        [
            Frame("https://site.example/watch", None),  # the main frame is skipped
            Frame("https://ads.example/a", None, delay=10.0),  # never answers
            Frame("https://ads.example/b", {"is_playing": False, "position_s": 0, "duration_s": 0}),
            Frame("https://ads.example/c", None, delay=10.0),
            Frame("https://player.example/embed", player, delay=0.05),
            Frame("https://googleads.g.doubleclick.net/x", player),  # skipped: never asked
        ]
    )
    edge_cdp.FRAME_PROBE_TIMEOUT_S = 0.3
    try:
        started = time.monotonic()
        assert await _frame_video_state(page) == player
        assert time.monotonic() - started < 1.0
    finally:
        edge_cdp.FRAME_PROBE_TIMEOUT_S = 1.5


async def test_without_a_player_frame_the_snapshot_keeps_the_main_frame_data() -> None:
    from executors.edge_cdp import _frame_video_state

    class Frame:
        def __init__(self, url: str) -> None:
            self.url = url

        async def evaluate(self, _js: str) -> object:
            return None

    class Page:
        frames = [Frame("https://site.example/"), Frame("https://other.example/widget")]

    assert await _frame_video_state(Page()) is None


# ---- a tab whose page is busy (heavy script, "page unresponsive") must not stall everything


class StuckContext:
    """new_cdp_session for a busy tab never returns: Playwright waits for its renderer."""

    def __init__(self, stuck: set[int]) -> None:
        self.stuck = stuck
        self.sessions = 0

    async def new_cdp_session(self, page: Any) -> Any:
        self.sessions += 1
        if id(page) in self.stuck:
            await asyncio.sleep(3600)
        target = f"t{id(page)}"

        class Session:
            async def send(self, method: str) -> Any:
                return {"targetInfo": {"targetId": target}}

            async def detach(self) -> None:
                return None

        return Session()


def cdp_over_real_lookup(
    pages: list[ShownPage], shown: list[ShownPage], stuck: list[ShownPage]
) -> tuple[EdgeCDP, StuckContext]:
    """Like cdp_with, but tab ids come from the real _target_id over a context that hangs."""
    ctx = StuckContext({id(p) for p in stuck})
    for p in pages:
        p.context = ctx
    cdp = cdp_with(pages, shown)
    del cdp._target_id  # back to the real lookup

    async def recent() -> list[str]:
        cdp._listed_urls = {f"t{id(p)}": p.url for p in shown}
        return [f"t{id(p)}" for p in shown]

    cdp._recent_tabs = recent  # type: ignore[method-assign]
    return cdp, ctx


@pytest.fixture
def quick_lookups(monkeypatch: pytest.MonkeyPatch) -> None:
    from executors import edge_cdp

    monkeypatch.setattr(edge_cdp, "TARGET_ID_TIMEOUT_S", 0.05)


@pytest.mark.usefixtures("quick_lookups")
async def test_a_busy_background_tab_cannot_stall_finding_the_tv_tab() -> None:
    tv, busy = ShownPage("https://www.youtube.com/watch?v=1"), ShownPage("https://ads.example/")
    cdp, _ = cdp_over_real_lookup([tv, busy], [tv, busy], stuck=[busy])
    started = asyncio.get_running_loop().time()
    assert await asyncio.wait_for(cdp._page(), 2) is tv
    assert asyncio.get_running_loop().time() - started < 1


@pytest.mark.usefixtures("quick_lookups")
async def test_a_busy_tab_on_screen_is_still_the_tv_tab() -> None:
    """Edge shows the busy tab: it is found by its address, not swapped for another tab."""
    busy, other = ShownPage("https://shows.example/watch/1"), ShownPage("https://b.example/")
    cdp, _ = cdp_over_real_lookup([other, busy], [busy, other], stuck=[busy])
    assert await asyncio.wait_for(cdp._page(), 2) is busy


@pytest.mark.usefixtures("quick_lookups")
async def test_a_busy_tab_is_asked_once_not_on_every_poll() -> None:
    tv, busy = ShownPage("https://a.example/"), ShownPage("https://ads.example/")
    cdp, ctx = cdp_over_real_lookup([tv, busy], [tv, busy], stuck=[busy])
    for _ in range(5):
        assert await asyncio.wait_for(cdp._page(), 2) is tv
    assert ctx.sessions == 2  # one lookup per tab; the busy one is still in flight, not repeated


async def test_connecting_to_edge_has_a_deadline() -> None:
    """Playwright attaches to every tab on connect; a busy tab made that wait 180 s per try."""
    from executors import edge_cdp

    seen: dict[str, Any] = {}

    class Chromium:
        async def connect_over_cdp(self, url: str, **kw: Any) -> Any:
            seen.update(kw)
            return FakeBrowser([])

    cdp = EdgeCDP("http://127.0.0.1:9222")
    cdp._pw = type("PW", (), {"chromium": Chromium()})()
    await cdp._connect()
    assert seen.get("timeout") == edge_cdp.CONNECT_TIMEOUT_MS


# ---- a tab the user opened by hand (touchpad, a bookmark) must become the TV tab


@pytest.mark.usefixtures("quick_lookups")
async def test_a_busy_new_tab_whose_address_lags_is_still_the_tv_tab() -> None:
    """The user opened a tab and a bookmark in it (YouTube Music). Edge lists it first, at its
    new address; the page is too busy loading to answer and its address here still says the
    new-tab page. It used to fall through to the previous tab, so fullscreen went there."""
    old, new = ShownPage("https://www.youtube.com/watch?v=1"), ShownPage("edge://newtab/")
    cdp, _ = cdp_over_real_lookup([old, new], [new, old], stuck=[new])

    async def recent() -> list[str]:
        cdp._listed_urls = {f"t{id(new)}": "https://music.youtube.com/", f"t{id(old)}": old.url}
        return [f"t{id(new)}", f"t{id(old)}"]

    cdp._recent_tabs = recent  # type: ignore[method-assign]
    cdp._adopt(old)  # we were controlling the old tab
    assert await asyncio.wait_for(cdp._page(), 2) is new


@pytest.mark.usefixtures("quick_lookups")
async def test_a_tab_edge_shows_but_we_do_not_drive_is_skipped() -> None:
    """Every tab answered and the first listed one is none of them (Edge's own UI)."""
    tv, other = ShownPage("https://www.youtube.com/watch?v=1"), ShownPage("https://b.example/")
    cdp, _ = cdp_over_real_lookup([tv, other], [tv, other], stuck=[])

    async def recent() -> list[str]:
        cdp._listed_urls = {"edge-ui": "edge://settings/", f"t{id(tv)}": tv.url}
        return ["edge-ui", f"t{id(tv)}", f"t{id(other)}"]

    cdp._recent_tabs = recent  # type: ignore[method-assign]
    assert await asyncio.wait_for(cdp._page(), 2) is tv


async def test_a_new_tab_is_looked_up_as_it_opens() -> None:
    """Looked up while it is still blank and answers at once, not later mid-load."""
    tv = ShownPage("https://www.youtube.com/watch?v=1")
    ctx = StuckContext(set())
    handlers: dict[str, Any] = {}
    ctx.on = lambda event, fn: handlers.__setitem__(event, fn)  # type: ignore[attr-defined]
    ctx.pages = [tv]  # type: ignore[attr-defined]
    tv.context = ctx
    cdp = EdgeCDP("http://127.0.0.1:9222")
    cdp._watch(ctx)
    fresh = ShownPage("about:blank")
    fresh.context = ctx
    handlers["page"](fresh)
    await asyncio.sleep(0.01)
    assert ctx.sessions == 2  # the open tab and the new one, before anyone asked
    assert await cdp._target_id(fresh) == f"t{id(fresh)}"


async def test_a_reused_object_id_never_reads_a_closed_tabs_target() -> None:
    """Python may give a new tab's object the id of a closed one; its cached id must not stick."""
    closed, fresh = ShownPage("https://a.example/"), ShownPage("https://b.example/")
    ctx = StuckContext(set())
    fresh.context = ctx
    cdp = EdgeCDP("http://127.0.0.1:9222")
    cdp._target_ids[id(fresh)] = (closed, "the-closed-tab")  # as if fresh reused closed's id
    assert await cdp._target_id(fresh) == f"t{id(fresh)}"


async def test_a_page_loaded_into_the_tv_tab_is_put_on_screen() -> None:
    """The Saved page's apps and saved pages load into the TV tab: it must be the one shown."""
    tv = ShownPage("https://www.youtube.com/watch?v=1")

    async def goto(url: str, **_: Any) -> None:
        tv.url = url

    tv.goto = goto  # type: ignore[attr-defined]
    tv.context = TabContext([tv])
    cdp = cdp_with([tv], [tv])
    assert (await cdp.open_saved("https://www.bbc.co.uk/iplayer")).ok
    assert (await cdp.navigate("https://www.netflix.com/")).ok
    assert tv.fronted == 2


async def test_back_gives_up_on_a_frozen_page(monkeypatch: pytest.MonkeyPatch) -> None:
    from executors import edge_cdp

    monkeypatch.setattr(edge_cdp, "HISTORY_TIMEOUT_S", 0.05)
    page = GotoPage("https://example.com/")

    class Frozen(TabContext):
        async def new_cdp_session(self, _page: Any) -> Any:
            await asyncio.sleep(60)

    page.context = Frozen([page])
    cdp = cdp_with([], [page])
    cdp._browser.contexts = [page.context]
    async with asyncio.timeout(5):
        result = await cdp.browser_action("back")
    assert not result.ok and "isn't answering" in (result.error or "")


async def test_opening_a_site_never_costs_anyone_the_film_they_are_in(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from executors import edge_cdp
    from executors.base import BrowserSnapshot

    ran: list[str] = []

    async def first(_page: Any, js: str, **_: Any) -> bool:
        ran.append(js)
        return True

    monkeypatch.setattr(edge_cdp, "_first_in_frames", first)
    pause = edge_cdp.ALLOWLISTED_JS["pause"]

    async def open_netflix(
        film: BrowserSnapshot,
        *more: GotoPage,
        at: str = "https://www.youtube.com/watch?v=dune",
        to_search: bool = False,
    ) -> tuple[GotoPage, TabContext, EdgeCDP]:
        tv = GotoPage(at)
        ctx = TabContext([tv, *more])
        for page in ctx.pages:
            page.context = ctx
        cdp = cdp_with([], [tv])
        cdp._browser.contexts = [ctx]

        async def snapshot() -> BrowserSnapshot:
            return film

        cdp.snapshot = snapshot  # type: ignore[method-assign]
        ran.clear()
        assert (await cdp.navigate("https://www.netflix.com/", to_search=to_search)).ok
        return tv, ctx, cdp

    playing = BrowserSnapshot(is_playing=True, duration_s=6000)
    paused = BrowserSnapshot(is_playing=False, duration_s=6000)

    tv, ctx, cdp = await open_netflix(playing)
    assert tv.visited == [] and ran == [pause] and len(ctx.pages) == 2
    assert ctx.pages[1].visited == ["https://www.netflix.com/"] and cdp._page_ref is ctx.pages[1]

    tv, ctx, cdp = await open_netflix(paused)
    assert tv.visited == [] and ran == [] and len(ctx.pages) == 2

    there = GotoPage("https://www.netflix.com/browse")  # open already: that tab comes on screen
    tv, ctx, cdp = await open_netflix(playing, there)
    assert tv.visited == there.visited == [] and there.fronted == 1 and cdp._page_ref is there

    tv, ctx, _ = await open_netflix(BrowserSnapshot())  # nothing to lose
    assert tv.visited == ["https://www.netflix.com/"] and len(ctx.pages) == 1

    # a search follows: its front page, not the film that is open there
    there = GotoPage("https://www.netflix.com/watch/1")
    tv, ctx, _ = await open_netflix(BrowserSnapshot(), there, to_search=True)
    assert there.fronted == 0 and tv.visited == ["https://www.netflix.com/"]

    # asked for twice: it stays in this tab, and does not flip to the other one
    there = GotoPage("https://www.netflix.com/watch/1")
    tv, ctx, _ = await open_netflix(
        BrowserSnapshot(), there, at="https://www.netflix.com/search?q=dune"
    )
    assert there.fronted == 0 and tv.visited == ["https://www.netflix.com/"]

    # a preview on its front page, or music that plays there, goes on
    tv, ctx, _ = await open_netflix(playing, at="https://www.netflix.com/browse")
    assert tv.visited == [] and ran == [] and len(ctx.pages) == 1


# ---- a tab Playwright was never told about (Edge had its new-tab page ready, out of sight)


class ToldBrowser(FakeBrowser):
    """A connection that also answers Target.getTargets, as Edge's browser session does."""

    def __init__(self, pages: list[Any], targets: list[dict[str, Any]]) -> None:
        super().__init__(pages)
        self.targets, self.closed = targets, False

    async def new_browser_cdp_session(self) -> Any:
        browser = self

        class Session:
            async def send(self, method: str) -> Any:
                assert method == "Target.getTargets"
                return {"targetInfos": browser.targets}

            async def detach(self) -> None:
                return None

        return Session()

    async def close(self) -> None:
        self.closed = True


def missed_tab(attached: bool) -> tuple[EdgeCDP, FakePage, FakePage, list[ToldBrowser]]:
    """Edge shows `new`; our connection knows only `old`. A fresh connection knows both."""
    old, new = FakePage("https://www.youtube.com/watch?v=1"), FakePage("https://www.youtube.com/2")
    cdp = cdp_with([old], [new, old])
    targets = [{"targetId": f"t{id(new)}", "type": "page", "attached": attached}]
    first, fresh = ToldBrowser([old], targets), ToldBrowser([old, new], targets)
    cdp._browser = first
    made: list[ToldBrowser] = []

    async def recent() -> list[str]:
        cdp._listed_urls = {f"t{id(p)}": p.url for p in (new, old)}
        return [f"t{id(new)}", f"t{id(old)}"]

    async def connect() -> Any:
        made.append(fresh)
        return fresh

    cdp._recent_tabs = recent  # type: ignore[method-assign]
    cdp._open_connection = connect  # type: ignore[method-assign]
    return cdp, old, new, made


async def test_a_tab_playwright_never_heard_of_is_fetched_with_a_new_connection() -> None:
    cdp, old, new, made = missed_tab(attached=False)
    cdp._adopt(old)
    assert await cdp._page() is new
    assert await cdp._page() is new and len(made) == 1  # once, not at every look


async def test_an_ads_tab_that_is_still_being_announced_is_not_fetched() -> None:
    """Edge lists an advert's tab before Playwright tells us of it. That one is attached: wait
    for the news and judge it, instead of taking it for the user's."""
    cdp, old, _new, made = missed_tab(attached=True)
    cdp._adopt(old)
    assert await cdp._page() is old and not made


async def test_popups_of_the_old_tab_are_still_judged_after_a_new_connection() -> None:
    cdp, old, new, _made = missed_tab(attached=False)
    cdp._adopt(old)
    assert await cdp._page() is new
    popup = FakePage("https://casino.example/")
    old.handlers["popup"](popup)
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert popup.closed


async def test_the_wrong_tab_is_left_alone_when_the_shown_one_cannot_be_reached() -> None:
    cdp, old, _new, _made = missed_tab(attached=False)
    cdp._adopt(old)

    async def refuse() -> Any:
        raise TimeoutError

    cdp._open_connection = refuse  # type: ignore[method-assign]
    result = await cdp.fullscreen_dom()
    assert not result.ok and "tab" in (result.error or "")


async def test_a_tab_no_connection_can_drive_does_not_reconnect_forever() -> None:
    cdp, old, new, made = missed_tab(attached=False)
    cdp._adopt(old)
    fresh_context = [old]

    async def connect() -> Any:
        made.append(ToldBrowser(fresh_context, cdp._browser.targets))
        return made[-1]

    cdp._open_connection = connect  # type: ignore[method-assign]
    for _ in range(3):
        assert await cdp._page() is not new
    assert len(made) == 1


@pytest.mark.usefixtures("quick_lookups")
async def test_a_new_connection_keeps_the_order_of_the_tabs() -> None:
    """It lists the tabs in any order; "previous tab" must still be the one opened before."""
    a, b, new = (ShownPage(f"https://{name}.example/") for name in ("a", "b", "new"))
    cdp, ctx = cdp_over_real_lookup([a, b], [new, b, a], stuck=[])
    new.context = ctx
    targets = [{"targetId": f"t{id(new)}", "type": "page", "attached": False}]
    cdp._browser = ToldBrowser([a, b], targets)

    async def connect() -> Any:
        return ToldBrowser([new, b, a], targets)

    cdp._open_connection = connect  # type: ignore[method-assign]
    assert await cdp._page() is new
    assert cdp._in_order(cdp._browser.contexts[0].pages) == [a, b, new]
