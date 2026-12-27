"""In-memory fakes of Browser / Screen / OSController for tests and --dry-run."""

from __future__ import annotations

import io
import time
from dataclasses import replace
from urllib.parse import urlsplit

from executors.base import (
    ActionResult,
    BrowserSnapshot,
    MediaCommand,
    MediaKey,
    PowerAction,
    Screenshot,
)
from executors.page_items import ITEM_NOT_FOUND, NO_MEDIA, NO_SEARCH_BAR, Candidate, pick_item
from media_sessions import AppCommand, AppMedia


def blank_png(width: int = 1920, height: int = 1080) -> bytes:
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (width, height), (20, 20, 20)).save(buf, format="PNG")
    return buf.getvalue()


class FakeBrowser:
    """Scriptable browser. Set *_ok flags / failure reasons to exercise each tier."""

    def __init__(self) -> None:
        self.snap = BrowserSnapshot(url="https://www.youtube.com/", title="YouTube")
        self.calls: list[str] = []
        self.speed = 1.0
        self.items: list[str] = []  # clickable things "on the page", in DOM order
        self.wakes = 0  # times the player controls were woken (mouse wiggle)
        self.search_bar = True  # the page has a search bar
        self.visible_text: set[str] = set()  # words click_text can find on the page
        self.subtitle_dom_fail = False  # no usable subtitles control in the DOM
        self.no_media = False  # the tab has no video or audio element (media_command fails)
        # failure scripting
        self.dom_fail_reason: str | None = None  # applies to click/fullscreen/close_ad dom tier
        self.js_ok = False
        self.search_ok = True
        self.playing_after_search = True
        self.park_spot: tuple[int, int] | None = (960, 800)
        self.can_seek = True  # a media element exists on the page
        self.fail_verify_times = 0  # number of play commands that do not take effect
        # the tab list (the phone's Browse tab), the one on screen first: that is the snapshot
        self.tab_id = "T1"
        self.tabs_made = 3
        self.closed_titles: list[tuple[str, str]] = []
        self.other_tabs: list[dict[str, str]] = [
            {"id": "T2", "url": "https://music.youtube.com/", "title": "YouTube Music"},
            {"id": "T3", "url": "https://www.netflix.com/browse", "title": "Netflix"},
        ]

    def _log(self, name: str) -> None:
        self.calls.append(name)

    async def tab_list(self) -> list[dict[str, str]]:
        shown = {"id": self.tab_id, "url": self.snap.url, "title": self.snap.title}
        return [shown, *self.other_tabs]

    async def activate_tab(self, tab_id: str) -> ActionResult:
        self._log(f"activate_tab:{tab_id}")
        tabs = await self.tab_list()
        found = next((t for t in tabs if t["id"] == tab_id), None)
        if found is None:
            return ActionResult(False, "dom", "That tab is no longer open.", "no_tab")
        if tab_id != self.tab_id:
            self._show(found, [t for t in tabs if t["id"] != tab_id])
        return ActionResult(True, "dom")

    def _show(self, tab: dict[str, str], others: list[dict[str, str]]) -> None:
        self.tab_id, self.other_tabs = tab["id"], others
        self.snap = self.snap.model_copy(update={"url": tab["url"], "title": tab["title"]})

    async def open_tab(self, url: str) -> ActionResult:
        self._log(f"open_tab:{url}")
        tabs = await self.tab_list()
        self.tabs_made += 1
        title = next((t for u, t in self.closed_titles if u == url), url)
        self._show({"id": f"T{self.tabs_made}", "url": url, "title": title}, tabs)
        return ActionResult(True, "dom")

    async def close_tab_by_id(self, tab_id: str) -> ActionResult:
        self._log(f"close_tab:{tab_id}")
        tabs = await self.tab_list()
        self.closed_titles = [(t["url"], t["title"]) for t in tabs if t["id"] == tab_id]
        self.other_tabs = [t for t in self.other_tabs if t["id"] != tab_id]
        if tab_id == self.tab_id and self.other_tabs:  # the next one comes on screen
            self._show(self.other_tabs[0], self.other_tabs[1:])
        return ActionResult(True, "dom")

    async def navigate(self, url: str, *, to_search: bool = False) -> ActionResult:
        self._log(f"navigate:{url}")
        self.snap = self.snap.model_copy(update={"url": url})
        return ActionResult(True, "dom")

    async def search_and_play(self, query: str, source: str, *, play: bool = True) -> ActionResult:
        self._log(f"search_and_play:{source}:{query}" if play else f"search:{source}:{query}")
        if not self.search_ok:
            return ActionResult(False, "dom", "no result", "selector_timeout")
        site = "music.youtube.com" if source == "ytmusic" else "www.youtube.com"
        self.snap = self.snap.model_copy(update={"url": f"https://{site}/"})
        if not play:
            self.snap = self.snap.model_copy(
                update={"title": query, "source": "ytmusic" if source == "ytmusic" else "youtube"}
            )
            return ActionResult(True, "dom")
        self.snap = self.snap.model_copy(
            update={
                "title": query,
                "source": "ytmusic" if source == "ytmusic" else "youtube",
                "is_playing": self.playing_after_search,
            }
        )
        return ActionResult(True, "dom")

    async def list_items(self, limit: int = 40) -> list[Candidate]:
        return [Candidate(i, t) for i, t in enumerate(self.items[:limit])]

    async def click_item(
        self,
        *,
        index: int | None = None,
        text: str | None = None,
        episode: int | None = None,
        result: int | None = None,
    ) -> ActionResult:
        picked = {"index": index, "text": text, "episode": episode, "result": result}
        key, value = next((k, v) for k, v in picked.items() if v is not None)
        self._log(f"click_item:{key}={value}")
        if (
            self.items
            and pick_item(
                await self.list_items(), index=index, text=text, episode=episode, result=result
            )
            is None
        ):
            return ActionResult(False, "dom", ITEM_NOT_FOUND, "item_not_found")
        self.snap = self.snap.model_copy(update={"is_playing": True})
        return ActionResult(True, "dom")

    async def wake_controls(self) -> None:
        self.wakes += 1

    async def settle_fullscreen(self) -> tuple[int, int] | None:
        self._log("settle_fullscreen")
        return self.park_spot

    async def set_subtitles(self, state: str, lang: str) -> ActionResult:
        self._log(f"subtitles:{state}:{lang}")
        if self.subtitle_dom_fail:
            return ActionResult(False, "dom", "no subtitles control found", "no_subtitle_control")
        return ActionResult(True, "dom")

    async def open_saved(self, url: str) -> ActionResult:
        self._log(f"open_saved:{url}")
        self.snap = self.snap.model_copy(update={"url": url})
        return ActionResult(True, "dom")

    async def click_text(self, text: str) -> ActionResult:
        self._log(f"click_text:{text}")
        if text.lower() not in self.visible_text:
            return ActionResult(
                False, "dom", f"I can't see '{text}' on the page.", "text_not_found"
            )
        return ActionResult(True, "dom")

    async def open_search_tab(self, query: str, engine: str = "bing") -> ActionResult:
        self._log(
            f"open_search_tab:{query}" if engine == "bing" else f"open_search_tab:{engine}:{query}"
        )
        self.snap = self.snap.model_copy(
            update={"url": f"https://www.bing.com/search?q={query}", "title": f"{query} - Search"}
        )
        return ActionResult(True, "dom")

    async def page_search(self, query: str) -> ActionResult:
        self._log(f"page_search:{query}")
        if not self.search_bar:
            return ActionResult(False, "dom", NO_SEARCH_BAR, "no_search_bar")
        return ActionResult(True, "dom")

    async def click_selector(self, selector: str, timeout_ms: int) -> ActionResult:
        self._log(f"click_selector:{selector}")
        if self.dom_fail_reason:
            return ActionResult(False, "dom", "click failed", self.dom_fail_reason)
        return ActionResult(True, "dom")

    async def media_command(self, cmd: MediaCommand) -> ActionResult:
        self._log(f"media:{cmd}")
        if self.no_media:
            return ActionResult(False, "dom", NO_MEDIA, "no_media")
        if cmd in ("play", "pause", "play_pause"):
            if self.fail_verify_times > 0:
                self.fail_verify_times -= 1
                return ActionResult(True, "dom")  # reported ok but had no effect
            playing = {"play": True, "pause": False}.get(cmd, not bool(self.snap.is_playing))
            self.snap = self.snap.model_copy(update={"is_playing": playing})
        return ActionResult(True, "dom")

    async def seek(self, delta_s: int) -> ActionResult:
        self._log(f"seek:{delta_s}")
        if self.no_media:
            return ActionResult(False, "dom", NO_MEDIA, "no_media")
        return ActionResult(True, "dom")

    async def seek_to(self, position_s: float) -> ActionResult:
        self._log(f"seek_to:{position_s:g}")
        if not self.can_seek:
            return ActionResult(False, "dom", "no media element", "no_media")
        self.snap = self.snap.model_copy(update={"position_s": position_s})
        return ActionResult(True, "dom")

    async def set_speed(
        self, rate: float | None = None, delta: float | None = None
    ) -> ActionResult:
        self._log(f"speed:{rate if rate is not None else f'{delta or 0:+g}'}")
        if self.no_media:
            return ActionResult(False, "dom", NO_MEDIA, "no_media")
        self.speed = max(0.25, min(4.0, rate if rate is not None else self.speed + (delta or 0)))
        return ActionResult(True, "dom", observed={"rate": self.speed})

    async def browser_action(self, action: str) -> ActionResult:
        self._log(f"browser_nav:{action}")
        return ActionResult(True, "dom")

    async def close_tab(self) -> ActionResult:
        self._log("close_tab")
        self.snap = self.snap.model_copy(update={"tab_count": max(0, self.snap.tab_count - 1)})
        return ActionResult(True, "dom")

    async def close_ad_dom(self) -> ActionResult:
        self._log("close_ad_dom")
        if self.dom_fail_reason:
            return ActionResult(False, "dom", "skip button not found", self.dom_fail_reason)
        self.snap = self.snap.model_copy(update={"ad_showing": False})
        return ActionResult(True, "dom")

    async def close_ad_js(self) -> ActionResult:
        self._log("close_ad_js")
        if not self.js_ok:
            return ActionResult(False, "js", "js could not skip", "cross_origin_iframe")
        self.snap = self.snap.model_copy(update={"ad_showing": False})
        return ActionResult(True, "js")

    async def fullscreen_dom(self) -> ActionResult:
        self._log("fullscreen_dom")
        if self.dom_fail_reason:
            return ActionResult(False, "dom", "fullscreen button blocked", self.dom_fail_reason)
        self.snap = self.snap.model_copy(update={"is_fullscreen": True})
        return ActionResult(True, "dom")

    async def fullscreen_js(self) -> ActionResult:
        self._log("fullscreen_js")
        if not self.js_ok:
            return ActionResult(False, "js", "requestFullscreen rejected", "no_user_gesture")
        self.snap = self.snap.model_copy(update={"is_fullscreen": True})
        return ActionResult(True, "js")

    async def eval_allowlisted(self, name: str) -> ActionResult:
        self._log(f"eval:{name}")
        return ActionResult(True, "js")

    async def snapshot(self) -> BrowserSnapshot:
        return self.snap

    async def refocus(self) -> None:
        self._log("refocus")

    async def reload(self) -> None:
        self._log("reload")

    async def dismiss_overlays(self) -> None:
        self._log("dismiss_overlays")
        self.snap = self.snap.model_copy(update={"ad_showing": False})

    def apply_vision_click(self) -> None:
        """Called by FakeOS.click: a real click at the grounded point had its effect."""
        self.snap = self.snap.model_copy(update={"is_fullscreen": True, "ad_showing": False})


