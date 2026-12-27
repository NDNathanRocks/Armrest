# Armrest privacy policy

<!-- if reviewed published -->
Last updated: {{published}}
<!-- else -->
> This is an early version of the policy, for people who try Armrest before its release. It describes how the app
> works today.
<!-- end -->

Armrest lets your phones control the computer connected to your TV. It comes as an app for Windows and Mac, and as a
browser extension for Chrome, Edge, Brave and Arc. It is built to keep your data on your own devices: there are no
accounts, no advertising and no selling or sharing of personal data.

## Who we are

<!-- if name email -->
Armrest is published by {{name}}. Contact: {{email}}.
<!-- else -->
The publisher's name and address for questions are added here before Armrest is released.
<!-- end -->
<!-- if name email place -->
Based in {{place}}.
<!-- end -->

## What stays on your computer (the Windows and Mac app)

- Your settings (`config.env`), including any API keys you add yourself.
- This TV's pairing identity, the list of paired phones, their roles (owner or guest) and the names people gave
  themselves on them.
- Saved pages, spoken-reply preferences and the last few commands (so "do that again" works).
- Buttons an owner's phone shared with this TV (what each button does, its name and the name of the phone that
  shared it), so every phone of this TV can copy them.
- Logs (a few megabytes; the oldest lines are overwritten) and performance records (kept for 14 days).
- Your sign-ins to streaming sites, inside the app's own browser profile (Microsoft Edge on Windows; Chrome, Edge or
  Brave on a Mac).

On Windows the pairing secrets are encrypted with Windows' own data protection for your user account. On a Mac they
are encrypted with a key kept in your login Keychain, which never leaves the Mac.

On a Mac, the Accessibility permission (which you grant in System Settings) lets Armrest move the pointer and type when
a paired phone asks. Armrest does not record the screen or keystrokes for anyone. It may ask macOS to let it control
Spotify, Music, Apple TV and System Events, to show what is playing and to lock or sleep the Mac.

Voice commands are turned into text on your PC. Screenshots of the TV (used when the app has to find a button on the
screen) are processed on your PC. Nothing in this list leaves your PC unless a section below says so.

## The browser extension

The extension keeps everything it needs in the browser's own extension storage on that computer: this TV's pairing
identity, paired phones, their roles and names, saved pages, shared buttons, timers, your crash-report choice and any
licence key. Removing
the extension deletes it all.

- **Page access** (asked for in setup, optional): lets Armrest play, pause, seek, change the volume and find buttons on
  the page in the TV's tab, only when a paired phone asks. It also places a small script on the pages
  you open, which remembers what a page does for the keyboard's "next" and "previous" keys, so that the phone's buttons do
  the same. It reads nothing else. Of your browsing, your paired phones
  are told this and no more: the title playing, its length and position and its thumbnail address, and the titles and
  addresses of the tabs open in the TV's window. Addresses are cut down first: no logins, and on most sites nothing after
  the "?". None of this is stored.
- **Typing and clicks** (off until you turn it on; it uses the browser's "debugger" permission, which browsers only let
  an extension declare at install): passes taps and keys from a phone to the TV's
  tab. Armrest sends input only; it does not read the page through it. The browser shows a bar while it is in use.
- It has no analytics, and contacts only the relay below (and Sentry, if you turn
  on crash reports).

## What stays on your phone

The phone's pairing token for each TV, your favourite buttons, your name if you add one, the TV names you choose and recent commands, in your
browser's storage. "Forget this phone" in the app's settings removes them.

## The cloud relay

So that a phone can reach your TV from anywhere, messages pass through a relay we run on Amazon Web Services (United
States, Ohio region). The relay:

- passes commands, the TV's status (the title playing, and the titles and addresses of the tabs open on the TV, for the
  phone's tab list) and voice audio between your phones and your PC.
  It does not store them;
- stores this TV's random room ID and scrambled (hashed) versions of its pairing secret and PC key. These are
  deleted 400 days after the PC last connected;
- stores each phone's random ID, the name the phone gives (such as "iPhone", or the name you typed on it before
  pairing) and when it was last seen.
  These are deleted 200 days after the phone was last seen;
- keeps the network connection records for at most 3 hours, and short-lived records used to stop a command from
  running twice for 15 minutes;
- uses your IP address to limit abuse (too many connections or new rooms). It is kept for at most two days;
- writes technical logs without message contents, kept for 3 days;
- keeps anonymous usage totals, so we can see how Armrest is used and how well it works: for each day, week and
  month, counts such as how many TVs and phones connected, how many commands of each kind (for example "play/pause"
  or "voice") were sent, and how many succeeded and how fast. The totals hold no room or phone IDs, names, IP
  addresses or what was said, typed or watched. To count each TV or phone only once a day, week or month, and to
  tell a TV that came back from a new one, the relay keeps a scrambled one-way fingerprint of its ID until two days
  after the following period ends (at most about 65 days). The totals are kept for up to 2 years;
- receives, a few times a day, the PC app's anonymous totals for the same usage totals: what phones did over your
  home Wi-Fi (which never passes through the relay), how commands ended (done or failed, how fast, and a fixed
  reason code such as "nothing was playing"), which kind of app was in front (from a fixed list such as "YouTube",
  "Netflix", "Spotify", or just "another website" or "another app") and the app's version number. Plain counts
  such as "commands: 40", "play/pause: 25" or "failed, nothing playing: 2". No phone IDs, names, web addresses,
  titles, or what was said, typed or watched. Turn it off in the Armrest window,
  Settings > Privacy > "Share anonymous usage totals" (or `ARMREST_SHARE_USAGE=false`); then nothing is counted.

**Delete my cloud data:** in the Armrest window on the PC, Help > Delete my cloud data removes this TV's room and its
phones from the relay at once. Uninstalling the app and not using it again lets everything expire as above.

## Services you choose to use

These are off unless you turn them on or add your own key. When they are on, the data described is sent to that
company and handled under its own privacy policy:

| Service | When | What is sent |
|---|---|---|
| Google Gemini | you add a Gemini key | the text of commands, and screenshots of the TV when the app has to find something on the screen |
| Groq | you add a Groq key | the text of commands when Gemini is not used or cannot answer, and voice recordings from a desktop browser's mic, to turn them into text (a phone's dictation never reaches the PC as audio) |
| ElevenLabs | you add an ElevenLabs key | the text of spoken replies |
| Sentry (crash reports) | you turn on crash reports (app or extension) | the error and where in the app it happened, the app version and the Windows, macOS or browser version. Names, web addresses, IP, keys and what you watch are removed first |
| GitHub | Windows direct download only, unless you turn it off | a daily check for a newer version (no personal data) |
| Sparkle update check | Mac app | a daily request for our update list, with the app and macOS version (no personal data) |
| Microsoft Store | Store version | your purchase and trial status, handled by Microsoft |

The streaming sites you open (YouTube, Netflix and others) see what any web browser shows them. Your use of them is
covered by their terms and privacy policies.

## The phone app website

The phone app is a web page hosted by Cloudflare. Cloudflare processes your IP address and basic request details to
deliver it. We do not use cookies, analytics or trackers.

## Children

Armrest is not directed at children under 13 and does not knowingly collect their personal information.

## Your rights

You can see and delete everything stored on your PC and phone yourself (above), and remove your cloud data at any
time.

<!-- if email -->
For questions or requests, including requests under privacy laws such as PIPEDA, GDPR or CCPA, contact {{email}}.
<!-- end -->

## Changes

If this policy changes, the new version is published at this address with a new date.
