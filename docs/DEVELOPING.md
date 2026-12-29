# Developing Armrest

This is for people working on the code. For using the app, see the [README](../README.md); for installing it, see
[INSTALL.md](INSTALL.md). Agents working in this repo should also read `CLAUDE.md` and `AGENT_PROTOCOL.md`.

> The app was called CouchJarvis until 0.5.0. A few things keep that name on purpose so existing installs and
> paired phones keep working: the Inno `AppId` (never changes), the data move in `pc-daemon/app_dirs.py`, the `CJ_`
> settings still read next to `ARMREST_`, the token issuer, the relay stack, and the phone's storage keys.
> `tests/daemon/test_no_old_name.py` fails if the old name turns up anywhere else.

## How it works

```
 phones (web app)                AWS relay (serverless)                     your PC (Windows)
┌──────────────────┐  wss   ┌───────────────────────────────┐  wss   ┌───────────────────────────┐
│ voice, buttons   │◄──────►│ API Gateway WebSocket          │◄──────►│ daemon                    │
│ touchpad, keys   │        │  $connect  → auth (pc key/JWT) │        │  CommandQueue (priority,  │
│ favourites, log  │        │  $default  → pair / relay /    │        │   idempotency, 1 worker)  │
└──────────────────┘        │              fan-out           │        │  LangGraph agent          │
        ▲                   │  $disconnect → presence        │        │   route→DOM→vision→verify │
        │   same LAN        │ Lambda (py3.12) + DynamoDB     │        │  Edge (CDP) + Win32 input │
        └─── LAN fallback: phone ⇄ daemon directly (/ws) ─────────────►│  faster-whisper / Groq    │
                            └───────────────────────────────┘        │  TV overlay, Control Ctr  │
                                                                      └───────────────────────────┘
```

- A **phone** pairs by scanning the TV's QR code (`?room=…&secret=…`). The secret is exchanged for a long-lived
  per-phone token and removed from the address bar. Pairings live in the phone's IndexedDB/localStorage.
- The **relay** passes envelopes between phones and the PC. It validates who may send what, but not payload
  contents, so a new button name or field needs no relay deploy. A new *message type* does.
- The **daemon** queues every command (`command_queue.py`: priority, idempotency keys, one worker). Common phrases go
  through a deterministic fast path (`agent/fastpath.py`); everything else goes to the LLM router. The agent graph
  (`agent/graph.py`) runs the plan in the order DOM, then JS, then a vision fallback, then a verify step and recovery.
  Sliders and touchpad/keys skip the queue and have their own rate limits.
- **Edge** runs with a dedicated TV profile and CDP on port 9222. `executors/edge_cdp.py` acts on the tab Edge showed
  last (the `/json/list` order), so commands follow manual tab switches. Only allowlisted JS snippets ever run.

## Repository map

| Path | What |
|---|---|
| `pc-daemon/` | The Windows app (Python 3.12): queue, agent, executors, speech, local API, watchdog, TV overlay, Control Center (`control/`), licensing |
| `pc-daemon/contracts.py` | Wire contracts: **the single source of truth** for phone ⇄ relay ⇄ PC messages |
| `infra/` | AWS SAM template + Lambdas (`connect_handler`, `disconnect_handler`, `relay_router`) |
| `web-remote/` | The phone web app (Vite + React 19 + Tailwind 4, TypeScript strict) |
| `shared/contracts/` | JSON Schema exported from `contracts.py`; `web-remote/src/contracts.gen.ts` is generated from it |
| `installer/` | PyInstaller spec, Inno Setup script, `build.ps1`, MSIX packaging |
| `scripts/` | Edge profile setup, start/restart wrappers, contract export, legal pages, load test |
| `tests/` | `daemon/` and `infra/` (pytest), `integration/` (real Edge), `e2e/` (real browser + live daemon) |
| `docs/` | Install guide, command list, legal drafts, Store listing, release notes |

## Run from source

