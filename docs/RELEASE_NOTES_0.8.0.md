# Armrest 0.8.0

Armrest now runs in three places, all paired the same way and controlled from the same phone app.

## New: Armrest for Mac

- A menu-bar app for macOS 12 and later, Apple silicon and Intel, signed and notarized.
- Plays on the TV in Chrome, Edge or Brave, with its own profile so sign-ins stay separate.
- Touchpad and keyboard through the Accessibility permission, which the welcome window walks you through. If it is
  ever switched off, the phone says how to fix it and the Status page has an Allow button.
- The Mac's volume, Spotify / Music / Apple TV now playing and controls, lock, sleep, display off and a cancellable
  shutdown.
- Starts at login (optional), keeps the room's secrets with a key in your Keychain, and updates itself.

## New: the Armrest browser extension

- For Chrome, Edge, Brave and Arc on Windows, Mac, Linux and ChromeOS.
- Play, pause, seek, volume, fullscreen, subtitles, speed, skip ads, tabs, search, saved pages and sleep timers.
- Common phrases like "play lofi on YouTube", "open Netflix" and "Spanish subtitles".
- Optional "Typing and clicks" for the phone's touchpad and keyboard inside the TV's tab: one switch in setup, off by
  default. (Chrome only lets an extension hold the permission it needs from install, so the browser mentions it then.)
- Whole-computer requests offer the Armrest app instead of failing.

## Everywhere

- The phone shows only the controls the TV's computer supports, and says which app adds the rest.
- Phones reconnect at once after the computer sleeps and wakes, instead of after a timeout.
- Guests can no longer show the pairing QR (scanning it with another phone would have made them an owner).
- An invite code reaches only the owner's phone that asked, never a guest, through a relay that can address one phone.
- One licence key works with the Windows app, the Mac app and the extension.
- **Guests by default.** The first phone paired is the owner; phones paired after it join as guests (no touchpad,
  keyboard or settings) until you make them owners on the PC. Phones paired before this update stay owners.
- **New QR code · remove guests** (Settings > TV screen): after friends leave, their phones stop working and the old
  QR stops pairing. **Remove every other phone** keeps only yours. A guest away for a day is removed on its own.
- Colour themes (pink, purple, blue, teal, green, orange) beside Dark, Light and Auto.
- **Browse tab** (was Saved): every tab open on the TV, the one on screen first. Tap one to put it on the TV, ✕ to
  close it, or open a new one: the browser's tab strip is out of the touchpad's reach, so this is how tabs are switched.
  Works with the Windows and Mac apps and the extension. Links, Watch on this phone, apps and saved pages live here too.
- **Watch on this phone** (Browse tab): opens the TV's page on your phone, at the same point in a YouTube video,
  without touching the TV. Its address is trimmed first so no sign-in tokens are shared.
- Drag to rearrange your buttons (or Move earlier / later), and the activity log moved to Settings.
- The remote follows the tab on screen, including one you open by hand, and hears tab and song changes within
  about two seconds; Edge's own media info fills in when a page can't say what's playing.
- A busy browser tab can no longer freeze commands or make the PC look offline.

## Upgrading

Windows: install over the top as usual; settings and paired phones stay. The phone app updates by itself.
