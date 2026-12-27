"""What you need stays in reach: the pairing form fits, the page never slides sideways, playback is
at hand wherever you are, and a timer can be stopped."""

from __future__ import annotations

import re

import pytest

pytest.importorskip("playwright")
from playwright.sync_api import Page, expect  # noqa: E402

from e2e.test_phone_e2e import PhoneFactory  # noqa: E402
from e2e_support import PHONES, Daemon, pair  # noqa: E402

pytestmark = pytest.mark.e2e

FITS = """() => {
  const vw = document.documentElement.clientWidth;
  return [...document.querySelectorAll('input, button, a, h2, p')]
    .map(el => [el.getAttribute('aria-label') || el.textContent.trim(), el.getBoundingClientRect()])
    .filter(([, r]) => r.width && (r.left < -1 || r.right > vw + 1)).map(([name]) => name);
}"""


def slides_sideways(page: Page) -> float:
    """How far the page can be pushed to the left (a page that fits: not at all)."""
    return float(
        page.evaluate(
            "() => { window.scrollBy({left: 500, behavior: 'instant'}); const x = window.scrollX;"
            " window.scrollBy({left: -500, behavior: 'instant'}); return x; }"
        )
    )


@pytest.mark.parametrize("width", [320, 390, 430])
def test_the_code_form_fits_and_keeps_a_refused_code(
    phone: PhoneFactory, daemon: Daemon, width: int
) -> None:
    page = phone({"width": width, "height": 740})
    page.goto(daemon.url)
    page.get_by_role("button", name="Type the code instead").click()
    field = page.get_by_label("Pairing code")
    field.fill("K7QM4XPB")
    assert page.evaluate(FITS) == [] and slides_sideways(page) == 0
    page.get_by_role("button", name="Pair", exact=True).click()
    expect(page.get_by_text("The TV did not accept this code")).to_be_visible(timeout=10_000)
    expect(field).to_have_value("K7QM-4XPB")
    wide = field.evaluate("el => [el.scrollWidth, el.clientWidth]")
    assert wide[0] <= wide[1], f"the code is cut off in its field: {wide}"


@pytest.mark.parametrize("name", list(PHONES))
def test_no_view_slides_sideways_or_lies_on_another(
    phone: PhoneFactory, daemon: Daemon, name: str
) -> None:
    page = phone(PHONES[name])
    pair(page, daemon)
    for tab in ("Browse", "Keys", "Remote"):
        page.get_by_role("tab", name=re.compile(tab)).click()
        page.wait_for_timeout(350)
        page.evaluate("() => window.scrollTo(0, document.body.scrollHeight)")
        page.wait_for_timeout(250)
        assert slides_sideways(page) == 0, tab
        page.evaluate("() => window.scrollTo(0, 0)")
        if tab == "Keys":
            boxes = page.evaluate(
                "() => ['Arrow keys', 'Modifiers'].map(n => {"
                " const r = document.querySelector(`[aria-label='${n}']`).getBoundingClientRect();"
                " return [r.left, r.top, r.right, r.bottom]; })"
            )
            (al, at, ar, ab), (ml, mt, mr, mb) = boxes
            assert ar <= ml or mr <= al or ab <= mt or mb <= at, f"keys overlap: {boxes}"


def test_playback_is_at_hand_wherever_you_are(phone: PhoneFactory, daemon: Daemon) -> None:
    page = phone()
    pair(page, daemon)
    play = page.get_by_role("button", name="Play / Pause")
    expect(page.get_by_text("Nothing playing")).to_be_visible()
    page.wait_for_timeout(600)  # the first screen has come to rest
    before = play.evaluate("el => el.getBoundingClientRect().top + window.scrollY")
    page.get_by_label("Type a command").fill("play lofi on youtube")
    page.get_by_role("button", name="Send").click()
    playing = page.locator("[aria-label='Now playing']")
    expect(playing).to_contain_text("Playing", timeout=10_000)
    page.wait_for_timeout(600)
    after = play.evaluate("el => el.getBoundingClientRect().top + window.scrollY")
    assert abs(after - before) <= 4, f"play moved from {before} to {after} when something started"
    bar = page.get_by_label("Playback bar")
    expect(bar).to_have_count(0)  # the real keys are on screen
    page.get_by_role("tab", name="Browse").click()
    expect(bar).to_have_attribute("data-shown", "true")
    bar.get_by_role("button", name="Pause").click()
    expect(bar.get_by_role("button", name="Play", exact=True)).to_be_visible(timeout=10_000)
    bar.get_by_role("button", name=re.compile("show all controls")).click()
    expect(playing).to_contain_text("Paused", timeout=10_000)
    expect(bar).to_have_attribute("data-shown", "false")
    # the tabs stay at the top of a scrolled page
    page.evaluate("() => window.scrollTo(0, 600)")
    expect(bar).to_have_attribute("data-shown", "true")
    top = page.get_by_role("tablist", name="Views").evaluate("el => el.getBoundingClientRect().top")
    assert 0 <= top < 30


