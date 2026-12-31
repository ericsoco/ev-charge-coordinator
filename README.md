# EV Charge Coordinator

[![CI](https://github.com/ericsoco/ev-charge-coordinator/actions/workflows/ci.yml/badge.svg)](https://github.com/ericsoco/ev-charge-coordinator/actions/workflows/ci.yml)

Coordinate electric vehicle (EV) charging with home solar battery storage. This application allows you to charge your EV using the energy stored in your home battery system, to charge your car with sunlight 🌞 instead of from the grid 💸

## Feature set
- **Modular**: Supports multiple EV and home battery vendors; [see below](#supported-vendors) for currently supported manufacturers
- **Functionality**: Watch vehicle and home battery levels, historical patterns, and weather to maximize EV charging from your home battery system, while optionally saving a buffer for home energy use
- **Monitoring software**: Lightweight mobile-friendly system monitor backed by a background / Terminal-based app
- **Configurable**: Full-featured CLI and config to control and tune the system
- **Secure credentials**: Credentials stored securely using system keychain or encrypted file storage

The application, as currently designed, runs:
- **An application on your local machine**, either as a background daemon or a process running in a Terminal window, that monitors system state:
  - Home battery state-of-charge (BSoC)
  - Electric vehicle BSoC and plug-in + unplug events
  - Active charging sessions
  - Local weather forecasts
- **A Web/Mobile app** that displays the current and historical system state and offers limited system controls
- **An API server** to handle calls from the mobile / web app to the backend application and data storage
- **A SQLite database** that stores historical data on BSoC, charging sessions, weather, and related information

## Supported vendors

### Electric vehicles
- **Tesla** (Model S, 3, X, Y) via Tesla Fleet API (using [Vehicle Command Proxy](https://developer.tesla.com/docs/fleet-api/endpoints/vehicle-commands))

### Home battery systems
- **FranklinWH aPower** via [Python proxy](https://github.com/richo/franklinwh-python/) to FranklinWH API (thanks @richo!)

# Installation + setup

_Note: EV Charge Coordinator is currently in active development and is oriented toward more technical users. As it develops further, the intent is to make installation and usage simpler._

## Prerequisites

- **Node.js** 24 or higher
- **Python** 3.10 or higher (for FranklinWH API proxy)
- **Vehicle API account** Varies by vehicle manufacturer; [see Vehicle account setup below](#vehicle-account-setup)
- **Key server** For a Tesla vehicle, a domain from which you can host a static Tesla virtual key file
- **Home battery account** Varies by battery system manufacturer; [see Home battery system account below](#home-battery-system-account)

## Local install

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

### 5. Setup + first run 

To get things up and running, follow these steps:
1. Ensure the above steps completed successfully
1. Follow the vehicle and home battery account setup steps below, for your system.
   Note the vehicle setup may be a significant additional effort, especially for Tesla.
1. `npm run start` to start the interactive CLI
  * Watch for and address any error messages in the CLI startup before continuing
1. `help` to take a look around and get oriented
1. `get-ev-bsoc` and `get-battery-soc` to read the battery state-of-charge (BSoC) of your vehicle and home battery
1. `charge-from-battery --dry-run` to see the application's plans to automatically set a charge limit and begin to charge your vehicle
1. `charge-from-battery` when you're ready to roll!

### Application config (`config.json`)

Generally-speaking, the application will prompt you for necessary configuration the first time you run it. However, you can also modify configuration manually (before or after the first run), via editable json configs and via CLI commands. Both hand-editable files open in your default editor via `npm run config:open` (energy config) and `npm run daemon-config:open` (daemon tunables).

There are a number of config files, stored by default within `~/.ev-charge-coordinator`. The EV Charge Coordinator application manages energy transfer from your home battery to your vehicle, and this core behavior is configured in the `config.json` in this folder. Default values are:

```json
{
  "batteryCapacityKwh": 13.5,
  "evBatteryKwh": 75,
  "bufferPercent": 20,
  "chargeEfficiency": 0.9
}
```

This file is created and written with default or user-specified values the first time the backend app attempts to charge the vehicle.
* `batteryCapacityKwh`: Home battery capacity, in kWh
* `evBatteryKwh`: Vehicle battery capacity, in kWh
* `bufferPercent`: Amount of home battery to leave in reserve, in kWh; vehicle charging stops when home battery drops to this value
* `chargeEfficiency`: Home battery -> vehicle energy transfer efficiency, default value; the application will calculate an observed efficiency over time and use that instead

## Vehicle account setup

Supported vehicle manufacturers:
* Tesla

### Tesla Developer Account (Fleet API) Setup

1. Create a Tesla Developer account at https://developer.tesla.com (accounts in
   China register on the separate https://developer.tesla.cn portal)
1. Create a new application and note the Client ID and Client Secret
1. Register the origin URL `http://localhost:8089/`, and redirect URI `http://localhost:8089/callback`.
   **Also add your key's domain** (e.g. `https://your-domain.com` -- see keygen steps below) as an origin —
   Tesla requires the registered domain to match the root domain of your app's
   `allowed_origins`, and pairing fails without it.
1. Select the following vehicle scopes:
     * Vehicle Information (`vehicle_device_data`)
     * Vehicle Location (`vehicle_location`) — used to determine if the vehicle is at home
     * Vehicle Commands (`vehicle_cmds`) - used to send vehicle commands, e.g. to get current BSoC and to start charging
     * Vehicle Charging Management (`vehicle_charging_cmds`) - used to set the charging limit and avoid conflicts with the charging schedule
1. Run `npm run config -- --tesla-region <na|eu|cn>` if your account is not
   served by the North America deployment. Asia-Pacific accounts use `na`.

### Tesla virtual key setup and authentication

Tesla requires a "virtual key" for each vehicle to grant an application access.
This is a public/private key pair that is hosted on a web server, stored on the
vehicle itself, and used to authenticate calls to the vehicle. More information
can be found on [Tesla's developer site](https://developer.tesla.com/docs/fleet-api/virtual-keys/overview).

1. Generate a public/private key pair for command signing.
   Run `npm run pair-tesla-key -- --domain your-domain.com` to generate the
   key pair, verify the published key, register the domain, and print the pairing link.
1. Host the public key at `https://your-domain.com/.well-known/appspecific/com.tesla.3p.public-key.pem`
   (the domain is registered as the application's allowed origin; the file must be
   reachable over HTTPS with no redirect)
1. Sign in so the app is granted access to your account: `npm run authenticate`
1. Re-run `npm run pair-tesla-key` and open the pairing link
   (`https://tesla.com/_ak/your-domain.com?vin=<your-vin>`) on a device
   signed in to the Tesla app on an account that owns the car, and approve
   the key when the app prompts. Re-running the command is safe:
   it does not regenerate the key.

If you tap the pairing link before authorizing, the Tesla app displays an error dialog:
```
Unable to Grant Third-Party Access
Adding a virtual key for "<domain>" is forbidden because you have not granted
"<domain>" access to your account
```

How `pair-tesla-key` works (host / verify / register, the three pairing gates,
its options, key rotation, and recovery after recreating the Tesla app) is
documented in [docs/tesla.md](./docs/tesla.md).

### Signed commands (Vehicle Command Proxy)

Modern (post-2021) Tesla models accept read calls (e.g. `get-ev-bsoc`),
but reject plain-REST commands (e.g. `start-ev-charging`)
with HTTP 403 ("Vehicle Command Protocol required") errors.
Every command must be forwarded through Tesla's official
[`tesla-http-proxy`](https://github.com/teslamotors/vehicle-command)
to sign the call with the enrolled virtual key; the proxy
exposes the identical Fleet API REST paths on a local TLS port and
forwards signed requests upstream with your OAuth token.
Once installed, the proxy is managed automatically by the
application as needed.

**Install the proxy** (needs [Go](https://go.dev/dl/)):

```bash
git clone https://github.com/teslamotors/vehicle-command
(cd vehicle-command && go build -o ~/go/bin/tesla-http-proxy ./cmd/tesla-http-proxy)
```

Operational detail (proxy lifecycle, TLS material, and how the pairing tap
enrolls the command key in the vehicle) is in
[docs/tesla.md](./docs/tesla.md#vehicle-command-proxy-operation).

## Home battery system account

Supported home battery system manufacturers:
* FranklinWH

#### FranklinWH Setup

1. Collect your FranklinWH account credentials (email/password), used to access the FranklinWH mobile app
2. Find your Gateway ID in the FranklinWH app under **More → Site Address** (shown as SN)

# Usage

The usage guide below covers:
* CLI and configuration
* Backend application + background daemon
* Web / Mobile app

## CLI
EV Charge Coordinator offers a command-line interface that can be used either
via an interactive CLI (sometimes referred to in the docs/code as a REPL), or
as one-shot commands directly from a Terminal prompt or run within a script.

**Interactive CLI**
Start the interactive CLI:

```bash
npm run start
```

Type `help` to list available commands, and `<command> --help` to list
available flags for a given command.

**One-shot commands**
Every command also runs one-shot as `npm run <command>`. Put flags and
arguments after ` -- ` — npm swallows dashed flags placed before it
(`npm run charge-from-battery -- --start`). For example:

```bash
# Get EV battery state of charge
npm run get-ev-bsoc

# Get solar battery state of charge
npm run get-battery-soc

# Start EV charging
npm run start-ev-charging

# Stop EV charging
npm run stop-ev-charging

# Set charge limit from the energy the solar battery can spare (kWh math);
# in a terminal this shows the computed plan and asks
# "Set the EV charge limit to N% and start charging? (y/n)"
npm run charge-from-battery

# ... the same, and start charging without prompting
npm run charge-from-battery -- --start

# ... preview the computed limit without sending anything to the vehicle
npm run charge-from-battery -- --dry-run

# View configuration
npm run config
```

### CLI Reference

One-shot and interactive CLI commands. Commands marked with ➡️ are one-shot only (`npm run <command>`); those marked with 🔁 work only in the interactive CLI (inside `start`).

#### Managing and observing processes
| Command | Description |
|---------|-------------|
| `start [--debug]` ➡️ | Start the Python API proxy and enter interactive mode; `--debug` prints full stack traces for service startup failures |
| `exit` (REPL alias `quit`) | Terminate all services; in the REPL, also ends the interactive session |
| `help [<command>]` | List the available commands, or one command's flags (`help config`) |
| `status [--json]` | Show daemon, store, proxy, and config status — reads only, starts nothing (service lines reflect this process; proxies are probed on localhost) |
| `sessions [--limit <n>] [--open]` | Show recent charging sessions from the store (default 10; `--open` lists only sessions still open) |
| `api-token` ➡️ | Print the read API's shared bearer token — mints it on first use and prints the token alone on stdout (so it can be piped or copied). Used to authenticate `curl` calls against the daemon's HTTP API and to authorize the web app (paste it into the app's token panel on first load); the daemon's boot log prints the same token at startup. See [docs/api.md](./docs/api.md) for the API itself |
| `daemon [--bkgd] [--once] [--dry-run] [--debug]` ➡️ | Run the collect daemon in the foreground (battery/EV/weather samplers, session tracking, history) — prints to the Terminal and appends to `daemon.log`/`daemon.err.log`; `--bkgd` runs it in the background instead — detached, logging only to `daemon.log`/`daemon.err.log` (watch with `daemon logs`, stop with `daemon stop`); `--once` runs a single collection cycle and exits non-zero if any task failed (not combinable with `--bkgd`); `--dry-run` evaluates and records auto-start decisions without actuating; `--debug` prints full stack traces for startup failures |
| `daemon logs [--lines <n>] [--err] [--follow]` ➡️ | Show recent `daemon.log` lines and exit (default 50; `--err` also shows `daemon.err.log`; `--follow` streams with `tail -F`, Ctrl-C stops) |
| `daemon stop` ➡️ | Stop the running daemon: boot out the launchd daemon (the agent stays installed) and stop any other daemon process (e.g. one started with `--bkgd`) |
| `daemon restart` ➡️ | Restart the launchd daemon (stop + bootstrap the installed plist; no file changes) |
| `daemon install [--dry-run]` ➡️ | Install (or upgrade) the LaunchAgent and Login Item launcher; `--dry-run` prints the actions and changes nothing |
| `daemon uninstall [--dry-run]` ➡️ | Remove the LaunchAgent and Login Item launcher (keeps store, logs, credentials); `--dry-run` prints the actions and changes nothing |

#### Read + write commands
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

#### Configuring
| Command | Description |
|---------|-------------|
| `authenticate [--client-id <id>] [--client-secret <secret>] [--reauth]` | Sign in to Tesla and store credentials (no other side effects); `--reauth` re-authorizes, detecting a rejected (recreated) app and prompting for the new pair |
| `pair-tesla-key [--domain <d>] [--vin <vin>] [--check-only] [--skip-registration] [--rotate-key]` | Register the virtual key with Tesla and print the vehicle pairing link; `--help` prints the flag list. See [Troubleshooting](#troubleshooting) below for more details on the command flags. |
| `set-home-location [<latitude> <longitude>]` | Set the home location (a secret — stored in the keychain, never config.json or the store). With arguments: manual (negative coordinates accepted, e.g. `-33.9 151.2`). With none: wakes the vehicle and reads its current position. Both forms confirm with current → new before writing; requires the `vehicle_location` scope. `--help` prints the command help |
| `notify set <ntfy\|slack> [--topic <t>] [--webhook-url <u>]` | Store a notifier secret in the credential store (masked prompt when the flag is omitted) |
| `notify clear` | Remove the stored ntfy topic and Slack webhook URL |
| `notify test [--count <n>] [--note <text>] [--only <app,ntfy,slack,push>]` | Send test message(s) through the app channels — Messages tab (session-scoped, never the store or `daemon.log`), ntfy, Slack (and web push once wired). Daemon-first; falls back to direct dispatch when the daemon is down. Exits non-zero when a selected, configured channel fails (or `--only app` with no daemon) |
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

#### Interactive mode notes

All commands not marked above as one-shot only (➡️) work inside `start` with the same flags the one-shot
accepts, with the following differences:

- `set-ev-charge-limit` takes the percent inline (`set-ev-charge-limit 80`);
  with no value it prompts for one.
- `exit` (alias `quit`) ends the session, tearing down the services this
  session started.
- `help <command>` prints that command's help, matching the one-shot
  `npm run <command> -- --help`; `notify help <sub>` prints a `notify`
  subcommand's help.
- Tab completion covers command names, the flags of the typed command (e.g.
  `config --se` → `--set-`, double-Tab lists the matches), the accepted values
  of `config --tesla-region` and `notify set`, and `help` topics.
- Stray positional arguments are rejected, so a typo like `sessions 5` is an
  error rather than a silently different command.

➡️ commands (`start`, `daemon …`, `api-token`) cannot be run from inside the
REPL — they are the one-shot surface the REPL is launched from.

## Long-running daemon

EV Charge Coordinator exposes some limited functionality via the CLI, but its
primary purpose -- to automatically charge your EV with stored solar energy --
is served via a long-running daemon.

The daemon evaluates an auto-start decision on every vehicle plug-in, and also
samples the home battery (every 2 min), polls EV state (a non-waking status
probe every minute, and deeper "rich reads" only while the car is awake),
fetches a daily weather forecast, aggregates previous charging sessions,
and prunes old rows — all into the local SQLite store. 

### Installing and running the daemon

The daemon process can run in the foreground in a Terminal window (logs print
in real-time and are appended to `daemon.log`/`daemon.err.log`), in the
background with `--bkgd` (logs land in `daemon.log`, observed with
`daemon logs`), and automatically as a Login Item.

Install the daemon:
```bash
npm run daemon -- install
```

On first run, choose **Always Allow** if macOS asks whether `node` may access the
`ev-charge-coordinator` keychain item. If you have not re-authenticated since
the `vehicle_location` scope was added, run `npm run authenticate`.

The `daemon install` command builds the launcher, writes a plist, and bootstraps
the daemon with `launchctl` as a per-user LaunchAgent to run on login.
(Unlike LaunchDaemons, which run as root, LaunchAgents run inside your login
session and have the needed login-keychain access.)
The launcher wraps the daemon with `caffeinate -s` to keep it running
while the Mac is asleep and on AC power. When the Mac enters deep sleep,
launchd suspends the agent; the first poll after wake self-heals.

After install, launchd starts the daemon immediately and at every login.
To run it in a Terminal instead, use `npm run daemon` (foreground) or
`npm run daemon -- --bkgd` (background, detached from the Terminal); stop
either with `npm run daemon -- stop`.
Observe the daemon with `npm run daemon -- logs [--follow]`, and review live and
stored state with `npm run status`, `npm run sessions`, and `npm run store`
(see [Data Storage & Schema](#data-storage--schema)).

More daemon controls are in the CLI reference above. The operations runbook —
verify/operate commands, keeping the Mac awake, and operational caveats — is
in [docs/daemon.md](./docs/daemon.md).

### Auto-start decisions on vehicle plug-in

On every vehicle plug-in the daemon runs the decision engine, detailed in
./docs/design.md §3.3. If the home battery is above the configured buffer,
and vehicle can draw power from the home battery, the application sets a
charging target stop and begins charging. If the home battery SoC increases
during the charging session, the daemon will increase the target stop
accordingly (with an additional buffer to prevent noisy stop/start charging
decisions), and repeat as necessary. This process is referred to as a single
charging session in logs, notifications, and data stores.

As the daemon runs over time, it collects information about previous charging
sessions, home battery SoC, and weather forecasts; it uses these data to
intelligently set a home battery buffer instead of a fixed value. These data
are written to the SQLite store, and plug-in decisions specifically are
written to the `decisions` audit table.

Autostart behavior is configured in `daemon-config.json`:
```json
"autoStart": {
  "enabled": false,
  "filters": [{ "type": "geofence", "radiusM": 500 }]
}
```

Note that `autoStart.enabled` defaults to `false`, so decisions are
evaluated and recorded from real plug-ins while nothing actuates. Flip
the flag when the recorded history looks right. `daemon --dry-run` forces
non-actuation even when enabled (the decision is still recorded).

Auto-start only succeeds if all (`AND` logic) configured filters pass.
Available filter types:
* `always`: every plug-in (same as an empty list of filters)
* `geofence`: evaluate charging when the vehicle is within `radiusM` meters of home

The geofence needs the optional `vehicle_location` OAuth scope, and a stored
home location (`set-home-location`). Note that home location is treated as a secret
and not exposed in config nor logs.

By default, before a plug-in decision, the application records the current
(user-set) charging limit. When the session completes, it restores the previous
limit, enabling any user-set charging schedule to proceed as intended. This
behavior is configured in `daemon-config.json`:

```json
"scheduledCharging": {
  "prioritize": true,
  "leadMinutes": 15,
  "handOverAt": null
}
```

For a manual hand-over at any time, run `npm run release-charging`.

To debug auto-start decisions, run `npm run store`. The command prints
recent auto-start decisions with their reason (`below_buffer`, `filter_declined`,
`already_charging`, `duplicate_session`, `insufficient_energy`, `service_error`, …),
the full detail line, and the per-filter audit JSON.
`status` shows the current mode and filter chain.

### Notifications (ntfy, Slack)

The daemon reports its typed events through pluggable notifiers: a **log-only**
client by default (every event, as timestamped lines in `daemon.log`), plus
optional **ntfy** and **Slack** push clients. Push clients are configured in
the `notifiers` array in `daemon-config.json`:

```json
"notifiers": [{ "type": "log" }, { "type": "ntfy" }]
```

The log client records **all** events; push clients receive a fixed, curated
selection — the actionable stream. A typical charging session produces just
two pushes:

- **one combined plug-in + decision** push, covering the plug-in, the verdict,
  and the actuated start in one line:
  `🔌✅ plugged in (SoC 45%) — auto-start: set limit 55% → charging · …`
  (declines and failures get their own voices: `🔌⛔ … not starting: home
  battery below the buffer`, `🔌❌ … auto-start failed`);
- **one completion** push, carrying the session's net target change instead of
  per-change re-target pushes:
  `🛑 charging stopped (SoC 55%) — target reached · target 45% → 55% this session`.

Also pushed: scheduled-charging hand-overs (`⏭️ EVCC released control — handed
over to the OEM scheduled charge …`), auto-start failures (`⚠️ decision failed:
…`), and `ev-poll` failures (the daemon can't see the car). Logged but **not
pushed**: plug-in/charge-start preamble events, mid-session re-targets
(`📈`/`📉` — summarized in the completion push), dry-run verdicts, and
transient failures (`battery-sample`, `session-monitor`, `re-target`, …) —
during `--dry-run` validation, watch `daemon.log` (or the Messages tab) for
those.

ntfy topic and Slack webhook URLs are considered secrets, stored in the credential store.

See the [CLI reference](#cli-reference) above for more details on notification setup and testing.
Restart the daemon after config changes (`daemon restart` re-reads the file).

ntfy defaults to `https://ntfy.sh`; set `"server"` for a self-hosted instance.
Each push's ntfy `Priority` header is code-curated and independent of which
events are pushed: `high` for failures, `default` otherwise.

A configured client without its secret is skipped at boot with a loud log line
naming the command that fixes it. 

### Daemon configuration

Daemon tunables live in `daemon-config.json`, in the config folder
(`~/.ev-charge-coordinator`). The daemon creates the file with the defaults
below on first start, and reconciles missing keys into an existing file on
later starts (your edits are always preserved). Hand-edit to tune
(`npm run daemon-config:open` opens the file in your default editor) — there
are no CLI setters — then `daemon restart` to apply. Numeric fields must be
integers within the listed range; an invalid value is reported as a problem
and blocks the daemon rather than being clamped. Unknown keys are ignored
(except on `notifiers` entries, where every knob is validated — typos fail
loudly), and secrets (home location, notifier topics/webhook URLs) never live here.

| Field | Default | Description |
|-------|---------|-------------|
| `batterySampleSec` | `120` | Home-battery sample cadence, seconds (integer 10–86400) |
| `evStatusPollSec` | `60` | Cheap vehicle status probe (online/asleep) cadence, seconds (integer 10–86400) |
| `evSamplePluggedSec` | `60` | `vehicle_data` cadence while plugged in (`charging_state` ≠ `Disconnected`), seconds (integer 10–86400) |
| `evSampleIdleSec` | `300` | `vehicle_data` cadence while awake and unplugged, seconds (integer 10–86400) |
| `weatherFetchSec` | `86400` | Weather forecast fetch cadence, seconds (integer 60–604800) |
| `weatherBufferAdjPercent` | `0` | Extra house-battery reserve added to the charge-limit buffer on a low-solar outlook, percent (integer 0–30); `0` = off |
| `weatherSolarThresholdWhM2` | `2000` | Next-24h daylight integral (Wh/m²) below which the outlook counts as low (integer 1–100000) |
| `retentionDays` | `400` | Raw-sample retention window; the daemon prunes daily and never before a sample's hour is rolled up (integer 1–3650). Config files written before the 2026-12 default raise carry `90` explicitly — hand-edit to adopt 400 |
| `autoStart.enabled` | `false` | Master actuation switch: `false` evaluates and records decisions but charges nothing (see [Auto-start decisions](#auto-start-decisions-on-vehicle-plug-in)) |
| `autoStart.filters` | `[{"type": "always"}]` | Ordered filter chain; all must pass (`AND`). Entries are `{"type": "always"}` or `{"type": "geofence", "radiusM": <meters>}`; an empty chain admits every plug-in |
| `scheduledCharging.prioritize` | `true` | Yield to the car's OEM charging schedule: decline plug-ins inside schedule windows and hand managed sessions over when a window opens |
| `scheduledCharging.leadMinutes` | `15` | Decline a plug-in when a start-at window begins within this many minutes (integer 0–720) |
| `scheduledCharging.handOverAt` | `null` | Daily auto-release time `"HH:MM"` (local) for OEM schedules the daemon cannot introspect; `null` = off |
| `notifiers` | `[{"type": "log"}]` | Clients invoked for every typed event — `log`, `ntfy`, and/or `slack`; all are called, failures isolated; `[]` disables notifications (see [Notifications](#notifications-ntfy-slack)) |
| `notifiers[].server` | `"https://ntfy.sh"` | ntfy only: self-hosted server URL |

## Web app (`web/`)

The daemon also serves an API for a mobile + desktop Web app. Instructions for development
and running locally are in the [Development](#development) section; to view the application outside of
the home wifi network, you can leverage Tailscale (see [below](#remote-access-tailscale)).

To start the Vite dev webserver so devices other than the daemon host machine can
display the Web app, run:

```bash
npm run dev:webhost
```

The Web app will prompt for an API token on the first run on each device.
Generate the token by running `npm run api-token`.

### Remote access (Tailscale)

The read API binds loopback/localhost only, so to view the web app from outside your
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
   on the first 401 — paste `npm run api-token` — then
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

Remote access requires the Mac to be awake and Tailscale connected, with the
Tailscale app on every viewer's device.

# Development

_Note:_ This section is agent-generated and may be less legible.
Watch for future refinement to improve clarity and concision.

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
[Application Config](#application-config-configjson) above) replaces the static `chargeEfficiency`. Historical usage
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
  config.json) and is shown by `npm run api-token` or the
  daemon's boot log line; it is bound to loopback and never leaves the machine
  without a tunnel — see [Remote access (Tailscale)](#remote-access-tailscale) above.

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
[Data Storage & Schema](#data-storage--schema) above).


### Running in Development

```bash
npm run dev -- start
```

### Web app (`web/`)

The mobile + desktop UX is a Svelte 5 + Vite SPA in `web/` (npm workspace
`evcc-web`). In production the daemon serves the built `web/dist` bundle and
the API from one origin; in development the Vite dev server proxies `/api` to
`http://127.0.0.1:3002`, so run the daemon for live data and paste
`npm run api-token` into the app's token panel on the first 401.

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
- To reach the built app from another network, see [Remote access(Tailscale)](#remote-access-tailscale) above.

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
  | `invalid_redirect_url` | redirect URI registered in your Tesla Developer Account application differs from the one sent |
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
`ECC_TESLA_TOKEN_URL` (see [Troubleshooting](#troubleshooting)).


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
