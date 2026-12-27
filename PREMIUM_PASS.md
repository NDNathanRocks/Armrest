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
| pytest -m "e2e or edge" | exit 1: 3 failed (all in test_edge_real.py), 67 passed, 3 skipped |
| Before screenshots | `scripts/capture_screens.py`, 59 files in the session scratchpad `before/` |

## Issues
Severity: P0 broken or unsafe, P1 core flow wrong, P2 noticeable defect, P3 polish.

| ID | Sev | Where | Problem | Fix | Status |
|---|---|---|---|---|---|
| D1 | P1 | web-remote/package-lock.json | npm audit: critical and high advisories in dev tools | update | fixed |
| B1 | P2 | control/window.py | Volume and seek sliders only send on mouse drag release: arrow keys and clicks on the track do nothing | send on any user change | fixed |
| B2 | P2 | control/window.py | A refused button's message is overwritten within 1 s by the last command's outcome | keep the newest message | fixed |
| B3 | P2 | control/window.py | Status and Phones rebuild every 5 s: keyboard focus and half-finished clicks are lost | rebuild only on change | fixed |
| B4 | P2 | control/qt_common.py `spawn` | A failed action says nothing: "Deleting..." or "Checking this PC..." stays for ever | report failures to the page | fixed |
| B5 | P2 | autostart.py | Switch shows on when Task Manager has the startup entry disabled | read and clear StartupApproved | fixed |
| A1 | P2 | control/window.py | Icon-only buttons have no accessible name; buttons show no keyboard focus | names, focus style | fixed |
| U1 | P2 | hud/tv_overlay.py | Status text is 16 px at 1080p and progress has no backing: unreadable from the sofa and on bright pictures | larger, one backed pill | fixed |
| U2 | P2 | control/qt_common.py | Dark strips behind sliders, square mute button, ringed cover art, checkbox without a tick | style fixes | fixed |
| U3 | P2 | web-remote | At 768 and 1440 px the remote is one narrow column under empty space | wide layout | fixed |
| U4 | P2 | web-remote | Say-or-type bar, a core flow, sits below the touchpad and favourites | dock it in reach | fixed |
| U5 | P2 | all surfaces | Indigo glass look is generic and does not match the blue app icon; tokens are copied by hand in 3 places | one token source, own identity | fixed |
| U6 | P3 | web-remote InviteSheet | "10 min 00 s" reads oddly | wording | fixed |
| E1 | P2 | watchdog.py `build_edge_command` | With another window covering Edge 159, `/json/list` keeps its old order after a tab switch, so the next command drives the old tab. With Edge on top the order is right | `--disable-features=CalculateNativeWinOcclusion`; A/B checked in a real covered window | fixed |
| T1 | P2 | tests/integration/conftest.py | Machine-wide Edge extensions and Edge's "now syncing" tab stole the foreground from the page under test | `--disable-extensions --disable-sync` in the test browser | fixed |
| T2 | P2 | tests/edge_support.py `kill_tree` | Edge relaunches itself, so killing the first process leaves the test browser running (14 found after this session's runs) | ask the browser itself to close (`close_browser`) | fixed |
| A2 | P1 | agent/graph.py | Failures that can never work ("blocked", "unsupported", "no_media", "text_not_found", OS steps) still run recovery: Escape leaves fullscreen, then the TV page reloads | end refusals with their own message; no browser recovery for OS steps | fixed |
| R1 | P1 | cloud_relay_client.py `run` | Any unexpected exception ends the relay task silently: phones cannot reach the PC until restart | guard each message, catch-all with backoff, log dead background tasks | fixed |
| R2 | P2 | service.py, local_api.py `lan_ws` | Phone reconnects before its old socket closes: the old close marks it offline | count sessions per device | fixed |
| R3 | P2 | service.py, os_controller.py, macos | Phone lost mid-drag leaves the mouse button held down | release on disconnect or revoke | fixed |
| S1 | P2 | room.py | Unreadable room.json: endless crash loop with no window | retry, move aside, make a new one | fixed |
| S2 | P2 | main.py, config.py, app_entry.py | Port 8765 in use or a bad config.env value: same silent crash loop | visible explanation | fixed |
| S3 | P2 | local_api.py `POST /api/command` | Skips the licence check | same path as `_dispatch` | fixed |
| S4 | P2 | local_api.py `/ws` | Unpaired sockets have no deadline and no cap | add both | fixed |
| W1 | P2 | web-remote roomConnection.ts | A socket stuck in CONNECTING has no timeout and is ignored on wake or network change | connect timeout | fixed |
| W2 | P3 | web-remote roomConnection.ts | Unpair or TV switch during `storage.save` can bring back the old pairing | generation check | fixed |
| M1 | P3 | local_api.py, main.py, ui_state.py, edge_cdp `_judge` | UI_PAGES lacks Remote and Activity; speech always "ready"; non-atomic save; popup task not retained | small fixes | fixed |
| M2 | P3 | tray | Unhandled tray errors | logged, task kept | fixed |
| M3 | P3 | web-remote font | "Inter" named but not loaded | settle with the token work (U5) | fixed |
| M4 | P2 | control/window.py Settings | Scrolling the page over a list or number box silently changed that setting | wheel goes to the page | fixed |
| X1 | P2 | extension timers | A worker wake-up could run or wipe sleep timers before the saved list was read; late timers still paused the TV; "notify" timers said nothing | `background/timers.ts` | fixed |
| X2 | P2 | extension input.ts | Two quick touchpad messages attached the debugger twice and could arrive out of order; a phone lost mid-drag left the button down | serialised queue, 20 s release | fixed |
| X3 | P2 | extension identity.ts | Two pages opened at once on first run could each make a room, so a code stopped working | one shared load | fixed |
| F1 | P2 | web-remote Favorites.tsx | After moving a favourite, the next tap on one was swallowed | reset at drag start | fixed |
| L1 | P1 | llm/groq.py, llm/gemini.py | The default Groq model was switched off on 2026-08-16, so Groq never answered; gemini-2.5-flash was retired on 2026-12-01 (Google reroutes it for now). Google's 400 for a wrong key was reported as "not set up" | `openai/gpt-oss-120b` and `gemini-3.5-flash-lite` per the official deprecation pages; a retired model in the settings falls back by itself. Not tried against the live services: no key here | fixed |
| L2 | P2 | docs/PRIVACY.md | The Groq row left out that command text can go to Groq | corrected | fixed |
| P1 | P2 | local_api.py | The LAN server handed its full API description to anyone at `/openapi.json` | turned off | fixed |
| P2 | P3 | web-remote build tools | 4 moderate advisories in glob and minimatch, build time only | `overrides` for workbox-build | fixed |
| P3 | P3 | pillow 13.0.0 | GHSA-rr9w-vmjp-9cg9 (moderate): crash in ImageMath. No fixed release exists. Armrest never calls ImageMath | wait for a release | accepted |
| H1 | P2 | web-remote dialogs | Invite, Settings and the favourites picker do not keep keyboard focus inside or return it | shared Sheet with focus trap | fixed |
| H2 | P2 | web-remote | Targets under 44 px: favourite delete and share badges (28), switches (32), key pages (40), cancel (32) | enlarge hit areas | fixed |
| H3 | P2 | web-remote | zinc-500 and zinc-600 text is below 4.5:1 on the canvas | tokens with checked contrast | fixed |
| H4 | P3 | web-remote | `window.confirm` in Settings; `ring-dashed` is not a class; mic hold has no keyboard action; toasts close only by tap; activity lacks some fail reasons | with the UI pass | fixed |
| U7 | P2 | control/wizard.py | Setup wizard: small header, no main button, "Cancel" although it saves | large titles, lit Next, "Set up later" | fixed |
| U8 | P2 | web-remote App.tsx | A long title without spaces made the whole phone page scroll sideways (572 px at 390) | `grid-cols-1`; `tests/e2e/test_worst_case.py` | fixed |
| U9 | P3 | web-remote FriendsBar | A name starting with an emoji showed a broken character as its initial; very long names ran off | grapheme split, truncate | fixed |
| V0 | P3 | web-remote CommandBar | The "listening" bars were a fixed animation, the same with a dead microphone | bars follow the real level (`VoiceMeter`) | fixed |
| A3 | P3 | web-remote tabs and choices | Arrow keys did nothing in the tab bar and radio groups | `utils/arrowKeys.ts` | fixed |
| D3 | P3 | config.py | A mistyped privacy or control setting fell back to its default, which is "on" | careful side: off, commands stay local | fixed |
| D4 | P3 | extension timers.ts | Chrome may drop alarms on a restart; the timer then never paused | alarms set again on load | fixed |
| C1 | P1 | web-remote CommandBar.tsx | Hold to talk: the mic button left the page once recording began, so the release was missed and it recorded for 15 s | button stays under the finger; pointer capture | fixed |
| C2 | P2 | extension input.ts | One page that never answered blocked every later key and move | 3 s limit per step | fixed |
| C3 | P2 | extension timers.ts | "Time's up" was lost when the alarm woke an unconnected worker; it said "paused" when nothing was | kept until connected; honest wording | fixed |
| C4 | P2 | llm/gemini.py, groq.py | An empty answer counted as a success, so no other model was tried | `bad_reply` | fixed |
| C5 | P2 | extension input.ts | A phone lost in mid-drag could click the page 20 s later | release only | fixed |
| C6 | P2 | installer/msix | Store package opened port 8765 only, not the fallback ports | 8765-8774, tested | fixed |
| C7 | P2 | service.py, extension input.ts | Resting a finger for 20 s in a drag dropped the item | phone says "still holding" every 5 s | fixed |
| U10 | P3 | NowPlayingCard, roomReducer | Offline, the card still said "Playing" and counted on; the log said "dom tier" | "Last seen playing", stands still; plain words | fixed |
| M5 | P3 | sliders, index.css | Slider tracks animated height, the seek thumb jumped each second, the volume bar's end was squashed | clip-path and transform | fixed |
| T9 | P3 | test_local_api_sse.py | Failed on a busy PC: a keepalive could land between events | keepalives skipped when collecting events | fixed |
| F0 | P2 | cloud_relay_client.py, service.py, extension index.ts | "New QR, remove guests" (and any removal while offline) could be lost: the relay never heard, the guest kept seeing the room | the PC says it again until the relay's list agrees; removed phones are never listed | fixed |
| F2 | P2 | roles, HomeScreenGuide, FriendsBar | Following our own iPhone home-screen steps made the owner a guest, removed after a day | an owner makes another phone an owner from their own phone; the guide says so | fixed |
| F3 | P2 | service.py, main.py | Commands typed at the PC were refused as a guest's | the PC itself is never a guest | fixed |
| F4 | P2 | edge_cdp.py | Back across sites skipped a page, Forward did nothing; Back to a page Edge kept in memory took 8 s and "failed" | Edge's own history, outside the redirect guard | fixed |
| F5 | P2 | service.py, roles.py | "Remove every other phone" missed Wi-Fi phones not seen since a restart, which were not listed either | Wi-Fi phones are remembered, listed and removed | fixed |
| F6 | P2 | bookmarks.py, cloud_relay_client.py, extension relay.ts | Many long saved pages made the room state too big for the relay, which drops the connection | size limit that says why; state trimmed to one frame | fixed |
| F7 | P2 | main.py, roles.py | After "delete my cloud data" the old owners were still on file, so the first phone to pair was a guest (found while fixing F2); Wi-Fi only, every phone was an owner | a new room starts with no roles | fixed |
| F8 | P3 | useVoice.ts | Letting go while the phone asked for the microphone: "not available", then it recorded by itself | nothing is recorded, says to hold | fixed |
| F9 | P3 | roomConnection.ts | Pairing another TV showed the old TV's state until the new one answered | cleared at once | fixed |
| F10 | P3 | extension service.ts, setup.tsx | One hung page blocked later commands; "Forget this browser" offline left the room at the relay | 45 s limit; needs the relay | fixed |
| F11 | P3 | graph.py, macos/os_controller.py | "Timer for 30 hours" showed a raw error; Mac: emoji lost the last letter, sleep made a pending shutdown uncancellable | fixed, tested off a Mac | fixed |
| F12 | P3 | web-remote QRScanner.tsx | A removed phone only read "Can't reach your TV" | the message names removal (the relay does not say which it is) | fixed |
| F13 | P3 | main.py | Vision clicks look at the main screen only; wrong when the TV is a second screen | needs a second display to build and test safely | open |
| F14 | P3 | infra presence.py | A room with over 100 removals sends the PC only the first 100 | needs a relay deploy, which is out of scope here | open |
| N1 | P2 | web-remote state/roomReducer.ts | Through the relay no phone was ever shown as a guest, so "Make owner" was never offered (second review; made in 09adbcb) | roles come from the PC's list; test through the real relay code | fixed |
| N2 | P2 | service.py, macos/keys.py | Mac: touchpad and keys that were refused did nothing and said nothing; Next / Previous tab always refused | the phone says why; Windows browser chords become the Mac's | fixed, needs a Mac to confirm |
| N3 | P2 | InviteSheet.tsx | Offline, the invite sheet said "Getting a code" for ever | says the connection is lost | fixed |
| N4 | P2 | NowPlayingCard.tsx | Near the end of a film the seek thumb's layer made the page wider than the phone | layer cut off past the bar | fixed |
| N5 | P3 | edge_cdp.py | Back waited on a frozen page | 4 s limit, plain message | fixed |
| N6 | P3 | roles.py, main.py | "Delete my cloud data" could list an old phone in the new room | nothing is written after the reset | fixed |
| N7 | P3 | cloud_relay_client.py, extension | One removal was repeated many times | at most once per 5 s per phone | fixed |
| N8 | P3 | useVoice.ts | Tap, then hold, while the microphone question is open: nothing recorded | the second hold counts | fixed |
| N9 | P3 | roles.py | A damaged name in roles.json made guests owners | names are read on their own | fixed |
| N10 | P3 | service.py | A browser tab on the PC could become the first owner | not counted as a phone | fixed |
| N11 | P3 | graph.py, local_api.py | A very long page search failed; one bad message closed a Wi-Fi phone's connection | trimmed; caught and logged | fixed |
| N12 | P3 | roomConnection.ts | Scanning an old QR code lost the TV the phone had | goes back to it and says so | fixed |
| N13 | P3 | control/window.py, wizard.py | Saving settings while the TV is off moved the overlay to another screen | the absent screen stays chosen | fixed |
| N14 | P3 | config.py, voice/service.py | A config.env saved by PowerShell (UTF-16) stopped the app from starting; a damaged voice.json too | both are read or replaced by defaults | fixed |
| V1 | P2 | main.py, extension index.ts | "Reset the QR code" from a phone worked, but the phone waited 45 s and then said "No answer" | the answer goes out before the relay link is dropped | fixed |
| V2 | P2 | roomReducer.ts, roomConnection.ts | After an error (PC asleep, trial ended) the phone still said "Sending..." and later "No answer" | an error ends the command it answers | fixed |
| V3 | P2 | macos/media.py, service.py | Mac: one media app that did not answer ended the state updates until a restart | counted as "failed"; the poll survives any error | fixed (needs a Mac to confirm) |
| V4 | P2 | service.py | "Remove every other phone" typed at the PC left the next phone a guest, so no phone had the touchpad | the PC is never saved as an owner phone | fixed |
| V5 | P2 | extension, relay_router.py | After "Forget this browser" the code on screen paired phones with the deleted room | a new code; the relay refuses codes of deleted rooms (from its next deploy) | fixed |
| V6 | P2 | typing_order.py, typingOrder.ts, contracts | Typing over the relay can arrive out of order and garble a correction (not seen, but nothing prevented it) | keys are numbered and put back in order, on TVs that say they can | fixed |
| V7 | P2 | service.py | A phone, a guest too, could freeze the app with a made-up recording length | the length is compared, never counted through | fixed |
| V8 | P3 | service.py, cloud_relay_client.py | A page whose picture is inside its address made the room state too big for the relay | only real picture addresses are sent; oversize messages are dropped, not the link | fixed |
| V9 | P3 | service.py, extension service.ts | Errors for one phone could reach its friends | addressed to that phone | fixed |
| V10 | P3 | roomReducer.ts | Invite sheet: a slow answer was thrown away and later shown as "No answer" | any recent answer is used | fixed |
| V11 | P3 | local_api.py | A listener from before a restart skipped new events | a number ahead of ours is ignored | fixed |
| V12 | P3 | cloud_relay_client.py | A slow seek or tab switch held up every phone's keys over the relay | those run beside the rest | fixed |
| V13 | P3 | App.tsx | With the PC asleep the phone still said "Playing" | uses the relay's word on the PC | fixed |
| V14 | P3 | roomConnection.ts | A paste over 200 characters was cut without a word; a QR of a deleted room was retried for ever | sent in parts, says where it stops; goes back to the saved TV | fixed |
| V15 | P3 | roles.py | A full disk could end the relay session on a role change | kept in memory, logged | fixed |
| V16 | P3 | roles.py | A roles.json nobody can read makes every phone an owner | accepted: written in one step so it does not break halfway, and an owner is never locked out | accepted |
| V17 | P3 | App.tsx, index.css | The page was 8 px wider for a moment while Browse slid in on a small phone | cut off at the edge only while it moves | fixed |
| V18 | P3 | control/window.py, wizard.py, qt_common.py | PC Help page, set-up wizard and drop-downs looked unfinished | rows with a line of help each, "Step 1 of 5", a drawn arrow | fixed |
| V19 | P3 | extension Qr.tsx, setup.tsx | The QR's corners touched the card edge; the code broke over two lines | full quiet zone, no wrap | fixed |
| V20 | P3 | tests/e2e_support.py | A test app that started slowly was left running for ever | stopped; 60 s to start on a busy PC | fixed |
| W1 | P2 | voice/replies.py | "Volume is now 0 percent" spoken after every second volume change | the phrase no longer names a level nobody measured; test | fixed |
| W2 | P3 | service.py | V9 missed numbered typing: friends still saw that error | addressed to its phone; test | fixed |
| W3 | P3 | local_api.py | Events meant for one phone went to every Wi-Fi phone | left out of the other streams; test | fixed |
| W4 | P3 | roomConnection.ts | A new QR code was given up on after one hiccup when the saved TV had been failing | each start counts afresh; test | fixed |
| W5 | P3 | cloud_relay_client.py | A message full of accents grew past the PC's limit at the relay and cut the TV off | the PC accepts what the relay can make of 32 KB | fixed |
| W6 | P3 | fastpath.py, fastpath.ts | "google edge", "search google for bing" ended in an internal error | query and engine read by name; shared test phrases | fixed |
| W7 | P3 | hud/viewmodel.py | "Listening..." stayed on the TV when a recording was turned away | cleared; test | fixed |
| W8 | P3 | control/wizard.py | Setup silently dropped a missing or cut-short Gemini key | says so on that step; test | fixed |
| W9 | P3 | control/qt_common.py, window.py | One wrong number in config.env kept the window from opening | the default, as in the app itself; test | fixed |
| W10 | P3 | control/window.py, wizard.py | A file Windows would not write failed without a word | said; diagnostics are copied anyway; test | fixed |
| W11 | P3 | crash_reports.py | Mac home folders and names with a space kept (part of) the name | removed; test | fixed |
| W12 | P3 | NowPlayingCard.tsx | A picture the page may not load left an empty box | the TV icon | fixed |
| W13 | P3 | dashboard/index.html | Made-up numbers stayed, without their label, when the real ones could not be read | hidden, only the reason shows; e2e test | fixed |
| W14 | P3 | brain.py | On a Mac, Ollama was never started (a Windows-only option) | per system; test. Real Mac: not tried | fixed |
| W15 | P3 | service.py | "Recording too long" answered a part phones do not track | answers the recording; tests | fixed |
| W16 | P3 | extension tv.tsx | The pairing screen could close itself when Chrome restarted the worker | waits for the relay's list | fixed |
| W17 | P3 | extension tv.ts, players.ts | Play/pause acted on every frame: one player stopped, another started | one player chosen; test | fixed |
| W18 | P3 | docs/store | The promo tile still had the old blue design; the popup picture was cut off | made by the same script as the rest | fixed |
| X1 | P2 | PairPanel.tsx, QRScanner.tsx | On a 320-430 px phone the code form was wider than the screen; a wrong code closed the form | fits; the code stays with the reason under it; e2e | fixed |
| X2 | P2 | graph.py, roomReducer.ts, Toasts.tsx | A blank message; "Done" for everything; messages piled over the page | says what happened ("Paused", "Volume 40%"); small pills that replace each other; tests | fixed |
| X3 | P2 | contracts.py, timers.py, fastpath, extension | A timer could be started but never stopped | feature 2 below; unit, contract and e2e tests | fixed |
| X4 | P2 | App.tsx, MiniPlayer.tsx | Playback and the tabs scrolled out of reach | tabs stay at the top, a slim playback bar at the bottom; e2e | fixed |
| X5 | P2 | KeyPad.tsx, App.tsx | Phone on its side (568x320, 844x390): keys lay on each other, targets under 44 px | laid out by the room they have; e2e at both sizes | fixed |
| X6 | P2 | CommandBar.tsx, roomConnection.ts | A command that failed to send lost its text | back in the field with "Try again"; test | fixed |
| X7 | P3 | FriendsBar.tsx, InviteSheet.tsx, INSTALL.md, wizard.py, window.py, setup.tsx | The guest rule was told in five ways | one rule everywhere | fixed |
| X8 | P3 | main.py | In the practice run (`--dry-run`) every phone was an owner | roles as in the real app | fixed |
| X9 | P3 | hud/tv_overlay.py | The TV's pairing card had no app name and no address; banded shadow, hairline marks on toasts | name, address and large code; smooth shadow, thick marks | fixed |
| X10 | P3 | control/window.py, icons.py | Windows' icon font differed from the phone's icons (and is missing on a Mac); "10" on skip; sidebar scrollbar in a small window | the phone's own shapes, test keeps them equal | fixed |
| X11 | P3 | control/wizard.py | The AI step spoke of keys and models; pairing ended without a moment | plain words; the code makes way for a lit tick | fixed |
| X12 | P3 | extension setup.tsx | A wall of text, one narrow column on a wide screen | shorter, details folded away, two columns from 1024 px | fixed |
| X13 | P3 | NowPlayingCard.tsx, useListMotion.ts | The play button moved 55 px when something started; closing a tab made the rest jump | same height at rest; what stands below glides | fixed |
| X14 | P3 | favorites.ts | Default buttons repeated the keys above them | useful ones; only for people who never changed theirs | fixed |
| X15 | P3 | browser-extension/package.json | The extension said 0.8.0, the app 0.9.0 | both 0.9.0 | fixed |
| X16 | P3 | tests/daemon/test_control_center.py or test_service.py | One of these failed once in a full run; the cause was not found; 34 runs since passed | watched | open |
| X17 | P3 | App.tsx, ViewStage.tsx | On a busy phone the page could widen for a moment while a view slid in: the timer that cut it off ran out before the slide | cut off until the slide reports its end; test | fixed |
| X18 | P3 | control/window.py, qt_common.py | The licence page was one loose line; the setup pages were plain | a card; the phone's lamplight on every setup page | fixed |
| X19 | P3 | NowPlayingCard.tsx, App.tsx | On a small phone on its side, play was below the first screen | a compact card under 420 px of height; e2e | fixed |
| X20 | P3 | executors/fakes.py | The practice run played films without a length, so nobody saw the seek bar there | a 42-minute film with a running clock; test | fixed |
| X21 | P2 | TabList.tsx, SettingsSheet.tsx | WCAG 2.5.3: the spoken names of a TV tab and of "Activity log" left out words shown on them, so voice control missed them | the visible words are the name; axe: 0 findings on 6 screens in 8 themes | fixed |
| X22 | P3 | README.md, docs | The docs said eight favourites and did not know cancelling timers; no notes for what comes after 0.9.0 | corrected; `docs/RELEASE_NOTES_NEXT.md` drafted | fixed |
| Y1 | P2 | extension executor.ts | Saved pages could not be opened or removed from the phone on a TV with the extension: the phone names them by id, the extension looked at titles only | ids first; test with the phone's own words | fixed |
| Y2 | P2 | infra apigw.py, relay_router.py | One throttled message to a healthy PC made the relay call it offline until it reconnected | only a closed connection clears it, else "try it again"; test (needs a relay deploy) | fixed |
| Y3 | P2 | CommandBar.tsx | A failed command was sent again by itself when the mic had been tapped again | not given back while dictating; test | fixed |
| Y4 | P3 | service.py | "Remove guests" could lock out a browser on the PC itself for good | the PC is never revoked, and an old entry is ignored; test | fixed |
| Y5 | P3 | guard.py, local_api.py | A Wi-Fi neighbour's `.local` name pointed at 127.0.0.1 got the PC's own trust | such a page needs a token like any phone; test | fixed |
| Y6 | P3 | service.py, extension service.ts | "Buy" had no limit: a rogue guest could open a hundred pages | one page per ten seconds; tests | fixed |
| Y7 | P3 | extension service.ts, executor.ts | "Stop everything" waited up to 45 s behind a command that hung, which could still act later | runs at once and ends the other; tests | fixed |
| Y8 | P3 | TimerList.tsx | A new timer first showed a wrong time ("5:33") | counted from its arrival; test | fixed |
| Y9 | P3 | roomReducer.ts | Typed words were lost when the PC was offline, too busy or silent | given back in every case; test | fixed |
| Y10 | P3 | App.tsx, roomReducer.ts, roomConnection.ts | A question asked from another tab was invisible; questions and timers trusted the phone's clock to match the PC's | goes to the Remote tab; counts from arrival; the clock difference is measured; tests | fixed |
| Y11 | P3 | gemini.py, stt_engine.py | Waited once more after the last failed try (up to 4 s before the next AI) | no wait after the last; tests | fixed |
| Y12 | P3 | command_queue.py, service.py | Phones showed "cancelled" and Python errors; a sleep timer looked like someone pressing Stop | plain sentences; "Sleep timer: Pause"; tests | fixed |
| Y13 | P3 | tts.py | The Windows voice left a file and a running PowerShell behind when it was cut off | always cleaned up; test | fixed |
| Y14 | P3 | vision_grounding.py, main.py | Reading the screen held up the touchpad, and always looked at the main screen | off the event loop; the screen from Settings; `mss.mss` (deprecated) replaced; test | fixed |
| Y15 | P3 | TabList.tsx | The second of two tabs closed quickly came back for a moment | stays out of sight | fixed |
| Y16 | P2 | roomConnection.ts, useRoomSocket.ts | A phone that lost its network said "Connected" for up to 73 s and "Sending" for 45 s | reacts to the phone's own "offline"; a press nobody answers is given up after 5 s; tests | fixed |
| Y17 | P2 | Slider.tsx | Scrolling with a thumb on the volume or seek bar changed the volume or jumped in the film | only a sideways move or a tap counts; "Back to 25:43" after a far jump; tests | fixed |
| Y18 | P2 | PairPanel.tsx | A code typed with 0, 1, I or O left Pair grey without a reason; a refused code was reported twice | says why; once, where you type; tests | fixed |
| Y19 | P3 | Toasts.tsx, service.py, graph.py | Messages covered the keys in use and said "Done" or "Mute switched"; closing the wrong tab could not be undone | confirmations at the top; "Muted", "Showing ...", "Closed ..." with Undo; tests | fixed |
| Y20 | P3 | HomeScreenGuide.tsx, QRScanner.tsx | The iPhone guide took 40 % of the first screen and contradicted "You only do this once" | one line, steps in a sheet, one promise | fixed |
| Y21 | P3 | App.tsx, GuestWelcome.tsx, favorites.ts | A guest got a Keys page it could not use and favourites that close the owner's pages | a short welcome, its own favourites, no Keys; test | fixed |
| Y22 | P3 | FriendsBar.tsx | Two friends were both "iPhone"; owners were not marked | own colour, numbers for namesakes, "Owner"; test | fixed |
| Y23 | P3 | SiteTile.tsx, CommandBar.tsx, OpenLink.tsx, MiniPlayer.tsx, Unfold.tsx, tokens | A site had a different colour in each list; two rings around the command box; the slim bar cut keys in half; the page jumped when the last timer went; a white edge on the play key in light themes | one tile; one ring; a fade; folds away; softer edge | fixed |
| Y24 | P2 | roomConnection.ts | Found in the fix for Y16 by the browser tests: on the direct Wi-Fi link the PC reads one message at a time, so a browser that hung on closing a tab would have cost a healthy phone its connection after 5 s | 10.5 s of silence there; every released PC answers pings; test | fixed |
| Y25 | P3 | App.tsx, ConnectionBadge.tsx | On a phone on its side the command box and half the arrow keys were off the screen | tabs and Settings share one row there | fixed |
| Y26 | P3 | window.py, wizard.py | PC window: transport order unlike the phone's, bare volume number, "New QR code, remove guests" beside a harmless button; setup said "Scan the code" after pairing, and "Set up later" was as loud as Next | same order, percent, apart and red, "You're all set", quiet; unticking Guest says what it gives; test | fixed |
| Y27 | P3 | tv_overlay.py, viewmodel.py, service.py | TV: small, cramped address to type; ragged messages; nothing when a slider moved | larger, one width, one line that follows the slider; tests | fixed |
| Y28 | P3 | setup.tsx (extension) | Switches that are off could hardly be seen; "started debugging" sounded alarming | a clear outline; says what it is | fixed |
| Z1 | P2 | window.py, wizard.py | (Sixth review) The PC window read page titles, typed commands and phone names as HTML: a page could make it open an address on someone's server | plain text everywhere, questions too; test | fixed |
| Z2 | P2 | roomReducer.ts, InviteSheet.tsx | After a friend joined, the invite sheet kept showing the used code until it ran out | an answer without a code clears it, and the sheet asks again; test | fixed |
| Z3 | P2 | App.tsx, service.py, edge_cdp.py, extension index.ts | "Undo" after closing a tab (new in Y19) opened the shortened address: a search came back empty | `tab_reopen`: the PC or extension keeps the whole address and brings the tab back, behind a capability; tests in real browsers | fixed |
| Z4 | P3 | Slider.tsx | A very fast flick could leave the bar stuck | the drag no longer waits for a redraw; test | fixed |
| Z5 | P3 | settings_file.py, window.py | Settings written by hand as "1" or "yes" were turned off by saving another one; Discard failed on a bad number | read as the app reads them; test | fixed |
| Z6 | P3 | command_queue.py, service.ts | "Stop everything" let waiting commands run afterwards | they are answered "Stopped"; tests on both | fixed |
| Z7 | P3 | roomConnection.ts | Timers could be off after switching to a TV with another clock; some reconnects left "Sending" up for 45 s | measured per TV; given up when the connection is replaced; tests | fixed |
| Z8 | P3 | extension index.ts | A trial was only checked when the extension started | with every keepalive | fixed |
| Z9 | P3 | os_controller.py, controller.py, spend_guard.py | Turning the screen off could wait for a window that hangs; "Thinking" could stay on the TV; the spending-cap email gave advice that does not work | a limit; cleared; says to raise the cap (needs a relay deploy) | fixed |
| Z10 | P3 | connect_handler.py, disconnect_handler.py | Rare relay rows: a broadcast during connect can cost one extra reconnect, and a phone can look online for a while | heals by itself; to be done with the next relay deploy | open |
| Z11 | P3 | FriendsBar.tsx, SiteTile.tsx | (Found by the accessibility scan) White initials on some yellow-greens were below AA; a tile's letter became part of the button's name | one lightness for all hues; drawn by CSS; test | fixed |
| AA1 | P2 | wizard.py | (Seventh review) A key pasted in the setup was thrown away unless its choice was ticked too | typing a key picks its choice; test | fixed |
| AA2 | P2 | extension input.ts | Enter from the phone's keyboard did not send forms in Chrome | the key carries its character; real-browser test | fixed |
| AA3 | P2 | extension index.ts | The code on the setup page and the TV could run out while on screen | renewed with every keepalive; test | fixed |
| AA4 | P2 | extension index.ts, edge_cdp.py | Closing the last tab closed the TV's browser | a new tab opens first; real-browser tests | fixed |
| AA5 | P2 | QRScanner.tsx | "Pair again" closed by itself at the next retry | it stays through retries; test | fixed |
| AA6 | P2 | tv_overlay.py | After the TV was unplugged and back, notices stayed on another screen | the overlay follows the TV; test | fixed |
| AA7 | P3 | service.py, usage_report.py, spend_guard.py, service.ts | "Undo" lost the address when it failed; two typing batches could mix; one damaged stats row stopped the report; the spending stop gave up after one failure; a tab action that threw gave no answer | each fixed with a test (the spending stop needs the next relay deploy) | fixed |
| AA8 | P3 | lan_server.py | One phone's messages on the home network are handled one after another | intended: order matters more; commands run in the background | accepted |
| AB1 | P2 | contracts.py, service.py, service.ts, roomReducer.ts | (Third scoring: clarity 7, polish 7.5) A friend's failed command was shown on every phone, and nobody could see who had paused | results say whose they are (`by`, optional: older PCs and phones go on as before); failures stay on their own phone; the rest reads "iPhone 2: Paused" with that phone's colour; tests | fixed |
| AB2 | P2 | SettingsSheet.tsx, App.tsx | "Forget this phone" asked nothing, and could end on "Pairing with your TV…" for good | asks first; the landing page follows; test, tried by hand | fixed |
| AB3 | P2 | roles.py, roles.ts, FriendsBar.tsx | "iPhone" and "iPhone 2" swapped names when a third joined | the PC gives the number once and keeps it; tests on PC and extension | fixed |
| AB4 | P2 | Toasts.tsx, App.tsx | Messages covered the header and tabs, and repeated what the key already showed | own presses with a visible effect are only spoken to screen readers; other short messages take the app name's place in the header; tests | fixed |
| AB5 | P2 | CommandBar.tsx | After a command failed the mic was gone until the text was deleted | the mic stays, a cross clears, typing replaces; test | fixed |
| AB6 | P3 | App.tsx | Browse had another layout than the other tabs on a phone on its side | the touchpad stays on the left everywhere | fixed |
| AB7 | P3 | settings_file.py, wizard.py | The setup spoke of "AIza", "AI brain" and "Groq" | says what to press and why, in plain words | fixed |
| AB8 | P3 | Favorites.tsx, theme.ts, index.css, Unfold.tsx | Favourites jumped when swapped; a theme change went through muddy colours; a list moved 8 px at its end; the page blanked for a moment between tabs | each glides or fades once; reduced motion respected | fixed |
| AB9 | P3 | QRScanner.tsx, PairPanel.tsx | A refused code made the whole card vanish and come back | it stays, the field shakes once; test | fixed |
| AB10 | P3 | ConnectionBadge.tsx, useOnline.ts | Presses while offline got no answer, and the phone blamed the TV when it had no network itself | the badge nudges; "This phone is offline"; tests | fixed |
| AB11 | P3 | App.tsx, FriendsBar.tsx, LogPanel.tsx, roomReducer.ts, HomeScreenGuide.tsx, SettingsSheet.tsx | A promoted phone was told nothing; the owner/guest choice opened between names; Activity showed milliseconds; the same error could stack; the home-screen hint flashed while pairing; opened settings ended below the edge | all fixed; tests for the first four | fixed |
| AB12 | P2 | App.tsx | (Found by the browser tests while fixing AB4) On a phone on its side the hidden app name lay invisibly over the "Keys" tab | it takes no room there; the existing test covers it | fixed |
| AB13 | P3 | (domain) | The web address looks temporary | needs a domain of the owner's: NEEDS HUMAN | open |
| AC1 | P2 | App.tsx | (Eighth review) After the PC app restarted, a guest's phone was told "You're an owner now" and showed the touchpad for a moment | a phone the PC has not listed yet keeps the role it had; test | fixed |
| AC2 | P2 | App.tsx, QRScanner.tsx, PairPanel.tsx | A used or expired invite link (or a friend's QR) led to the start page without a word | the code stands in the form with the reason and what to do; tests | fixed |
| AC3 | P3 | App.tsx, QRScanner.tsx | After "Forget this phone" the code that had worked was shown as refused | cleared once paired; test | fixed |
| AC4 | P3 | extension index.ts, tv.tsx, executor.ts | Hiding the QR could close the browser with its last tab; "toggle" always answered "shown" | a new tab opens first; test | fixed |
| AC5 | P3 | docs/PRIVACY.md | The policy did not name the tab list, nor the small script on each page | both described; public pages made again | fixed |
| AC6 | P3 | edge_cdp.py | Two phones closing the same tab opened a stray one | only a tab that is there is closed; real-Edge test | fixed |
| AC7 | P3 | start_daemon.ps1 | (From source only) A restart emptied the log that said why it crashed | a file for each start; tried with a program that crashes | fixed |
| AD1 | P2 | roomConnection.ts | (Fourth scoring) Scanning the TV's QR again on a paired phone made it a new guest: the owner lost their rights and a ghost stayed on the list | the phone keeps the pairing it has; the link or code is used only when the TV refuses it, and the second copy a code makes is taken off the list; tests | fixed |
| AD2 | P2 | service.py, service.ts, FriendsBar.tsx | Forgetting a TV left the phone on everybody's list, and a lost phone could be removed only at the PC | `phone_remove`: a phone leaves by itself, an owner removes any other after a question (belongs to feature 1); tests on PC, extension, phone | fixed |
| AD3 | P2 | timers.py, graph.py, TimerList.tsx | A shutdown in one minute could be stopped only by knowing the words | it counts down with the timers and has a Cancel button; owners only; older phones show it as a timer; tests | fixed |
| AD4 | P3 | roomReducer.ts | The last command's error stayed next to the next one's success | the next command clears it; test | fixed |
| AD5 | P3 | Toasts.tsx, App.tsx | Short notices covered the tabs or were cut off when the page was scrolled a little | they hang under the tabs, in the page's own layout; test | fixed |
| AD6 | P3 | SiteTile.tsx | YouTube and YouTube Music were both a red Y | a play sign and a note; test | fixed |
| AD7 | P3 | fastpath.py, fastpath.ts | "Pause in 10 minutes" and "set a pasta timer for 12 minutes" needed the AI | understood at once on PC and extension; shared cases | fixed |
| AD8 | P3 | index.css | Changing tabs flashed an almost empty page | the page slides, it does not fade | fixed |
| AD9 | P3 | NowPlayingCard.tsx | "Sending" flickered on every press | shown only when it takes longer than 350 ms | fixed |
| AD10 | P3 | App.tsx | Changing the theme showed text twice for a moment | the layout changes first, then only the colours fade | fixed |
| AD11 | P3 | App.tsx | On its side, the home-screen tip pushed the remote away | shown only upright | fixed |
| AD14 | P2 | roomConnection.ts, FriendsBar.tsx | (Found while trying AD2) A phone that an owner removed kept trying to reconnect and never said why; the question before removing opened behind the bar at the bottom | "This phone is no longer paired" at once, with the ways back; the question takes the panel's place; test, tried with three phones | fixed |
| AD15 | P3 | Toasts.tsx | On its side, an error covered the field to correct | it shows over the touchpad half | fixed |
| AD12 | P3 | QRScanner.tsx, service.py | An offline phone was offered to pair again; Undo failing talked about listing tabs | no such button without a network; its own words; test | fixed |
| AD13 | P3 | agent.test.ts | The licence test failed now and then: its broken signature was sometimes the real one (1 run in about 1,000) | it always changes a character in the middle | fixed |
| AE1 | P2 | Armrest.iss | (Ninth review) Updating ended every program Armrest had started: the user's browser when one of its links had opened it, and Setup itself when opened from that browser | stops Armrest by name and its helpers by folder, never the process tree; the uninstaller too; test; commands tried on stand-ins | fixed |
| AE2 | P3 | roomConnection.ts | A rescan while the network fails could still pair an owner anew, as a guest | once the network is back the phone it was gets one more try first; test | fixed |
| AE3 | P3 | SettingsSheet.tsx | Settings kept counting down after the shutdown was cancelled elsewhere | it counts with the TV's own row; test | fixed |
| AE4 | P3 | graph.py | The countdown and its Cancel button went away when cancelling had failed | only when it worked or nothing was pending; test | fixed |
| AE5 | P3 | service.py | A browser on the PC, away for a day, froze the list of phones | it is left out of the clean-up; no Remove for it at the PC either; test | fixed |
| AE6 | P3 | links.ts | Links ending in a bracket or holding an apostrophe were cut | only the sentence's own punctuation goes; tests | fixed |
| AE7 | P3 | Armrest.iss | An update turned "start when I sign in" back on | it follows what the app's Settings say now | fixed |
| AE8 | P3 | window.py, health.py | "1 days left" | "1 day left" | fixed |
| AF1 | P2 | useInstant.ts, App.tsx | (Fifth scoring) Play/pause, mute and the 10-second keys changed only when the TV had answered: almost a second on a slow connection | they change with the press, and go back when it failed or nothing came of it; 3 ms at 600 ms round trip; tests | fixed |
| AF2 | P2 | useTimersDone.ts | A finished timer simply vanished from the phones | "Time's up: Pasta" with a buzz on every phone, and a line in Activity; works with older PCs; test | fixed |
| AF3 | P3 | Toasts.tsx | A friend's long title lay over the controls, without their name; notices were dark behind an open sheet; an old error lay over the typing keys | short word with the name, cut if long; drawn above sheets; cleared when typing starts; tests | fixed |
| AF4 | P3 | OpenLink.tsx, links.ts | "youtube.com" was refused as a link | an address needs no https://; test | fixed |
| AF5 | P3 | Welcome.tsx | The first owner got no welcome, and the guest's card did not mention tabs | one card for both, never above the keys of a phone on its side; tests | fixed |
| AF6 | P3 | roomReducer.ts, TimerList.tsx | Shutdown: advice about words beside a Cancel button; the guest's countdown touched the edge | the row says it alone; padding; test | fixed |
| AF7 | P3 | KeyPad.tsx, TypeMode.tsx, index.css | Square press shape on the arrow wheel, mixed arrow signs, cards missing in the first frames of a tab change, a "Recent" row flashing up | quarters of the ring, one set of icons, solid from the first frame, a running command is not "recent" yet | fixed |
| AF8 | P3 | graph.py, WatchOnPhone.tsx, PairPanel.tsx | "Open Netflix" was answered with "Done"; a phone on its side was a "tablet"; a computer was told to scan | "Opened Netflix"; "phone"; the code comes first there; test | fixed |
| AF9 | P3 | (kept) | Lock-screen controls are on by default; the touchpad moves down when timers run; the AI needs a key or a download | kept: the setting explains itself and existing phones rely on it; timers must be seen; plain commands need no AI | accepted |
| AG1 | P2 | budget.py, spend_guard.py, template.yaml | (Tenth review) One stranger could use up the relay's monthly cap in about an hour, and it stayed off for everyone until the 1st | each source address has a daily share (100,000 messages; IPv6 by /64) and is then refused; one day can use a tenth of the monthly cap, checked every 5 minutes, and the relay is back at midnight UTC; tests | fixed (in force once the relay is deployed) |
| AG2 | P3 | service.py | No sound output: the phones' whole picture stood still, and the volume slider failed in silence | the volume is read by itself; the slider says so; test | fixed |
| AG3 | P3 | service.py | A slow look at the TV could overwrite a newer one | the last one begun wins, a volume just set stays; tests | fixed |
| AG4 | P3 | service.py | A media player that never answers stopped the commands | 2 s at most; test | fixed |
| AG5 | P3 | service.py | A phone arriving during a poll waited for the next one | it asks for its own; test | fixed |
| AG6 | P3 | policy.ts | Extension: a long paste with emoji lost characters | whole characters are counted; test | fixed |
| AG7 | P3 | Armrest.iss | Un-ticking the start at sign-in in an update did nothing | the entry goes; test | fixed |
| AG8 | P3 | wizard.py | Mac: "Set up later" on the first page switched the start at login on | only once that page was seen; test | fixed |
| AH1 | P2 | wizard.py, room.py, room.svg | (Sixth scoring) The PC's setup looked plain and its buttons stood off the text's edge | a drawn living room beside the steps lights up as they are done, the phone when it is paired; the footer is aligned; test | fixed |
| AH2 | P2 | QRScanner.tsx, Room.tsx | The first page was a card of text | the same room as a picture, two steps instead of three, side by side on wide screens, words and buttons side by side on a phone on its side; e2e test: the scan button is on the first screen of every phone | fixed |
| AH3 | P2 | ConnectionBadge.tsx, App.tsx | A red "PC offline" flashed while pairing worked, and the pairing page flashed on a reload | "Connecting…" until the relay or the PC has said something; tests | fixed |
| AH4 | P2 | App.tsx | A guest's phone on its side showed neither volume nor the command box | header and tabs in one row, tips and the welcome wait for upright; e2e test | fixed |
| AH5 | P2 | CommandBar.tsx, roomReducer.ts | The answer to typed words was easy to miss | it stands in the command box, where the words were; tests | fixed |
| AH6 | P3 | thisDevice.ts, SettingsSheet.tsx | "This phone" on a computer; "Cancel a shutdown" with none coming | the device is named; the button only while one counts down (always for older PCs); tests | fixed |
| AH7 | P3 | useListMotion.ts, Sheet.tsx, index.css | Small jumps: a closed tab cut off the row below it, a closing sheet folded its open section, a new title began blank | the card shrinks with its rows, the sheet stays as it was, the title starts half visible; test | fixed |
| AH8 | P3 | Toasts.tsx | "Did not catch that" came as a heavy red bar | a calm card with a red mark | fixed |
| AH9 | P3 | Mark.tsx | The app's sign was missing on the phone | the lit remote beside the name | fixed |
| AI1 | P2 | graph.py | (Eleventh review) "Skip the intro" (and recap, credits, opening) never worked on the PC: the check that a click was asked for wanted the button's exact words | what the fast path planned came from the user's words and passes; a model's plan is still checked, little words aside; every such phrase is tested through the gate | fixed |
| AI2 | P3 | graph.py | The same check refused names in other scripts and names the app had put right ("you tube") | compared in any script; tests | fixed |
| AI3 | P3 | index.ts | Extension: a phone removed from an owner's phone could pair again with the code it had seen | removing a phone replaces the code wherever it is done; test | fixed |
| AI4 | P2 | fastpath.py, fastpath.ts, graph.py | (Every advertised phrase run through the real runner) "Play lofi", which the setup promises without an AI and the app itself suggests, answered "My brain is not set up" | when no AI answers, "play …" plays what YouTube finds, on the PC and in the extension; what points at the page ("the second one") still says what is missing; shared cases and tests | fixed |
| AJ1 | P2 | usePlayClock.ts, NowPlayingCard.tsx | (Seventh scoring) Pause turned the clock back to the TV's last report, and after a reconnect it showed an old time | the clock stops and goes on where it is, small steps back are not shown, time goes on while the TV is out of reach; tests | fixed |
| AJ2 | P2 | fastpath.py, fastpath.ts, graph.py, executor.ts | Half a command ("timer", "volume", "what can you do"), a site's bare name, "what's playing" and "a bit louder" needed an AI | they are answered by the PC and the extension themselves: a question with choices to tap, or the thing itself; shared cases | fixed |
| AJ3 | P2 | graph.py, executor.ts | "Cancel the timer" with several running stopped all of them, someone's sleep timer too | it asks which; "cancel all timers" and "cancel the pasta timer" work; the answer says what was set; tests | fixed |
| AJ4 | P2 | CommandBar.tsx, App.tsx | Why typed words did nothing was said at the bottom edge, far from them | under the words, until they are changed; test | fixed |
| AJ5 | P3 | fastpath.py, fastpath.ts | "Volume 400" set 100; without an AI "puase" was not understood | it asks for 0 to 100; one slipped letter in a known word is read over when no AI answers; shared cases | fixed |
| AJ6 | P3 | VolumeSlider.tsx, MiniPlayer.tsx, graph.py | Muted showed 0%; "louder" did not say how loud | "Muted" with the level kept; the slim bar and the answer say the level; tests | fixed |
| AJ7 | P3 | useLockScreen.ts | A guest's own music stopped when they joined (lock-screen controls on by default) | off for a guest until they switch it on, unchanged for owners; test | fixed |
| AJ8 | P3 | FriendsBar.tsx | Initials like "P(", and "Connected · 3" with green dots while nothing was connected | letters only; "Phones" without dots; tests | fixed |
| AJ9 | P3 | Still.tsx, Room.tsx, Icon.tsx, index.css | Plain spots: no picture, nothing playing, first pairing, a timer's end | a film still in the site's colour; the room with its TV off; its lamp flickers on for a new TV; a bell that rings | fixed |
| AJ10 | P3 | tv_overlay.py, look.py | The TV's pairing card was a white box | the app's sign, what it is for, the code on its own tile, lamplight | fixed |
| AJ11 | P3 | wizard.py, qt_common.py | The setup ended on a bright "Finish" with no phone paired; a screen was called NE160QDM-NZ5 | "Pair later" until a phone is there; "Screen 1 (main)"; tests | fixed |
| AJ12 | P3 | Favorites.tsx, SettingsSheet.tsx, App.tsx | Edit opened below the edge; with reduced motion a settings group jumped late; the home-screen tip pushed the controls down | scrolled into view; at once; the tip stands below the controls | fixed |
| AJ13 | P3 | fakes.py | The practice run stepped 25 points per "louder" and kept Netflix's address | as Windows does: 2 a key; the address follows | fixed |
| AJ14 | P3 | (kept) | A passing word covers a sheet's title for two seconds | kept: anywhere else it would cover a control | accepted |
| AJ15 | P2 | App.tsx, QuestionCard.tsx | (Used it myself) A question pushed the keys and the box it was asked in down the page, beside an older answer | it takes the place of the picture; the older answer goes; test | fixed |
| AJ16 | P3 | graph.py | "puase" was read over only when the AI was missing, not when it had no idea | then too; tests | fixed |
| AK1 | P2 | fastpath.py/.ts | Twelfth review: ordinary lengths ("1 hour and 30 minutes", "10 minute timer", "half an hour") set the wrong timer or none | `how_long()` reads them all, one place for PC and extension; phrases in the shared list | fixed |
| AK2 | P2 | graph.py, service.ts | An answer to a question ("30") was planned as a new command | `plan_answer()` before anything else; the extension remembers the question for 60 s; tests | fixed |
| AK3 | P2 | fastpath.py/.ts | "news" and "weather" took over real commands; "watch netflix", "search netflix for X" went wrong without an AI | fixed there; phrases | fixed |
| AK4 | P2 | fastpath.py/.ts | Everyday volume and playback words not understood ("mute it", "max volume", "stop playing", "skip 30 seconds") | added; phrases | fixed |
| AK5 | P2 | graph.py | Recovery ran finished steps again | only the step that failed; test | fixed |
| AK6 | P2 | ddb.py, relay_router.py | Two pairing codes of one room worked at once on the relay: a removed phone could use the older one | the room keeps one, out-of-order messages do not bring an old one back; tests. **Needs a relay deploy** | fixed in code |
| AK7 | P3 | bookmarks.py, edge_cdp.py | Saved pages with other alphabets not found; a Netflix seek could wait for ever | words of any alphabet; 2 s | fixed |
| AK8 | P3 | roomReducer.ts | With the extension a finished timer was announced twice | once, in the TV's own words; test | fixed |
| AL1 | P2 | TabList.tsx | Eighth scoring: after a tap the tab jumped to the top while "On screen" stayed on the old one for 4 s | the tap counts until the TV says otherwise; rows keep their places; the live one is never folded away; tests | fixed |
| AL2 | P2 | usePlayClock.ts, NowPlayingCard.tsx | After a skip the clock stood still for 2.5 s, then jumped | it runs on from there, late reports are ignored, a skip that never happened is taken back; tests | fixed |
| AL3 | P2 | VolumeSlider.tsx | A friend's volume was hidden for 1.5 s behind one's own | a level this phone never sent shows at once; test | fixed |
| AL4 | P2 | QuestionCard.tsx, App.tsx | A question pushed the keys down 108 px, "Got it" pulled them up at once | the card is as tall as the player, choices go sideways; the welcome folds | fixed |
| AL5 | P2 | OpenLink.tsx | Typed text without a link had no button and no reason | "Open" is there, and says why not; test | fixed |
| AL6 | P3 | TimerList.tsx, roomReducer.ts, Toasts.tsx | A timer cancelled by a slip was gone | "Undo" starts it again with the time it had left (part of feature 3); test | fixed |
| AL7 | P3 | PairPanel.tsx, QRScanner.tsx | The example code looked typed in; focus lost after a refusal; wrong directions to the code; no reason for "no longer paired" | all four; tests | fixed |
| AL8 | P3 | FriendsBar.tsx | "Connected 2" stood over four phones | who left stands under "Not here now"; test | fixed |
| AL9 | P3 | tv_overlay.py | The TV's pairing card was hard to read from the sofa | code 60 px, address 34, the rest 30 or more | fixed |
| AL10 | P3 | App.tsx, KeyPad, favorites.ts, texts everywhere | Tab left / Prev tab, Back page / Back; the guest's rights worded three ways | one name each; "playback, volume, tabs and voice" | fixed |
| AL11 | P3 | Toasts.tsx, Sheet.tsx, PairPanel.tsx | "Time's up" covered a key and had no close button; the light theme's sheet handle was invisible; a blocked camera named no next step | fixed; test | fixed |
| AL12 | P3 | AppsRow.tsx, App.tsx, NowPlayingCard.tsx | Large screens half empty; no times on a phone on its side | big app tiles, a third column from 1280 px; times beside "Playing" | fixed |
| AL13 | P3 | window.py, health.py, room.py | The PC's Status page was a bare list | the answer in one line, and the living room lit as well as the app works; test | fixed |
| AL15 | P3 | fakes.py | The practice run gave its tabs new numbers at each switch, and could not close, bring back or open one | as a browser does; test | fixed |
| AL14 | P3 | (kept) | "iPhone 2" but "Pixel 8 (2)" | kept: "Pixel 8 2" reads as another model | accepted |
| AM1 | P2 | graph.py `which_timer`, executor.ts | "Cancel the timer and set one for 5 minutes" stopped every timer without asking. | Every step that cancels "the timer" is checked before anything of the sentence is done; the extension asks first too. | fixed |
| AM2 | P2 | `plan_answer`, `planAnswer` | "Which timer?" - "10 minute" started a new timer; "the first one" was not understood. | Lengths are compared as lengths, "first" and "last" count, and an answer never starts a timer. | fixed |
| AM3 | P2 | `_plan_bookmarks`, `planBookmarks` | "Play saved by the bell" and "play my favorite things" looked for a saved page. | "Play" opens a saved page only when the words say page, site, link or bookmark. | fixed |
| AM4 | P3 | `_named_timers`, `same_timer` | A timer could not be cancelled by the length the app itself had said ("1 hour" for 60 minutes). | Lengths are compared, not their spelling. | fixed |
| AM5 | P3 | `which_timer` | A sleep timer and a timer of the same length looked the same in the question. | The sleep timer is called so; of two alike the plain and sooner one goes first. | fixed |
| AM6 | P3 | edge_cdp.py `click_text` | A frame that never answers could hold up a click on words. | 2 seconds for each frame. | fixed |
| AM7 | P3 | graph.py `_announce` | The TV said "Done" aloud after "what's playing", and the wrong word after play/pause. | What was found out is what is spoken. | fixed |
| AM8 | P3 | `_FILLER`, `_plan_web_question` | "Can you play the news" and "what's the volume" became web searches. | "Can you", "let's" and "I want to" are taken off; questions about the remote itself are not searched for. "How do I pair a friend" shows the code. | fixed |
| AM9 | P3 | `success_message` | "Restart" answered "Back 100000 seconds", long skips were told in seconds. | "From the start", and minutes from a minute on. | fixed |
| AM10 | P3 | timer_start | "Timer for 0 minutes" was told about the 24-hour limit. | Its own words. | fixed |
| AM11 | P3 | `plan_text` | "Press enter and go back" looked for that text on the page. | Two commands come before one text. | fixed |
| AM12 | P3 | os_controller.py `key_combo` | A shortcut failed with the pointer in a corner. | The corner stop is off, as for the other keys. | fixed |
| AM13 | P3 | site_policy.py | `google.evil.com` counted as Google's search page. | Only .com, .cat and country addresses. | fixed |
| AM14 | P3 | both planners | Without an AI, "five minutes", "volume thirty", "1.5 hours", "skip 10", "volume up 10", "alarm for 10 minutes" were not understood. | They are, on the PC and in the extension. | fixed |
| AN1 | P2 | edge_cdp.py, fakes.py, extension executor | A tap on Netflix loaded it over the film that was playing. | A film that is on is paused and keeps its tab; a site that is open already comes on screen. | fixed |
| AN2 | P2 | recents.ts, App.tsx | "Recent" offered commands that had failed, and "turn off the pc". | Only what worked is kept, and never a power command (old ones are dropped). | fixed |
| AN3 | P2 | Toasts.tsx, App.tsx | Messages lay over a sheet's buttons. | What was said is taken away when a sheet opens; new messages stand at the top. | fixed |
| AN4 | P2 | Welcome.tsx, App.tsx | The page jumped when a phone joined. | The welcome is there from the first frame and holds the place of the longer text. | fixed |
| AN5 | P3 | App.tsx | The same answer was shown twice, in the box and after a change of tab. | An answer read in the box goes with the box. | fixed |
| AN6 | P3 | App.tsx, MiniPlayer.tsx | A phone on its side had no playback keys on Browse and Keys. | The small player stands at the foot of the right column. | fixed |
| AN7 | P3 | App.tsx | The home-screen tip stood among the controls. | It comes after everything else on the page. | fixed |
| AN8 | P3 | FriendsBar.tsx | Guests who had left piled up. | One is shown, the others are folded away. | fixed |
| AN9 | P3 | roomReducer.ts, timerAgain.ts | A guest could stop a timer and only the guest was offered Undo. | Owners get it too, with the name of who stopped it. | fixed |
| AN10 | P3 | useListMotion.ts | A closed tab left a hole at once. | A picture of the row fades while the others close the gap. | fixed |
| AN11 | P3 | TouchPad, Toasts, KeyPad, BookmarkList, SettingsSheet | Undo lay on the touchpad's hint, dots ran through it, F-keys had another typeface, an empty tab could be saved, a tablet was called a phone. | Each put right. | fixed |
| AN12 | P3 | tv_overlay.py, tokens.json | Second lines on the TV were too small, with a halo round the cards. | Larger sizes, lighter shadow. | fixed |
| AN13 | P3 | control/window.py, room-wide.svg | The PC's Status picture was cropped; the Guest tick box did not say what it did. | The whole picture; the role in words, with Make owner / Make guest. | fixed |
| AN14 | P3 | tv_overlay.py, viewmodel.py, index.css | The moments that matter (a film starts, a friend arrives) looked like any message. | The lamp comes up for both, on the TV and on the phone; the film's picture opens like a curtain. | fixed |
| AN15 | P2 | roles.py | If another program held roles.json for a moment as the PC started, it read as "no roles", and every guest became an owner. | It is read again for up to 2 s. | fixed |
| AO1 | P1 | executor.ts, index.ts | (Fourteenth review, 0b93e0e) In the extension "open Netflix" did nothing from the QR page or a new tab, and "in a new tab" always failed. | The look for a film never stops the opening; tests with a page Armrest cannot reach. | fixed |
| AO2 | P2 | edge_cdp.py, graph.py, executor.ts | "Search Netflix for X" went to a film open in another tab and found no search box. | When a search follows, the site's front page is opened. | fixed |
| AO3 | P3 | edge_cdp.py, index.ts | "Open Netflix" said twice flipped between two Netflix tabs. | It stays in the tab that shows the site; music or a preview on its front page goes on. | fixed |
| AO4 | P3 | viewmodel.py, main.py | After each start the TV greeted known phones as new friends. | Only a phone the PC has never met is greeted. | fixed |
| AP1 | P2 | executor.ts | (Fifteenth review, 612e47f) In the extension "search Netflix for X" searched the page that was leaving. | It waits for the site, and then for its search box. | fixed |
| AP2 | P2 | datafiles.py, bookmarks.py, shared_buttons.py, licensing.py | A file held by another program as the PC started read as empty, and the next save wiped saved pages, shared buttons or a paid key. | Every saved file is read again for up to 2 s; one that stays held is never written over. | fixed |
| AP3 | P3 | edge_cdp.py | A site search looked once for the search box, which many sites draw later. | It looks for up to 6 s after opening the site. | fixed |
| AP4 | P3 | recents.ts | "Shut the pc down" was still kept in Recent. | Every wording the PC takes for it is tested. | fixed |
| AP5 | P3 | App.tsx | A command typed with a space after it never reached Recent. | Compared as it is sent. | fixed |
| AP6 | P3 | graph.py | "Mute" without a sound output said "something went wrong". | "This PC has no sound output right now." | fixed |
| AP7 | P3 | timerAgain.ts | Undo of a timer called "The oven" sent words the PC does not understand. | Such a timer comes back without its name. | fixed |
| AQ1 | P2 | fastpath.py, fastpath.ts, llm/fake.py | (Tenth scoring, 612e47f) "Play X on Netflix" played a YouTube video of that name in practice mode, and was refused without an AI. | It opens that site and searches there; "something on Netflix" opens it. | fixed |
| AQ2 | P2 | graph.py, executor.ts | "What's playing" said nothing was, beside a paused film. | "Paused: Dune". | fixed |
| AQ3 | P2 | App.tsx, index.css | On its side, the Keys tab's down key lay under the small player and was dead; the fade above that bar took taps everywhere. | No small player beside the touchpad's keys; the fade takes no taps. | fixed |
| AQ4 | P2 | roles.py, service.py, service.ts, FriendsBar.tsx, Welcome.tsx, NameForm.tsx | Friends were "iPhone", "iPhone 6", "iPhone 7". | A phone can say whose it is, from its own chip, the welcome or Settings; it tells every TV (part of feature 1). | fixed |
| AQ5 | P2 | fastpath, App.tsx, useLastUndo.ts, roomReducer.ts | "Timer 5 minutes for pizza", "remind me in 10 minutes" and "undo" were refused; a timer cancelled in words had no Undo. | All understood; Undo there too. | fixed |
| AQ6 | P3 | timerAgain.ts | Undo rounded a timer's time. | Exact to the second. | fixed |
| AQ7 | P3 | graph.py, executor.ts | "Sleep timer: pausing in 20 minu…" was cut off. | "Pausing in 20 minutes". | fixed |
| AQ8 | P3 | HomeScreenGuide.tsx | On an iPhone the home-screen app pairs as a second phone, which the owner must make an owner. | accepted: iOS gives it its own storage, and a code that hands out ownership is a risk for a few taps | accepted |
| AQ9 | P3 | MiniPlayer.tsx | Heavy shadow in light. | The card's shadow and a hairline. | fixed |
| AQ10 | P3 | OpenLink.tsx | "That doesn't look like a web link" stayed. | It goes, and offers to search for the words. | fixed |
| AQ11 | P3 | TouchPad.tsx | The hint broke in the middle of a gesture. | It breaks between them only. | fixed |
| AQ12 | P3 | App.tsx | The first page slid in from the side. | Only a change of tab does. | fixed |
| AQ13 | P3 | fakes.py | "Next" changed nothing in practice mode. | The next title plays. | fixed |
| AR1 | P2 | datafiles.py, room.py and every saved file | A save failed for good when a virus scanner or sync tool held the file; a removed phone could come back after a restart. | Saving tries again for a second; the room's changes count at once and are written when the file is free. | fixed |
| AR2 | P2 | fastpath.py, .ts | "Open bbc.co.uk" and other addresses were searched for or refused. | An address said or typed opens. | fixed |
| AR3 | P2 | fastpath.py, .ts | "Skip to the next song" jumped ten seconds. | It goes to the next one. | fixed |
| AR4 | P3 | graph.py | Some answers were a bare "Done". | They say what was pressed or opened. | fixed |
| AR5 | P3 | graph.py | "Turn off the oven timer set for..." read badly. | Long names follow the time. | fixed |
| AR6 | P3 | useLastUndo.ts | After the Undo button, the word "undo" did it a second time; an undo that did not go out was lost. | Once, and only when it was sent. | fixed |
| AR7 | P3 | App.tsx | A name whose message was lost was never told again. | Told again on the next connection. | fixed |
| AR8 | P3 | myName.ts | A cleared name stayed on TVs that were off at that moment. | The phone remembers its old names and corrects them. | fixed |
| AR9 | P3 | contracts.py, myName.ts | Family emoji could not be part of a name. | They can, and are never cut in half. | fixed |
| AR10 | P3 | tvs.ts | A ninth TV was forgotten at once. | The oldest one makes way. | fixed |
| AS1 | P2 | fastpath.py, .ts | Everyday phrases were refused: "jump to 10:00", "add 5 minutes to the timer", "put dune on", "page down". | Understood on both apps; what is not gets "Search YouTube for ..." with one tap. | fixed |
| AS2 | P2 | HomeScreenGuide.tsx | An iPhone's home-screen app joins as a guest and its owner has to find it. | The page with the steps shows it as it joins, with one button to make it an owner. | fixed |
| AS3 | P2 | fakes.py | The practice TV said "Forward 10 seconds" with nothing playing. | It fails with a reason, like the real one. | fixed |
| AS4 | P2 | NowPlayingCard.tsx | After a search the phone still said "Nothing playing". | "The results are on the TV", and how to pick one. | fixed |
| AS5 | P2 | App.tsx, Toasts.tsx, MiniPlayer.tsx | A passing word covered Play while the page was scrolled. | It is said in the command box or the playback bar; over the page only when neither is there. | fixed |
| AS6 | P2 | CommandBar.tsx | "Listening through the keyboard..." before anything listened, in red. | "Tap the mic on your keyboard and speak", with a Cancel button. | fixed |
| AS7 | P3 | roles.py, FriendsBar.tsx, tv_overlay.py | Friends' colours were alike and changed with a name. | The PC gives each phone one of eight colours for good; phones and TV show the same. | fixed |
| AS8 | P3 | graph.py, service.ts | "Ask the owner", without a name. | "Ask Ann", when the owner gave a name. | fixed |
| AS9 | P3 | Track.tsx | Near zero a slider's fill was a sliver, and the knob hung over the edge. | A whole round end; the knob stays inside. | fixed |
| AS10 | P3 | qt_common.py, tv_overlay.py | The light in the setup and on the TV's card ended in a hard line. | It fades out before the edge. | fixed |
| AS11 | P3 | several | Small things: code off centre, many timers push the page away, "Recent" kept one-time commands, the app reopened on an old tab, PC settings began with keys. | All changed. Accepted: a timer brought back by Undo is announced as set. | fixed |
| AS12 | P3 | graph.py | "Play dune" on an ordinary web page was refused without a next step. | One tap plays it on YouTube. | fixed |
| AT1 | P2 | fastpath.py, .ts | "Put the subtitles on" and "show me netflix" were taken for titles and replaced the film. | Controls, sites and things on the PC are no titles. | fixed |
| AT2 | P2 | edge_cdp.py, executor.ts | A typed address loaded over a film that was playing. | The film is paused and keeps its tab; only once the new page is there. | fixed |
| AT3 | P3 | fastpath.py, .ts | "Which timer?" did not know its own choices when a timer had a long name. | A choice that was offered is taken by its name, whatever the words. | fixed |
| AT4 | P3 | timerAgain.ts | Undo of a reminder lost its words; a screen-off timer had no Undo. | Both come back as they were. | fixed |
| AT5 | P3 | fastpath.py, .ts | "open bbc.co.uk in a new tab" and an address inside a longer sentence were refused. | Understood. | fixed |
| AT6 | P3 | edge_cdp.py | A mistyped address gave no reason. | "I can't find ... Check the address, and that the PC is online." | fixed |
| AT7 | P3 | room.py, main.py | "Delete my cloud data" could stop halfway while a program held the room's file. | The new room counts at once; the app restarts when it is saved. | fixed |
| AT8 | P3 | datafiles.py | A held counter file froze the app for a second at each save. | Counters, history and voice files do not wait. | fixed |
| AU1 | P2 | App.tsx, undoByWords.ts | "Undo" after a typed volume, timer or "close the tab" said there was nothing to undo. | The word takes back what the last words did, or says that it can't. | fixed |
| AU2 | P2 | CommandBar.tsx, roomReducer.ts | "Sorry" with a suggestion covered keys, the offline card and other tabs for 15 s. | It opens inside the command box and goes with the page, an undo or the connection. | fixed |
| AU3 | P2 | graph.py | "Play dune" was refused on an ordinary web page. | It plays; only a page with a video is kept, with one tap to leave it. | fixed |
| AU4 | P2 | fastpath.py, .ts | "Set an alarm for 7 pm", "sleep in 45 minutes", "timer 10 minutes tea" were refused. | Understood, also by the clock (part of the timers, no new feature). | fixed |
| AU5 | P2 | QuestionCard.tsx | Answers were cut off at the card's side. | Short words that wrap; the full sentence for screen readers. | fixed |
| AU6 | P3 | roomReducer.ts | The hint after a search went away with "volume 30". | It stays until the page changes. | fixed |
| AU7 | P3 | FriendsBar.tsx | The panel for a phone opened far from its name. | Under the group its name is in. | fixed |
| AU8 | P3 | QRScanner.tsx | A bad link said "no longer paired", or nothing. | It says what is wrong with the link and what to do. | fixed |
| AU9 | P3 | window.py, settings_file.py | Settings: broken arrow boxes, a two-letter language code. | A plain field with its unit, a list of languages (one set by hand stays). | fixed |
| AU10 | P3 | graph.py, service.ts | "Type hello" offered a YouTube search. | It says where typing is; a guest is told who may. | fixed |
| AU11 | P3 | several | Small things: "Opened it", "Local", the gear in the middle of the header, capitals lost in a link. | All changed. | fixed |
| AU12 | P2 | edge_cdp.py | Found while testing AT2: "Back" in the tab opened beside a film showed an empty page. | The empty first page of a new tab is no page to go back to. | fixed |
| AV1 | P2 | fastpath.py, fastpath.ts | "Show me funny cats" without the AI helper searched for a piece of the program's own text. | The words themselves are searched; plain assertions, not only the fixture. | fixed |
| AV2 | P2 | edge_cdp.py | An address that failed for another reason than a wrong name loaded the film's page again. | Every reason ends at once with its own words; the film stays. | fixed |
| AV3 | P3 | edge_cdp.py | A slow address that was given up left an empty tab. | The tab is closed, also when the command is cancelled. | fixed |
| AV4 | P3 | undoByWords.ts, useLastUndo.ts | "Undo" after a jump went to a place the TV had reported long before. | The place is worked out for the moment of the jump. | fixed |
| AV5 | P3 | fastpath | "At 7", as the answer to "How long?", was 7 minutes. | It is a time of day. | fixed |
| AV6 | P3 | graph.py, executor.ts | "Cancel the 7 alarm" did not find "7 pm". | A time without am/pm finds the one alarm it fits. | fixed |
| AV7 | P3 | fastpath | An alarm across the change to summer time was an hour off. | Counted by the clock on the wall. | fixed |
| AV8 | P3 | fastpath | "12:30" just after midnight was half a day away. | The next time the clock says so. | fixed |
| AV9 | P3 | roles.py, main.py | A new room while the roles file was held: the first phone could become a guest. | The restart waits for both files. | fixed |
| AV10 | P3 | fastpath | "Play will.i.am" was taken for an address. | A one-letter part is no address. | fixed |
| AW1 | P2 | App.tsx, CommandBar.tsx, roomReducer.ts | The box kept an older answer, or the answer (with *Undo*) stood at the foot of the page. | The box answers the last words and nothing older; *Undo* is inside it; "Rice timer cancelled" instead of "Timer cancelled"; long answers under the field. | fixed |
| AW2 | P2 | useLastUndo.ts | "Undo" reached back past later commands to an old timer. | Only the last thing counts, otherwise "I can't undo …". | fixed |
| AW3 | P2 | graph.py, executor.ts | A question asked during a film put a search page over it. | An offer: "Search the web". "Search the web for …" goes at once. | fixed |
| AW4 | P2 | fastpath, graph.py, executor.ts | "How long is left on the rice timer" searched the web. | New answer: "8:00 left", for timers and films. | fixed |
| AW5 | P2 | fastpath | "Play it slower", "make it louder", "thanks" looked for a video. | Controls are controls; thanks gets an answer. | fixed |
| AW6 | P3 | Toasts.tsx, timerAgain.ts | "Time's up" was gone after six seconds. | Stays until seen (10 minutes at most), with *+5 min*. | fixed |
| AW7 | P3 | timerAgain.ts, contracts.py | An undone timer came back as "4 minutes and 59 seconds". | New ability `timer_back`: it keeps its name. Older PCs get the old words. | fixed |
| AW8 | P3 | Track.tsx, TabList.tsx, useListMotion.ts, KeyPad.tsx | Half volume ended past the middle; a closing tab's words lay over the next; the keys' switch moved under the finger. | All three. | fixed |
| AW9 | P3 | favorites.ts, Suggestions.tsx, recents.ts | No sleep timer to find; "Recent" kept things nobody repeats. | A *Sleep timer* button and idea; only what is worth repeating stays. | fixed |
| AW10 | P3 | window.py, health.py | Settings' labels, the touchpad switch and the phones' columns were uneven; "AI brain" here, "AI helper" there. | Lined up; phones have their letters and colour; "AI helper"; the status rows stand there while checking. | fixed |
| AW11 | P3 | graph.py, FriendsBar.tsx, SettingsSheet.tsx, QuestionCard.tsx | A guest who types was not told whom to ask; *Make guest* was the bright button; a heart for "Colour"; "30%" without its question. | All changed. | fixed |
| AW12 | P3 | roomReducer.ts, QuestionCard.tsx, CommandBar.tsx, TimerList.tsx, viewmodel.py, App.tsx | Found while trying it: a friend's question showed on every phone; a question half out of view at 320 px; a warning sign on an offer; a sleep timer called "40 minutes"; "Tab closed" without *Undo*. | All changed. | fixed |
| AX1 | P2 | App.tsx, roomReducer.ts | *Undo* beside a tab closed by its key took back the volume of earlier. | *Undo* belongs to the tab itself: the TV's news says which one is gone. | fixed |
| AX2 | P2 | useLastUndo.ts | "Undo" by word reached past a button pressed since. | Any later command, by word or key, ends it. | fixed |
| AX3 | P3 | fastpath | "7 p.m.", "the alarm at 7", "the timer for the pasta" were not understood when cancelling. | Everyday words for it. | fixed |
| AX4 | P3 | fastpath, graph.py, executor.ts | "Cancel all alarms" stopped the pasta timer too. | Only what rings by the clock. | fixed |
| AX5 | P3 | fastpath | "How long do I have left", "when is my alarm", "… left in the game" searched the web. | They are answered. | fixed |
| AX6 | P3 | executor.ts | On a page extensions may not look into, a question failed instead of being searched. | Such a page has nothing playing. | fixed |
| AX7 | P3 | App.tsx | An older PC was asked to undo what it cannot. | The phone checks its abilities and says so. | fixed |
| AX8 | P3 | roomReducer.ts, App.tsx | An unnamed bell stayed after *+5 min* elsewhere and hid friends' news; a length picked from the question could not be undone. | All three. | fixed |
| AY1 | P2 | timers.py, timers.ts, fastpath, graph.py, executor.ts, contracts.py, roomReducer.ts | No words stopped a timer that rang, and one answered on one phone went on ringing on the others. | The TV remembers what rings (`RoomState.ringing`, new button `timer_seen`, only on TVs that list it). "Stop", "ok", "snooze", "5 more minutes" and ✕ answer it, everywhere. | fixed |
| AY2 | P2 | fastpath, graph.py, App.tsx | "Cancel", "no" and "undo" did not stop a shutdown that counted down. | For that minute they are about the shutdown (owners). | fixed |
| AY3 | P2 | roomReducer.ts, CommandBar.tsx | "Not connected yet" under "Connected"; an old error under a new recording. | Gone when the TV is back; the microphone starts afresh. | fixed |
| AY4 | P2 | NowPlayingCard.tsx, index.css | From one film to the next the picture was squeezed to a sliver, and the glow had an edge. | The new picture fades over the old one in the same frame; the curtain is for a start from nothing. | fixed |
| AY5 | P3 | siteLetter.ts | `bbc.co.uk` went by "C". | Endings like `co.uk` are no name. | fixed |
| AY6 | P3 | fastpath | "Add 5 minutes", "make it 20 minutes", "pause the timer", "close all tabs", "what's the time", "good night" did nothing useful. | Done, explained or asked. | fixed |
| AY7 | P3 | App.tsx | A thumb that came down on the touchpad could not scroll to the favourites. | Favourites first. | fixed |
| AY8 | P3 | graph.py, executor.ts | "Go to 1:05:00" in a film of 42 minutes jumped to its end. | "This one is only 42:00 long". | fixed |
| AY9 | P3 | graph.py, executor.ts, viewmodel.py | An alarm was called a timer; more time did not say for which timer. | "Alarm set for 7 am", "It's 7 am", "Added 5 minutes to the pasta timer". | fixed |
| AY10 | P3 | Favorites.tsx, SettingsSheet.tsx, wizard.py | Icons out of line when a name wraps; a long text for the lock screen; "paired" said twice at the end of the setup. | All three. | fixed |
| AZ1 | P2 | fastpath | "Snooze for ten minutes" and "add five minutes to the pasta timer" were not understood at a bell. | Spoken numbers count there too. | fixed |
| AZ2 | P2 | fastpath, edge_cdp.py, executor.ts, bookmarks.py | Phones type a curly apostrophe: "what's playing" and names with one were not found. | Read as a straight one everywhere. | fixed |
| AZ3 | P2 | useTimersDone.ts, roomReducer.ts | A phone that came back after a bell had started stayed silent. | It rings, unless it was answered meanwhile. | fixed |
| AZ4 | P3 | graph.py, executor.ts | "Stop all timers" left the ringing one ringing. | Those too. | fixed |
| AZ5 | P3 | graph.py, executor.ts | A new timer without a name silenced a bell. | It does not. | fixed |
| AZ6 | P3 | timers.py, timers.ts | An alarm that was moved kept its old time as its name. | It says the new time. | fixed |
| AZ7 | P3 | graph.py | A guest's "stop" in the minute before a shutdown was refused, also when it was about the film. | For guests it is about the bell or the film. | fixed |
| AZ8 | P3 | timers.py, timers.ts | Timers without end could be set. | Twenty at once. | fixed |
| AZ9 | P3 | graph.py, executor.ts | "Skip 20 minutes" past the end of a film ended it. | "Only 20:00 of this one is left". | fixed |
| BA1 | P2 | TimerList.tsx, viewmodel.py, graph.py, fastpath, executor.ts | An alarm looked like a timer: "7:00 13:05:12". | A bell, "Alarm · 7 am, in 13 h 5 min"; the time says which half of the day; "cancel the alarm" is about the alarm; no seconds from an hour on. | fixed |
| BA2 | P2 | os_controller.py, macos/os_controller.py, Favorites.tsx, contracts.py | "Screen off" could not be undone from the sofa. | The button becomes "Screen on" until someone touches the PC; "screen on" works as words too. | fixed |
| BA3 | P2 | graph.py, fakes.py | "Paused" with nothing playing. | "There is no video playing here". | fixed |
| BA4 | P2 | App.tsx, Toasts.tsx, CommandBar.tsx | Answers turned up in four places. | What this phone did: in the command box, or near the thumb. What friends do: in the header. An answer in words has no tick. | fixed |
| BA5 | P2 | fastpath | Names of some buttons, "hello", "who is connected", "restart the film", "cancel everything", a timer called "fish and chips": not understood. | Understood; a test holds every button's name to it. | fixed |
| BA6 | P3 | useArrivals.ts, roomReducer.ts | A new name was told to nobody. | "iPhone 2 is now Maya", and the phone itself is told. | fixed |
| BA7 | P3 | BookmarkList.tsx | A page that was saved could be saved again. | "This page is saved", with a full heart. | fixed |
| BA8 | P3 | window.py, qt_common.py, health.py | PC settings: three left edges, one field higher; the voice row had no button. | One edge, one height, "Open Settings". | fixed |
| BA9 | P3 | PairPanel.tsx, InviteSheet.tsx, Favorites.tsx | The code's example stood too high; a word alone on a line; dots nobody explained. | All three. | fixed |
| BA10 | P3 | graph.py | "Cancel the timer" also stopped an older bell. | Only the timer that runs. | fixed |
| BB1 | P2 | graph.py, executor.ts, fastpath | (Twenty-first review, 8afc129) An alarm with a name was a timer to words: "cancel the alarm" missed it. | The PC marks alarms (`TimerInfo.alarm`); words, lists and bells use it. | fixed |
| BB2 | P2 | graph.py, executor.ts | "Cancel all timers" deleted the morning's alarm. | Alarms stay and are named; "cancel everything" takes them too. | fixed |
| BB3 | P2 | useArrivals.ts | "Maya is now iPhone" each time the PC went away: the relay knows no names. | Only the PC's list tells of a new name. | fixed |
| BB4 | P2 | fastpath (both) | "Timer 10 minutes for pasta and play dune" made a timer called "Pasta and play dune". | A command after "and" is a command. | fixed |
| BB5 | P3 | timers, timerAgain.ts | A cancelled alarm came back as a timer. | "Bring back the alarm with ...". | fixed |
| BB6 | P3 | graph.py | A snooze that was refused had stopped the bell already. | Refused first. | fixed |
| BB7 | P3 | relay.ts | The extension's waiting time started over when a socket never opened. | Only a socket that opened resets it. | fixed |
| BB8 | P3 | roomReducer.ts | "The results are on the TV" went away after an alarm, "screen on" or an answer. | Kept. | fixed |
| BB9 | P3 | BookmarkList.tsx, service.py | "This page is saved" for another page of the same site (phones get shortened addresses). | The PC says it. | fixed |
| BC1 | P2 | legal_pages.py, docs | (Sixteenth scoring, 8afc129) The website's pages showed "[PUBLISHER NAME]" and drafting notes, in another typeface. | The details live in docs/publisher.json; what is blank is left out; the app's look and theme; `--release` fails until they are filled in and read. | fixed (details: NEEDS HUMAN) |
| BC2 | P2 | App.tsx, Favorites.tsx | Favourites moved under the thumb when a film or a timer came or went. | They stand right under the command box; timers and suggestions are below, and the next timer beside the heading. | fixed |
| BC3 | P2 | roomReducer.ts, timerAgain.ts | No Undo after "cancel all timers". | One Undo for all of them. | fixed |
| BC4 | P3 | useLastUndo.ts, App.tsx | "I can't undo ..." had a green tick; words that did nothing stood in the way of "undo". | No tick; they are passed over. | fixed |
| BC5 | P3 | fastpath (both) | "vol 45", "when does it finish", "reopen tab" and others were not understood. | They are. | fixed |
| BC6 | P3 | graph.py | A question opened a search over a paused film. | It is offered, as while one plays. | fixed |
| BC7 | P3 | AskFirst.tsx, NowPlayingCard.tsx, NameForm.tsx, FriendsBar.tsx, PairPanel.tsx, wizard.py | "Forget?" opened half out of sight; the seek knob vanished offline; names stopped silently at 24 letters; old news of a role stayed; the setup's last button stood elsewhere. | All five. | fixed |
| BC8 | P3 | fakes.py | Practice mode: a reopened tab had lost its film. | It comes back as it was. | fixed |
| BD1 | P2 | timers.py, timers.ts | (Twenty-second review, e4ff02d) Undo after "cancel all timers" brought back only the last: one change for each timer. | One change for all that were cancelled together. | fixed |
| BD2 | P3 | fastpath (both), timerAgain.ts | Nine or more timers brought back at once: "internal error". | Undo is offered for up to eight; more are not understood. | fixed |
| BD3 | P3 | graph.py, executor.ts | "There is no any timer." | "There is no timer or alarm to cancel." | fixed |
| BD4 | P3 | graph.py | "Cancel everything" left a shutdown counting down. | It calls it off (owners). "All timers" still does not. | fixed |
| BD5 | P3 | graph.py, executor.ts | A snoozed alarm came back as a timer. | It stays an alarm. | fixed |
| BD6 | P3 | graph.py | Spoken replies called an alarm a timer, and did not say which one stays. | They say what the TV found. | fixed |
| BD7 | P3 | edge_cdp.py, service.py | "Reopen the tab" could bring back an advert Armrest had closed. | Those are not remembered. | fixed |
| BD8 | P3 | roomReducer.ts | "Undo" stuck on words the TV refused or lost. | It passes over them. | fixed |
| BD9 | P3 | roomReducer.ts | After changing TVs, "undo" set the old TV's volume. | A change of TV ends it. | fixed |
| BD10 | P3 | roomReducer.ts | No Undo when the result came before the change and one timer went. | Either order. | fixed |
| BD11 | P3 | PRIVACY.md | The IP address was said to be kept one hour; it can be two days. | It says so. | fixed |
| BE1 | P2 | App.tsx | (Seventeenth scoring, e4ff02d) "Time's up" covered the offline card, greeted guests who came after it rang, and stayed on a removed phone. | Hidden while the TV is out of reach, not told to newcomers, gone with the pairing. | fixed |
| BE2 | P3 | App.tsx, roomReducer.ts | An old message came back as a pill when the playback bar went. | Said once. | fixed |
| BE3 | P2 | QuestionCard.tsx | A question pushed the play button down. | The card has the player's height; more answers are reached by swiping. | fixed |
| BE4 | P3 | App.tsx | A phone made an owner was greeted twice. | Once. | fixed |
| BE5 | P3 | fastpath (both) | "Volume 120" offered 20 to 80%. | 60, 80 and 100%. | fixed |
| BE6 | P3 | graph.py | "Faster" did not say how fast. | "Speed 1.25x". Beside "Playing" it is not shown: older PCs do not report it. | fixed |
| BE7 | P3 | favorites.ts | An added row nobody filled stayed after Done. | It goes. | fixed |
| BE8 | P3 | fastpath (both), CommandBar.tsx | "Remind me about pasta in 12 minutes" was not understood, and was cut off without a sign. | Understood; long words end in an ellipsis. | fixed |
| BE9 | P3 | TimerList.tsx, FriendsBar.tsx | The timer beside the favourites had no name; "Make owner" was the brightest button. | Both. | fixed |
| BF1 | P2 | fastpath (both) | (Twenty-third review, 855f4a0) "Remind me about the pasta" could not be cancelled, changed or asked about by its name. | The name is "Pasta", as everywhere. | fixed |
| BF2 | P3 | timers.py, timers.ts | "Make it 20 minutes" made a timer of an alarm. | It stays one. | fixed |
| BF3 | P3 | timerAgain.ts | "+5 min" did the same to an alarm that rings. | It stays one. | fixed |
| BF4 | P3 | roomReducer.ts, useLastUndo.ts | "Undo" met the wrong words when answers came out of order or were lost. | The words that did nothing are remembered, not counted. | fixed |
| BF5 | P3 | fastpath (both) | "Set an alarm for 20 minutes" was no alarm. | It is ("Alarm in 20 minutes"), and "wake me in ..." too. | fixed |
| BF6 | P3 | TouchPad.tsx | A held scroll button could go on after the connection dropped (read in the code, not seen). | It stops, as the keys do. | fixed |
| BG1 | P2 | Toasts.tsx, Sheet.tsx, index.css | (Eighteenth scoring, 855f4a0) "Time's up" hid the main button of a sheet, and Scroll on a phone on its side. | It rings at the top and the sheet stays below it; on its side it is on the empty touchpad. | fixed |
| BG2 | P2 | CommandBar.tsx | "Timers cancelled. The ... alarm" was cut off before "stays". | A long answer is smaller and gets a third line. | fixed |
| BG3 | P3 | App.tsx, useInView.ts | A hard edge above the tabs while the page was scrolled a little. | Their backing comes when they really hold on to the edge. | fixed |
| BG4 | P3 | FriendsBar.tsx, setup.tsx | "Remove Leo? It needs..."; a full stop after the pairing code. | Both. | fixed |
| BG5 | P3 | fastpath, Favorites.tsx, SettingsSheet.tsx | "Restart the pc" and "close netflix" are not understood; Subtitles and Fullscreen do not show that they are on; "Add another TV" has no Cancel. | Later: new commands, and pages do not say reliably whether subtitles are on. | accepted |
| BH1 | P2 | edge_cdp.py (and the extension's copy) | (Twenty-fourth review, 6e0615a) "Previous" on Netflix set the video's time, which Netflix answers with an error. | Back to the start through Netflix's own player; its video is never touched. | fixed |
| BH2 | P3 | timerAgain.ts | "+5 min" on "alarm for 20 minutes" kept the name "20 minutes". | "5 minutes". | fixed |
| BH3 | P3 | fastpath (both), graph.py, executor.ts | With a timer and an alarm of one name, choosing the alarm cancelled the timer. | The one that was said goes first. | fixed |
| BH4 | P3 | fastpath (both) | "Set an alarm" asked how long, and set a timer. | "When should it ring?", and it sets an alarm. | fixed |
| BH5 | P3 | SettingsSheet.tsx | The shutdown countdown could start at 100 s. | Never above 60. | fixed |
| BH6 | P3 | dashboard/index.html | 7 days compared four days with three; a slow older answer replaced a newer one; Escape repeated the last button. | All three. | fixed |
| BI1 | P3 | fastpath (both), graph.py, executor.ts | (Twenty-fifth review, e8cd930) A reminder called "Go to sleep" could not be picked or extended, and "make it 10 minutes" changed the sleep timer. | Its whole name counts first. "There is no 7 am alarm", not "timer". | fixed |
| BI2 | P3 | fastpath (both) | "30" was no answer to "When should it ring?". | 30 minutes; "7" is still seven o'clock. | fixed |
| BI3 | P3 | undoByWords.ts, useLastUndo.ts | "Undo" after the answer "7 am" did nothing. | The new timer is taken back. | fixed |
| BI4 | P3 | App.tsx | Answers were offered again as recent commands. | Only words that work alone. | fixed |
| BJ1 | P2 | setup_brain.ps1 | (Twenty-fifth review, second part) The offline AI download stopped for good after installing Ollama: `-Wait` also waits for the app Ollama leaves running. | Waits for its installer only. | fixed |
| BJ2 | P2 | merge_universal_app.py | The universal Mac app could not be joined: wheel labels and signature seals always differ. | Taken from one build; the app is signed again afterwards. | fixed (no Mac here) |
| BJ3 | P2 | sign_and_notarize.sh, node.entitlements.plist | In the signed Mac app Playwright's Node may not run its compiled code, so nothing drives the TV browser. | Its own entitlements, and signing stops when Node does not start. The notary keychain is passed on too. | fixed (no Mac here) |
| BJ4 | P3 | build.ps1 | The portable copy could not download the offline AI. | It has the script. | fixed |
| BJ5 | P3 | Armrest.iss | Cancelling an update left Armrest stopped. | It is stopped only when Setup starts to install. | fixed |
| BJ6 | P3 | viewmodel.py, main.py, wizard.py | With the internet down the PC window's code opened the website; the wizard kept an old code. | The same address as on the TV, redrawn when it changes. | fixed |
| BJ7 | P3 | settings_file.py | A mistyped switch ("flase") was shown as on while it was off. | Shows what the app does. | fixed |
| BJ8 | P3 | build_mac.sh, armrest-mac.spec | The Mac app had no licence list. | Made and checked in the build. | fixed (no Mac here) |
| BJ9 | P3 | start_daemon.ps1 | A source copy restarted a crashed daemon only after the TV browser closed. | At once. | fixed |
| BJ10 | P3 | deploy_relay.ps1 | `-Set Name=` kept the old value without a word. | Refused, with what to do. | fixed |
| BK1 | P2 | cloud_relay_client.py, main.py | (Twenty-sixth review, a57c1c7) A PC started without internet kept showing a code that needs it, and never "Local mode". | A first try that fails is told; no relay at all is local too. | fixed |
| BK2 | P3 | undoByWords.ts | "Undo" did not take back "go to 25:43" or "back 30 seconds". | Any number, and "play from". | fixed |
| BK3 | P3 | undoByWords.ts, useLastUndo.ts | Nor "40" after "How loud?", "vol 45" or "turn it all the way up". | The volume goes back. | fixed |
| BK4 | P3 | App.tsx, tvs.ts | A phone removed from one TV could not get back to its other one. | It goes on with that one and says so, also after the app was closed. | fixed |
| BK5 | P3 | graph.py, executor.ts | "Added 5 minutes to the go to timer". | The name of the timer that changed. | fixed |
| BK6 | P3 | fastpath (both) | "How long is left on the 45 minutes sleep timer" found none. | Found. | fixed |
| BK7 | P3 | fastpath (both) | "In 5" to "When should it ring?" was five o'clock. | Five minutes. | fixed |
| BK8 | P3 | fastpath.py | An alarm the AI called "7 p.m." could not be moved. | Any way to write it. | fixed |
| BK9 | P3 | relay_router.py, models.py, INSTALL.md | An odd message ended the relay's handler after it was delivered; the install guide was behind the app. | Counted or refused in plain words; the guide is right again. | fixed (relay: with its next deploy) |
| BL1 | P2 | timers.py, timers.ts, graph.py, executor.ts | (Twenty-seventh review, 05ee3c9) A bell nobody answered stayed in the TV's state: it rang again each time a phone opened the app, and could not be stopped. | It ends after ten minutes everywhere, by itself. | fixed |
| BL2 | P3 | relay_router.py, roomConnection.ts | A phone removed over the relay tried for ever, and did not go on with its other TV. | The relay says why before it closes. | fixed (relay: with its next deploy) |
| BL3 | P3 | room.py, lan_auth.py, main.py | A PC that had never reached the relay showed a local code that could not pair. | A key of its own; those phones stay when the relay's comes. | fixed |
| BL4 | P3 | timers.py, main.py, timers.ts | A timer that ended while the PC slept paused the film hours later; on a Mac the rest ran late. | Dropped after five minutes; the others are set again on waking. | fixed |
| BL5 | P3 | timers.ts | Chrome's alarms can come half a minute late: a 10 second timer too. | The worker keeps time itself, the alarm stays as a reserve. | fixed (once by hand with the store build) |
| BL6 | P3 | fastpath (both), graph.py, executor.ts | "Set the sleep timer to 60 minutes" and "make the alarm 8 am" added a second one. | The one that runs is changed. | fixed |
| BL7 | P3 | fastpath (both) | "When does the call my mom alarm ring" searched the web. | Names of up to four words. | fixed |
| BM1 | P2 | roomConnection.ts | (Twenty-eighth review, 274d259; made by BL2, never shipped) With an older PC, whose answer to a removed phone goes to every phone, all of them forgot the TV. | Only the relay's own word counts. | fixed |
| BM2 | P3 | graph.py | "Set the sleep timer to 20 minutes" added a second one beside "turn off the tv in 45 minutes". | That is the sleep timer. | fixed |
| BM3 | P3 | fastpath (both) | "Set the pasta timer to 20 minutes" was not understood without the AI helper. | It changes that one, or starts it. | fixed |
| BM4 | P3 | timers.ts | A timer given more time in its last instant rang anyway. | It goes on. | fixed |
| BM5 | P3 | README.md, INSTALL.md | The help named a "Log" button that is gone. | Settings > Activity. | fixed |

## Decisions
- **Design direction, "lamplight":** the app is used on a sofa in a dim room, so the remote is a dark green room with one warm lamp. The lamp's
  yellow marks the one thing to press (play, send, the live tab) and nothing else; keys look like keys. Typeface: Familjen Grotesk
  (OFL, shipped with the app). When the TV connects, the lamp turns up: the signature moment. One source, `shared/design/tokens.json`, exported by
  `scripts/export_tokens.py` to the phone, the extension, the PC window, the TV overlay and the legal pages; it refuses unreadable colour pairs.
- `window.confirm` became an in-page question; Settings, Invite, Activity and the favourites picker share one Sheet (focus kept inside,
  Escape, drag down to close).
- **Reviews:** differential-review found nothing above low (D3, D4). /code-review (high) found C1-C7, all confirmed in the code and fixed with tests.
- **Fresh full reviews (G2):** the first (28ac0d6) found six P2, the second (09adbcb) two (N1, N2) and ten P3 (N5-N14); all fixed. The third (8878a9d) found six P2 (V1-V6) and eleven P3; one of those (V7) is counted as P2 here because a guest could do it. All fixed but V16. A fourth checks the fixes.
- **/simplify** ran inline: one slider bar, motion curves in the tokens (678edcf). **Party test:** a host and three phones, one drops out, the PC restarts.
- **Measured on this PC** (baseline bdc262a / f4f90ca and later): startup median 1.89 / 1.89 s (12 alternating pairs), memory 118.0 / 118.4 MB, idle CPU
  0.59 / 0.59 % of one core (4 pairs of 25 s). Lighthouse phone app, get and privacy pages, mobile and desktop: 100 performance, 100 accessibility.
  axe: 0 findings on 6 screens in 8 themes. Frames: 95 % within 4.3 ms; on a CPU slowed four times, within 8.2 ms.
- Tests changed because behaviour did: overlay sample points (the status card moved in from the TV's edge), the installer data list (now also the typeface and
  marks, with a check on file kinds), the phone's order of controls and in-page questions.
- The pending tray and notification work was committed first, on its own (bdc262a), so it stays reviewable.
- **Held back on purpose** (official docs checked 2026-12-23): tokenizers 1.0 (faster-whisper needs `<1`), sentry-sdk 3 (its defaults collect more about the user), TypeScript 7
  (typescript-eslint supports below 6.1), PyAV 19 (breaks faster-whisper 1.2 voice decoding), @types/node 26 (we run Node 24). `npm outdated`
  lists jsdom 29 as "latest" while 30.1.3 is installed.
- **insecure-defaults:** its Workflow tool is not in this session, so its six reference sweeps were done by hand. Nothing to fix except P1.
  The stats URL allows any origin on purpose: GET only, behind a bearer token, no cookies.
- **Secret scan:** 14 patterns over all 1,856 objects in git history, no hits (gitleaks is not installed).
- **Fourth full review (G2):** one P2 (W1) and the P3s W2-W18, all fixed. **First G8 scoring: failed** (6 to 7.5 of 10, 27 remarks); X1-X15 answer them.
  Declined: asking each friend for a name on joining. The relay keeps the name given at pairing, and a form before the remote costs more than it gives.
- **Fourteenth full review (G2, 0b93e0e):** one P1, one P2 and two P3, all in the newest commit; AO1-AO4 answer them.
- **Fifteenth full review (G2, 612e47f):** two P2 and five P3; AP1-AP7 answer them.
- **Tenth G8 scoring (612e47f): failed on clarity only** (8.5, 7.5, 8, 8.5, 8.5, 8). AQ1-AQ13 answer it. A name is offered on joining, never asked: the remote must work at once.
- **Sixteenth full review (G2, 23c44d2):** three P2 and seven P3; AR1-AR10 answer them.
- **Eleventh G8 scoring (23c44d2): failed on clarity only** (8.5, 7.5, 8, 8.5, 8.5, 8). AS1-AS12 answer it.
- **Seventeenth full review (G2, cb18847):** two P2 and six P3; AT1-AT8 answer them.
- **Twelfth G8 scoring (cb18847): failed on clarity only** (8.5, 7.5, 8, 8.5, 8.5, 8). AU1-AU12 answer it.
- **Eighteenth full review (G2, 9edf51b):** two P2 and eight P3; AV1-AV10 answer them.
- **Thirteenth G8 scoring (9edf51b): failed on clarity only** (8.5, 7.5, 8, 8.5, 9, 8). AW1-AW11 answer it. The TV's small text stays: 30 px at 1080p reads from the sofa.
- **Nineteenth full review (G2, ab02cce):** two P2 and six P3; AX1-AX8 answer them.
- **Fourteenth G8 scoring (ab02cce): failed on clarity and polish** (8.5, 7.5, 7.5, 8.5, 9, 8.5). AY1-AY10 answer it. Accepted: a question keeps its place for a minute (nothing jumps, and there is time to read); dark is the look people get first ("Auto" is in Settings).
- **Twentieth full review (G2, b27e505):** three P2 and six P3; AZ1-AZ9 answer them.
- **Fifteenth G8 scoring (11f7fda): failed on clarity only** (8.5, 7.5, 8, 8.5, 9, 8.5). BA1-BA9 answer it. Accepted: a name has 24 characters (the field stops there while you type); the setup's buttons keep the wizard's own margin.
- **Twenty-first full review (G2, 8afc129):** four P2 and five P3; BB1-BB9 answer them.
- **Sixteenth G8 scoring (8afc129): failed on polish only** (8.5, 8, 7.5, 8.5, 9, 8.5), held down by the website's pages. BC1-BC8 answer it.
- **Twenty-second full review (G2, e4ff02d):** one P2 and ten P3; BD1-BD11 answer them.
- **Seventeenth G8 scoring (e4ff02d): passed** (9, 8, 8, 8, 9, 8.5). BE1-BE9 answer what it still found.
- **Twenty-third full review (G2, 855f4a0):** one P2 and four P3; BF1-BF6 answer them.
- **Eighteenth G8 scoring (855f4a0): passed** (8.5, 8, 8, 8.5, 9, 8.5). BG1-BG4 answer what mattered most.
- **Twenty-fourth full review (G2, 6e0615a):** one P2 and seven P3; BH1-BH6 answer them.
- **Twenty-fifth full review (G2, e8cd930):** no P0, P1 or P2; four P3; BI1-BI4 answer them. The same reviewer then read what it had left out
  (PC window, voice files, Mac modules, installers, scripts, the rest of the extension): three P2 and seven P3; BJ1-BJ10 answer them.
- **Twenty-sixth full review (G2, a57c1c7):** every shipped part was read. One P2 (called borderline) and seven P3; BK1-BK9 answer them and its notes.
- **Twenty-seventh full review (G2, 05ee3c9):** every shipped part was read. One P2 and six P3; BL1-BL7 answer them. "Set the alarm *for* 8 am" still sets another one: that is how a second alarm is asked for.
- **Twenty-eighth full review (G2, 274d259):** every shipped part was read; 300,000 phrases and 24,509 steps of timers and undo compared between PC and extension. One P2 and four P3; BM1-BM5 answer them. Accepted: a PC clock set forward by more than five minutes drops the timers that ended in between.
- **Final check (8ef1ab4, clean copy):** 1,896 Python, 657 phone and 1,017 extension tests pass, and 110 real-browser tests (3 skipped: they
  only draw store pictures). The packaged app (portable zip) ran with an owner and a guest through a kill and a restart. `npm run lint`, as CI
  runs it, failed on `web-remote/public/page.js`; fixed in the lint settings, nothing shipped changed. The twenty-ninth full review was cut
  off by a usage limit and not repeated; the changes of 8ef1ab4 were read instead. Setup itself was not run on this PC.
- **BN1, P0 (2026-12-27, found by the owner):** Setup over 0.6.0 left 2,164 old files in `_internal`. Python loaded the old `_uuid_utils.cp312-win_amd64.pyd`
  instead of the new `_uuid_utils.pyd`, and every queued command failed with "Something went wrong on the PC". Setup now clears `_internal` first; test. Proven
  on a copy of the broken install: the fixed Setup leaves exactly the clean build's files, and commands work. Every release: try Setup over the last released version.
- **BO1, P1 (2026-12-27, found by the owner):** the touchpad dragged by itself and could not be stopped. Slow aiming (under 10 px in 0.45 s) counted as a hold,
  and a lost or refused `drag_end` (the relay takes 20 messages a second, a finger sends 25) left the button down, kept alive by every move after it. Now: hold 0.6 s
  within 3 px, any lift ends it, `drag_end` is said three times and never refused, a lost touch is noticed, and it can be switched off. Tests.
- **BO2:** notes on the TV about 30 % smaller and lighter, at the owner's wish (this replaces the 30 px rule of AW). The pairing card keeps its size.
- **Dependencies, 2026-12-26:** jsdom 31, FastAPI 0.168.5, ctranslate2 4.9.5, edge-tts 7.4.3, python-dotenv 1.2.5. json-schema-to-typescript 17 waits: it is one day old.
- **"All timers" means timers.** A morning alarm that is lost by accident costs more than a second sentence.
- **Publisher's details are never invented.** The pages leave blanks out and call themselves an early version until the owner has filled in and read them.
- **A bare word is about what the TV itself has just begun** (a bell, the minute before a shutdown), and only then about the film.
- **The box answers the last words, and nothing older.** One rule for every answer, instead of a place for each kind.
- **Ninth G8 scoring (dbd2731): failed** (8, 7.5, 7.5, 8, 9, 7.5). AN1-AN14 answer it. Accepted: two steps of the PC's setup stay mostly empty; one thing is asked at a time.
- The anonymous usage counts know the new "timer cancelled" button only after the relay is deployed; the button itself does not need the relay.
- **The version stays 0.9.0.** 0.9.0 was cut on 2026-12-13, so a release of this branch needs a new number, and 1.0.0 would start the trial and
  licences. That is a business decision, left to the owner.

## Features added (max 3)
1. **Owners manage phones from their phone** (tap a friend under "Connected"): make them an owner or a guest, or remove them; and each phone can say whose it is. Needed for F2: every iPhone that uses the home-screen app pairs twice, and the fix must not send its owner to the PC. Old PCs do not list `phone_roles`, so the phone shows names only there.
2. **Timers can be cancelled** (a cross on each timer, or "cancel the timer"). A sleep timer you cannot stop shuts the film off: the flow was half a flow. PC and extension; older PCs do not list `timer_cancel`, so the phone shows no cross.
3. **Undo**: a tab closed from the phone can be brought back for a few seconds ("Undo"), and a far jump in a film taken back ("Back to 25:43"). Both are one thumb's slip on a phone in the dark, and neither could be repaired from the sofa. Older PCs do not list `tab_reopen`, so the phone shows no Undo there.
