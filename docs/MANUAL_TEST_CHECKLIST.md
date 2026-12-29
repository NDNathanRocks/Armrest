# Manual test checklist (before each release)

The automated suites cover the logic, the relay and a real browser. These are the checks only a person with real
devices can do. Tick each on the release candidate; note the phone/OS versions used.

## Phones (with each agent below)

| | iPhone (Safari) | Android (Chrome) |
|---|---|---|
| Scan the QR with the camera app, open the link, pair | ☐ | ☐ |
| Type the 8-character code on armrest-app.pages.dev instead | ☐ | ☐ |
| Lock the phone for 5 minutes, unlock: reconnects by itself, state is current | ☐ | ☐ |
| Add to Home Screen, open from the icon, still paired | ☐ | ☐ |
| Keyboard dictation (the mic on the phone keyboard) types a command that works | ☐ | ☐ |
| Rotate to landscape and back with the keyboard up: layout is right | ☐ | ☐ |
| Turn on airplane mode for 30 s, then off: "Reconnecting" then back, no stuck buttons | ☐ | ☐ |
| VoiceOver / TalkBack: every button on the Remote tab is announced with a useful name | ☐ | ☐ |
| A friend's phone as a guest: media works; touchpad, keys, invite and "show QR" are refused with a message | ☐ | ☐ |
| Browse tab: the TV's tabs are listed (on-screen one first); tapping one shows it on the TV, ✕ closes it, New tab opens one | ☐ | ☐ |
| On the TV, press Edge's own + (New tab) three times and play a YouTube video in each: Fullscreen on the phone fills the screen with that video, never the tab before it | ☐ | ☐ |
| A second phone pairs as a guest by itself; Settings > TV screen > New QR code · remove guests cuts it off, yours keeps working | ☐ | ☐ |
| On its side: play and volume are on the first screen; the touchpad fills the left | ☐ | ☐ |
| Set two timers, cancel one with its cross and the other by voice: both leave the TV and every phone | ☐ | ☐ |
| Set two timers and say "cancel the timer": it asks which, and the one you tap goes | ☐ | ☐ |
| Tap your own name under Connected, type a name: the TV and the other phone show it, also after both restart | ☐ | ☐ |
| Cancel a timer with its cross, then tap Undo: it runs again with the time it had left | ☐ | ☐ |
| Pause and play a film from the phone a few times: its clock stops and goes on where it is | ☐ | ☐ |
| Join as a guest while your phone plays its own music: the music goes on | ☐ | ☐ |
| Close a tab with a search in it from the phone, then tap Undo: the same search is back on the TV | ☐ | ☐ |
| Turn the phone's Wi-Fi and mobile data off, press Pause: it says so within seconds, and works again once they are on | ☐ | ☐ |
| Scroll the page with your thumb starting on the volume bar: the volume stays as it was | ☐ | ☐ |

## Windows app

- ☐ Upgrade test: install the previous release, install this one over it (`scripts/test_installer_upgrade.ps1`);
  settings and `room.json` are untouched and phones stay paired.
- ☐ YouTube and Netflix: play/pause, seek slider, volume slider, fullscreen, subtitles, next episode.
- ☐ Touchpad: move, tap, two-finger scroll, drag; keyboard: type a search, Enter.
- ☐ Spotify playing: now playing on the phone, play/pause and next control Spotify.
- ☐ Sleep the PC with phones paired, wake it: phones reconnect within a few seconds.
- ☐ Unplug the network cable for a minute, plug back: reconnects; on the same Wi-Fi the LAN fallback worked meanwhile.

## Mac app (Apple silicon and Intel)

- ☐ The DMG opens with no Gatekeeper warning; drag to Applications; first launch shows no warning either.
- ☐ Menu bar icon visible in light and dark menu bars; no Dock icon.
- ☐ Welcome: "Allow in System Settings" opens Accessibility; switching Armrest on updates the page within a second.
- ☐ Touchpad and keyboard work; Ctrl+T on the phone opens a new tab (Command+T); Ctrl+Q is refused.
- ☐ Switch Accessibility off while paired: the phone's touchpad says how to fix it; the Status page shows Allow.
- ☐ Volume slider changes the Mac's volume; mute works.
- ☐ Spotify and Music: macOS asks once for permission; now playing and play/pause/next work.
- ☐ Lock, sleep, display off, shutdown with "cancel the shutdown" within a minute.
- ☐ Close the lid for 10 minutes, open: phones reconnect within a few seconds.
- ☐ Switch Wi-Fi networks: reconnects.
- ☐ Log out and in: Armrest starts by itself (login item on); turning it off in System Settings stops that.
- ☐ Quit from the menu, open again: same room, phones still paired (Keychain).
- ☐ Sparkle: with an older build installed and a newer item in the appcast, "Check for Updates..." offers, installs and
  relaunches it; settings and pairing survive.

## Browser extension (Chrome and Edge; spot-check Brave and Arc)

- ☐ Install from the zip (Load unpacked from `dist`, or the store's review build): the setup page opens.
- ☐ Setup is usable with the keyboard only (Tab order: Allow, Show it full screen, the switch, roles, Remove...) and
  with a screen reader (headings, switch names and states, the live connection status).
- ☐ Allow page access; pair a phone; the phone shows the extension's name and no whole-computer controls.
- ☐ YouTube, Netflix, Prime Video, Twitch: play/pause, seek, volume, fullscreen, subtitles, skip ad.
- ☐ "Play lofi on YouTube" from the phone starts a video.
- ☐ Ask for something only the app can do ("lock the computer"): the phone offers "Get the Armrest app".
- ☐ Typing and clicks: turn on; the browser's debugging bar appears while the touchpad is used and goes away about a
  minute later; tap and type work in the tab; cancelling the bar is handled (next tap re-attaches).
- ☐ Close the browser for 10 minutes, reopen: the extension reconnects without opening anything.
- ☐ Leave it idle for an hour with a phone paired: commands still answer at once (the service worker stays awake).
- ☐ Remove a phone in setup: it can't control the TV any more and must scan again.
- ☐ Scan the TV's QR again with a phone that is already paired: it says "Already paired with this TV" and an owner stays the owner.
- ☐ Say "shut down the PC": every phone counts down; Cancel on an owner's phone stops it.
- ☐ "Forget this browser": every phone must pair again; a new QR is shown.

## Licence (each agent; build with a version >= 1.0.0 or a test key pair)

- ☐ Trial days left show on the phone; an expired trial refuses commands with Buy; Buy opens the site on the TV.
- ☐ The same licence key works in the Windows app, the Mac app and the extension.
