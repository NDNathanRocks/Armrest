"""The owner's stats dashboard as it is hosted (scripts/build_dashboard_site.py), in a real browser:
its script runs under the site's strict CSP, a sign-in link stores the key and leaves the address
bar, real numbers (Wi-Fi included) render, and a link can never point the key anywhere else."""

from __future__ import annotations

import datetime as dt
import json
import re
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from playwright.sync_api import Page, Route

from dashboard_support import build

PhoneFactory = Callable[..., Page]
pytestmark = pytest.mark.e2e

SITE = "https://armrest-stats.test/"
STATS = "https://abc123.lambda-url.us-east-2.on.aws/"
KEY = "k" * 43


def report() -> dict[str, Any]:
    today = dt.datetime.now(dt.UTC).date()
    days = [
        {
            "date": (today - dt.timedelta(days=i)).isoformat(),
            "active_home": 4,
            "active_home_using": 3,
            "commands": 10,
            "cmd_button": 10,
            "wifi_commands": 30,
            "wifi_cmd_button": 30,
            "active_wifi_home": 2,
            "b_play_pause": 25,
        }
        for i in range(29, -1, -1)
    ]
    weeks = [
        {"week": f"2026-W{w}", "active_home_using": 4, "returning_home_using": 3}
        for w in (48, 49, 50)
    ]
    return {
        "generated_at": dt.datetime.now(dt.UTC).isoformat(),
        "days": days,
        "weeks": weeks,
        "months": [{"month": "2026-12", "active_home_using": 4}],
        "totals": {"homes": 4, "phones": 7},
        "health": {
            "status": "ok",
            "hours": [],
            "notes": [],
            "switched_off": False,
            "month": {"cap": 2_000_000, "used": 1000},
            "series": {},
        },
    }


def serve(page: Page, out: Path, seen: list[dict[str, str]]) -> None:
    csp = re.search(r"Content-Security-Policy: (.*)", (out / "_headers").read_text())
    assert csp is not None

    def site(route: Route) -> None:
        route.fulfill(
            body=(out / "index.html").read_text(encoding="utf-8"),
            headers={"content-type": "text/html", "content-security-policy": csp[1]},
        )

    def stats(route: Route) -> None:
        seen.append(route.request.headers)
        route.fulfill(json=report(), headers={"access-control-allow-origin": "*"})

    page.route(SITE + "**", site)
    page.route(STATS + "**", stats)


def test_a_sign_in_link_shows_the_real_numbers_and_leaves_no_trace(
    phone: PhoneFactory, tmp_path: Path
) -> None:
    build(tmp_path / "site")
    page = phone()
    seen: list[dict[str, str]] = []
    errors: list[str] = []
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    serve(page, tmp_path / "site", seen)
    page.goto(f"{SITE}#u={STATS}&k={KEY}")
    page.wait_for_function("() => document.getElementById('t-cmds').textContent !== ''")
    assert page.url == SITE  # the key is out of the address bar (and history)
    assert seen and seen[0]["authorization"] == f"Bearer {KEY}"
    assert page.locator("#t-cmds").inner_text() == "1,200"  # 30 days of 10 relay + 30 Wi-Fi
    path = page.locator("#lg-path").inner_text()
    assert "Home Wi-Fi" in path and "900" in path and "300" in path  # 30 days: 900 Wi-Fi, 300 relay
    assert page.locator("#t-ret").inner_text() == "75%"  # 3 of last full week's 4 came back
    assert not [e for e in errors if "Content Security Policy" in e]

    page.reload()  # remembered in this browser
    page.wait_for_function("() => document.getElementById('t-cmds').textContent === '1,200'")


def test_the_range_chosen_last_is_shown_and_escape_changes_nothing(
    phone: PhoneFactory, tmp_path: Path
) -> None:
    build(tmp_path / "site")
    page = phone()
    serve(page, tmp_path / "site", [])
    slow: list[Route] = []

    def stats(route: Route) -> None:
        days = int(route.request.url.rsplit("days=", 1)[1])
        if days == 90:
            slow.append(route)
        else:
            answer(route, days)

    def answer(route: Route, days: int) -> None:
        body = report()
        body["days"] = [{**body["days"][0], "commands": 70, "wifi_commands": 30}] * days
        route.fulfill(json=body, headers={"access-control-allow-origin": "*"})

    page.route(STATS + "**", stats)
    page.goto(f"{SITE}#u={STATS}&k={KEY}")
    page.wait_for_function("() => document.getElementById('t-cmds').textContent !== ''")
    page.locator('#range button[data-days="90"]').click()
    page.locator('#range button[data-days="7"]').click()
    page.wait_for_function("() => document.getElementById('t-cmds').textContent === '700'")
    assert "+" not in page.locator("#d-cmds").inner_text()  # 100 every day: no more, no less
    answer(slow[0], 90)
    page.wait_for_timeout(300)
    assert page.locator("#t-cmds").inner_text() == "700"

    page.evaluate("document.getElementById('dlg').returnValue = 'forget'")  # the button used last
    page.locator("#connect").click()
    page.locator("#f-url").fill("https://nowhere.example/")
    page.keyboard.press("Escape")
    page.wait_for_timeout(200)
    assert page.evaluate("JSON.parse(localStorage.getItem(KEY))") == {"url": STATS, "token": KEY}


def test_a_link_cannot_send_the_key_anywhere_but_a_relay(
    phone: PhoneFactory, tmp_path: Path
) -> None:
    build(tmp_path / "site")
    page = phone()
    seen: list[dict[str, str]] = []
    serve(page, tmp_path / "site", seen)
    page.goto(f"{SITE}#" + json.dumps({}).replace("{}", f"u=https://evil.example/&k={KEY}"))
    page.wait_for_selector("#banner .banner")
    assert page.url == SITE
    assert "Sample data" in page.locator("#banner").inner_text()
    assert seen == []


def test_made_up_numbers_are_gone_when_the_real_ones_cannot_be_read(
    phone: PhoneFactory, tmp_path: Path
) -> None:
    build(tmp_path / "site")
    page = phone()
    serve(page, tmp_path / "site", [])
    page.goto(SITE)
    page.wait_for_function("() => document.getElementById('t-cmds').textContent !== ''")
    page.route(f"{STATS}**", lambda route: route.fulfill(status=401))
    page.evaluate(
        "([url, token]) => { localStorage.setItem(KEY, JSON.stringify({ url, token })); load(); }",
        [STATS, KEY],
    )
    page.wait_for_selector("#banner .banner.error")
    assert "refused" in page.locator("#banner").inner_text()
    assert not page.locator("#t-cmds").is_visible()
