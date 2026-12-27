"""`--dry-run` looks like the real thing: a film with a length and a clock."""

from __future__ import annotations

import pytest

from executors import fakes


async def test_the_practice_film_runs_stops_and_seeks(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = [100.0]
    monkeypatch.setattr(fakes.time, "monotonic", lambda: clock[0])
    browser = fakes.PracticeBrowser()
    assert (await browser.snapshot()).duration_s == 0  # nothing plays yet
    await browser.search_and_play("lofi", "youtube")
    first = await browser.snapshot()
    assert (first.position_s, first.duration_s) == (0, browser.LENGTH_S)
    clock[0] += 30
    assert (await browser.snapshot()).position_s == 30
    await browser.seek(-10)
    await browser.media_command("pause")
    clock[0] += 60
    assert (await browser.snapshot()).position_s == 20
    await browser.seek_to(browser.LENGTH_S - 5)
    await browser.media_command("play")
    clock[0] += 60
    assert (await browser.snapshot()).position_s == browser.LENGTH_S  # not past its end
    await browser.search_and_play("jazz", "youtube")
    assert (await browser.snapshot()).position_s == 0


async def test_the_practice_tabs_act_like_a_browsers() -> None:
    browser = fakes.PracticeBrowser()

    async def tabs() -> list[str]:
        return [t["id"] for t in await browser.tab_list()]

    await browser.search_and_play("lofi", "youtube")
    await browser.activate_tab("T3")
    assert await tabs() == ["T3", "T1", "T2"]  # a tab keeps its id
    assert (await browser.snapshot()).is_playing is None  # nothing runs in this one
    await browser.activate_tab("T1")
    snap = await browser.snapshot()
    assert (snap.title, snap.is_playing, snap.tab_count) == ("lofi", True, 3)
    await browser.close_tab_by_id("T1")  # the one on screen: the next one shows
    assert await tabs() == ["T3", "T2"]
    await browser.open_tab(snap.url)
    assert (await browser.snapshot()).title == "lofi"
    await browser.browser_action("new_tab")
    assert len(await tabs()) == 4


async def test_a_site_opens_beside_the_practice_film() -> None:
    browser = fakes.PracticeBrowser()
    await browser.search_and_play("dune", "youtube")
    await browser.snapshot()
    await browser.navigate("https://www.netflix.com/")  # open in T3 already
    assert (await browser.tab_list())[0]["id"] == "T3"
    await browser.activate_tab("T1")
    film = await browser.snapshot()
    assert film.title == "dune" and film.is_playing is False and film.duration_s
    await browser.navigate("https://open.spotify.com/")
    titles = [t["title"] for t in await browser.tab_list()]
    assert titles[0] == "Spotify" and "dune" in titles
