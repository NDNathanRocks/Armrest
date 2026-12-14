# Armrest 0.9.0

Lock-screen controls, a PC app that looks and works like the phone, and next / previous that really skip.

## Control the TV from your phone's lock screen

- On by default (Settings > This phone > Lock-screen controls). The TV's media shows on your phone's lock screen and
  in its notifications like music does, with:
  - play / pause, next and previous;
  - 10-second skips back and forward, and a timeline you can drag to jump;
  - **Skip ad**, where the phone shows it;
  - the show's title and picture, or cover art in the app's colours (YouTube, Netflix, Spotify, Prime Video...).
- With nothing playing it shows the page on the TV; with the TV's PC off, "TV is off" instead of buttons that do
  nothing.
- A Wi-Fi blip no longer takes it off the lock screen: it says "Reconnecting…" and carries on.
- Fixed: play / pause on the lock screen could do the opposite of what it showed.

## A new look for the PC app

- The Armrest window (Start menu > Armrest, or the tray icon) now looks like the phone app: the same dark glass,
  colours and icon.
- **Remote:** what's on the TV, with play / pause, 10-second skips, next / previous, a timeline you can drag,
  volume and mute, skip ad, subtitles and fullscreen. Type a request ("play lofi on YouTube") just as on the phone.
  It also shows when something needs attention.
- **Activity:** every recent command from each phone (and from the PC itself), and whether it worked or why not,
  so "it didn't do anything" has an answer. Kept on the PC only, until the app restarts.
- **Phones:** "New QR code · remove guests" and "Show it on the TV", as on the phone.
- The tray menu has play / pause, next and previous; the app, tray and installer use the Armrest icon.
- A modern installer that follows Windows' light or dark mode, with a welcome page and a clearer "Say anything"
  step. Updates skip straight to installing.

## Everywhere

- **Next / previous that really skip.** Next is never pressed while YouTube Music has it disabled (during ads), and
  Previous more than 3 seconds into a song goes to the previous song instead of restarting it. When the TV's tab has
  no usable button, the PC app skips through Windows' own media controls.
- **The TV's button gallery.** An owner's phone shares its buttons with one tap; every phone of the TV sees them
  under "From this TV" and can copy one. Guests can copy, never share or remove.
- **Install in one tap on Android:** the phone app offers "Install the app" once you are connected (and in
  Settings > This phone).
- Holding or dragging a button no longer selects its label; sheets hold the page still and keep their own scroll.

## Anonymous usage totals

To see what to improve, the relay keeps anonymous daily totals: how many homes and phones are active, how many
commands are sent and how they end (done or failed, how fast, and a fixed reason code such as "nothing was
playing"), which kind of app was in front (from a fixed list, such as "YouTube" or "another website"), and which app
version is in use. The PC app now also adds the totals for commands sent over your home Wi-Fi, which never pass
through the relay. Plain counts only: no phone IDs, names, web addresses, titles or what was said, typed or watched.
Details in the privacy policy; turn it off with **Share anonymous usage totals** (PC Settings > Privacy).

## Install (Windows 10 or 11)

- **Armrest-Setup.exe**: the installer. Run it, then open Armrest; a QR code appears on the TV for your phone.
- **Armrest-portable-0.9.0.zip**: the same app without installing. Unzip it anywhere and run `Armrest.exe`.

Windows may show "Windows protected your PC" the first time, because the download is new to SmartScreen: choose
**More info**, then **Run anyway**.

## Upgrading

Install over your current version: settings, paired phones and the TV's browser profile are kept. Phones update the
next time they open the app.
