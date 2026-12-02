# EV Charge Coordinator — Phase 1 Design (daemon, auto-start, storage)

> **Status:** approved 2026-10-18 in plan mode. This is the living design doc for
> Phase 1; [workplan.md](./workplan.md) carries status/log,
> [requirements.md](./requirements.md) carries product requirements,
> [TODO.md](./TODO.md) carries the user's backlog (do not duplicate backlog here).

## 1. Context and goals

Two upcoming functionality changes drive a shift from a single-shot CLI to a
long-running process:

1. **Detect vehicle plugged-in events** (at home) and trigger the
   charge-from-battery decision + auto-start charging (requirements Oct 14).
2. **Persist history**: charging efficiency, historical home battery depletion,
   and weather forecasts, feeding a smarter charge-limit algorithm (TODO
   "base charge amount on" items).

**Product trajectory this design keeps in mind:**

- **Phase 1 (this doc):** keep the current CLI UX; add auto-charging and
  smarter charge-limit intelligence. Single user, home-hosted.
- **Phase 2:** mobile UX with the same functionality, still single user.
- **Phase 3:** multi-user, cloud-hosted, backed by cloud services.

## 2. Decisions (2026-10-18)

| # | Decision | Rationale |
|---|----------|-----------|
| 1 | **Auto-start from day one** (no notify-only stage) | Product requirement; confidence built via `--dry-run` mode + decision audit table instead |
| 2 | **Home-hosted on this Mac** (launchd); OrangePi/systemd later | No hosting cost now; daemon is host-agnostic so the move is trivial |
| 3 | **Poll-while-awake polling (Fleet API)**; Fleet Telemetry **deferred** | Telemetry requires a public domain + publicly-trusted TLS terminating directly on Tesla's server → forces cloud hosting now. Polling is cheap and effective (see §4) |
| 4 | **SQLite** behind repository interfaces; `site_id`/`vehicle_id` on every table | Zero-ops, vastly ample at our scale; repos + IDs are the Phase-3 Postgres/multi-tenant insurance |
| 5 | **Forward-sample** battery/EV data; **Franklin history backfill** as a spike | Backfill jump-starts seasonal baselines; sampling gives within-session deltas history can't |
| 6 | **Geofence is an optional filter, not a hard interlock** — auto-start uses a general event-filter framework | `vehicle_location` scope stays optional; users can trigger on all plug-ins or arbitrary filters (time, day, SoC, weather…) |
| 7 | **Home location is a secret**; only `at_home` (boolean) persisted | Privacy: coordinates live in the credential store (keychain now), never in `config.json` or SQLite |
| 8 | **Pluggable `Notifier`** with **ntfy** and **Slack** clients shipped | Auto-start still needs visibility; interface allows more clients later |
| 9 | **Modbus local access** (`franklinwh-local-api`) kept as long-term option for Phase 3 | In the cloud multiuser future, a per-home edge collector sampling the gateway over LAN (port 502) is cloud-independent and outage-resilient |

## 3. Architecture

```
┌── evcc daemon (new long-running entry point, home host) ──────────────┐
│                                                                       │
│  VehicleEventSource        Decision engine         Actuator          │
│  (PollingEventSource) ───► (pure, extended         (existing signed   │
│   poll-while-awake:         energy.ts):             VCP commands +    │
│   cheap `vehicle`           inputs = EV SoC,        post-condition    │
│   endpoint →                home SoC, weather,      verification)     │
│   `vehicle_data`            measured efficiency,                      │
│   when awake:               history, config                          │
│   charge_state,                                     Session monitor  │
│   battery_level,  ──────►   filter chain →          (stop at target / │
│   drive_state(lat/long)     decision + rationale     hit-buffer; the  │
│                              (all audited)           sub-50% case)   │
│  Samplers ──────────►  Store (SQLite, repositories)  ◄── CLI/REPL     │
│   battery 1–5m        samples, sessions, decisions,   (reads + manual │
│   EV while awake      efficiency, weather, events      commands, same  │
│   weather 1/day                                          store)        │
│  Notifier (ntfy, Slack, log-only) ── actions, decisions, failures     │
└───────────────────────────────────────────────────────────────────────┘
   deferred (phase 2+): fleet-telemetry ─► TelemetryEventSource (same seam)
                        Modbus edge collector; Postgres; HTTP API seam
```

