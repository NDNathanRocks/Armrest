"""The lock-screen controls play a silent data: URI; both places that serve the phone app must
allow it, or the browser blocks the audio and the controls never reach the lock screen."""

from __future__ import annotations

from pathlib import Path

from guard import SECURITY_HEADERS

ROOT = Path(__file__).resolve().parents[2]
NEEDED = "media-src 'self' data:"


def test_the_daemon_lets_the_phone_play_its_silent_loop() -> None:
    csp = dict(SECURITY_HEADERS)[b"content-security-policy"].decode()
    assert NEEDED in csp


def test_the_hosted_phone_app_lets_it_play_too() -> None:
    headers = (ROOT / "web-remote" / "public" / "_headers").read_text(encoding="utf-8")
    assert NEEDED in headers
