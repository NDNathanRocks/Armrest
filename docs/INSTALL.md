# Install guide

This gets Armrest running on the computer that's connected to your TV, and pairs your phone to it. Most of this
guide is about the Windows app; the [Mac app](#option-c-the-mac-app) and the
[browser extension](#option-d-the-browser-extension) have their own sections and pair the same way.
Time needed: about 10 minutes, plus a few more the first time voice is used (it downloads a speech model).

## What you need

| | |
|---|---|
| **The TV PC** | Windows 10 or 11 (64-bit) with **Microsoft Edge** (it's built into Windows) and an internet connection |
| **A phone** | Any phone with a camera and a browser (Chrome, Safari, Samsung Internet...) |
| **Optional: an NVIDIA GPU** | Makes voice recognition fast. Without one it uses a smaller speech model automatically, or use a free Groq key (below) |
| **The AI brain** | Understands free-form requests like "put on the one with the cat". Either a **free Gemini key** (fast, no download) or a **local model** the installer can download for you (2-8 GB). Basic commands work without either |
| **Disk space** | About 2 GB for the app, plus the speech model (0.5-1.5 GB, downloaded on first voice use) |

## Option A: the installer (recommended)

1. Download **Armrest-Setup.exe** and run it. It installs just for you; no administrator rights needed.
   - Windows may show **"Windows protected your PC"** because the installer isn't code-signed. Click **More info**,
     then **Run anyway**.
2. Choose whether to **start Armrest when you sign in to Windows**. Say yes if this PC lives next to the TV.
3. Leave **Open Armrest now** ticked and click **Done**.
4. A **QR code** appears on the screen (the overlay goes on the monitor set by `ARMREST_HUD_SCREEN_INDEX`, default `0`).
5. A **Microsoft Edge** window opens: this is the "TV browser" Armrest controls. **Sign in to YouTube (and anything
   else you use) once here**; it remembers.
6. Windows may ask to allow Armrest through the firewall. **Allow on private networks** if you want the
   local-network backup mode; it works without it.

## Option B: portable zip

1. Download and unzip **Armrest-portable-x.y.z.zip** anywhere (for example `C:\Armrest`).
2. Double-click `Armrest\Armrest.exe`. Same as steps 4-6 above.

To update a portable copy, quit Armrest, delete the old `Armrest` folder and unzip the new one: files of two versions
in one folder do not work together. Your settings and paired phones are kept elsewhere and stay.

To start it at login, put a shortcut to `Armrest.exe` in `shell:startup` (press Win+R and type that).

## Option C: the Mac app

You need macOS 12 or later (Apple silicon or Intel) with **Google Chrome**, **Microsoft Edge** or **Brave**.

1. Download **Armrest-x.y.z.dmg**, open it and drag **Armrest** to **Applications**. Open it from Applications.
   It's signed and notarized by Apple, so it opens without a warning.
2. Armrest lives in the **menu bar** (a small TV icon), not the Dock. A short welcome window walks you through setup.
3. **Let your phone use this Mac:** click **Allow in System Settings**, then switch **Armrest** on in Privacy &
   Security > Accessibility. This is what lets the touchpad, keyboard and Lock work. Buttons, media and voice work
   without it, and the Status page shows an **Allow** button if it is ever turned off.
4. Leave **Start Armrest when I log in** ticked if this Mac lives next to the TV (you can change it later in System
   Settings > General > Login Items).
5. The TV browser opens (Chrome, or Edge or Brave if that's what you have): sign in to your streaming sites once.
6. The first time you ask for Spotify or Music, macOS asks whether Armrest may control it: choose **OK**.

The room's secrets are kept with a key in your login Keychain. Updates arrive through the menu bar's **Check for
Updates...** (and automatically once a day); your settings and paired phones stay.

## Option D: the browser extension

For any computer with **Chrome, Edge, Brave or Arc** (Windows, Mac, Linux, ChromeOS). It controls that browser:
media, volume, seek, subtitles, fullscreen, tabs, search and saved pages. The Windows and Mac app add the whole
computer (Spotify, the computer's volume, lock and sleep, the full assistant).

1. Install **Armrest** from the Chrome Web Store (Chrome, Brave, Arc) or Microsoft Edge Add-ons.
2. The setup page opens. Click **Allow** so Armrest can control the videos you play.
3. Scan the QR code with your phone. (Later: the Armrest toolbar button shows it again, and **Show on the TV** puts it
   full screen.)
4. Optional: switch on **Typing and clicks** to use the phone's touchpad and keyboard inside the TV's tab. While you
   use them, the browser shows a bar saying Armrest "started debugging this browser": that is this feature.

## Pair your phone

1. Point the phone camera at the QR code on the TV and open the link. (If the code isn't on the TV, open
   Armrest on the PC: it is under **Phones** too.)
2. The remote opens. The badge at the top says **Connected**. You're paired. Closing the browser or locking the phone doesn't
   unpair it; reopening the app reconnects by itself.
3. Try it: tap **Play / Pause**, or tap the microphone and say "volume to 20".
4. Friends can scan the same QR code and join as guests: playback, volume, tabs and voice. A phone can know several TVs: scan
   another PC's QR to add it, then pick the TV at the top.

Tip: add the page to your phone's home screen (Share -> Add to Home Screen) so it opens like an app.

## First-use extras

**Voice (speech recognition).** The first voice command downloads the speech model, which takes a minute or two. Options:

- *Have an NVIDIA GPU?* Speech runs on it only if NVIDIA's CUDA 12 libraries (cuBLAS and cuDNN) are present. The
  installer does **not** bundle them (about 1 GB), so out of the box it quietly uses the **CPU** instead, which is slower but
  works; the log says "GPU speech failed ... using the CPU". Running from source, `uv pip install -r requirements-gpu.txt`
  adds them and the GPU is used automatically.
- *No GPU, or the PC is slow?* The app picks the `small` speech model by itself without an NVIDIA GPU (and `large-v3-turbo` with one). You can force a size with `ARMREST_STT_MODEL=base` in your settings file (below), or get a free key from
  [console.groq.com](https://console.groq.com) and set `ARMREST_GROQ_API_KEY=gsk_...` to do voice in the cloud.

**Free-form commands.** "pause", "volume to 30", "new tab", "play episode 5", "search for ..." work immediately. For anything
else the app needs an AI model ("the brain"). Without one you will hear *"That needs the AI helper, which is not set up on this PC"*.

- *Cloud, fastest (recommended):* get a free key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey) and paste it
  into the installer's "AI brain" page, or add `ARMREST_GEMINI_API_KEY=...` to your settings file. Nothing to download.
- *Local, private, works offline:* tick **Download the offline AI** on the last page of the installer, or run
  **Set up AI brain** from the Start menu any time. It installs [Ollama](https://ollama.com) and downloads `qwen2.5:7b`
  (NVIDIA GPU) or the smaller `phi4-mini` (no GPU), plus `qwen2.5vl:7b` for finding buttons on screen when there is a GPU.
  Without a GPU, local answers take several seconds: a Gemini key is much faster.
- With both, the key is used first and the local model is the fallback. Armrest starts Ollama and loads the model for you at startup.

## On the phone

- **Touchpad.** On the Remote tab, below your favourites. Drag to move, tap to click, two fingers to scroll or
  right-click. To drag something or select text, hold still for a moment and then move; lifting your finger always lets
  go. Never need that? Switch off **Press and hold to drag** under the pad.
- **Keys tab.** Typing, the special keys and *My buttons* live here. The phone reopens on the tab you used last.
- **Type mode.** Tap the keyboard button above the touchpad (or *Tap here to type on the TV*). The phone keyboard opens
  with a strip of touchpad right above it, so you can move the pointer between words without the keyboard closing.
  The row above the pad has Esc, Tab, the arrows, Backspace (hold to repeat) and Ctrl / Alt / Shift: tap one, then a
  key or a letter (Ctrl, then *c*, sends Ctrl+C). *Sent* shows the last few characters that went to the TV. Done, a
  swipe down on the panel, or closing the keyboard ends it.
- **Turn the phone on its side** for a big touchpad on the left and the remote on the right, like a laptop. Prefer
  it upright? **Settings -> Lock to portrait** keeps the upright layout (and locks the screen where the phone allows
  it, which is the installed Android app).
- **Invite a friend** (PC app 0.8.0 or later, owner phones). Tap **Invite a friend** at the bottom of
  the Remote tab, or in Settings. Your phone shows a QR code and a short code: a friend scans it with their phone
  camera, types the code into Armrest, or you send them the link with **Share link**. A code works once and for about
  ten minutes. When a friend joins, the next code appears on its own.
- **Owners and guests.** The first phone you pair is the owner. Every phone paired after it (a friend who scanned the
  TV's QR, or used your invite) joins as a **guest**: playback, volume, saved pages and voice, but no touchpad,
  keyboard, PC settings or invites. To make a phone an owner (your own second phone, say), press **Make owner** next to
  it in the Armrest window on the PC (Phones). When friends leave, open **Settings > TV screen** on your phone and tap
  **New QR code · remove guests**: the old QR and codes stop working and every guest phone is cut off; your phones
  keep working. **Remove every other phone** cuts off every phone but the one you are holding. A guest phone that
  has been away for a day is removed on its own.
- **Android home-screen shortcuts.** With Armrest added to the home screen, long-press its icon for *Play / Pause*,
  *Mute* and *Voice*.
- **Volume buttons.** A web page cannot read the phone's own volume buttons: they change the phone's volume, not
  the TV's. Use the volume slider, or turn on **Settings -> Lock-screen controls** for play, pause, next and previous
  on the lock screen.
- **On the cloud relay the pointer can lag.** When the round trip is slow, the touchpad says so (for example
  "Remote link: ~250 ms").

## The Armrest window

Open **Armrest** from the Start menu, or click its tray icon, while it is running to get its window:

- **Status**: the relay, the TV browser, the AI, voice, the licence and phones, each with a fix-it button.
- **Phones**: every paired phone, with **Remove**, and the QR code to pair a new one.
- **Settings**: keys, voice, the TV screen, privacy. **Save and restart** applies them.
- **Licence**: trial days left, **Buy**, and a box for a licence key (direct download).
- **Help**: support, a diagnostics file to send (nothing private in it), privacy, terms, licences, and
  **Delete my cloud data**.

A fresh install opens a short welcome wizard: the TV screen, signing in to your streaming sites, the AI, privacy
and pairing your first phone. Closing the window keeps the app running in the tray.

## Your settings file

`%APPDATA%\Armrest\config.env` (paste that into the File Explorer address bar). It's a plain text file of `NAME=value`
lines; lines starting with `#` are ignored. **Restart Armrest after editing**: end `Armrest.exe` in Task Manager, then start it from the Start menu. All settings are listed [below](#all-settings).

Before 0.5.0 the app was called CouchJarvis, and its settings lived in `%APPDATA%\CouchJarvis` with names starting
`CJ_`. The first start of 0.5.0 moves that folder to `Armrest` by itself (the TV browser profile moves too, so you
stay signed in). Old `CJ_` lines keep working; where a file has both, the `ARMREST_` line wins.

The Start menu's **Armrest settings** shortcut opens the Settings page (or this file, if the app is not running).
The window offers the everyday settings; advanced ones are still edited here.

**API keys are never shipped inside the app.** The installer contains no Groq or Gemini key (the build refuses to finish if
it finds the builder's keys in it). If you want cloud speech or cloud understanding, get your own free key and add a line
to your settings file: `ARMREST_GROQ_API_KEY=gsk_...` and/or `ARMREST_GEMINI_API_KEY=...`. Both are optional.
Keys are stored as plain text in that file, which only your Windows account can read by default; do not share it
or put it in a shared folder. Use a free-tier key you can revoke.

Logs are in `%LOCALAPPDATA%\Armrest\logs`. They never contain pairing links or secrets.

### All settings

| Setting | Default | What it does |
|---|---|---|
| `ARMREST_RELAY_WS_URL` | set by the installer | The cloud relay the phones and the PC meet at |
| `ARMREST_PWA_BASE_URL` | set by the installer | Where the phone app is hosted; the QR code points here |
| `ARMREST_STT_DEVICE` | `auto` | Speech recognition on `auto` (the GPU if there is one), `cuda` or `cpu` |
| `ARMREST_STT_MODEL` | `auto` | Whisper model. `auto` = `large-v3-turbo` with an NVIDIA GPU, `small` without; set `base` on a very weak PC |
| `ARMREST_GROQ_API_KEY` | none | Free key from console.groq.com: a fast backup AI helper when Gemini is busy, and cloud speech-to-text if local speech fails |
| `ARMREST_ROUTER_PROVIDER` | `auto` | The AI helper: `auto` = Gemini, then Groq, then the local Ollama model (each one that has a key); `groq` = Groq first; `gemini` = Gemini first; `ollama` = commands never leave this PC |
| `ARMREST_GROQ_TEXT_MODEL` | `openai/gpt-oss-120b` | The Groq model the AI helper uses. If Groq retires the one you set, Armrest uses this one |
| `ARMREST_OLLAMA_TEXT_MODEL` / `ARMREST_OLLAMA_VLM_MODEL` | `auto` / `qwen2.5vl:7b` | Local models. `auto` = `qwen2.5:7b` with an NVIDIA GPU, `phi4-mini` without. **Set up AI brain** (Start menu) downloads them |
| `ARMREST_GEMINI_API_KEY` | none | Free Gemini key for understanding free-form commands and finding buttons on screen |
| `ARMREST_SUBTITLE_LANG` | `en` | The language "turn on subtitles" picks when you don't name one (`en`, `es`, `fr`, `de`...) |
| `ARMREST_ELEVENLABS_API_KEY` | none | Optional spoken-reply voice (capped at `ARMREST_ELEVENLABS_MONTHLY_CHARS`, default 9000), then offline Windows voices. Replies are switched on and styled from the phone's Settings |
| `ARMREST_REMOTE_INPUT` | `true` | Let paired owner phones move the pointer and type |
| `ARMREST_HUD_SCREEN_INDEX` | `0` | Which monitor shows the TV overlay |
| `ARMREST_HUD_BADGE_HIDE_S` | `10` | The status pill on the TV fades after this many quiet seconds (`0` = always shown) |
| `ARMREST_UPDATE_CHECK` | `true` | Once a day, ask GitHub whether a newer release exists and show a notice (nothing is downloaded or sent) |
| `ARMREST_CRASH_REPORTS` | `false` | Send anonymous crash reports (the welcome window asks) |
| `ARMREST_EDGE_PATH` | auto | Path to `msedge.exe` if it isn't found |
| `ARMREST_LOG_LEVEL` | `INFO` | `DEBUG` for more detail |

## Free trial and licence

- **From the Microsoft Store:** the Store runs the free trial and the purchase. When the trial ends, the phone shows
  **Buy**, which opens the Store page on the TV.
- **From the website (direct download):** the app is free for 14 days from its first start. After that it still pairs
  phones and shows what is playing, but commands stop until a licence key is added. Paste the key you received in the
  window's **Licence** page (or put `ARMREST_LICENSE_KEY=ARMREST1....` in your settings file and restart the app).
  The key is checked on the PC, offline.

## Updating and uninstalling

- **Update:** run the new installer. It finds the copy you already have (any version from 0.2.0 on), tells you
  "Armrest X is installed. This will update it to Y", closes the running app, installs over it in the same folder and
  starts it again. Your settings, paired phones, room keys and TV browser sign-ins are never touched, and you are not asked
  for the Gemini key again. Installing an older version over a newer one asks first.
- **Update notice:** once a day Armrest asks GitHub whether a newer release exists and shows "Armrest X is out" on
  the phone. It only tells you; nothing is downloaded or run for you. Turn it off with `ARMREST_UPDATE_CHECK=false`.
- **Phone app problems after an update?** Settings -> This phone -> **Get the newest version** reloads the page without un-pairing.
  If the update adds features that need the cloud relay, the person who runs the relay must update it too.
- **Uninstall:** Windows Settings -> Apps -> Armrest -> Uninstall. It asks whether to also delete your settings, paired
  phones and the TV browser profile.

## Troubleshooting

Open **Settings > Activity** in the phone app first: it shows what the PC heard and which step failed.

| Problem | What to try |
|---|---|
| No QR code appears | Check it's running (Task Manager -> `Armrest.exe`). The overlay may be on another monitor: set `ARMREST_HUD_SCREEN_INDEX=1` |
| The phone says **PC offline** | Armrest isn't running or the PC is asleep. Start it from the Start menu |
| The phone stays on **Connecting...** | Open the link in Chrome to rule out a Safari quirk; check the PC has internet; look at `daemon.log` for `cloud relay: up` |
| **"Recording was incomplete"** | Update both the PC app and the cloud relay to the latest version |
| Voice says it couldn't hear you | On a phone, voice is the keyboard's dictation: check the keyboard's mic works in other apps. From a desktop browser Settings > Activity shows `heard:`; first use downloads the model, so wait. Try `ARMREST_STT_DEVICE=cpu` or a Groq key |
| **"That needs the AI helper, which is not set up"** / **"missing its model"** | Run **Set up AI brain** from the Start menu, or add a Gemini key (see *Free-form commands* above) |
| **"The AI helper took too long"** | The local model is slow on a CPU. Add a Gemini key, or use a smaller model: `ARMREST_OLLAMA_TEXT_MODEL=qwen2.5:1.5b` (faster, understands less) |
| It misunderstands a command | Settings > Activity shows what it heard. Free-form commands need the AI brain (above) |
| Fullscreen doesn't work | Tap it twice (ad pages swallow the first click). Settings > Activity shows what failed. If Edge's tab strip still shows, use **F11** under **Keys** or say "press F11" |
| Edge doesn't open / commands do nothing | Close every Edge window and restart Armrest; it owns the TV browser on debug port 9222 |
| I want to remove someone's access | On the PC: `curl.exe http://127.0.0.1:8765/api/devices` lists phones; `curl.exe -X POST http://127.0.0.1:8765/api/devices/<id>/revoke` removes one. Or delete `%APPDATA%\Armrest\room.json` and restart: that makes a new room and QR, and every phone has to pair again |
| The Keys tab says the touchpad and keyboard are off | `ARMREST_REMOTE_INPUT=false` is set on the PC, or that phone was made a guest |

---

## Building the installer

For whoever publishes Armrest (you, not the people installing it).

### One-time prerequisites

- The repo set up for development (see the README: `uv venv`, `uv pip install -r requirements.txt`, Node 24+).
- **Inno Setup 6** to produce the `.exe` installer: `winget install JRSoftware.InnoSetup`. Without it, the build still
  produces the portable zip.
- Your cloud relay deployed and your phone app on Cloudflare Pages ([DEVELOPING.md](DEVELOPING.md): *Deploy the cloud relay*, *Deploy the phone app*), with
  `ARMREST_RELAY_WS_URL` and `ARMREST_PWA_BASE_URL` set in the repo `.env` (or pass them as parameters below).

### Build

```powershell
powershell -ExecutionPolicy Bypass -File .\installer\build.ps1
# or, to choose the endpoints and version explicitly:
powershell -ExecutionPolicy Bypass -File .\installer\build.ps1 -RelayUrl wss://xxxx.execute-api.us-east-2.amazonaws.com/prod `
    -PwaUrl https://armrest-app.pages.dev
```

It builds the phone app, writes the defaults, freezes the daemon with PyInstaller (a few minutes) and writes to
`installer\dist\`:

| File | What |
|---|---|
| `Armrest\` | The frozen app (about 500 MB unpacked) |
| `Armrest-portable-<version>.zip` | The same, zipped (about 200 MB) |
| `Armrest-Setup.exe` | The installer (needs Inno Setup) |

Speech and vision models are **not** bundled: they download on first use, which keeps the installer a reasonable size.
Playwright's browsers are **not** bundled either; the app drives the Edge already on the PC.

Before sharing a build, test it on a PC (or Windows user account) that has no Python, Node or Visual C++ runtime installed. So far it has been verified on the development PC: a silent install into a temp folder, launching the installed app (serves the phone app, connects to the relay, creates its settings, refuses a second copy), and a clean uninstall that leaves your settings alone. A truly clean machine has not been tried yet.

### Licence keys (direct download)

Keys are signed with a private key that never leaves your PC and never enters the repository:

```
python scripts/license_keys.py new-keypair      # once; it is already done if %USERPROFILE%\.armrest exists
python scripts/license_keys.py issue --name "Jane Doe" --order 1042
python scripts/license_keys.py check ARMREST1....
```

**Back up `%USERPROFILE%\.armrest\licence-signing-key.pem`** (a password manager or an encrypted USB stick).
Without it no new keys can be issued; anyone who has it can make keys. The app contains only the public half
(`PUBLIC_KEY_B64` in `pc-daemon/licensing.py`).

### What every install shares (read this before handing it out)

All installs use **your** cloud relay and **your** hosted phone app, but each install gets its own private room, secret and
keys the first time it runs, so people can't see or control each other's PCs. What you take on by sharing:

- **Cost.** Lambda and DynamoDB are effectively free at household scale. API Gateway WebSocket is free for the first
  12 months, then charges per message (the touchpad sends many small messages). Keep the budget alarm on (`BudgetEmail`)
  and watch usage if many people install it.
- **Availability.** If your AWS relay or the Cloudflare Pages site goes down, every install stops working remotely (the local-network mode
  still works). People can self-host by changing the two URLs in `config.env`.
- **Abuse.** Anyone with the installer can create rooms on your relay. Throttling is on, but there are no accounts. If it
  becomes a problem, add an invite key to the relay or move users to their own deployment.
- **Trust.** The installer is unsigned, so Windows SmartScreen warns on first run. A code-signing certificate removes the
  warning.