### 3.1 Daemon entry point

- New `evcc daemon` command: long-running process owning the samplers,
  poller, decision loop, and session monitor.
- **Single-instance lockfile** so the daemon and one-shot CLI/REPL never both
  actuate; existing commands keep working against live services.
- **Startup state check:** on start the daemon reads vehicle state once — a
  car that is **plugged in but not charging** (the `daemon not running →
  plug-in → daemon running` sequence) is treated as a vehicle plug-in and the
  decision runs. When live auto-start is enabled a sleeping car is woken once
  for this check (collect-only and `--dry-run` never wake it); a charging or
  disconnected car is left to the normal poll loop.
- Phase 1 runs under **launchd** on this Mac. Operational caveat: the Mac must
  not sleep (a sleeping Mac misses plug-in events — the car wakes itself, the
  Mac does not). Move to OrangePi + systemd later = same binary, new unit file.

### 3.2 VehicleEventSource (polling now, telemetry later)

Interface: emits `plug-in`, `unplug`, `charging-started/stopped`, and state
snapshots. Two implementations planned; only the first is built in Phase 1:

- **`PollingEventSource` (Phase 1):**
  - Cheap `vehicle` endpoint for online/asleep status; `vehicle_data` **only
    when awake** — ~60 s cadence while plugged/charging, ~5 min while awake
    idle, nothing while asleep.
  - Plug-in = `charging_state` leaves `Disconnected`.
  - **Why this is cheap:** plugging in a sleeping Tesla wakes it (it must
    decide on charging), so every real plug-in event is followed by an awake,
    pollable car within one poll interval — near-instant detection with zero
    wake cost from us. A sleeping car is already plugged in; nothing to detect.
  - Cost: billable device-data requests are fractions of a cent each; a $10/mo
    individual-developer credit should cover personal usage. Realtime rate
    limit 60 req/min, wakes 3/min — both far above our cadence.
- **`TelemetryEventSource` (deferred):** Tesla's open-source `fleet-telemetry`
  server beside the daemon; requires a public hostname + publicly-trusted TLS
  terminating **directly on that server** (mutual TLS; no L7 proxy in front),
  firmware ≥ 2024.26, virtual key paired to the domain, signed per-vehicle
  config pushed via the vehicle-command proxy. Benefits when we do it: seconds
  latency, no wakes, "connected to home Wi-Fi ⇒ at home" signal for free, and
  Tesla's documented recommendation over polling. Deferred until cloud hosting
  is adopted (Phase 3 direction).

### 3.3 Decision engine + auto-start filters

```
plug-in event ─► filter chain (all must pass) ─► computeChargeLimit ─► actuate
```

- **Filter** = pure, testable function: `(event, decisionContext) → { pass, reason }`.
  Every filter's result — pass *or* fail — is written to the `decisions` audit
  table with its reason, so "why didn't it charge?" is always answerable.
- **Shipped filter types:**
  - `always` — trigger on every plug-in (what auto-start without any location
    scope looks like).
  - `geofence` — optional; home coordinates within `radiusM`. Requires the
    optional `vehicle_location` OAuth scope and a stored home location; either
    missing (or the location read failing) ⇒ the filter **declines loudly,
    never silently passes**.
  - Seam open for arbitrary future filters: time windows, day-of-week, EV or
    home SoC thresholds, weather conditions, arm/disarm state.
- **Config shape** (validated on read like all config — fail loudly, no
  defaults, unknown filter types rejected):

  ```json
  { "autoStart": { "enabled": true, "filters": [ { "type": "always" } ] } }
  ```

  Empty `filters` array = all plug-in events. Filters compose with AND.
- **Unconditional safety interlocks** (independent of filters):
  `autoStart.enabled`; home battery SoC above `bufferPercent`; vehicle plugged
  and not already charging; per-session idempotency (never re-fire for the
  same session); `--dry-run` mode logs decisions without actuating.

### 3.4 Actuator and session monitor

- Reuse existing `TeslaService` signed commands (limit/start/stop) with the
  existing double-verification (response body + post-condition poll).