Prerequisites: Windows 10/11, Microsoft Edge, [uv](https://docs.astral.sh/uv/), Node 24+, and optionally an NVIDIA GPU
and [Ollama](https://ollama.com).

```powershell
uv venv --python 3.12 .venv
uv pip install -r requirements.txt -r requirements-dev.txt
copy .env.example .env                                   # then edit
ollama pull qwen2.5:7b ; ollama pull qwen2.5vl:7b        # optional local models

.\.venv\Scripts\python.exe pc-daemon\main.py --dry-run --hud   # no hardware: fakes for Edge/Windows/LLMs
.\.venv\Scripts\python.exe pc-daemon\main.py --hud             # the real thing
```

`.ps1` files open in Notepad when double-clicked; run them with
`powershell -ExecutionPolicy Bypass -File .\scripts\start_daemon.ps1 -Hud`. `--dry-run` uses a throwaway local room,
so a phone on the hosted app will sit on "Pairing…".

Phone app dev server: `cd web-remote ; npm ci ; npm run dev`.

Live-check the daemon without a phone:

```powershell
python pc-daemon\main.py --dry-run
curl.exe -N http://127.0.0.1:8765/events            # SSE: state.snapshot, then live events
curl.exe http://127.0.0.1:8765/api/metrics          # latency, token use, DOM-vs-vision rates
```

## Checks

```powershell
ruff check pc-daemon tests scripts infra ; ruff format --check pc-daemon tests scripts infra
mypy --strict pc-daemon
pytest                                       # quick: unit tests (~50 s)
pytest -m edge tests/integration             # the CDP executor against a real headless Edge
pytest -m ""                                 # everything, incl. real-browser e2e (the release gate)
python scripts/export_contracts.py --check   # schema in sync with contracts.py
python scripts/legal_pages.py --check        # website legal pages in sync with docs/*.md
cd web-remote ; npx tsc --noEmit ; npx eslint src ; npx vitest run ; npm run build
```

Every hardware or network edge (Edge CDP, screen capture, Windows input, Whisper, LLMs, AWS) sits behind a `Protocol`
with an in-repo fake (`pc-daemon/executors/fakes.py`, `tests/support.py`), so most of the suite is deterministic.

## Common changes

**A new voice phrase.** Add it to `agent/fastpath.py` (and a test in `tests/daemon/`). If it needs a new action, add a
`StepOp` in `agent/state.py`, run it in `run_step` in `agent/graph.py`, document it for the router in
`agent/prompts.py`, and add wording in `voice/replies.py`.

**A new phone button.** Add the name to `QuickAction` in `contracts.py`, map it in `fastpath.plan_button`, then run
`python scripts/export_contracts.py` and `npm run gen:contracts`. In `web-remote/src/utils/favorites.ts`, give it a
`since` version so phones hide it from PCs that can't do it.

**Anything the phone sends to the PC** must keep working with older PCs: hide new controls behind
`daemon_version` (`web-remote/src/utils/version.ts`). See the release rules below.

## Environments: staging first, then production

| | Staging | Production |
|---|---|---|
| Relay stack | `couch-jarvis-staging` (`/staging`) | `couch-jarvis` (`/prod`) |
| Phone app | https://staging.armrest-app.pages.dev | https://armrest-app.pages.dev |
| Who uses it | tests, load tests, you trying a change | every customer |
| Alerts, budget | none, $2 budget, 300k-message monthly cap | emails the owner, the stack's budget and cap |
| Stats key | `%USERPROFILE%\.armrest\stats-token-staging.txt` | `%USERPROFILE%\.armrest\stats-token.txt` |

Rules: automated tests never touch either (they run their own relay, `tests/local_relay.py`, and test daemons get an
empty relay URL: `tests/e2e_support.daemon_env`); `scripts/relay_load.py` refuses `/prod`; a relay or phone-app change
goes to staging, gets tried there, and only then to production. To point a PC at staging while you try something, set
`ARMREST_RELAY_WS_URL=wss://8legexbqk3.execute-api.us-east-2.amazonaws.com/staging` in `%APPDATA%\Armrest\config.env`
(and put it back after). Both stacks share the account's Lambda concurrency: keep load tests small until the account
limit is raised (and pass `-Set DailySharePercent=100,MessagesPerSourcePerDay=0` for one), and give staging `-Set ReservedConcurrency=50` after that so it can never starve production.

## Deploy the cloud relay (AWS)

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy_relay.ps1             # staging
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy_relay.ps1 -Env prod   # production, after staging
```

The script keeps every parameter the stack already has (an omitted one would reset to its default: the budget email,
the throttles), reads the stats key from outside the repo, refuses uncommitted `infra/` changes for production and
shows the change set for approval. Change a setting with `-Set Name=Value`. It needs the AWS CLI (`aws login`) and
SAM CLI. A brand-new production stack needs `sam deploy --guided` once (set `BudgetEmail` for budget and health
alerts; confirm the email AWS sends, or the alerts go nowhere). Copy the **WebSocketUrl** output into
`ARMREST_RELAY_WS_URL` and `VITE_RELAY_WS_URL`. The relay creates its own master secret on first use. Lambda and DynamoDB
(on-demand) stay inside the always-free allowances for a household; API Gateway WebSocket costs cents per month at this
traffic. Measured cost and load numbers are in `plan.md` section 13.2.

### Limits, from the inside out

The relay is free for everybody and paid per message. Each layer stops an accident before the next one has to:

| Layer | Limit | Where |
|---|---|---|
| Phone | touchpad 8 messages/s, at most 12/s of anything (60 at once); retries 15 s to 5 min | `web-remote/src/connection/relayManners.ts` |
| PC | no updates for a film that plays on; busy state once per 5 s; 1 to 15 min after a refusal | `pc-daemon/relay_diet.py`, `cloud_relay_client.py` |
| Extension | connected only after a button press | `session.ts`, `outbox.ts` |
| One connection | 15 messages/s, 90 at once; more is dropped | `infra/lambdas/common/budget.py` |
| One home | `MessagesPerSourcePerDay`; a connect counts as 4 | the same |
| Everybody, a second | `ThrottleRatePerSecond`, `ThrottleBurst` | API Gateway |
| Everybody, a day and a month | `DailySharePercent`, `MonthlyMessageCap`: the relay switches off | `spend_guard.py`, every 5 minutes |

At a home's or everybody's daily limit phones and PCs wait until midnight UTC. The home Wi-Fi link has no limits.
Before lowering a cap, compare it with this month's `MessageCount`: one that is already passed switches the relay off.

## Deploy the phone app

The phone app is hosted on **Cloudflare Pages**, project `armrest-app`, at https://armrest-app.pages.dev (free,
commercial use allowed). Log in once with `npx wrangler login`, then run
`powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy_web.ps1` (it refuses uncommitted changes under
`web-remote/`, builds against the production relay and tags the deploy with the commit); add `-Env staging` for the
staging copy. By hand it is:

```powershell
cd web-remote
npm ci
$env:VITE_RELAY_WS_URL = "wss://<api-id>.execute-api.us-east-2.amazonaws.com/prod"   # the relay's WebSocketUrl
npm run build
npx wrangler pages deploy dist --project-name armrest-app --branch main
```

`ARMREST_PWA_BASE_URL` (and `brand.SITE_URL`) point the TV's QR code at this address. The security headers (strict CSP,
`no-referrer` because the pairing link holds a secret, microphone-only permissions) come from `public/_headers`, and
`public/_redirects` sends every path to the app. **Redeploy after every UI commit**: phones load the hosted app, not
the repo. A phone's pairing is stored per web address, so changing the address unpairs every phone.

## Build the installer

```powershell
powershell -ExecutionPolicy Bypass -File .\installer\build.ps1                  # direct download (Inno)
powershell -ExecutionPolicy Bypass -File .\installer\build.ps1 -Channel store   # then installer\build_msix.ps1
```

See [INSTALL.md](INSTALL.md#building-the-installer). Builds fail if an API key, room secret or GPL/non-commercial
dependency would be bundled.

## Release rules (binding)

The full text is in `plan.md` section 12.

- **One version:** bump `pc-daemon/version.py` (semver). `installer/build.ps1` and `web-remote/package.json` follow it.
- **Installers update in place:** never change the Inno `AppId`. An update never touches `%APPDATA%\Armrest\` (or `CouchJarvis\` before the move)
  or the Edge TV profile.
- **Upgrade test before every tag:** install the previous published version, install the candidate over it, and check
  that settings and `room.json` are untouched (`scripts/test_installer_upgrade.ps1`).
- **The phone app and the PC app ship separately:** keep changes backward compatible within a protocol version.
- **Secrets are per install:** room id, secret and PC key are generated on the user's PC and never shipped.

## Security model

- The QR secret is exchanged for a per-phone token (signed JWT, 180 days, refreshed while in use). Room secrets are
  encrypted at rest with Windows DPAPI; the relay stores only hashes.
- The relay stamps the real sender on every message, rejects server-only message types from phones, and re-checks
  revocation on every command, keystroke and pointer message.
- The local API trusts only the PC itself; everything else needs a device token. WebSocket `Origin` and `Host` are
  checked (no DNS rebinding).
- Owner and guest roles are enforced on the PC (`roles.py`, `agent/policy.py`).
- LLM output is untrusted: navigation is limited to allow-listed https media sites, clicks only pick items the browser
  itself reported or words the user said, and only fixed JS snippets run. Ops such as key presses, QR control and
  settings (`USER_ONLY_OPS`) are refused unless they came from the user's own words.
- Touchpad/keys refuse dangerous chords (`remote_input.py`); there is no Windows key.
- Flooding is bounded: per-phone rate limits, capped queues and audio buffers, 64 KB frames. On the relay each source
  address has its own limits (connections, new rooms, messages a day: `common/budget.py`), and one day can use only a
  tenth of the monthly cap (`DailySharePercent`): past that the relay rests until midnight UTC, not until the 1st.

## The other agents: Mac and the browser extension

One relay, one contract, one phone app. Each agent announces itself in `RoomState.agent` (`kind`: `windows`, `mac`
or `extension`, plus a `capabilities` list from `contracts.Capability`). The phone gates every control on that list
(`web-remote/src/utils/capabilities.ts`); an older desktop app without it gets a list derived from its version.
Pairing, revocation, guest rules, rate limits and pairing codes behave the same on every agent.

### Mac (`pc-daemon/macos/`)

The Python core is shared; `platform_layer.py` picks the OS layer. `macos/` holds the Mac pieces, each with its
decisions in pure functions so they are tested on any OS (`tests/daemon/test_macos.py`):

| Module | What |
|---|---|
| `os_controller.py` | `MacOS`: Quartz pointer/keys/text, media keys, system volume (osascript), lock, sleep, display sleep, delayed shutdown, caffeinate. Refuses input with a clear message when Accessibility is off |
| `keys.py` | key codes; the phone's Ctrl is Command, limited to browser and editing shortcuts (`mac_chord_allowed`) |
| `permissions.py` | the Accessibility permission (`AXIsProcessTrusted`), its prompt and its System Settings page |
| `keychain.py` | room secrets sealed with AES-GCM under a key in the login Keychain (replaces DPAPI) |
| `media.py` | Spotify / Music / TV now playing and control through AppleScript; never launches an app |
| `login_item.py` | start at login: `SMAppService` in the signed app, a LaunchAgent from source |
| `browsers.py` | the TV browser: Chrome, Edge, Brave or Chromium, whichever is installed |
| `updates.py` | Sparkle (framework in the bundle; "Check for Updates..." in the menu bar) |

`wake.py` (all platforms) replaces the relay connection at once after sleep. On a Mac, data lives in
`~/Library/Application Support/Armrest` (settings, room) and `.../Armrest Data` (logs, TV profile).

Build on a Mac, per architecture, then merge and sign:

```bash
ARMREST_ARCH=arm64 bash installer/macos/build_mac.sh            # on Apple silicon
ARMREST_ARCH=x86_64 bash installer/macos/build_mac.sh           # on Intel (or CI's macos-15-intel)
python3 scripts/merge_universal_app.py installer/dist/arm64/Armrest.app installer/dist/x86_64/Armrest.app \
    installer/dist/universal/Armrest.app
installer/macos/sign_and_notarize.sh installer/dist/universal/Armrest.app   # -> installer/dist/Armrest-x.y.z.dmg
```

Credentials are environment variables (`installer/macos/credentials.example.env`); CI's manual "Release - Mac"
workflow does all of this from repository secrets. Sparkle is pinned with its SHA-256 in `build_mac.sh`. Publish the
DMG and add an item to the appcast (`appcast-mac.xml` next to the phone app) with the `sign_update` output.

### Browser extension (`browser-extension/`)

Manifest V3, TypeScript, React pages, built with esbuild (`node build.mjs`; `--zip` for the stores, which needs
`ARMREST_RELAY_WS_URL=wss://...`). Load `browser-extension/dist` unpacked to try it.

| Path | What |
|---|---|
| `src/background/index.ts` | the service worker: relay connection, state, timers, setup pages' port |
| `src/background/relay.ts` | logs in with WebSocket subprotocols (`armrest.v1`, `k.<pc key>`, `h.<secret hash>`); keeps the worker awake with a free Chrome call every 25 s and the socket with a keepalive every 8 min |
| `src/background/session.ts` | when it is connected at all: from Connect or a QR button until 10 min without a phone, or 3 h after one was used |
| `src/background/outbox.ts` | which state changes go out, and how often |
| `src/background/service.ts` | the phone messages: ack/result, queue, rate limits, guests, licence, invites |
| `src/background/executor.ts` | runs fast-path plans in the browser; whole-computer steps answer `needs_app` |
| `src/background/input.ts` | "Typing and clicks": trusted input through `debugger` (required: Chrome refuses it as optional), used only while the setup switch is on; where Chrome refuses to attach (another extension's frame in the tab) it falls back to page events from `site/inject.ts` (`synth*`) |
| `src/agent/fastpath.ts` | the phrase parser, ported from Python and held to it by `shared/fixtures/fastpath_cases.json` |
| `src/site/` | the page library injected into the TV's tab; its player snippets are generated from `executors/edge_cdp.py` |

Shared sources stay in sync through generators, each with `--check` in CI: `scripts/export_contracts.py` (+
`npm run gen:contracts` writes both apps' `contracts.gen.ts`), `scripts/export_fastpath_cases.py`,
`scripts/export_site_scripts.py`. Permissions and their justifications: `docs/EXTENSION_STORE_LISTING.md`.

Tests: `npm test` (unit, includes the fast-path parity cases); `pytest -m e2e tests/e2e/test_extension_e2e.py` builds
the extension, loads it in Chromium against `tests/local_relay.py` (the real Lambdas) and pairs a phone with it.
`tests/daemon/test_through_relay.py` does the same for the desktop agent.