NOTHING_HERE = ActionResult(False, "dom", NO_MEDIA, "no_media")


class PracticeBrowser(FakeBrowser):
    """What `--dry-run` shows: a film with a length, whose clock runs while it plays."""

    LENGTH_S = 42 * 60.0
    UP_NEXT = ("Rainy night drive", "Slow Sunday mix", "City lights at dusk")

    def __init__(self) -> None:
        super().__init__()
        self._title = self.snap.title
        self._since = time.monotonic()
        self._pages: dict[str, BrowserSnapshot] = {}  # what each tab was doing when it was left
        self._closed: dict[str, BrowserSnapshot] = {}  # ...and those that are shut

    def _show(self, tab: dict[str, str], others: list[dict[str, str]]) -> None:
        self._pages[self.tab_id] = self.snap
        super()._show(tab, others)
        page = self._pages.get(tab["id"], BrowserSnapshot(url=tab["url"], title=tab["title"]))
        self.snap = page.model_copy(update={"tab_count": len(others) + 1})
        self._title = self.snap.title  # it goes on where it was

    async def close_tab_by_id(self, tab_id: str) -> ActionResult:
        page = self.snap if tab_id == self.tab_id else self._pages.get(tab_id)
        if page is not None:
            self._closed[page.url] = page.model_copy(update={"is_playing": False})
        return await super().close_tab_by_id(tab_id)

    async def open_tab(self, url: str) -> ActionResult:
        done = await super().open_tab(url)
        if (page := self._closed.pop(url, None)) is not None:  # brought back: as it was left
            self.snap = page.model_copy(update={"tab_count": self.snap.tab_count})
            self._title = self.snap.title
        return done

    async def navigate(self, url: str, *, to_search: bool = False) -> ActionResult:
        host = (urlsplit(url).hostname or url).removeprefix("www.")
        if urlsplit(url).path in ("", "/"):  # as the real one does (edge_cdp.py)
            film = bool(self.snap.is_playing or self.snap.duration_s)
            there = [t["id"] for t in self.other_tabs if host in t["url"]]
            if to_search or (not film and host in self.snap.url):
                there = []
            if film:
                self.snap = self.snap.model_copy(update={"is_playing": False})
                if not there:
                    await self.browser_action("new_tab")
            if there:
                return await self.activate_tab(there[0])
        name = host.split(".")[-2] if "." in host else host
        title = "YouTube" if name == "youtube" else name.capitalize()
        self.snap = BrowserSnapshot(title=title, tab_count=self.snap.tab_count)
        return await super().navigate(url, to_search=to_search)

    async def media_command(self, cmd: MediaCommand) -> ActionResult:
        if not self._film() and (cmd == "pause" or not self.snap.url):
            return NOTHING_HERE  # (Play starts the practice film on any page)
        done = await super().media_command(cmd)
        if done.ok and cmd in ("next", "prev"):
            here = self.UP_NEXT.index(self.snap.title) if self.snap.title in self.UP_NEXT else -1
            title = self.UP_NEXT[(here + (1 if cmd == "next" else -1)) % len(self.UP_NEXT)]
            self.snap = self.snap.model_copy(update={"title": title, "is_playing": True})
        return done

    async def browser_action(self, action: str) -> ActionResult:
        tabs = await self.tab_list()
        if action == "new_tab":
            self.tabs_made += 1
            self._show({"id": f"T{self.tabs_made}", "url": "", "title": "New tab"}, tabs)
        elif action in ("next_tab", "prev_tab") and len(tabs) > 1:
            await self.activate_tab(tabs[1 if action == "next_tab" else -1]["id"])
        return await super().browser_action(action)

    async def close_tab(self) -> ActionResult:
        await self.close_tab_by_id(self.tab_id)
        return await super().close_tab()

    async def snapshot(self) -> BrowserSnapshot:
        now, was = time.monotonic(), self._since
        self._since = now
        if self.snap.title != self._title:  # something else: from the start
            self._title = self.snap.title
            self.snap = self.snap.model_copy(update={"position_s": 0.0})
        elif self.snap.is_playing:
            self._go_to(self.snap.position_s + now - was)
        if self.snap.is_playing and not self.snap.duration_s:
            self.snap = self.snap.model_copy(update={"duration_s": self.LENGTH_S})
        return self.snap

    def _go_to(self, position_s: float) -> None:
        end = self.snap.duration_s or self.LENGTH_S
        self.snap = self.snap.model_copy(update={"position_s": max(0.0, min(end, position_s))})

    def _film(self) -> bool:
        return bool(self.snap.is_playing or self.snap.duration_s)

    async def seek(self, delta_s: int) -> ActionResult:
        self.no_media = not self._film()
        result = await super().seek(delta_s)
        if result.ok:
            self._go_to(self.snap.position_s + delta_s)
        self.no_media = False  # (Play starts the practice film anywhere)
        return result

    async def seek_to(self, position_s: float) -> ActionResult:
        if not self._film():
            return NOTHING_HERE
        return await super().seek_to(position_s)

    async def set_speed(
        self, rate: float | None = None, delta: float | None = None
    ) -> ActionResult:
        return await super().set_speed(rate, delta) if self._film() else NOTHING_HERE

    async def set_subtitles(self, state: str, lang: str) -> ActionResult:
        return await super().set_subtitles(state, lang) if self._film() else NOTHING_HERE

    async def click_text(self, text: str) -> ActionResult:
        self.visible_text = {"next episode"} if self._film() else set()
        done = await super().click_text(text)
        if not done.ok:  # (a screenshot of the practice TV would show nothing either)
            return ActionResult(False, "dom", done.error, "item_not_found")
        await self.media_command("next")
        return done