def test_a_timer_can_be_stopped_from_the_phone(phone: PhoneFactory, daemon: Daemon) -> None:
    page = phone()
    pair(page, daemon)
    field = page.get_by_label("Type a command")
    for words in ("timer 10 minutes", "sleep timer 45 minutes"):
        field.fill(words)
        page.get_by_role("button", name="Send").click()
        label = words.replace("sleep ", "").replace("timer ", "")
        expect(page.get_by_role("button", name=f"Cancel the timer: {label}")).to_be_visible(
            timeout=10_000
        )
    page.get_by_role("button", name="Cancel the timer: 10 minutes").click()
    expect(page.get_by_role("button", name="Cancel the timer: 10 minutes")).to_have_count(
        0, timeout=10_000
    )
    expect(page.get_by_role("button", name="Cancel the timer: 45 minutes")).to_be_visible()
    field.fill("cancel the timer")
    page.get_by_role("button", name="Send").click()
    expect(page.get_by_role("button", name=re.compile("Cancel the timer"))).to_have_count(
        0, timeout=10_000
    )


def test_a_friend_joins_as_a_guest_and_the_owner_hears_of_it(
    phone: PhoneFactory, daemon: Daemon
) -> None:
    owner, friend = phone(), phone(PHONES["390x844 (iPhone 14)"], user_agent="Pixel 10) Android")
    pair(owner, daemon)
    pair(friend, daemon)
    expect(owner.get_by_text(re.compile("joined$"))).to_be_visible(timeout=10_000)
    expect(friend.get_by_test_id("touchpad")).to_have_count(0)
    expect(owner.get_by_test_id("touchpad")).to_be_visible()
    owner.get_by_role("button", name=re.compile("Guest")).click()
    owner.get_by_role("button", name="Make owner").click()
    expect(friend.get_by_test_id("touchpad")).to_be_visible(timeout=10_000)


@pytest.mark.parametrize("name", [n for n in PHONES if "landscape" in n])
def test_play_is_on_the_first_screen_with_the_phone_on_its_side(
    phone: PhoneFactory, daemon: Daemon, name: str
) -> None:
    page = phone(PHONES[name])
    pair(page, daemon)
    page.get_by_label("Type a command").fill("play lofi on youtube")
    page.keyboard.press("Enter")
    expect(page.locator("[aria-label='Now playing']")).to_contain_text("Playing", timeout=10_000)
    page.evaluate("() => { document.activeElement?.blur(); window.scrollTo(0, 0); }")
    page.wait_for_timeout(400)
    bottom = page.get_by_role("button", name="Play / Pause").evaluate(
        "el => el.getBoundingClientRect().bottom"
    )
    assert bottom <= PHONES[name]["height"]


def _bottom(page: Page, what: str, name: str) -> float:
    found = page.get_by_label(name) if what == "label" else page.get_by_role(what, name=name)  # type: ignore[arg-type]
    return float(found.first.evaluate("el => el.getBoundingClientRect().bottom"))


@pytest.mark.parametrize("name", list(PHONES))
def test_someone_new_sees_the_way_in_at_once(
    phone: PhoneFactory, daemon: Daemon, name: str
) -> None:
    page = phone(PHONES[name])
    page.goto(daemon.url)
    scan = page.get_by_role("button", name="Scan the code on the TV")
    expect(scan).to_be_visible()
    page.wait_for_timeout(500)
    assert _bottom(page, "button", "Scan the code on the TV") <= PHONES[name]["height"]
    assert page.evaluate(FITS) == [] and slides_sideways(page) == 0


def test_a_guest_has_volume_and_words_at_hand_with_the_phone_on_its_side(
    phone: PhoneFactory, daemon: Daemon
) -> None:
    pair(phone(), daemon)
    guest = phone({"width": 844, "height": 390}, user_agent="Pixel 10) Android")
    pair(guest, daemon)
    guest.wait_for_timeout(600)
    assert _bottom(guest, "button", "Mute") <= 390
    assert _bottom(guest, "label", "Type a command") <= 390