- **Session monitor:** while a *managed* episode charges (EVCC started it and
  the plug-in is not released — §3.10), the stop verdict re-evaluates on every
  EV rich read (the `evSamplePluggedSec` cadence; no extra vehicle API calls):
  **stop at the computed target** (`sessions.target_percent`, armed by the
  decision before it actuates and re-read every tick so mid-session re-targets
  apply — the sub-50% case from requirements Oct 10, which the car's own limit
  floor cannot express) and **stop when the home battery hits `bufferPercent`**
  (the buffer interlock outranks the target when both fire). The stop reason
  (`target_reached` / `battery_buffer`) is stored on the session and rides the
  `charging-stopped` notification; a resumed charging start clears it. The
  session also keeps its **initial armed target** (write-once) beside the
  current one. Fail-open for stopping: missing or stale data (no battery
  sample, a sample older than ~5× `batterySampleSec`, no energy config) skips
  that check with a warning and never stops charging; a failed stop is logged
  and retried next tick (one `failure` push per episode). Stop latency is
  cadence-bound: up to ~2–3 min after the battery crosses the buffer.
  Unmanaged episodes are never stopped (§3.10).
- **Sleep/wake:** nothing runs while the Mac sleeps — nothing software-side can
  stop charging in that window (the accepted costs are listed in
  docs/daemon.md "Keeping the Mac awake"). The first rich read after wake
  re-evaluates against *current* state (state-based, not delta-based), with
  missed plug-ins, sessions, and charge targets reconstructed from the store.
- Every actuation fires a `Notifier` event; notifier failures are isolated (a
  dead webhook never blocks or rolls back an action).

### 3.5 Storage (SQLite)

Single SQLite file (WAL) behind repository interfaces (`SampleStore`,
`SessionStore`, …) so a Postgres swap stays contained. Schema sketch:

| Table | Contents |
|-------|----------|
| `battery_samples` | timestamp, soc, power (charge/discharge), home load, solar, grid, day-total deltas |
| `ev_samples` | timestamp, bSOC, charge_state, charge_rate, charge_energy_added, `at_home` (boolean only — never raw coordinates) |
| `sessions` | plug-in → end, planned vs actual target, `limited_by`, stop reason |
| `decisions` | audit: inputs, filter results + reasons, output, dry-run or acted |
| `efficiency_observations` | per session: house kWh discharged vs EV kWh added → rolling measured efficiency |
| `weather_forecasts` | hourly irradiance/etc., 48–72 h rolling |
| `events` | plug-in/unplug/charging transitions |

- Scale: even 1-minute sampling ≈ tens of MB/year — trivially ample.
- Retention: raw samples ~90 days; sessions/decisions/rollups kept long-term.
- **Every table carries `site_id` / `vehicle_id`** (defaults `'home'` / VIN):
  near-free now, makes Phase-3 multi-tenancy additive instead of migratory.
- **Privacy:** raw GPS coordinates are never persisted (only `at_home`); the
  home location itself is a credential-store secret.

### 3.6 Intelligence inputs

1. **Measured efficiency** — per session, house kWh discharged (integral of
   Franklin `batteryUse`/`batteryDischarge` deltas over the session) vs EV
   `charge_energy_added` delta (small `TeslaChargeState` extension). A rolling
   estimate replaces the static `chargeEfficiency` config value over time:
   once there are at least 5 clean sessions (closed, efficiency ≤ 1,
   ≥ 0.5 kWh added), the math uses the ratio EV kWh added ÷ house kWh
   discharged, energy-weighted over the last 20 clean sessions.
   `charge-from-battery` prints which one it used.
