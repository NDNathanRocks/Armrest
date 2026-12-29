# Browser extension: store listings (Chrome Web Store, Microsoft Edge Add-ons)

The text to paste into each store's form, the answers to their privacy questions, and why each permission is needed.
Build the package with `cd browser-extension && npm run package` (needs `ARMREST_RELAY_WS_URL=wss://...`); upload
`armrest-extension-<version>.zip`. The same zip goes to both stores.

## Listing

**Name:** Armrest: TV remote for your browser

**Short description (132 characters max):**
Turn your phone into a remote for the browser on your TV: play, pause, volume, subtitles, tabs and search. Pair with a QR code.

**Category:** Productivity (Chrome) · Productivity (Edge)

**Language:** English

**Price:** free, with no in-app purchases (Chrome: "Payments: free of charge")

**Description:**

> Your computer is on the TV and the keyboard is across the room. Armrest turns any phone into a remote for this browser.
>
> Open Armrest, press Connect, scan the QR code with your phone's camera, and you're paired. No account, no app to
> install on the phone, no Wi-Fi settings. It works from anywhere with internet, and rests when you stop using it.
>
> **On your phone:**
> - Play, pause, skip, seek with a slider, and change the volume of what's playing
> - Fullscreen, subtitles in your language, playback speed, skip ads
> - Type or say simple commands: "play lofi on YouTube", "open Netflix", "Spanish subtitles", "back 30 seconds"
> - Every open tab on your phone: tap one to show it on the TV, close it, or open a new one
> - Open a link from your phone, watch the TV's video on your phone, saved pages, a sleep timer, back and forward
> - A touchpad and keyboard inside the TV's tab (optional), to sign in or type a search
> - Friends scan the same code and join as guests: the media buttons, not the keyboard. A new QR code removes them
>
> **Private by design:** Armrest acts only when one of your paired phones asks. It doesn't read or collect the pages
> you visit, has no ads or analytics, and keeps your pairing on this computer.
>
> **Want the whole computer?** The Armrest app for Windows and Mac also moves the mouse anywhere, controls Spotify and
> other apps, sets the computer's volume, locks or sleeps it, and understands anything you say. Both
> are free.

**Website:** https://armrest-app.pages.dev/get.html · **Support:** https://armrest-app.pages.dev/support.html ·
**Privacy policy:** https://armrest-app.pages.dev/privacy.html

## Images

| Asset | Size | File |
|---|---|---|
| Store icon | 128x128 | `browser-extension/public/icons/icon-128.png` |
| Screenshots (1 to 5) | 1280x800 | `docs/store/extension/*.png` (made by `pytest -m e2e tests/e2e/test_extension_screenshots.py`; run `STORE_SHOTS=1 pytest -m e2e tests/e2e/test_store_screenshots.py` first for the fourth, the phone's tab list) |
| Small promo tile (Chrome) | 440x280 | `docs/store/extension/promo-440x280.png` |

## Single purpose (Chrome)

Lets the user control media and browsing in this browser from their own phone, which they pair by scanning a QR code.

## Permission justifications

| Permission | Why Armrest needs it |
|---|---|
| `storage` | Keeps this browser's pairing (room ID and secret, generated on the computer), the paired phones and their roles, saved pages, timers and settings, so pairing survives a restart. |
| `alarms` | Sleep timers ("pause in 30 minutes") and, only while the user has pressed Connect and uses a phone, a once-a-minute check that the connection to it is still up. It ends by itself when no phone is used. |
| `scripting` | When a paired phone presses play, pause, volume, seek, subtitles or "skip ad", Armrest runs its own bundled script in the active tab to press that control on the video player. No remote code is ever run. |
| Host permission `<all_urls>` (optional, asked in setup) | Videos play on many sites (YouTube, Netflix, Prime Video, Twitch, local media servers). Armrest needs access to whichever tab is on the TV to control its player. It is requested at runtime with an explanation, only acts when a paired phone asks, and reads nothing beyond the title and playback position it shows on the phone. |
| `debugger` (declared at install because Chrome does not allow it as an optional permission; unused until the user turns on "Typing and clicks" in setup, which is off by default) | Delivers the phone's touchpad taps and keyboard input to the TV's tab as real input events (`Input.dispatchMouseEvent`, `Input.dispatchKeyEvent`, `Input.insertText`), so the user can sign in to a site or type a search from the sofa. Pages ignore script-generated input, so there is no narrower API that works. Armrest attaches only to the TV's active tab, only while the user is using the touchpad, sends input commands only (it never reads the page or network through it), and detaches after a minute of inactivity. The browser shows its "is debugging this browser" bar the whole time, and the setup page explains it before the user opts in. |

**Remote code:** No. All code is in the package. Commands from the phone are data (for example `{"action": "play_pause"}`)
that select one of the extension's own functions.

## Data usage (Chrome's privacy practices form; Edge asks the same)

- Collects: none of the listed categories. The title and position of what is playing are shown on the user's own paired
  phones through the relay and are not stored.
- Website content: not collected. "Personally identifiable information", "Web history", "User activity": not collected.
- Certify: data is not sold, not used for unrelated purposes, not used for creditworthiness or lending.
- Opt-in crash reports (off by default) send an error type, a scrubbed message and code locations, without web
  addresses, page content or anything about the user.

## Edge Add-ons notes for certification

Testing notes: "Open the extension's setup page (it opens on install). Choose Allow for page access. Press "Show my QR code" (the extension connects only then). Scan the QR code
with a phone, or open the pairing link shown in the popup in another browser window as a stand-in for the phone. On
the phone page, press play/pause while a YouTube video is open in the original window."
