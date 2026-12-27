# Product

<!-- impeccable:product-schema 1 -->

<!-- Inferred from the README, the code and docs/ on 2026-12-23, not from an interview. Correct what is wrong. -->

## Platform

web

(The phone app and the extension pages are web. The PC window and the TV overlay are PySide6 and share the same tokens.)

## Users
- **The person who owns the TV PC**, on the sofa in a dim room, phone in one hand, a film about to start or already on.
- **Friends beside them**, who scan the same code and get playback, volume, tabs and voice as guests.

## Product Purpose
Turn any phone into the remote for the computer on the TV, so nobody gets up to find the mouse. It works when a first-time
user pairs by scanning one QR code and presses play, without reading anything.

## Positioning
No account, no app store and no Wi-Fi settings on the phone; everyone in the room can hold a remote at once, and it
understands plain requests ("go back 30 seconds", "turn on Spanish subtitles").

## Operating Context
- Phone: held one-handed, often in the dark, glanced at rather than read. Also a laptop browser at any width.
- TV overlay: read from about three metres, over somebody's film. It says little and leaves.
- PC window: opened rarely, to set up, to manage phones, or when something does not work.
- Extension: the same remote for people who cannot or will not install the PC app.

## Capabilities and Constraints
- The phone shows only what the TV says it can do (`RoomState.agent.capabilities`); newer phones must work with older PCs.
- Owners get everything; guests get playback, volume, tabs and voice. The PC enforces it.
- Away from home it goes through the relay; at home it falls back to the local network.
- Words: "TV" for the screen and the PC behind it, "phone", "guest", "owner", "pair". Never "daemon", "relay" or "DOM" on screen.

## Brand Commitments
- Name: Armrest (formerly Couch Jarvis; the old name stays only in the internal keys DEVELOPING.md lists).
- Voice: plain, short, friendly. Says what happened and what to do next. Never blames, never jokes about a failure.

## Evidence on Hand
- Store and README screenshots in `docs/store/`, a demo in `docs/media/`. There are no testimonials, ratings or user counts: do not invent any.

## Product Principles
1. The TV is the star: the remote answers at once and then gets out of the way.
2. Never pretend: a button that did nothing says so, and an old state is marked as old.
3. The first scan is the whole set-up.
4. A guest must not be able to do harm; an owner must never be locked out.

## Accessibility & Inclusion
WCAG 2.2 AA, 44 px touch targets, full keyboard use, reduced motion honoured, readable at 200% text.
