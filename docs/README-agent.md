_2026.11.23 -- Agent-generated README_
_Copying README here as backup / future reference, and editing ./README.md for better legibility + concision._

# EV Charge Coordinator

[![CI](https://github.com/ericsoco/ev-charge-coordinator/actions/workflows/ci.yml/badge.svg)](https://github.com/ericsoco/ev-charge-coordinator/actions/workflows/ci.yml)

Coordinate electric vehicle (EV) charging with home solar battery storage. This application allows you to charge your EV using the energy stored in your home battery system, to charge your car with sunlight 🌞 instead of from the grid 💸

- **Modular**: Designed to support any EV and home battery system; see below for currently supported vehicles + battery storage
- **Multimodal**: One-shot and interactive CLI. Coming soon: desktop and mobile UX.
- **Inspect + command**: Get vehicle and battery state of charge, set charge limit, start/stop charging
- **Smart charging**: Automatically set EV charge limit based on available solar battery energy, with a configurable battery reserve buffer
- **Secure credentials**: Credentials stored securely using system keychain or encrypted file storage

## Supported Systems

### Electric Vehicles
- **Tesla** (Model S, 3, X, Y) via Tesla Fleet API (using [Vehicle Command Proxy](https://developer.tesla.com/docs/fleet-api/endpoints/vehicle-commands))

### Home Battery Systems
- **FranklinWH aPower** via [Python proxy](https://github.com/richo/franklinwh-python/) to FranklinWH API (thanks @richo!)

## Prerequisites

- **Node.js** 24 or higher
- **Python** 3.10 or higher (for FranklinWH API proxy)
- **Tesla Developer Account** with a registered application (for Tesla integration)
- **FranklinWH Account** with access to your gateway (for FranklinWH integration)

## Installation

### 1. Clone the repository

```bash
git clone https://github.com/ericsoco/ev-charge-coordinator.git
cd ev-charge-coordinator
```

### 2. Install Node.js dependencies

```bash
npm ci
```

(`npm install` instead if you plan to change `package.json` or add dependencies.)

### 3. Install Python dependencies

```bash
pip install -r python/requirements.txt
```

### 4. Build the application

```bash
npm run build
```

## Configuration

### Energy config (`config.json`)

`charge-from-battery` reads every energy setting from a single hand-editable
JSON file, `~/.ev-charge-coordinator/config.json` (its path is shown by
`config`):

```json
{
  "batteryCapacityKwh": 13.5,
  "evBatteryKwh": 75,
  "bufferPercent": 20,
  "chargeEfficiency": 0.9
}
```

- **First run:** when fields are missing, `charge-from-battery` prompts for
  them (only on a TTY) and writes the file; without a TTY it fails with the
  list of missing fields and how to set them.
- **Hand-editing:** the file is validated on every read; bad values are echoed
  with the file path and the command fails instead of guessing a correction.
- **Setters write here too:** `config --set-battery-kwh` / `--set-ev-kwh` /
  `--set-buffer` / `--set-efficiency` all update the same file, so it
  stays the single source of truth.
- **`chargeEfficiency` is a fallback:** once there are at least 5 clean
  sessions (closed, efficiency ≤ 1, ≥ 0.5 kWh), the math uses the measured
  ratio — EV kWh added ÷ house kWh discharged, energy-weighted over the last
  20 clean sessions — instead of this file's value; `charge-from-battery`
  prints which one it used.

### Tesla Fleet API Setup

> **Registration is a separate step from signing in.** Authorizing the app in the
> browser, and setting an Allowed Origin, neither of them registers your application
> with Tesla. Until `POST /api/1/partner_accounts` has been called, Tesla answers
> *every* `/api/1` call with `HTTP 412`, so sign-in appears to succeed and then
> nothing works. `pair-tesla-key` (step 8) performs it.

1. Create a Tesla Developer account at https://developer.tesla.com (accounts in
   China register on the separate https://developer.tesla.cn portal)
2. Create a new application and note the Client ID and Client Secret
3. Register the origin URL `http://localhost:8089/`, and redirect URI `http://localhost:8089/callback`
   (must match exactly, or the token exchange fails with `invalid_redirect_url`).
   **Also add your key's domain** (e.g. `https://your-domain.com`) as an origin —
   Tesla requires the registered domain to match the root domain of your app's
   `allowed_origins`, and pairing fails without it.
4. Select the vehicle scopes on developer.tesla.com:
     * Vehicle Information (`vehicle_device_data`)
     * Vehicle Location (`vehicle_location`) — used to detect vehicle at home
     * Vehicle Commands (`vehicle_cmds`)
     * Vehicle Charging Management (`vehicle_charging_cmds`)
5. Generate a public/private key pair for command signing. `pair-tesla-key` does this
   for you on first run; to do it by hand instead, the equivalent of what it produces
   is:
   ```bash
   openssl ecparam -name prime256v1 -genkey -noout -out private-key.pem
   openssl ec -in private-key.pem -pubout -out public-key.pem
   ```
6. Host the public key at `https://your-domain.com/.well-known/appspecific/com.tesla.3p.public-key.pem`
   (the domain is registered as the application's allowed origin; the file must be
   reachable over HTTPS with no redirect)
7. Run `node dist/index.js config --tesla-region <na|eu|cn>` if your account is not
   served by the North America deployment. Asia-Pacific accounts use `na`.
8. Run `node dist/index.js pair-tesla-key --domain your-domain.com` to generate the
   key pair, verify the published key, register the domain, and print the pairing
   link (see [Virtual key pairing](#virtual-key-pairing)).
9. Sign in so the app is granted access to your account:
   ```bash
   node dist/index.js authenticate
   ```
   This is a **separate requirement** from step 8 — Tesla's pairing flow only adds a
   key if you have already authorized the app. `pair-tesla-key` checks for it and
   tells you if it is missing, rather than letting you discover it as an error in
   the Tesla app.
10. Re-run `node dist/index.js pair-tesla-key --domain your-domain.com` and open the
    pairing link on your phone.

### Authorize host vs. token host

Tesla uses two different OAuth hosts, and sending a token exchange to the wrong
one fails in a way the docs make easy to miss:

- **Authorize** (browser consent): `https://auth.tesla.com/oauth2/v3/authorize`
- **Token exchange** (`authorization_code` and `client_credentials` grants):
  `https://fleet-auth.prd.vn.cloud.tesla.com/oauth2/v3/token`

The OIDC metadata document advertises `auth.tesla.com/oauth2/v3/token`, but
Tesla's Partner Tokens and Third-Party Tokens pages carry an explicit "Important"
note -- and curl examples -- requiring `fleet-auth.prd.vn.cloud.tesla.com`. The
CLI follows the explicit note. If Tesla changes this, override with
`ECC_TESLA_TOKEN_URL` (see Troubleshooting).

### Tesla Virtual Key pairing

Vehicles that use the Vehicle Command Protocol verify a signature on every command,
made with an application key pair that a trusted human must add to the car. Tesla's
docs are explicit that this step cannot be automated away.

`pair-tesla-key` does everything up to that tap, in three steps:

```bash
npm start -- pair-tesla-key --domain your-domain.com
```

1. **Host the public key.** The command generates (or reuses) a P-256 key pair in
   your config directory and prints the exact URL to serve the public key from. The
   private key is written `0600` and is reused on every run — replacing it
   invalidates the pairing on every already-paired vehicle.
2. **Verify the published key.** It fetches the well-known URL and compares what
   comes back against the local key, so a 200 that serves an HTML error page or a
   stale key from another machine is caught before you tap Approve in the Tesla
   app. Registering can be repeated, but a mismatched key makes pairing appear to
   succeed and every later command fail.
3. **Register the domain with Tesla**, then re-read the key back to confirm Tesla
   holds the same one. A mismatch is reported rather than waved through, because it
   pairs successfully and then fails every command.

   This step mints a *partner* token from your Client ID/Secret using the
   `client_credentials` grant, which is separate from signing in. Tesla documents no
   `refresh_token` and no `offline_access` scope for that grant — it is re-minted from
   client credentials rather than refreshed.

Finally it prints the pairing deep link:

```
https://tesla.com/_ak/your-domain.com?vin=<your-vin>
```

Open it on a device signed in to the Tesla app that owns the car, and approve the
key when the app prompts. Re-running the command is safe: it does not regenerate
the key.

**Three separate gates, in this order.** Each is checked by Tesla independently, and
the second and third are easy to mistake for the first:

1. **Registration** — `POST /api/1/partner_accounts` enrolls your *key*. This command.
2. **Consent** — you must have authorized the app for your *account*. Tesla's developer
   guide states the pairing flow requires the user to have already granted
   `vehicle_device_data`, `vehicle_cmds` or `vehicle_location`. Signing in
   (`authenticate`) does this; registering does not.
3. **Pairing** — the `_ak/` tap in the app, which only works once 1 and 2 are done.

If you tap the link before consenting, the Tesla app displays an error dialog:

```
Unable to Grant Third-Party Access
Adding a virtual key for "<domain>" is forbidden because you have not granted
"<domain>" access to your account
```

`pair-tesla-key` checks gate 2 before printing the link, and `--check-only` reports the
state of all three at once.

Options:

| Option | Effect |
| --- | --- |
| `--domain <domain>` | Domain to use (defaults to the stored one) |
| `--vin <vin>` | Vehicle to pair (defaults to the stored VIN) |
| `--check-only` | Report key/registration state; change nothing |
| `--skip-registration` | Verify the hosted key and print the link, without calling Tesla |
| `--rotate-key` | Generate a fresh key pair (every already-paired vehicle must re-approve) |

**Pairing cannot be verified from the command line.** Tesla documents no endpoint
that reports whether a given VIN holds an application key — the only documented
signal is `key_paired` in a fleet-telemetry response, which requires a signed
request and a configured telemetry server. To confirm afterwards, run a command; a
vehicle that rejects the key answers
`your public key has not been paired with the vehicle`.

### Recreated your Tesla application?

Deleting and recreating the app on developer.tesla.com invalidates the client
ID/secret but **not** your application key pair (`private-key.pem` never left
this machine). To get back to a working state:

1. `node dist/index.js authenticate --reauth` — the CLI detects the dead client
   ID at the token endpoint and prompts for the new ID/secret (or pass
   `--client-id` / `--client-secret`).
2. On developer.tesla.com, set the new app's **Allowed Origins** to include
   `https://<your-domain>` — domain registration fails with HTTP 422 without it.
3. `node dist/index.js pair-tesla-key --domain <your-domain>` — re-registers the
   domain under the new app and prints the pairing link.
   - **`Public key hash has already been taken`?** The recreated app cannot claim
     the old key (confirmed live 2026-10-24): re-run with `--rotate-key`, upload
     the printed public key to the hosting path, re-run **without** the flag,
     then re-approve on every vehicle.
4. Open the printed `https://tesla.com/_ak/<domain>` link and approve in the
   Tesla app; confirm with `pair-tesla-key --check-only`.

Rotation is required exactly when Tesla reports the hash conflict above — the
common case after recreating an app — and is otherwise unnecessary (the private
key never left this machine). Whenever it runs, `--rotate-key` re-uploads the
new public key to the hosting path and re-pairs every vehicle, and the flag must
be dropped from the re-run so the key is not rotated twice.

### Signed commands (Vehicle Command Proxy)

Vehicles built from 2021 reject plain-REST commands with HTTP 403
("Vehicle Command Protocol required"): every command must be signed with the
enrolled virtual key. The CLI drives Tesla's official
[`tesla-http-proxy`](https://github.com/teslamotors/vehicle-command) to do the
signing — it exposes the identical Fleet API REST paths on a local TLS port and
forwards signed requests upstream with your OAuth token.

**Install the proxy** (needs [Go](https://go.dev/dl/)):

```bash
git clone https://github.com/teslamotors/vehicle-command
(cd vehicle-command && go build -o ~/go/bin/tesla-http-proxy ./cmd/tesla-http-proxy)
```

Or set `ECC_TESLA_PROXY_BIN` to the binary's location. Then:

- `start` launches the proxy (status line: `✓ Tesla command proxy: pid …, port 4443`),
  and `exit` stops it. A one-shot `charge-from-battery` starts it on demand.
- TLS material is generated once into the config directory (`tesla-proxy/`,
  owner-only) — the proxy refuses to run without TLS, and its TLS key must differ
  from the command key.
- The command key is your existing `private-key.pem` from `pair-tesla-key`. That
  pairing tap is what enrolls the key **in the vehicle**; without it, a command
  fails with `your public key has not been paired with the vehicle`. Re-running
  `pair-tesla-key` only re-prints the link — the tap is the enrollment. If the
  app says the key already exists, remove it from the vehicle's key list first,
  then re-tap the link. (Verified end-to-end 2026-10-16: an idempotent
  `set_charge_limit` was signed by the proxy and accepted by the physical
  vehicle.)

### FranklinWH Setup

1. You need your FranklinWH account credentials (email/password)
2. Find your Gateway ID in the FranklinWH app under **More → Site Address** (shown as SN)

## Usage

### Interactive Mode

Start the interactive CLI:

```bash
npm start start
# ...which aliases...
node dist/index.js start
```

This launches an interactive session where you can run commands.
Type `help` to list available commands, and `<command> --help` to list available flags for a given command.

### Individual Commands

You can also run commands directly:

```bash
# Get EV battery state of charge
npm start get-ev-bsoc

# Get solar battery state of charge
npm start get-battery-soc

# Set EV charge limit to 80%
npm start set-ev-charge-limit 80

# Start EV charging
npm start start-ev-charging

# Stop EV charging
npm start stop-ev-charging

# Set charge limit from the energy the solar battery can spare (kWh math);
# in a terminal this shows the computed plan and asks
# "Set the EV charge limit to N% and start charging? (y/n)"
npm start charge-from-battery

# ... the same, and start charging without prompting
npm start charge-from-battery --start

# ... preview the computed limit without sending anything to the vehicle
npm start charge-from-battery --dry-run

# Set the battery buffer reserve to 20%
# See CLI Reference below for full config functionality
npm start config --set-buffer 20

# View configuration
npm start config

# Clear stored third-party credentials
npm start config --clear-credentials
```

## Collect Daemon

`evcc daemon` is the long-running background process: it samples the home
battery (every 2 min), polls EV state (a non-waking status probe every minute;
rich reads only while the car is awake), fetches a daily weather forecast,
aggregates charging sessions, and prunes old rows — all into the local SQLite
store. It also evaluates an auto-start decision on every vehicle plug-in (see
below): always recorded, actuated only once you enable it. Observe it with
`status`, `sessions`, and `npm run store` (see
[Data Storage & Schema](#data-storage--schema)).

`daemon` here is the background collector and decision engine; `start --daemon`
(see CLI Reference) is the separate "stay resident" mode that keeps the
interactive services running.

On start, the daemon checks the vehicle state once: a car that is **plugged
in but not charging** — the `daemon not running → plug-in → daemon running`
sequence — is treated as a vehicle plug-in and the auto-start decision runs.
When live auto-start is enabled, a sleeping car is woken once for this check
(collect-only and `--dry-run` never wake it); a car that is charging or
disconnected is left to the normal poll loop.

```bash
node dist/index.js daemon        # foreground
node dist/index.js daemon --once # one cycle, then exit (non-zero if any task failed)
```

### Run at login (macOS launchd)

To keep it running without an open terminal, install it as a per-user
**LaunchAgent**:

```bash
node dist/index.js daemon install           # build + render launcher & plist + bootstrap into your gui domain
node dist/index.js daemon install --dry-run # show exactly what it would do; changes nothing
node dist/index.js daemon stop              # bootout only — the agent stays installed
node dist/index.js daemon restart           # stop (if loaded) + bootstrap the installed plist; no file changes
node dist/index.js daemon uninstall         # bootout + remove the plist (keeps store, logs, credentials)
```

These wrap `scripts/install-daemon.sh` / `scripts/uninstall-daemon.sh` — the
same actions, runnable without leaving the program.

Why an agent and not a LaunchDaemon: agents run inside your login session,
which login-keychain access (`@napi-rs/keyring`) requires — a LaunchDaemon
starts as root before login, where the keychain session does not exist.

### Keeping the Mac awake

A daemon that watches for vehicle plug-ins must itself be awake: when macOS
suspends the agent, every poll freezes, and a car that wakes on plug-in
(then re-sleeps if charging does not begin) is invisible in that window.

- The launcher wraps the daemon in `caffeinate -s` (PreventSystemSleep). The
  assertion is honored **only on AC power** — on battery macOS ignores it and
  the machine sleeps normally. Unlike `sleep 0`, it also covers the
  lid-closed (clamshell) case.
- **Waking is self-healing (state-based, not delta-based).** The first rich
  read after sleep re-evaluates the session monitor against *current* state —
  EV SoC from that read, home SoC once the sampler's first fresh sample lands
  (samples older than ~5× `batterySampleSec` are treated as missing, so stale
  pre-sleep data never stops or fails to stop a charge); missed plug-ins,
  sessions, and charge targets are reconstructed from the store; and the
  planned solar re-targeting recomputes from current SoCs on wake (with resume)
  instead of replaying missed updates. What sleep still costs, accepted:
  **nothing software-side can stop charging while the Mac sleeps** — the
  sub-minimum case stays capped by the car's own limit floor (50% on Tesla), the house buffer's only
  backstop is Franklin's hardware, and a session that both starts and ends
  entirely during sleep is never observed.
- Alternative / belt-and-suspenders: `sudo pmset -a sleep 0` — system-wide,
  unlike the launcher's scoped assertion.
- The log tells you what happened either way: `[ev-poll] vehicle asleep —
  waiting…` heartbeats prove the daemon is alive while the car sleeps;
  `[ev-poll] vehicle asleep at init — waking once…` marks the one-time wake
  live auto-start performs to check plug-in state at boot;
  `[daemon] <task> ran Nm late` warns when timers were suspended anyway; and
  `[ev-poll] charging …` lines track progress every rich read during a
  charging session. All daemon log lines start with a local timestamp.

Verify and operate (label `com.transmote.ev-charge-coordinator.daemon`):

```bash
launchctl print gui/$(id -u)/com.transmote.ev-charge-coordinator.daemon | grep -E $'^\t(state|pid) ='
node dist/index.js daemon logs     # print recent daemon.log lines (--follow to stream, --err for daemon.err.log)
launchctl kickstart -k gui/$(id -u)/com.transmote.ev-charge-coordinator.daemon  # restart in place
launchctl bootout gui/$(id -u)/com.transmote.ev-charge-coordinator.daemon       # stop (until reinstall/login)
node dist/index.js status                                                       # daemon + store summary
```

The tab-anchored grep selects only the job-level lines: `launchctl print`
also reports the job's `resource coalition` and `jetsam coalition` entries,
each with its own deeper-indented `state = active`.

First run: choose **Always Allow** if macOS asks whether `node` may access the
`ev-charge-coordinator` keychain item. If you have not re-authenticated since
the `vehicle_location` scope was added, run `node dist/index.js authenticate`.

Caveats:

- **Node upgrades:** the agent runs a launcher shim
  (`~/.ev-charge-coordinator/EV Charge Coordinator`) that resolves `node`
  (via nvm or PATH) at each launch — a node upgrade needs no reinstall.
  Re-run `scripts/install-daemon.sh` if the repo directory moves.
- **Login Items title:** macOS names the login item after the launcher shim,
  so it appears as **"EV Charge Coordinator"** (previously "Node.js
  Foundation" — the node binary's signer identity). The old entry may linger
  in System Settings → Login Items until logout/restart.
- **Sleep:** launchd suspends the agent while the Mac sleeps; the first poll
  after wake catches up (a car is usually awake then).
- **Logs:** launchd does not rotate them; the daemon logs sparsely — truncate
  with `: > ~/.ev-charge-coordinator/logs/daemon.log`.
- **`exit` interplay:** `node dist/index.js exit` stops the Franklin proxy the
  daemon owns; the next battery tick re-attaches (respawning it if needed) and
  re-authenticates, so sampling self-heals. The daemon itself keeps running.
- **Weather** collects only after `set-home-location` has stored the home
  location; **EV rows** accumulate only while the car is awake (by design).

### Auto-start decisions

On every vehicle plug-in the daemon runs the decision engine
(docs/design.md §3.3): the safety interlocks first — auto-start enabled,
vehicle plugged in and not already charging, home battery SoC above your
`bufferPercent`, one decision per session — then the configured filter chain,
then the shared kWh charge-limit math (`src/utils/energy.ts`). The outcome,
with every filter's result, lands in the `decisions` audit table; only an
accepted decision then sets the charge limit and starts charging.

**Ships dark:** `autoStart.enabled` defaults to `false`, so decisions are
evaluated and recorded from your real plug-ins while nothing actuates. Flip
the flag when the recorded history looks right. `daemon --dry-run` forces
non-actuation even when enabled (the decision is still recorded).

Configure in `daemon-config.json` (defaults are reconciled into the file on
daemon start; an invalid value is reported as a problem and blocks the daemon —
never clamped or guessed at):

```json
"autoStart": {
  "enabled": false,
  "filters": [{ "type": "geofence", "radiusM": 500 }]
}
```

- **Filters** are AND-composed; an empty list means all plug-in events.
  Shipped types: `always` (every plug-in) and `geofence` (the vehicle within
  `radiusM` of home). The geofence needs the optional `vehicle_location` OAuth
  scope and a stored home location (`set-home-location`); a missing scope,
  missing home secret, or failed location read **declines loudly** — the
  geofence never silently passes.
- **Weather reserve (low solar):** when the newest forecast's next-24h daylight
  integral (shortwave radiation, Wh/m²) falls below `weatherSolarThresholdWhM2`,
  decisions keep more reserve — the effective buffer becomes `bufferPercent +
  weatherBufferAdjPercent`, spelled out in the decision's reason line. Both
  knobs live in `daemon-config.json`; `weatherBufferAdjPercent` defaults to `0`
  (off — opt in by hand-editing). One-sided: a bright outlook never lowers the
  base plan; stale (>36h), missing, or thin forecasts are ignored.
  `charge-from-battery` prints a `Reserve: …` line when it applies.
- **"Why didn't it charge?"** — `npm run store` prints the recent decisions
  with their reason (`below_buffer`, `filter_declined`, `already_charging`,
  `duplicate_session`, `insufficient_energy`, `service_error`, …), the full
  detail line, and the per-filter audit JSON. `status` shows the current mode
  and filter chain (`auto-start: disabled (dark) …`).
- Every decision also fires a notifier event (below).

### Session monitor

While a session charges, the daemon re-evaluates two stops on every EV rich read
(60 s plugged cadence — no extra vehicle API calls):

- **Target stop** — EV SoC reaches the session's computed stop target
  (`sessions.target_percent`, armed by the auto-start decision before it
  actuates). This is the sub-minimum case the car's own limit cannot express:
  the kWh math may say 42%, but the vehicle's limit floor (50% on Tesla)
  refuses it, so only an API stop can honor the real target.
- **Battery-buffer stop** — home-battery SoC hits `bufferPercent`, regardless of
  who started charging (the buffer protects the house).

Both stops are **live-only** (`autoStart.enabled` and not `--dry-run`); in
shadow mode the monitor logs `would stop (…)` once per episode and actuates
nothing. The stop reason (`target_reached` / `battery_buffer`) is stored on the
session (`sessions` shows `target 45% · stopped: target_reached`) and rides the
`charging-stopped` notification (`🛑 charging stopped (SoC 43%) — target
reached`); a resumed charging start clears it. The session also keeps its
**initial armed target** (write-once) beside the current one: after a
mid-session re-target, `sessions` shows e.g. `target 55% (from 45%) — home
battery gained 3.2 kWh … increasing the session target from an initial value of
45% to 55%`, the reason phrased initial → new value (supplied by the
re-targeting step; no per-change log — initial + current + last reason only).
A failed stop is logged and
retried next tick, with one `failure` push per episode. Missing or stale data
(no battery sample, a sample older than ~5× `batterySampleSec`, no energy
config) skips the buffer check with a warning — it never stops charging.
Stop latency is cadence-bound: up to ~2–3 min after the battery
crosses the buffer (battery samples every `batterySampleSec`, EV reads every
`evSamplePluggedSec`).

### Solar-surplus re-targeting

While a session charges, every EV rich read also recomputes the charge limit
from the latest home-battery SoC + current EV SoC — the same kWh math, with
the observed-efficiency and weather-reserve overlays folded in — and moves the
session's target when the plan has genuinely moved:

- **Symmetric raise/lower** behind a **1 EV-point deadband** evaluated against
  the raw target, so a rounding boundary can never flap. A *raise* sends the
  signed `setChargeLimit` first, then records `sessions.target_percent`, then
  notifies; a *lower* records the target only — the session monitor enforces it
  on its next tick. The margin is derived from real history: at the daylight
  p90 drift (6.21% battery per 20 min × 0.162 = 1.01 EV points) this is exactly
  ≤1 change per 20 min; 2-min meter noise sits 8× below it.
- **Resume after a monitor stop** — only when `stop_reason` is set (a manual
  or car stop is never overridden), the battery is more than **2% above the
  buffer** (clears the 2-min noise p99 of 1.58%, so stop ↔ resume cannot
  flap), and the EV is still below the target. A raise that creates the room
  runs limit → target → start in one tick.
- **The tick that runs while the car sleeps** — the EV-rich-read path above
  stops entirely when the car goes offline after a stop, so the same verdict
  is *also* evaluated **after every battery sample**, from the latest stored
  EV observation. This is what resumes charging when the home battery
  recovers with solar while the car sleeps; the start command performs the
  one wake (reads still never wake). At most one start is issued per stored
  observation — a fresh rich read re-enables evaluation — and the resumed
  log line names its path: `[re-target] resumed charging (battery 38.1%)
  [battery-sample]`.
- Same live gating as the monitor (shadow logs `would raise/lower/resume` once
  per episode). Every applied change logs and pushes
  `📈 re-target 45% → 55% (solar surplus, battery 68%)` — the same
  initial → new string stored in `target_change_reason`, so `sessions` and the
  notification can never disagree. Stale battery samples skip the tick: never
  re-target from old data.

### Charging ownership (who started it)

Every charging episode of a plug-in is attributed to one of three owners —
**`evcc`**, **`manual`** (a human: app, touchscreen, `start-ev-charging`), or
**`scheduled`** (an OEM charging schedule) — recorded in the store as an
append-only timeline (`session_owners`) and exposed on `GET /api/sessions`
(`owners`) and the session displays. The core rule (2026-11-14):

> **If someone other than EVCC started a charging episode, EVCC does not
> manage it.**

- Unmanaged episodes are **never** stopped (including the battery-buffer
  interlock), never re-targeted, never auto-resumed. EVCC keeps observing and
  storing them like any session. The house-battery backstop for foreign
  episodes is Franklin's hardware reserve — the same posture already accepted
  while the Mac sleeps.
- EVCC's own episodes (auto-start, `charge-from-battery --start`, resume) work
  exactly as before; their claims are recorded at command time.
- When a foreign episode starts, EVCC **restores the user-set charge limit**
  (the value recorded before EVCC's first limit write), so an OEM-scheduled
  charge completes to *your* limit — not EVCC's energy-budget target.
- When EVCC's **own** episode concludes (the car stops charging — target
  reached, buffer stop, or a manual stop), EVCC restores the user-set limit
  on the next read, while the car is still awake: any idle gap before the
  next charge — e.g. an overnight scheduled charge — then holds *your*
  limit, so a schedule whose SoC sits at EVCC's leftover target can still
  start (the 2026-11-16 incident). A later EVCC resume re-asserts its own
  limit first, so solar top-ups keep working.
- Attribution: "did EVCC start it?" is deterministic (EVCC knows its own
  commands); manual-vs-scheduled is a documented heuristic (a manual start
  inside an active schedule window labels as `scheduled`) — management
  behavior is identical either way. A charge-by/departure schedule maps to
  `[departure − 12h, departure)` (`DEPARTURE_LOOKBACK_MIN`) — **our**
  attribution heuristic, not a Tesla-documented lead time: the car computes
  its own start (`end − time-needed`, per Tesla's docs) inside that span and
  the API never exposes it. The window only labels owners; it never triggers
  a hand-over.

**Prioritize scheduled charging** (`daemon-config.json` → `scheduledCharging`,
default **on**) makes EVCC actively yield:

```json
"scheduledCharging": {
  "prioritize": true,
  "leadMinutes": 15,
  "handOverAt": null
}
```

- `prioritize` — plug-in auto-start declines (`scheduled_window`) when a
  start-at schedule window is active or begins within `leadMinutes` ("don't
  start a session about to be superseded"), and a managed session **hands
  over** when a start-at window activates or `handOverAt` passes — charging
  *or idle*: EVCC releases control without stopping the car and restores
  your charge limit — the scheduled charge seamlessly continues (`⏭️ EVCC
  released control` notification). Departure (charge-by) schedules don't
  trigger this release; the episode-conclusion restore above is what hands
  them back your limit.
- `leadMinutes` — the plug-in decline lead (default 15).
- `handOverAt` — optional daily `"HH:MM"` auto-release fallback for OEMs
  whose schedules EVCC cannot introspect (unset = off).

`scheduled_window` declines and schedule reads **fail open**: a broken
schedule read can never block EVCC entirely. EVCC never writes schedules —
they are created and edited only in the OEM app.

For a manual hand-over at any time (e.g. before bed), run `release-charging`.

### Notifications (ntfy, Slack)

The daemon reports its typed events through pluggable notifiers (docs/design.md
§3.7): a **log-only** client by default (every event, as lines in
`daemon.log`), plus optional **ntfy** and **Slack** push clients. Config
selects the list; every client is invoked and failures are isolated — a dead
webhook never affects a decision or a sample.

Every event carries a priority (`high` / `default` / `low`), mapped in
`src/notifiers/priority.ts`. The log client records **all** events; push
clients gate on the entry's `minPriority` (default `"high"`), so the phone
stream is the actionable one. Pushed at `high`: the one combined plug-in +
decision push per plug-in (accepted, declined, or failed — `🔌✅/⛔/❌/⏭️`,
including the battery-buffer interlock), the `charging-stopped` completion
push (carrying the session's net target change — where re-targeting surfaces;
per-change `📈`/`📉` events are `low`, log-only), scheduled hand-overs (`⏭️`),
and failures that mean a planned session failed (`⚠️` component `decision`)
or unseen (`ev-poll`).
`default`/`low` (logged, not pushed): plug-in/charge-start preamble events,
dry-run verdicts, re-targets, and transient failures (`battery-sample`,
`session-monitor`, `re-target`, … — failure pushes are additionally throttled
to one per component per hour).

```bash
node dist/index.js notify set ntfy --topic my-topic        # secret → credential store (masked prompt without the flag)
node dist/index.js notify set slack --webhook-url 'https://hooks.slack.com/…'
node dist/index.js notify test                            # send a labeled test event to every configured client
node dist/index.js notify clear                           # drop both secrets
```

Then enable the client in `daemon-config.json` — topics and webhook URLs never
go here (they are secrets, stored in the credential store):

```json
"notifiers": [{ "type": "log" }, { "type": "ntfy", "minPriority": "high" }]
```

ntfy defaults to `https://ntfy.sh`; set `"server"` for a self-hosted instance.
Each push's ntfy `Priority` header reflects the event's own priority. Entry
knobs are validated strictly: the removed `"priority"` knob (use
`"minPriority"`) and any unknown knob fail the config loudly rather than
being ignored. A configured client without its secret is skipped at boot
with a loud log line naming the command that fixes it. Restart the daemon
after config changes (`evcc daemon restart` re-reads the file).

## Remote access (Tailscale)

The read API binds loopback only, so to view the web app from outside your
LAN you reach it through [Tailscale Serve](https://tailscale.com/kb/1312/serve):
the Mac and your devices join a tailnet, and one command forwards the port to
an `https://…ts.net` hostname over an encrypted link. Nothing is exposed
publicly, no DNS or registrar changes are involved, and it is $0 on the
[free plan](https://tailscale.com/pricing) (up to 6 users, unlimited devices).

**Setup (once):**

1. Install [Tailscale](https://tailscale.com/download) on the Mac, sign in
   (this creates your tailnet), and check `tailscale status` shows the node
   online.
2. Build the web app if `web/dist` is missing —
   `npm run build --workspace=evcc-web` (the daemon serves it at `/` next to
   the API; see [docs/api.md](./docs/api.md) static serving).
3. Forward the API port:

   ```bash
   tailscale serve --bg 3002
   ```

   Prints `https://<machine>.<tailnet>.ts.net (tailnet only)` →
   `proxy http://127.0.0.1:3002`. The first run auto-enables HTTPS
   certificates for your tailnet; `--bg` persists across reboots (Serve
   resumes whenever Tailscale restarts).
4. On your phone, install the Tailscale app, sign in with the same account,
   turn the VPN on, and open the printed URL. The app's token panel appears
   on the first 401 — paste `node dist/index.js api-token` — then
   **Add to Home Screen** for an app-like icon.
5. Verify / roll back:

   ```bash
   tailscale serve status    # https://…ts.net → proxy http://127.0.0.1:3002
   tailscale serve reset     # remove all serve forwards
   ```

**Demoing to someone else:** they can install Tailscale and join your tailnet
(admin console → Users → invite), or — for a bare link with no install — you
can flip the same port to public with
[Tailscale Funnel](https://tailscale.com/kb/1343/funnel):

```bash
tailscale funnel --bg 3002        # public: prints the same …ts.net URL (approve the prompt once)
tailscale funnel --bg 3002 off    # close it again
tailscale serve --bg 3002         # …and return to tailnet-only serve
```

With Funnel the static shell is public, but **every `/api` route still
requires the bearer token** (display-only API, no control endpoints). Serve
and Funnel share the port — whichever command ran last wins.

Caveats: the Mac must be awake and Tailscale connected (the daemon's
`caffeinate -is` covers idle sleep, not a closed lid), and tailnet mode
requires the app on every viewer's device. This is transport only — the
multi-user / cloud-hosting direction for later phases is unchanged
(workplan.md, 2026-11-13).

## CLI Reference

One-shot and interactive CLI commands. Commands marked with ➡️ are one-shot only (`node dist/index.js <command>` or `npm start <command>`); those marked with 🔁 work only in the interactive CLI (inside `start`).

### Managing and observing processes
| Command | Description |
|---------|-------------|
| `start [--daemon] [--debug]` ➡️ | Start the Python API proxy and enter interactive mode; `--daemon` starts and stays resident without a prompt, for running in the background; `--debug` prints full stack traces for service startup failures |
| `exit` (REPL alias `quit`) | Terminate all services; in the REPL, also ends the interactive session |
| `help [<command>]` | List the available commands, or one command's flags (`help config`) |
| `status [--json]` | Show daemon, store, proxy, and config status — reads only, starts nothing (service lines reflect this process; proxies are probed on localhost) |
| `sessions [--limit <n>] [--open]` | Show recent charging sessions from the store (default 10; `--open` lists only sessions still open) |
| `api-token` ➡️ | Print the read API's shared bearer token — mints it on first use and prints the token alone on stdout (so it can be piped or copied). Used to authenticate `curl` calls against the daemon's HTTP API and to authorize the web app (paste it into the app's token panel on first load); the daemon's boot log prints the same token at startup. See [docs/api.md](./docs/api.md) for the API itself |
| `daemon [--once] [--dry-run] [--debug]` ➡️ | Run the collect daemon in the foreground (battery/EV/weather samplers, session tracking, history); `--once` runs a single collection cycle and exits non-zero if any task failed; `--dry-run` evaluates and records auto-start decisions without actuating; `--debug` prints full stack traces for startup failures |
| `daemon logs [--lines <n>] [--err] [--follow]` ➡️ | Show recent `daemon.log` lines and exit (default 50; `--err` also shows `daemon.err.log`; `--follow` streams with `tail -F`, Ctrl-C stops) |
| `daemon stop` ➡️ | Stop the launchd daemon (bootout; the agent stays installed) |
| `daemon restart` ➡️ | Restart the launchd daemon (stop + bootstrap the installed plist; no file changes) |
| `daemon install [--dry-run]` ➡️ | Install (or upgrade) the LaunchAgent and Login Item launcher; `--dry-run` prints the actions and changes nothing |
| `daemon uninstall [--dry-run]` ➡️ | Remove the LaunchAgent and Login Item launcher (keeps store, logs, credentials); `--dry-run` prints the actions and changes nothing |

### Read + write commands
| Command | Description |
|---------|-------------|
| `get-ev-bsoc` | Get the current battery state of charge from the EV |
| `get-battery-soc` | Get the current battery state of charge from the solar battery |
| `get-charging-state` | Get the EV's charging state, battery level, and charge limit (`charge_state`; does not wake the vehicle — a sleeping car returns HTTP 408 with asleep/offline advice) |
| `charge-from-battery [--start] [--dry-run]` | Set EV charge limit from the energy the solar battery can spare (kWh math). With no flags, a terminal is shown the computed plan and prompted `Set the EV charge limit to N% and start charging? (y/n)`; declining sends nothing, and a non-TTY run is a no-op that points at the flags; `--start` sets the limit and starts charging without prompting; `--dry-run` calculates and prints BSoC and the computed charge target, without issuing any commands; the output names the charge efficiency in effect and, on a low-solar outlook, the weather reserve |
| `set-ev-charge-limit <percent>` | Set the EV's charge limit (50-100%); in the REPL the percent may be given inline (`set-ev-charge-limit 80`) or omitted to be prompted for, and `--help` prints the command help |
| `start-ev-charging` | Start charging the EV (a human start: EVCC records the episode as `manual` and stays out of it) |
| `stop-ev-charging` | Stop charging the EV (a raw stop — EVCC keeps managing the plug-in; for a full hand-over use `release-charging`) |
| `release-charging [--limit <percent>] [--keep-charging]` | Release EVCC's control of the current plug-in: stop charging (default; `--keep-charging` hands over seamlessly), restore the user-set charge limit (`--limit`, else the value recorded before EVCC changed it, else prompt), and mark the plug-in released so the daemon never stops, resumes, or re-targets it again. The car's own scheduled charging keeps running exactly as configured in the OEM app |

### Configuring
| Command | Description |
|---------|-------------|
| `authenticate [--client-id <id>] [--client-secret <secret>] [--reauth]` | Sign in to Tesla and store credentials (no other side effects); `--reauth` re-authorizes, detecting a rejected (recreated) app and prompting for the new pair |
| `pair-tesla-key [--domain <d>] [--vin <vin>] [--check-only] [--skip-registration] [--rotate-key]` | Register the virtual key with Tesla and print the vehicle pairing link; `--help` prints the flag list |
| `set-home-location [<latitude> <longitude>]` | Set the home location (a secret — stored in the keychain, never config.json or the store). With arguments: manual (negative coordinates accepted, e.g. `-33.9 151.2`). With none: wakes the vehicle and reads its current position. Both forms confirm with current → new before writing; requires the `vehicle_location` scope. `--help` prints the command help |
| `notify set <ntfy\|slack> [--topic <t>] [--webhook-url <u>]` | Store a notifier secret in the credential store (masked prompt when the flag is omitted) |
| `notify clear` | Remove the stored ntfy topic and Slack webhook URL |
| `notify test` | Send a labeled test event through every configured notifier (non-zero exit when nothing could be sent) |
| `config` | Show current credentials and the energy config (with its file path); `--help` prints the flag list |
| `config --clear-franklin` | Clear FranklinWH credentials |
| `config --clear-tesla` | Clear Tesla credentials |
| `config --clear-credentials` | Clear all stored credentials |
| `config --tesla-region <na\|eu\|cn>` | Choose the Tesla Fleet API deployment |
| `config --tesla-domain <domain>` | Set the domain that hosts the virtual key public key |
| `config --show-public-key` | Print the virtual key public key Tesla reads |
| `config --set-battery-kwh <n>` | Set house battery capacity in `config.json` |
| `config --set-ev-kwh <n>` | Set EV battery capacity in `config.json` |
| `config --set-efficiency <0-1>` | Set charge efficiency in `config.json` |
| `config --set-buffer <percent>` | Set the battery buffer reserve, 0-100%, in `config.json` |

### Interactive mode notes

All commands not marked above as one-shot only (➡️) work inside `start` with the same flags the one-shot
accepts, with the following differences:

- `set-ev-charge-limit` takes the percent inline (`set-ev-charge-limit 80`);
  with no value it prompts for one.
- `exit` (alias `quit`) ends the session, tearing down the services this
  session started.
- `help <command>` prints that command's help, matching the one-shot
  `node dist/index.js help <command>`; `notify help <sub>` prints a `notify`
  subcommand's help.
- Tab completion covers command names, the flags of the typed command (e.g.
  `config --se` → `--set-`, double-Tab lists the matches), the accepted values
  of `config --tesla-region` and `notify set`, and `help` topics.
- Stray positional arguments are rejected, so a typo like `sessions 5` is an
  error rather than a silently different command.

➡️ commands (`start`, `daemon …`, `api-token`) cannot be run from inside the
REPL — they are the one-shot surface the REPL is launched from.

## How It Works

### Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│                      EV Charge Coordinator                       │
│                        (TypeScript/Node.js)                      │
│                                                                  │
│  ┌────────────┐   ┌─────────────────┐   ┌────────────────────┐   │
│  │ Commands   │   │ TeslaService    │   │ FranklinWHService  │   │
│  │ (vehicle,  │   │ (Fleet API +    │   │ (BatteryService,   │   │
│  │  repl, …)  │   │  OAuth)         │   │  reads via proxy)  │   │
│  └────────────┘   └───────┬─────────┘   └─────────┬──────────┘   │
└───────────────────────────┼───────────────────────┼──────────────┘
                            │ commands (REST)       │ spawns
                            ▼                       ▼
                ┌───────────────────────┐ ┌──────────────────────┐
                │  tesla-http-proxy     │ │  Python Proxy        │
                │  (Tesla's Go sidecar, │ │  (Flask, spawned per │
                │  TLS :4443; spawned   │ │  session or one-shot)│
                │  per session/one-shot)│ └──────────┬───────────┘
                └───────────┬───────────┘            │ franklinwh
                            │ signed + OAuth         ▼
                            ▼              ┌──────────────────────┐
                   ┌──────────────────┐    │   FranklinWH API     │
                   │ Tesla Fleet API  │    └──────────────────────┘
                   └──────────────────┘
```

Reads (`get-battery-soc`, `get-charging-state`, …) go straight to the Fleet
API; only command endpoints need the signing sidecar. Both sidecars are torn
down on `exit` and by one-shot commands when they exit.

### Smart Charging Flow

1. Read the current state of charge from your solar battery
2. Convert the energy above your configured buffer (your reserve) into kWh
3. Add that energy to the EV's current charge, accounting for charging
   efficiency, and request the resulting percent limit (clamped to the
   vehicle's bounds — 50-100% on Tesla)
4. Show the computed plan, then (with no flag in a terminal) ask to apply it:
   `y` sets the limit and starts charging, `n` sends nothing; `--start` skips
   the prompt and does both, `--dry-run` stops after the preview

The math in full (`src/utils/energy.ts`; done in kWh, never percent-on-percent,
because a percent of the ~13.5 kWh house pack and a percent of a ~75 kWh car are
different quantities):

```
available   = batteryCapacityKwh × max(0, batterySoc − bufferPercent) / 100
evCurrent   = evBatteryKwh × evSoc / 100
evTarget    = min(evBatteryKwh, evCurrent + available × chargeEfficiency)
targetLimit = clamp(round(evTarget / evBatteryKwh × 100), minPercent, maxPercent)
```

The plan also reports *why* the target landed where it did: `battery` (the house
pack cannot lift the limit further), `ev-capacity` (the car would overfill), or
`vehicle-minimum` (the kWh math fell below the vehicle's minimum settable
limit — 50% on Tesla, bounds from `DEFAULT_CHARGE_LIMIT_BOUNDS`).

This ensures your EV only charges using excess energy from your solar battery system.

Note: Observed energy transfer efficiency is already folded in automatically —
once enough clean sessions exist, the measured estimate (described under
Energy Config above) replaces the static `chargeEfficiency`. Historical usage
and weather forecasts remain subject to refinement in upcoming iterations.

### Data Storage & Schema

Application history lives in a single SQLite file, `<config-dir>/data.sqlite`
(WAL mode). Exactly one process ever writes it — the background collector
daemon — while CLI commands open a separate read-only connection. Three rules
keep the database and the TypeScript in agreement:

**1. The schema is defined in versioned migrations — SQL, frozen once
applied.** Each migration is a file, `src/store/migrations/NNN-name.ts`, with
an integer version; `src/store/migrations/index.ts` holds the explicit
ordered chain. A migration exports `{ version, up(db) }` containing plain
DDL. `openStore()` applies pending versions in order against
`PRAGMA user_version`, each inside a transaction; a store written by a
*newer* build is refused loudly instead of guessed at; read-only connections
never migrate.

**2. The application runtime speaks only the current schema.** Row shapes
are the camelCase interfaces in `src/store/types.ts`; behavior lives in the
`src/store/*Store.ts` repositories, whose SELECTs alias columns
(`site_id AS siteId`) so the driver output *is* the interface shape. No ORM,
no codegen. Migrations carry history; interfaces never version — a schema
change updates the migration, the interface, and the repositories together
in one commit.

**3. Tests enforce the match: a three-way schema pin**
(`tests/store/schema-pin.test.ts`):

- `PRAGMA table_info` is pinned to literal column-order, NOT NULL, and
  primary-key lists;
- every DDL column camel-converts to an interface key — the fixtures are
  *typed* as the interfaces, so `tsc` itself rejects fixture drift;
- repository reads must return exactly the interface's key set, catching a
  missing, misspelled, or extra column alias.

Round-trip tests in `tests/store/` cover behavior alongside the pin:
insert→read fidelity, NULL mapping, retention cutoffs, migration idempotency,
and the newer-store refusal. Changing the schema therefore forces migration +
interface + repositories + pin lists to move together — any omission fails
`npm run check`.

## Security

- Credentials are stored securely using:
  - System keychain (via `@napi-rs/keyring`, prebuilt native binaries) when available
  - AES-256-GCM encrypted file storage as fallback
  (the keychain store is pinned to the Linux Secret Service so it degrades to the
  encrypted-file path instead of the kernel keyring, which does not persist across
  reboots; on headless/CI setups `ECC_DISABLE_KEYCHAIN` forces the file path)
- OAuth tokens are automatically refreshed
- No credentials are logged or exposed in error messages
- The daemon's display-only HTTP API ([docs/api.md](./docs/api.md)) requires
  `Authorization: Bearer <token>` on every route (401 otherwise). The shared
  token lives in the credential store (keychain/encrypted file — never
  config.json) and is shown by `ev-charge-coordinator api-token` or the
  daemon's boot log line; it is bound to loopback and never leaves the machine
  without a tunnel — see **Remote access (Tailscale)** above.

## Development

### Project Structure

```
ev-charge-coordinator/
├── src/
│   ├── index.ts                  # CLI entry point: wiring only (assembles Commander from src/commands)
│   ├── commands/                 # one createXCommand factory per command
│   │   ├── session.ts            # process session: service singletons + shared command plumbing
│   │   ├── start.ts              # `start` command + the interactive REPL dispatch
│   │   ├── exit.ts               # `exit` command
│   │   ├── daemon.ts             # `daemon` command + stop/restart/install/uninstall/logs subcommands
│   │   ├── config.ts             # `config` command
│   │   ├── pairTeslaKey.ts       # `pair-tesla-key` command
│   │   ├── authenticate.ts       # `authenticate` command + credential-selection rules
│   │   ├── vehicle.ts            # get/set/start/stop/charge-from-battery commands
│   │   ├── system.ts             # status / sessions / set-home-location commands
│   │   ├── notify.ts             # `notify set|clear|test` command
│   │   ├── daemonLifecycle.ts    # launchd lifecycle + daemon log helpers (injectable exec seam)
│   │   ├── repl.ts               # REPL metadata: help, flag tables, tab completion
│   │   ├── context.ts            # shared command context, services, prompts
│   │   └── prompt.ts             # masked prompts on one readline interface
│   ├── services/
│   │   ├── FranklinWHService.ts  # BatteryService via the Python proxy
│   │   ├── TeslaService.ts       # EVService via the Fleet API
│   │   ├── TeslaCommandProxy.ts  # manages the tesla-http-proxy sidecar
│   │   ├── ProcessManager.ts     # generic sidecar spawn/teardown
│   │   └── tesla/                # Fleet API wire format (oauth, endpoints, virtual key)
│   ├── daemon/                   # collect daemon: samplers, poller, decision engine, lock, scheduler
│   ├── notifiers/                # log / ntfy / Slack notifier clients
│   ├── store/                    # SQLite: database.ts (open/migrate), migrations/ (DDL), repositories
│   ├── types/                    # BatteryService / EVService interfaces
│   └── utils/                    # config.ts, daemonConfig.ts, credentials.ts, energy.ts, argv.ts, time.ts, color.ts
├── docs/                         # design.md, requirements.md, TODO.md, workplan-history.md, charts-research.md
├── python/
│   ├── franklin_proxy.py         # Flask proxy around the franklinwh package
│   └── requirements.txt
├── scripts/                      # launchd install/uninstall (install-daemon.sh, …) + dev checks
├── tests/                        # vitest suites (helpers/, store/, commands/, …); live tests gated by RUN_LIVE_TESTS=1
├── dist/                         # Compiled JavaScript (npm run build)
├── workplan.md                   # living work plan + dated log
├── package.json
├── tsconfig.json
└── README.md
```

### Building

```bash
npm run build
```

### Checks

```bash
npm run check       # build + lint + typecheck + unit tests — the gate for any change
npm run test        # unit tests only (vitest)
npm run lint
npm run typecheck
```

Tests that hit the real FranklinWH / Tesla APIs are gated behind
`RUN_LIVE_TESTS=1` and need local credentials; everything else runs offline.
CI (`.github/workflows/ci.yml`) runs the same checks on Node 24 and 26 and
verifies that the Python proxy compiles.
`tests/store/schema-pin.test.ts` also pins the database schema, the TypeScript
row interfaces, and the repositories' SELECT aliases together (see
**Data Storage & Schema** above).

### Running in Development

```bash
npm run dev start
```

### Web app (`web/`)

The mobile + desktop UX is a Svelte 5 + Vite SPA in `web/` (npm workspace
`evcc-web`). In production the daemon serves the built `web/dist` bundle and
the API from one origin; in development the Vite dev server proxies `/api` to
`http://127.0.0.1:3002`, so run the daemon for live data and paste
`node dist/index.js api-token` into the app's token panel on the first 401.

```bash
npm run dev:web       # Vite dev server at http://localhost:5173 (loopback only)
npm run dev:webhost   # same, bound to all interfaces (--host) so phones on your LAN can load it
npm run check:web     # web build + svelte-check + web unit tests (vitest)
```

- `dev:webhost` exists because npm swallows pass-through flags
  (`npm run dev:web -- --host` → `npm warn Unknown cli config "--host"` →
  Vite stays on loopback). Extra args still pass through it:
  `npm run dev:webhost -- --port 5199`.
- Tests live in `web/tests/` with `fetch` mocked (no network); the root
  `npm run check` gate runs them via `check:web`. Root `npm run test` covers
  `tests/` (CLI/daemon) only — run `check:web` when touching `web/`.
- To reach the built app from another network, see **Remote access
  (Tailscale)** above.

## Adding Support for Other Systems

The architecture is designed to be extensible. To add support for a new EV or battery system:

### New EV Type

1. Create a new service class implementing the `EVService` interface in `src/types/ev.ts`
2. Implement all required methods (authenticate, getStateOfCharge, setChargeLimit, etc.)
3. Add the service to the CLI
4. Pass the vehicle's own `ChargeLimitBounds` to `computeChargeLimit` —
   `DEFAULT_CHARGE_LIMIT_BOUNDS` in `src/utils/energy.ts` (50-100) is Tesla's
   policy, not a universal constant. The CLI setter reads the same defaults
   until bounds flow from the service.

### New Battery Type

1. Create a new service class implementing the `BatteryService` interface in `src/types/battery.ts`
2. Implement all required methods (authenticate, getStateOfCharge, getStats, etc.)
3. Add the service to the CLI

## Troubleshooting

### FranklinWH Authentication

A wrong password and a FranklinWH outage look identical from the CLI: every
exception in `python/franklin_proxy.py`'s handler is flattened to HTTP 500, so both
arrive as `Internal error`. To tell them apart:

```bash
npm run check:franklin -- --email you@example.com
```

This calls the real library and reports the exception type, which separates an
`InvalidCredentialsException` (your credentials) from a gateway error (FranklinWH's
outage). Add `--gateway-id` to exercise the gateway too. It exits non-zero on
failure, so it works as a check in a script.

Passwords and client secrets are prompted for with masked input (`*` per
keystroke) on the same single readline interface as every other prompt -- no
prompt library, no second interface to double-echo against. The Gateway ID is
deliberately unmasked: it is a device identifier visible in the FranklinWH app,
not a secret. Without a TTY (piped input, CI) there is nothing to mask with, so
the prompt says so rather than echoing silently.

### Python interpreter resolution

The FranklinWH proxy runs on your local Python, resolved in this order:

1. the project's `.venv/bin/python`
2. `$ECC_PYTHON`, if set
3. `python3` on your `PATH`

If none of those can run the proxy, the CLI stops with the interpreter it tried
and the fix:

```
✗ Could not run the project .venv (/path/to/.venv/bin/python).
  Fix: python3 -m venv .venv && .venv/bin/pip install -r python/requirements.txt
```

To check that your interpreter and credentials reach the real FranklinWH
library:

```bash
npm run check:franklin -- --email you@example.com
```

### Tesla Authentication Issues

- Ensure your Tesla Developer application has the correct scopes enabled
- Make sure your public key is properly hosted and accessible
- Check that you've registered with the Fleet API in your region
- The OAuth redirect URI registered on developer.tesla.com must equal
  `http://localhost:8089/callback` character for character
- What Tesla's answer actually means:

  | Message | Fix |
  |---------|-----|
  | `client_not_found` | wrong Client ID; copy it from developer.tesla.com > your app |
  | `invalid_redirect_url` | registered redirect URI differs from the one sent |
  | `invalid_auth_code` | the code was already used or expired; sign in again (`authenticate`) |
  | `login_required` | password reset or the refresh token was already consumed; re-authenticate |
  | HTTP 412 | app not registered with Tesla in this region; run `pair-tesla-key` |
  | HTTP 422 | request invalid — for domain registration, Allowed Origins on developer.tesla.com must include the domain's origin |
  | HTTP 421 | right credentials, wrong region; set `--tesla-region` |
  | HTTP 429 | rate limit ("Retry in 12 seconds"); wait the stated time — wake loops honor it automatically and never burn retries on it |
  | `your public key has not been paired with the vehicle` | the key was never
    approved on the phone, or Tesla holds a different key; re-run
    `pair-tesla-key --check-only` |

- Refresh tokens are single use: Tesla returns a new one on every refresh and the
  old one stops working, so never copy the stored token to another machine
- Escape hatches, if Tesla changes its wire format: `ECC_TESLA_TOKEN_URL` overrides
  the token endpoint and `ECC_TESLA_PKCE=0` drops the PKCE parameters from the
  authorize request (Tesla does not document PKCE, so this restores the strictly
  documented request shape)

### `set-home-location`: "Location is not in the vehicle response"

Location fields live behind Tesla's **`location_data`** endpoint selector.

The CLI requests `location_data`, so a missing location after a successful wake means the
`vehicle_location` scope is missing from the **account grant** (checking it on
developer.tesla.com is not enough): revoke the app at
`https://accounts.tesla.com/en_us/account-settings/security?tab=tpty-apps`, then re-run
`authenticate` and approve Vehicle Location on the consent screen.

### `✓ EV charging started` but nothing happens

- Older versions trusted the HTTP status of a charging command. Tesla's command
  proxy reports an action the car refused (for example `charge_start` while
  unplugged) as **HTTP 200** with an error body
  (`{"response":null,"error":"car could not execute command: …"}`), so the CLI
  printed success for a command that never happened.
- Charging commands now verify twice: the response body must not report a
  failure, and a post-condition check polls `charge_state` for up to ~12 seconds
  to confirm the car actually reports `Charging` (or not-charging, for
  `stop-ev-charging`). A failure names the observed state, e.g.
  `state: Disconnected - plug in the vehicle`.
- To inspect the live state yourself, run `get-charging-state`. Note it does not
  wake the vehicle: a sleeping car returns HTTP 408 - either wait for the next
  charging command (which wakes it) or accept the wake cost is only paid on
  commands.

### FranklinWH Connection Issues

- Verify your Gateway ID is correct (found in app under More → Site Address)
- Ensure your account credentials are valid
- Check that the Python proxy can connect to FranklinWH servers

### Credential Storage Issues

- If using system keychain fails, credentials will be stored in `~/.ev-charge-coordinator/`
- Ensure the directory has proper permissions (should be 700)

### `npm run store` fails: "schema version N, but this build expects M"

The store migrates only when the **daemon starts** — CLI readers
(`npm run store`, `sessions`, `status`) are read-only by design and refuse a
stale schema with this message instead of crashing on the missing columns.
Restart the daemon with the current build so `openStore` applies the pending
migrations, then re-run. No manual SQL or backfill is needed: migrations are
additive and run automatically.

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## Disclaimer

This project is not affiliated with, endorsed by, or sponsored by Tesla, Inc. or FranklinWH. Use at your own risk. Always monitor your charging sessions and ensure your electrical system is properly configured for EV charging.
