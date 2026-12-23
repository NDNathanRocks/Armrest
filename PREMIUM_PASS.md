# Premium pass

Branch `premium-pass`. Goal: gates G1-G8. Re-read this file after any context compaction.

## The app
- **Stack:** Python 3.12 + PySide6 Windows app (`pc-daemon/`, thin Mac layer in `pc-daemon/macos/`), React 19 + Tailwind 4 +
  Vite phone web app (`web-remote/`), Manifest V3 TypeScript extension (`browser-extension/`), AWS SAM relay (`infra/`),
  private stats page (`dashboard/`). Wire contract: `pc-daemon/contracts.py`.
- **Devices:** phone 390 px first (also tablet and desktop browser), the PC window, the TV overlay at 1920x1080 from the sofa.
- **Core flows:** (1) scan the TV's QR code and pair, (2) play / pause / seek / volume, (3) say or type a command,
  (4) touchpad and keyboard, (5) hand the remote to a friend, (6) recover from a dropped connection.
- **Why it is worth using:** any phone drives a PC on a TV with no account or install, for everyone on the sofa at once.
- `CLAUDE.md`, `AGENT_PROTOCOL.md` and `plan.md` are named in the docs but are not in the repository.

## Baseline (commit bdc262a, 2026-12-22)
| Check | Result |
|---|---|
| ruff check, ruff format, mypy --strict, 4 generated-file checks | exit 0 |
| pytest (quick) | 1340 passed, exit 0 |
| web-remote: tsc, eslint, vitest, build, contracts | exit 0, 379 passed; JS 410.81 kB (125.98 kB gzip) + jsQR 129.97 kB |
| browser-extension: typecheck, lint, vitest, build | exit 0, 383 passed |
| npm audit web-remote | exit 1: 1 critical (vite dev server), 1 high, 5 moderate |
| npm audit browser-extension | exit 0 |
| pytest -m "e2e or edge" | running when this was written |
| Before screenshots | `scripts/capture_screens.py`, 59 files in the session scratchpad `before/` |

## Issues
Severity: P0 broken or unsafe, P1 core flow wrong, P2 noticeable defect, P3 polish.

| ID | Sev | Where | Problem | Fix | Status |
|---|---|---|---|---|---|
| D1 | P1 | web-remote/package-lock.json | npm audit: critical and high advisories in dev tools | update | open |
| B1 | P2 | control/window.py | Volume and seek sliders only send on mouse drag release: arrow keys and clicks on the track do nothing | send on any user change | open |
| B2 | P2 | control/window.py | A refused button's message is overwritten within 1 s by the last command's outcome | keep the newest message | open |
| B3 | P2 | control/window.py | Status and Phones rebuild every 5 s: keyboard focus and half-finished clicks are lost | rebuild only on change | open |
| B4 | P2 | control/qt_common.py `spawn` | A failed action says nothing: "Deleting..." or "Checking this PC..." stays for ever | report failures to the page | open |
| B5 | P2 | autostart.py | Switch shows on when Task Manager has the startup entry disabled | read and clear StartupApproved | open |
| A1 | P2 | control/window.py | Icon-only buttons have no accessible name; buttons show no keyboard focus | names, focus style | open |
| U1 | P2 | hud/tv_overlay.py | Status text is 16 px at 1080p and progress has no backing: unreadable from the sofa and on bright pictures | larger, one backed pill | open |
| U2 | P2 | control/qt_common.py | Dark strips behind sliders, square mute button, ringed cover art, checkbox without a tick | style fixes | open |
| U3 | P2 | web-remote | At 768 and 1440 px the remote is one narrow column under empty space | wide layout | open |
| U4 | P2 | web-remote | Say-or-type bar, a core flow, sits below the touchpad and favourites | dock it in reach | open |
| U5 | P2 | all surfaces | Indigo glass look is generic and does not match the blue app icon; tokens are copied by hand in 3 places | one token source, own identity | open |
| U6 | P3 | web-remote InviteSheet | "10 min 00 s" reads oddly | wording | open |

## Decisions
- The pending tray and notification work was committed first, on its own (bdc262a), so it stays reviewable.

## Features added (max 3)
None yet.