class FakeScreen:
    def __init__(self, width: int = 1920, height: int = 1080, left: int = 0, top: int = 0) -> None:
        self._shot = Screenshot(blank_png(width, height), left, top, width, height)
        self.captures = 0

    def capture(self) -> Screenshot:
        self.captures += 1
        return self._shot


class FakeOS:
    def __init__(self, browser: FakeBrowser | None = None) -> None:
        self.browser = browser
        self.volume = 50
        self.muted = False
        self.clicks: list[tuple[int, int]] = []
        self.parked: list[tuple[int, int]] = []
        self.keys: list[str] = []
        self.pointer_log: list[tuple[object, ...]] = []
        self.pressed: list[tuple[str, tuple[str, ...]]] = []
        self.typed: list[str] = []
        self.display_slept = False
        self.awake = False
        self.power_log: list[str] = []
        self.shutdown_pending = False
        self.fail_volume = False  # Windows refuses to change the volume

    async def press_media_key(self, key: MediaKey) -> ActionResult:
        self.keys.append(key)
        if key == "vol_up":
            self.volume, self.muted = min(100, self.volume + 2), False  # as Windows does
        elif key == "vol_down":
            self.volume, self.muted = max(0, self.volume - 2), False
        elif key == "mute":
            self.muted = not self.muted
        return ActionResult(True, "os")

    async def set_volume(self, level: int) -> ActionResult:
        if self.fail_volume:
            return ActionResult(False, "os", "COMError")
        self.volume, self.muted = max(0, min(100, level)), False
        return ActionResult(True, "os")

    async def get_volume(self) -> tuple[int, bool]:
        return self.volume, self.muted

    async def click(self, x: int, y: int) -> ActionResult:
        self.clicks.append((x, y))
        if self.browser is not None:
            self.browser.apply_vision_click()
        return ActionResult(True, "os")

    async def key_combo(self, *keys: str) -> ActionResult:
        self.keys.append("+".join(keys))
        return ActionResult(True, "os")

    async def move_to(self, x: int, y: int) -> ActionResult:
        self.parked.append((x, y))
        return ActionResult(True, "os")

    async def move_rel(self, dx: int, dy: int) -> ActionResult:
        self.pointer_log.append(("move", dx, dy))
        return ActionResult(True, "os")

    async def scroll(self, notches: int) -> ActionResult:
        self.pointer_log.append(("scroll", notches))
        return ActionResult(True, "os")

    async def mouse_action(self, action: str) -> ActionResult:
        self.pointer_log.append(("action", action))
        return ActionResult(True, "os")

    async def press_key(self, key: str, mods: tuple[str, ...]) -> ActionResult:
        self.pressed.append((key, mods))
        return ActionResult(True, "os")

    async def type_text(self, text: str) -> ActionResult:
        self.typed.append(text)
        return ActionResult(True, "os")

    async def sleep_display(self) -> ActionResult:
        self.display_slept = True
        return ActionResult(True, "os")

    async def wake_display(self) -> ActionResult:
        self.display_slept = False
        return ActionResult(True, "os")

    def display_off(self) -> bool:
        return self.display_slept

    async def power(self, action: PowerAction) -> ActionResult:
        if action == "cancel_shutdown":
            if not self.shutdown_pending:
                return ActionResult(
                    False, "os", "There is no shutdown to cancel", "nothing_to_cancel"
                )
            self.shutdown_pending = False
        elif action == "shutdown":
            self.shutdown_pending = True
        self.power_log.append(action)
        return ActionResult(True, "os")

    def keep_awake(self, enabled: bool) -> None:
        self.awake = enabled


