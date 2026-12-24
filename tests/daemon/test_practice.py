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
