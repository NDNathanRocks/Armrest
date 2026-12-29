"""The sixteenth scoring (PREMIUM_PASS.md, BC): the website's pages, the set-up window, words."""

from __future__ import annotations

import re
import sys
from pathlib import Path

import pytest

from agent.fastpath import plan_without_ai
from executors.fakes import PracticeBrowser

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

import legal_pages  # noqa: E402

FULL = {
    "name": "Example Ltd",
    "place": "Toronto, Canada",
    "email": "help@example.com",
    "published": "1 January 2027",
    "law": "Ontario, Canada",
    "windows_download": "https://example.com/Armrest-Setup.exe",
    "microsoft_store": "https://example.com/store",
    "chrome_store": "https://example.com/chrome",
    "edge_store": "https://example.com/edge",
    "mac_download": "https://example.com/armrest.dmg",
    "reviewed": "yes",
}


@pytest.mark.parametrize("source", legal_pages.PAGES.values(), ids=lambda p: p.stem)
@pytest.mark.parametrize("have", [{}, FULL, {"email": "help@example.com"}], ids=str)
def test_no_page_shows_a_gap(source: Path, have: dict[str, str]) -> None:
    text = legal_pages.fill(source.read_text(encoding="utf-8"), have)
    for mark in ("{{", "}}", "<!--", "[PUBLISHER", "[SUPPORT", "BRACKET", "raft for the publisher"):
        assert mark not in text
    _, body = legal_pages.rendered(source, have)
    assert "<h2></h2>" not in body and "[" not in body


def test_the_publisher_is_named_everywhere_once_known() -> None:
    def text(page: str) -> str:
        return legal_pages.fill(legal_pages.PAGES[page].read_text(encoding="utf-8"), FULL)

    said = text("privacy.html")
    assert "published by Example Ltd. Contact: help@example.com." in said
    assert "Based in Toronto, Canada." in said
    assert "Example Ltd grants you" in text("terms.html")
    assert "Last updated: 1 January 2027" in text("terms.html")
    assert "early" not in text("terms.html")
    assert "Email help@example.com" in text("support.html")
    assert "free" in text("get.html") and "free" in text("terms.html")
    for page in legal_pages.PAGES:  # nothing is for sale
        assert not re.search(r"licence key|refund|trial ends|\[buy|checkout", text(page), re.I), (
            page
        )
    assert "https://example.com/Armrest-Setup.exe" in text("get.html")
    assert "not released yet" not in text("get.html")
    assert "on its way to the Chrome" not in text("get.html")


def test_the_privacy_page_names_the_publisher_before_the_place_is_known() -> None:
    have = {"name": "Example Ltd", "email": "help@example.com"}
    said = legal_pages.fill(legal_pages.PAGES["privacy.html"].read_text(encoding="utf-8"), have)
    assert "published by Example Ltd. Contact: help@example.com." in said
    assert "Based in" not in said and "added here before" not in said


def test_the_release_check_names_what_is_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    import json

    file = tmp_path / "publisher.json"
    monkeypatch.setattr(legal_pages, "PUBLISHER", file)
    file.write_text(json.dumps({**FULL, "email": "", "reviewed": False}), encoding="utf-8")
    assert legal_pages.main(["--release"]) == 1
    said = capsys.readouterr().out
    assert "email is blank" in said and "reviewed is not true" in said
    file.write_text(
        json.dumps({**FULL, "mac_download": "armrest.dmg", "reviewed": True}), encoding="utf-8"
    )
    assert legal_pages.main(["--release"]) == 1
    file.write_text(json.dumps({**FULL, "reviewed": True}), encoding="utf-8")
    assert legal_pages.main(["--release"]) == 0


def test_the_pages_know_every_theme_of_the_app() -> None:
    import json

    sheet = legal_pages.style()
    for tint in json.loads(legal_pages.SOURCE.read_text(encoding="utf-8"))["tints"]:
        assert tint == "about" or f'[data-theme="{tint}"]' in sheet


async def test_a_practice_tab_comes_back_as_it_was_left() -> None:
    tv = PracticeBrowser()
    await tv.media_command("play")
    film = await tv.snapshot()
    await tv.browser_action("new_tab")
    left = next(t["id"] for t in await tv.tab_list() if t["url"] == film.url)
    await tv.close_tab_by_id(left)
    await tv.open_tab(film.url)
    back = await tv.snapshot()
    assert back.title == film.title and back.duration_s and not back.is_playing


def test_a_timer_and_a_film_without_the_site() -> None:
    plan = plan_without_ai("set a timer for 10 minutes for pasta and play dune")
    assert plan is not None
    assert [s.op for s in plan.steps] == ["timer_start", "navigate"]
    assert plan.steps[0].args["label"] == "Pasta"
