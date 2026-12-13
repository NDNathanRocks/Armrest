"""Lock-screen controls in a real browser: the setting starts a long-enough silent loop, hands the
TV's state to the Media Session, and the lock screen's buttons become TV commands."""

from __future__ import annotations

import json
from collections.abc import Callable

import pytest
from playwright.sync_api import Page

from e2e_support import Daemon, pair

PhoneFactory = Callable[..., Page]

pytestmark = pytest.mark.e2e

SPY = """
(() => {
  window.__lock = { handlers: {}, audios: [], sent: [] };
  const ms = navigator.mediaSession;
  const set = ms.setActionHandler.bind(ms);
  ms.setActionHandler = (action, handler) => {
    window.__lock.handlers[action] = handler;
    set(action, handler);
  };
  const RealAudio = window.Audio;
  window.Audio = function (...args) {
    const a = new RealAudio(...args);
    window.__lock.audios.push(a);
    return a;
  };
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data) {
    if (typeof data === "string") window.__lock.sent.push(data);
    return send.call(this, data);
  };
})();
"""


def test_lock_screen_controls_play_silence_and_send_tv_commands(
    phone: PhoneFactory, daemon: Daemon
) -> None:
    page = phone()
    page.add_init_script(SPY)
    pair(page, daemon)
    page.get_by_role("button", name="Settings").click()
    page.get_by_role("button", name="This phone", exact=False).and_(
        page.locator("[aria-expanded]")
    ).click()
    switch = page.get_by_role("switch", name="Lock-screen controls")
    switch.click()
    assert switch.get_attribute("aria-checked") == "true"

    # The loop really plays, and is long enough for Android's lock screen (5 s or more).
    page.wait_for_function(
        "() => window.__lock.audios.some(a => !a.paused && a.loop && a.duration >= 5)",
        timeout=10_000,
    )
    page.wait_for_function("() => navigator.mediaSession.metadata !== null", timeout=10_000)
    handlers = page.evaluate("() => Object.keys(window.__lock.handlers).sort()")
    assert handlers == ["nexttrack", "pause", "play", "previoustrack"]

    # A tap on the lock screen's "next" becomes a TV command.
    page.evaluate("() => window.__lock.handlers.nexttrack()")
    page.wait_for_function(
        "() => window.__lock.sent.some(s => s.includes('\"cmd.button\"') && s.includes('\"next\"'))",
        timeout=5_000,
    )
    sent = [json.loads(s) for s in page.evaluate("() => window.__lock.sent")]
    assert any(m["type"] == "cmd.button" and m["payload"]["action"] == "next" for m in sent)

    # Switching it off gives the phone its audio back.
    switch.click()
    page.wait_for_function("() => window.__lock.audios.every(a => a.paused)", timeout=5_000)
    assert page.evaluate("() => navigator.mediaSession.metadata") is None
    assert page.errors == []  # type: ignore[attr-defined]


def test_a_reload_with_the_setting_on_starts_on_the_first_tap(
    phone: PhoneFactory, daemon: Daemon
) -> None:
    page = phone()
    page.add_init_script(SPY)
    pair(page, daemon)
    page.evaluate("() => localStorage.setItem('cj.lockScreen', '1')")
    page.reload()
    page.get_by_role("button", name="Play / Pause").wait_for(timeout=15_000)
    page.wait_for_function("() => window.__lock.audios.length > 0", timeout=10_000)
    page.mouse.click(200, 200)  # any tap: the browser now allows sound
    page.wait_for_function("() => window.__lock.audios.some(a => !a.paused)", timeout=10_000)