class FakeMediaApps:
    """Another app's media session (media_sessions.MediaApps), e.g. Spotify playing a song."""

    def __init__(self, media: AppMedia | None = None) -> None:
        self.media = media
        self.commands: list[str] = []
        self.seeks: list[float] = []
        self.edge_plays = False  # Edge has a media session (a site handling the media keys)
        self.edge_commands: list[str] = []

    async def current(self) -> AppMedia | None:
        return self.media

    async def browser_command(self, cmd: AppCommand) -> ActionResult:
        if not self.edge_plays:
            return ActionResult(False, "os", "No media app is open", "no_media_app")
        self.edge_commands.append(cmd)
        return ActionResult(True, "os", observed={"app": "Edge"})

    async def command(self, cmd: AppCommand) -> ActionResult:
        if self.media is None:
            return ActionResult(False, "os", "No media app is open", "no_media_app")
        self.commands.append(cmd)
        playing = {"play": True, "pause": False, "play_pause": not self.media.is_playing}
        if cmd in playing:
            self.media = replace(self.media, is_playing=playing[cmd])
        return ActionResult(True, "os", observed={"app": self.media.app})

    async def seek_to(self, position_s: float) -> ActionResult:
        if self.media is None or not self.media.can_seek:
            return ActionResult(False, "os", "This app does not allow seeking", "unsupported")
        self.seeks.append(position_s)
        self.media = replace(self.media, position_s=position_s)
        return ActionResult(True, "os")
