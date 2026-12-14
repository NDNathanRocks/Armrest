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
  window.__lock = { handlers: {}, audios: [], sent: [], started: 0 };
  const realPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    const p = realPlay.call(this);
    p.then(() => { window.__lock.started += 1; }, () => {});
    return p;
  };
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


def test_lock_screen_controls_are_on_by_default_and_send_tv_commands(
    phone: PhoneFactory, daemon: Daemon
) -> None:
    page = phone()
    page.add_init_script(SPY)
    pair(page, daemon)
    page.get_by_role("button", name="Settings").click()  # a tap: the browser now allows sound
    page.get_by_role("button", name="This phone", exact=False).and_(
        page.locator("[aria-expanded]")
    ).click()
    switch = page.get_by_role("switch", name="Lock-screen controls")
    assert switch.get_attribute("aria-checked") == "true"  # nobody had to find the setting

    # The loop really played, and is long enough for Android's lock screen (5 s or more).
    page.wait_for_function(
        "() => window.__lock.started > 0 && window.__lock.audios.some(a => a.loop && a.duration >= 5)",
        timeout=10_000,
    )
    page.wait_for_function("() => navigator.mediaSession.metadata !== null", timeout=10_000)
    handlers = page.evaluate("() => Object.keys(window.__lock.handlers).sort()")
    assert handlers == [
        "nexttrack",
        "pause",
        "play",
        "previoustrack",
        "seekbackward",
        "seekforward",
        "seekto",
        "skipad",
    ]
    # Cover art is drawn on the phone when the TV has no thumbnail.
    art = page.evaluate("() => navigator.mediaSession.metadata.artwork.map(a => a.src)")
    assert art and art[0].startswith("data:image/png;base64,")
    assert page.evaluate("() => navigator.mediaSession.metadata.album").endswith("Armrest")

    # Nothing plays on the TV, so the loop pauses: Chrome then shows "play", not "pause".
    page.wait_for_function("() => window.__lock.audios.every(a => a.paused)", timeout=5_000)
    page.evaluate("() => window.__lock.handlers.play({})")
    page.wait_for_function("() => window.__lock.audios.some(a => !a.paused)", timeout=5_000)

    # Lock-screen taps become TV commands: next, a 10 s skip, and a drag on the timeline.
    page.evaluate("() => window.__lock.handlers.nexttrack({})")
    page.evaluate("() => window.__lock.handlers.seekforward({})")
    page.evaluate("() => window.__lock.handlers.seekto({ seekTime: 42 })")
    page.wait_for_function(
        "() => window.__lock.sent.some(s => s.includes('\"seek_to\"'))", timeout=5_000
    )
    buttons = [
        m["payload"]
        for m in map(json.loads, page.evaluate("() => window.__lock.sent"))
        if m["type"] == "cmd.button"
    ]
    actions = [b["action"] for b in buttons]
    assert actions[-4:] == ["play_pause", "next", "seek_fwd_10", "seek_to"]
    assert buttons[-1]["args"] == {"position_s": 42}

    # Switching it off gives the phone its audio back, and stays off after a reload.
    switch.click()
    page.wait_for_function("() => window.__lock.audios.every(a => a.paused)", timeout=5_000)
    assert page.evaluate("() => navigator.mediaSession.metadata") is None
    assert page.evaluate("() => localStorage.getItem('cj.lockScreen')") == "0"
    assert page.errors == []  # type: ignore[attr-defined]


def test_after_a_reload_it_starts_on_the_first_tap(phone: PhoneFactory, daemon: Daemon) -> None:
    page = phone()
    page.add_init_script(SPY)
    pair(page, daemon)
    page.reload()
    page.get_by_role("button", name="Play / Pause").wait_for(timeout=15_000)
    page.wait_for_function("() => window.__lock.audios.length > 0", timeout=10_000)
    page.mouse.click(200, 200)  # any tap: the browser now allows sound
    page.wait_for_function("() => window.__lock.started > 0", timeout=10_000)
