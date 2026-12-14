"""One-tap install on Android, in a real browser: once the phone is paired, the browser's install
offer becomes an Install banner (and a Settings row); a tap shows the browser's own dialog."""

from __future__ import annotations

from collections.abc import Callable

import pytest
from playwright.sync_api import Page

from e2e_support import Daemon, pair

PhoneFactory = Callable[..., Page]

pytestmark = pytest.mark.e2e

# What Chrome on Android does for an installable page: a beforeinstallprompt event.
OFFER = """
() => {
  window.__prompted = 0;
  const e = new Event("beforeinstallprompt", { cancelable: true });
  e.prompt = () => { window.__prompted += 1; return Promise.resolve(); };
  e.userChoice = Promise.resolve({ outcome: "accepted" });
  window.dispatchEvent(e);
}
"""


def test_install_banner_after_pairing(phone: PhoneFactory, daemon: Daemon) -> None:
    page = phone()
    pair(page, daemon)
    banner = page.get_by_role("complementary", name="Install Armrest")
    assert banner.count() == 0  # no offer from the browser: nothing to show
    page.evaluate(OFFER)
    banner.wait_for(timeout=5_000)
    banner.get_by_role("button", name="Install").click()
    page.wait_for_function("() => window.__prompted === 1", timeout=5_000)
    banner.wait_for(state="detached", timeout=5_000)
    assert page.errors == []  # type: ignore[attr-defined]


def test_closing_the_banner_keeps_it_closed_but_settings_still_offers_it(
    phone: PhoneFactory, daemon: Daemon
) -> None:
    page = phone()
    pair(page, daemon)
    page.evaluate(OFFER)
    banner = page.get_by_role("complementary", name="Install Armrest")
    banner.get_by_role("button", name="Not now").click()
    banner.wait_for(state="detached", timeout=5_000)
    page.reload()
    page.get_by_role("button", name="Play / Pause").wait_for(timeout=15_000)
    page.evaluate(OFFER)
    page.wait_for_timeout(500)
    assert banner.count() == 0

    page.get_by_role("button", name="Settings").click()
    page.get_by_role("button", name="This phone", exact=False).and_(
        page.locator("[aria-expanded]")
    ).click()
    page.get_by_role("button", name="Install", exact=True).click()
    page.wait_for_function("() => window.__prompted === 1", timeout=5_000)
