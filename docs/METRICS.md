# Usage stats and relay health

Armrest has two views of how it is doing. Both run in your own AWS account and cost next to nothing.

| View | What it shows | Where |
|---|---|---|
| **Owner dashboard** (`dashboard/index.html`) | Growth, usage, quality and the relay's health, for you and investors | Any static host, or opened straight from disk |
| **CloudWatch dashboard** (`<stack>-health`) | The relay's raw AWS metrics | AWS console; the `HealthDashboardUrl` output links to it |

The relay also emails you when it breaks (`BudgetEmail`): Lambda errors, throttling, API errors, the
monthly budget and the spending cap.

## Turning it on

1. Put a long random key (24+ characters) in `%USERPROFILE%\.armrest\stats-token.txt`, for example
   `python -c "import secrets; print(secrets.token_urlsafe(32))"`, and keep a copy in your password
   manager. It never goes in the repo.
2. Deploy: `scripts/deploy_relay.ps1 -Env prod` passes it as `StatsToken` and keeps every other
   setting (with plain `sam deploy`, a parameter you leave out goes back to its default).
3. Publish the page: `scripts/deploy_dashboard.ps1` puts it at https://armrest-stats.pages.dev.
4. Sign in a browser: `python scripts/dashboard_link.py` writes a sign-in QR and link to
   `%USERPROFILE%\.armrest`. Scan the QR with your phone (or open the link on a computer) once; the
   browser keeps the key and the page drops it from the address bar. Delete the QR afterwards.
   **Forget** in the Connect dialog removes the key from a browser.

**Who can see the stats:** only a browser holding the key. The hosted page has no numbers and no
key in it: anyone else who opens it sees an empty page offering sample data. The key travels only
in the `#` part of the sign-in link (never sent to any server) and then only to the relay, and the
page refuses any address but a relay's. The site sends a strict Content-Security-Policy (only its
own script runs, network only to the relay), is kept out of search engines and cannot be framed.
For a second lock on the page itself, put Cloudflare Access (free up to 50 users, email one-time
codes) in front of `armrest-stats.pages.dev` from the Cloudflare Zero Trust dashboard.

You can also open `dashboard/index.html` straight from disk and paste the `StatsUrl` output and the
key under **Connect relay**.

Without a StatsToken, no stats endpoint is deployed. The relay still keeps the totals, so turning
the endpoint on later shows the history from that point back.

## What is counted

Counts come from the relay (`infra/lambdas/common/usage.py`) as daily, ISO-weekly and monthly totals, kept for 2 years,
plus what each PC reports about use over the home Wi-Fi (`pc-daemon/usage_report.py`, opt-out).

| Name | Meaning |
|---|---|
| `active_home` | Homes (TVs) whose PC or extension connected to the relay: installs that are alive |
| `active_home_using` | Homes where a phone sent at least one command, over the relay or the Wi-Fi: homes that **use** Armrest |
| `returning_home_using` | Weekly and monthly: homes using Armrest this period that also did the period before. Divided by last period's `active_home_using`, it is the **retention** rate |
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
| `wifi_commands`, `wifi_cmd_button`, `wifi_cmd_voice`, `wifi_cmd_text` | Commands sent over the home Wi-Fi, reported by the PC (they never pass through the relay). `b_<action>` includes both ways |
| `active_wifi_home`, `wifi_phones`, `wifi_touchpad`, `wifi_keyboard` | Homes that used Armrest over the Wi-Fi; phones that did (summed over homes); homes whose phones used the touchpad or keyboard over the Wi-Fi |
| `fail_<reason>` | Failed commands by reason, from a fixed list (`contracts.FailReason`: `no_media`, `off_site`, `not_understood`, `timeout`...) |
| `app_<kind>` | Commands by the app in front on the TV, from a fixed list (`usage_report.APPS`: `youtube`, `netflix`, `spotify`...; else `web`, `desktop`, `none`). PC app only |
| `ver_<x>_<y>_<z>` | Homes on each PC app version that day (each PC once a day) |

Homes and phones are counted once per period through a salted, truncated SHA-256 fingerprint of the
room or device ID. A day's fingerprint expires two days after the day ends; a week's or month's lasts
through the following period too (to see who came back), and no ID is ever stored. `docs/PRIVACY.md`
says the same to users.

**Wi-Fi use:** the PC counts what phones do over the home Wi-Fi per UTC day and sends the new counts
every 6 hours while it is online (`usage.report`, only to a relay that lists the `usage_report`
feature). The relay accepts only known counter names and button names, at most 100,000 each, days
up to a week old, 200 reports per home per day, and each report id once. A report lost to a dropped
connection is not resent, so Wi-Fi numbers can be a little low, never doubled. Results (`results_*`, `lat_*`, `tier_*`, `fail_*`) of a
sharing PC come from the PC alone, for every command whichever way it came: it says so at hello
(`reports_results`) and the relay then leaves that PC's results out of its own counts. Homes that turned
sharing off (`ARMREST_SHARE_USAGE=false`) and the browser extension (no Wi-Fi mode) are not in them.

## Reading it

- **Homes active this week** is the headline number (WAU). Growth means WAU rising week on week.
- **Retention** is this week's returning homes over last week's active homes (the Weeks table). It
  needs one full week of history before it reads anything.
- **Wi-Fi share** is the part of all commands sent over the home Wi-Fi. A high share is good news
  (fast, free to run) but means relay-only numbers understate use.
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