2. **Weather forecast** — Open-Meteo (free, no key) hourly shortwave-radiation
   forecast for home lat/long; fetched daily, stored 48–72 h; adjusts the
   buffer/target (e.g., low expected solar tomorrow ⇒ keep more reserve).
   When the newest forecast's next-24h daylight integral falls below
   `weatherSolarThresholdWhM2`, the effective buffer becomes
   `bufferPercent + weatherBufferAdjPercent` (knobs in the README's
   [Daemon configuration](../README.md#daemon-configuration) table). One-sided:
   a bright outlook never lowers the base plan; stale (>36 h), missing, or
   thin forecasts are ignored. `charge-from-battery` prints a `Reserve: …`
   line when it applies.
3. **Historical baselines** — our forward samples plus the Franklin history
   **backfill spike** (§6) for day-of-week/seasonal averages instead of
   waiting months to accumulate.
4. **Solar-surplus re-targeting** (added 2026-11-03; workplan P1c step 4) —
   while a managed session charges, every EV rich read recomputes the charge
   limit from the latest home-battery SoC + current EV SoC (the same kWh math,
   with the measured-efficiency and weather-reserve overlays folded in) and
   moves the session's target when the plan has genuinely moved:
   - **Symmetric raise/lower** behind a **1 EV-point deadband** evaluated
     against the raw target (so a rounding boundary can never flap). A *raise*
     sends the signed `setChargeLimit` first, then records
     `sessions.target_percent`, then notifies (the car's own limit would
     otherwise stop charging first, acutely so in the sub-50 case); a *lower*
     records the target only — the session monitor enforces it at its next
     tick. The margin derives from real history: at the daylight p90 drift
     (6.21% battery per 20 min × 0.162 = 1.01 EV points) this is exactly
     ≤ 1 change per 20 min; 2-min meter noise sits 8× below it.
   - **Resume after a monitor stop** — only when `stop_reason` is set (a manual
     or car stop is never overridden), the battery is more than 2% above the
     buffer (clears the 2-min noise p99 of 1.58%, so stop ↔ resume cannot
     flap), and the EV is still below the target. A raise that creates the
     room runs limit → target → start in one tick.
   - **The tick that runs while the car sleeps** — the EV-rich-read path stops
     entirely when the car goes offline after a stop, so the same verdict is
     *also* evaluated after every battery sample, from the latest stored EV
     observation. This is what resumes charging when the home battery recovers
     with solar while the car sleeps; the start command performs the one wake
     (reads still never wake). At most one start is issued per stored
     observation — a fresh rich read re-enables evaluation.
   - Same live gating as the session monitor (shadow logs `would
     raise/lower/resume` once per episode). Every applied change logs and
     pushes `📈 re-target 45% → 55% (solar surplus, battery 68%)` — the same
     initial → new string stored in `target_change_reason`, so `sessions` and
     the notification can never disagree. Stale battery samples skip the tick:
     never re-target from old data.

### 3.7 Notifications

```ts
interface Notifier {
  notify(event: NotificationEvent): Promise<void>;
}
```

- Typed events: `plug-in-detected`, `decision-made` (incl. declined),
  `charging-started/stopped`, `failure`, `daemon-error`.
- Shipped clients: **ntfy**, **Slack** (incoming webhook), **log-only**
  fallback. Config selects a list; all are invoked; failures isolated and
  logged. Webhook URLs/topic tokens are stored as secrets in the credential
  store, not in `config.json`.
- Push routing is a curated set (`shouldPush` in `src/notifiers/routing.ts`),
  deliberately independent of presentation: push clients gate on it, the log
  client records all (the README's
  [Notifications](../README.md#notifications-ntfy-slack) section carries the
  push-vs-log matrix). The ntfy `Priority` header is a separate code-curated
  display map (`high` for failures, `default` otherwise). Failure pushes are
  throttled to one per component per hour.

### 3.8 Secrets and credentials

Phase 1 keeps the current stores: macOS keychain (via `@napi-rs/keyring`) with
encrypted-file fallback. All secret access stays behind `credentials.ts` — the
Phase-3 swap (env-injected / cloud KMS backend for a hosted deployment) lands
without touching services. New secrets: home location, ntfy/Slack webhook
URLs. Note: Tesla refresh tokens are single-use — relevant to any future
redeploy flow.

### 3.9 CLI coexistence

- One-shot commands and the REPL keep working; they gain read-only commands
  (`sessions`, `status`) reading the same SQLite store.
- The decision engine and actuator are reachable through a narrow in-process
  interface deliberately shaped to be wrappable by an HTTP handler in Phase 2
  (same injection style as `CommandContext` today — no CLI-only assumptions
  in the engine).

### 3.10 Charging ownership and scheduled charging

Every charging episode of a plug-in is attributed to one of three owners —
**`evcc`**, **`manual`** (a human: app, touchscreen, `start-ev-charging`), or
**`scheduled`** (an OEM charging schedule) — recorded in the store as an
append-only timeline (`session_owners`) and exposed on `GET /api/sessions`
(`owners`). The core rule (2026-11-14):

> **If someone other than EVCC started a charging episode, EVCC does not
> manage it.**

- Unmanaged episodes are **never** stopped (including the battery-buffer
  interlock), never re-targeted, never auto-resumed. EVCC keeps observing and
  storing them like any session. The house-battery backstop for foreign
  episodes is Franklin's hardware reserve — the same posture already accepted
  while the Mac sleeps.
- EVCC's own episodes (auto-start, `charge-from-battery --start`, resume) are
  managed as before; their claims are recorded at command time. A released
  plug-in (`release-charging`) is no longer managed.
- When a foreign episode starts, EVCC **restores the user-set charge limit**
  (the value recorded before EVCC's first limit write), so an OEM-scheduled
  charge completes to *your* limit — not EVCC's energy-budget target.
- When EVCC's **own** episode concludes (the car stops charging — target
  reached, buffer stop, or a manual stop), EVCC restores the user-set limit
  on the next read, while the car is still awake: any idle gap before the
  next charge (e.g. an overnight scheduled charge) then holds *your* limit, so
  a schedule whose SoC sits at EVCC's leftover target can still start (the
  2026-11-16 incident). A later EVCC resume re-asserts its own limit first.
- Attribution: "did EVCC start it?" is deterministic (EVCC knows its own
  commands); manual-vs-scheduled is a documented heuristic (a manual start
  inside an active schedule window labels as `scheduled`) — management
  behavior is identical either way. A charge-by/departure schedule maps to
  `[departure − 12h, departure)` (`DEPARTURE_LOOKBACK_MIN` in
  `src/utils/schedule.ts`) — **our** attribution heuristic, not a
  Tesla-documented lead time: the car computes its own start
  (`end − time-needed`, per Tesla's docs) inside that span and the API never
  exposes it. The window only labels owners; it never triggers a hand-over.
- **Prioritize scheduled charging** (`scheduledCharging` knobs; defaults in
  the README's [Daemon configuration](../README.md#daemon-configuration)
  table) makes EVCC actively yield: plug-in auto-start declines
  (`scheduled_window`) when a start-at schedule window is active or begins
  within `leadMinutes` ("don't start a session about to be superseded"), and
  a managed session **hands over** when a start-at window activates or
  `handOverAt` passes — charging *or idle*: EVCC releases control without
  stopping the car and restores your charge limit, and the scheduled charge
  seamlessly continues (`session-released` notification). Departure
  (charge-by) schedules don't trigger this release; the episode-conclusion
  restore above is what hands them back your limit.
- `scheduled_window` declines and schedule reads **fail open**: a broken
  schedule read can never block EVCC entirely. EVCC never writes schedules —
  they are created and edited only in the OEM app. For a manual hand-over at
  any time, run `release-charging`.

## 4. Geofence design (optional filter)

Options evaluated for determining "at home" under polling (Fleet API exposes
**no Wi-Fi SSID**, so the telemetry-only "on home Wi-Fi" signal is unavailable):

| Option | Verdict |
|--------|---------|
| **GPS geofence** via `drive_state` in `vehicle_data` (needs optional `vehicle_location` scope) + home-coords radius | **Chosen as an optional filter type** — works on Wi-Fi or cellular; coordinates stored as secrets; only `at_home` persisted |
| Last-known-location cache (short staleness window, e.g. 30 min) | Complement — the plug-in wake means the first poll returns a fresh fix quickly |
| No geofence / heuristic | Supported by configuration (`always` filter) — user's explicit choice; without location scope this is the only auto-start mode |
| Wi-Fi SSID identity | Not available via Fleet API; telemetry-only |

Failure semantics: geofence configured but scope missing or location secret
absent ⇒ that filter fails loudly (auto-start does not fire for that event)
and the user is told how to fix it — never a silent allow.

## 5. Phasing

- **P1a — collect-only:** daemon skeleton (launchd on this Mac) + SQLite +
  samplers + session/event records. No auto-actuation; history starts
  accumulating immediately.
- **P1b — auto-start:** plug-in detection + filter framework + decision
  engine + notifier clients (ntfy, Slack) + `--dry-run`; then enable live.
- **P1c — intelligence:** measured efficiency + Open-Meteo-adjusted limits;
  sub-50% stop-at-target session monitor; battery-hit-buffer stop.
- **Spikes (parallel, small):**
  1. Franklin cloud history endpoints live test (auth + response shapes);
  2. Open-Meteo response shape for home lat/long;
  3. `vehicle_location` scope re-auth (only if the geofence filter is wanted).

## 6. Research findings (2026-10-18, sources)

- **Tesla pushes nothing:** no webhooks exist; Fleet Telemetry *is* the push
  mechanism — <https://developer.tesla.com/docs/fleet-api/fleet-telemetry>.
  Setup requires a public server, domain + publicly-trusted cert terminating
  directly on Tesla's open-source server (mTLS — L7 termination breaks it),
  firmware ≥ 2024.26, key pairing at `tesla.com/_ak/<domain>`, signed config
  via the vehicle-command proxy.
- **Billing/limits:** <https://developer.tesla.com/docs/fleet-api/billing-and-limits> —
  realtime data 60 req/min, wakes 3 req/min (per account); all <500 responses
  billable (fractions of a cent); $10/mo individual-developer credit;
  telemetry ~$0.007/vehicle-hour driving-class, change-driven while parked.
- **Franklin history:** our `franklinwh` lib (richo) is realtime-only —
  methods are `get_stats`, `get_mode`, `get_composite_info`,
  `set_export_settings`, `set_generator`, `get_home_gateway_list`. The
  Franklin **cloud API does have history endpoints** used by the app's charts
  (independently mapped by [david2069/franklinwh-cloud](https://david2069.github.io/franklinwh-cloud/API_ENDPOINTS_MAPPING/):
  `get_electric_data(data_type, day_time)`, `get_power_by_day(dayTime)`,
  `get_power_details(type, timeperiod)`, `get_backup_history(...)`).
  **Live spike passed 2026-11-06** (`scripts/spike-franklin-history.py`,
  10/10 probes code 200): the proxy's `loginToken` auth covers every history
  endpoint; `GET api-energy/electric/getFhpElectricData` (`type=1..5`;
  `dayTime` for type 1, `startDate` for 2–5 — week must be Monday) returns
  parallel daily/monthly kWh arrays back to commissioning (~1 GET per month of
  history); `GET api-energy/power/getFhpPowerByDay` returns 288 gateway-local
  5-min kW samples; charge sessions at `hes-gateway/terminal/iotChargePowers`.
  Backfill = add 1–2 methods to our Flask proxy (full shapes in workplan Log
  2026-11-06).
- **Franklin local access:**
  [`franklinwh-local-api`](https://pypi.org/project/franklinwh-local-api/) —
  async Modbus TCP client to the aGate on **LAN port 502**: no cloud/account,
  ~1 W precision home-load register, battery charge/discharge control via
  SunSpec M704. Realtime registers only (no on-device history), 0.1.x
  maturity. **Long-term option** for a per-home edge collector in Phase 3.

## 7. Phase 2/3 seams (kept open deliberately)

- **HTTP API:** decision engine + actuator behind a narrow interface → wrap
  in an HTTP handler for the mobile app (Phase 2).
- **Storage:** repository interfaces + `site_id`/`vehicle_id` → Postgres
  (Phase 3).
- **Secrets:** `credentials.ts` isolation → env/KMS backend (Phase 3).
- **Event source:** `VehicleEventSource` seam → Fleet Telemetry when hosting
  allows (Phase 3).
- **Edge collector:** Modbus local sampling per home → cloud sync (Phase 3).
- **Multiuser safety:** filters + decision audit generalize naturally to
  per-user/per-site policy.

## 8. Phase 2 — web UX (pointer, added 2026-11-10)

Phase 2's product requirements live in requirements.md (2026.Nov.07); the
plan-of-record — steps, resolved decisions (Svelte 5 SPA, ECharts, Cloudflare Tunnel,
bearer auth, in-app Web Push, Noph UI, express read API), and fast-follows — lives in
workplan.md under "P2 — graphical UX". Implementation rides the §7 HTTP seam: the
daemon hosts an express server that serves the static `web/` bundle plus a
display-only read API (`/api/now`, `/api/series`, `/api/sessions`, `/api/messages`);
the actuator stays wrapped for the start/stop fast-follow. ECharts is Apache-2.0 — a
NOTICE file accompanies the MIT LICENSE.




