# Usage stats and relay health

Armrest has two views of how it is doing. Both run in your own AWS account and cost next to nothing.

| View | What it shows | Where |
|---|---|---|
| **Owner dashboard** (`dashboard/index.html`) | Growth, usage, quality and the relay's health, for you and investors | Any static host, or opened straight from disk |
| **CloudWatch dashboard** (`<stack>-health`) | The relay's raw AWS metrics | AWS console; the `HealthDashboardUrl` output links to it |

The relay also emails you when it breaks (`BudgetEmail`): Lambda errors, throttling, API errors, the
monthly budget and the spending cap.

## Turning it on

1. Choose a long random token (24+ characters), for example
   `python -c "import secrets; print(secrets.token_urlsafe(32))"`. Keep it in your password manager.
2. Deploy with it: `cd infra && sam build && sam deploy --parameter-overrides StatsToken=<token>`.
   If you deploy with `--guided`, answer the StatsToken prompt instead.
   `--parameter-overrides` replaces every override you gave before, so repeat the others too, for example
   `BudgetEmail=you@example.com StatsToken=<token>`. A parameter you leave out goes back to its default,
   and an empty BudgetEmail turns the alarm emails off. Don't put the token in `samconfig.toml`: that
   file is committed.
3. Copy the `StatsUrl` output.
4. Open `dashboard/index.html`, click **Connect relay**, and paste the URL and the token. They are
   kept in that browser's local storage only.

To put the dashboard online, deploy the `dashboard/` folder as its own Cloudflare Pages project (free):
`npx wrangler pages deploy dashboard --project-name armrest-dashboard`. The page holds no data and no
secrets. Anyone who opens it sees sample data until they enter the token. Add Cloudflare Access (free
for up to 50 users) if you'd rather the page itself were private.

Without a StatsToken, no stats endpoint is deployed. The relay still keeps the totals, so turning
the endpoint on later shows the history from that point back.

## What is counted

Counts come from the relay (`infra/lambdas/common/usage.py`) as daily, ISO-weekly and monthly totals, kept for 2 years.

| Name | Meaning |
|---|---|
| `active_home` | Homes (TVs) whose PC or extension connected to the relay: installs that are alive |
| `active_home_using` | Homes where a phone sent at least one command: homes that **use** Armrest |
| `active_phone`, `active_phone_using` | Phones that opened the app, and phones that sent a command |
| `active_home_app`, `active_home_ext` | Daily active homes by agent: the Windows/Mac app, or the browser extension |
| `active_touchpad_phone`, `active_keyboard_phone` | Phones that used the touchpad or keyboard that day |
| `new_homes` (`_app`, `_ext`), `new_phones`, `new_phones_by_code` | First connects and pairings |
| `commands`, `cmd_button`, `cmd_voice`, `cmd_text` | Commands sent through the relay, by kind |
| `b_<action>` | Presses of each button (`play_pause`, `vol_up`...), from the contract's list only |
| `results_ok`, `results_failed` | What the TV reported back: the **success rate** |
| `lat_under_1s`, `lat_under_3s`, `lat_slow` | How long the TV took to answer |
| `tier_dom`, `tier_js`, `tier_vision`, `tier_os` | How the PC carried a command out |
| `cmd_pc_offline`, `cmd_duplicates`, `pair_failures` | Commands that found the TV offline, retries the relay dropped, failed pairings |

Homes and phones are counted once per period through a salted, truncated SHA-256 fingerprint of the
room or device ID. It expires two days after the period ends, and no ID is ever stored. `docs/PRIVACY.md`
says the same to users.

**Not counted:** commands sent over home Wi-Fi (LAN mode) never reach the relay. A home that only uses
Wi-Fi still shows as `active_home` while its PC is online, but its commands don't appear. Adding a
daily, opt-out usage summary from the PC would close that gap.

## Reading it

- **Homes active this week** is the headline number (WAU). Growth means WAU rising week on week.
- **Stickiness** is the average daily active homes over the last 7 days, divided by the month's active
  homes. Around 20% is decent for a utility and 50%+ is a habit. A remote used every evening should
  sit high.
- **Success rate** is the quality KPI. Under the 95% target line, look at the failures on a test PC.
  The sites' pages have probably changed.
- **Sent while TV was offline** rising usually means PCs are asleep or the daemon has stopped.
  Consider wake-on-LAN or a clearer "your TV is offline" message on the phone.

## Cost

Per relayed command, one extra DynamoDB write. Each home or phone also costs a few writes a day for its
once-a-period markers. At on-demand prices that is about $0.63 per million writes. The stats page reads
a few dozen items (about 420 at the longest range) and requests 11 CloudWatch metrics per load, a small fraction of a cent. CloudWatch
dashboards are free for the first three.
