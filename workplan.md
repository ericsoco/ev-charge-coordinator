# EV Charge Coordinator — Workplan (living)

> **Current context and forward decisions.** Created 2026-10-18 after Phases 0–5 landed on
> `main`; restructured 2026-11-03 for P1c; restructured 2026-11-10 for Phase 2. The
> completed execution records — Phase 0–5, P1a, P1b, and P1c (now **Parts 1–3**) — are
> archived in [workplan-history.md](./docs/workplan-history.md) — **historical, backup
> context only**; read this file first and consult history only when deeper context is
> needed. Product requirements live in [requirements.md](./docs/requirements.md),
> including the 2026.Nov.07 mobile + desktop UX entry; the user's backlog lives in
> [TODO.md](./docs/TODO.md) (keep it there — do not mirror backlog items into this file).
> Design lives in [design.md](./docs/design.md): Phase 1 (approved 2026-10-18) plus the
> Phase 2 pointer in §8.

## Current state (verified 2026-11-10)

- **Phase 1 complete:** Phases 0–5, P1a, P1b, and P1c (steps 1–4 complete; step 5
  partial — see Open items below) are landed on `main`; GitHub Actions CI green on
  Node 24 + 26. Gate for every change: `npm run check` (build + lint + typecheck +
  unit tests; **1016 passed / 3 skipped** at last run).
- **Auto-start is live** (P1b step 8 validated 2026-11-03): `daemon-config.json` has
  `autoStart.enabled: true`, a 25 m geofence filter, and log + ntfy notifiers.
- **Shipped surface:** `start` / `exit` lifecycle; SoC + charging reads and signed
  commands (`get-battery-soc`, `get-ev-bsoc`, `get-charging-state`,
  `set-ev-charge-limit`, `start/stop-ev-charging`, `charge-from-battery`); `config`
  setters; `daemon` (lifecycle subcommands, `logs`, `--once`, `--dry-run`); `status`,
  `sessions`, `set-home-location`, `notify set|clear|test`; interactive REPL with
  masked credential prompts. Start-charging consent is explicit flags only
  (`--start` / `--dry-run` / `--stop`); `charge-from-battery` prints its consent
  prompt for approval.
- **P1c intelligence shipped:** session monitor (target + battery-buffer stops with
  `stop_reason`), observed-efficiency limits (≥ 5 clean sessions gate), weather
  reserve (binary threshold, default off), solar-surplus re-targeting + resume
  (1-EV-point deadband, resume at buffer + 2%, battery-tick resume while the car
  sleeps), Franklin cloud-history spike (10/10, 2026-11-06).
- **Architecture:** FranklinWH via per-session/one-shot token-guarded Flask proxy
  (`python/franklin_proxy.py`); Tesla signed commands via managed `tesla-http-proxy`
  sidecar (TLS :4443, per-spawn token in `~/.ev-charge-coordinator/runtime.json`;
  alive-check/respawn before each daemon-issued command); OAuth tokens in keychain
  with AES-256-GCM encrypted-file fallback; daemon behind launchd KeepAlive +
  single-instance lockfile; SQLite (WAL) store behind repository interfaces with a
  three-way schema pin.
- **Live-verified:** both SoC reads; signed limit/start/stop against a real Model Y;
  `charge-from-battery` consent flow and kWh-derived limit (math in
  `src/utils/energy.ts`); asleep-car `get-charging-state` 408 wake-gap message;
  unplugged `start-ev-charging` fails loudly; auto-start decision rows → real start
  (buffer interlock + geofence + ntfy); monitor stops + re-target raise with observed
  efficiency back-computed (2026-11-07); resume from battery ticks (2026-11-09).
- **Phase 2 (graphical UX) underway** — requirements 2026.Nov.07; all decisions
  resolved with the user (2026-11-10); see **P2 — graphical UX** below. Steps 1–4
  (web scaffold + shell; daemon HTTP seam + read API; Now tab live data; Then tab
  BSoC + Sessions chart) landed 2026-11-11; step 5 (sessions selector) landed
  2026-11-13.

## Decisions on future work

- **Deferred by explicit decision (2026-10-17):** `CONTRIBUTING.md`, issue/PR templates,
  `CHANGELOG.md` — revisit before any outreach to external contributors.
- **Out of scope by decision (Phase 6 list):** multi-EV / multi-gateway fan-out,
  scheduled charging windows + solar-aware rate timing, Fleet Telemetry WebSocket instead of
  polling, `npx` publishing. (Web GUI sat on this list until 2026-11-07, when the
  mobile + desktop requirements made it Phase 2 — see P2 below. The keytar replacement
  formerly listed here was done 2026-10-18: `@napi-rs/keyring`.)
- **Battery-buffer product evolution** (`docs/requirements.md` Oct 10 / Oct 14 entries:
  sub-50% target handling with polling stop) — **picked up as P1c and completed**
  (2026-11-03 → 2026-11-09; record in workplan-history.md Part 3); the plug-in trigger
  half of those entries shipped with P1b.
- **EV #2 / second vehicle API (deferred — shape driven by the second
  implementation, not speculation):** rename the Tesla wiring seams then
  (`ctx.tesla`, `services.tesla`, `session.initializeTesla()`), flow
  `ChargeLimitBounds` from the service descriptor into the CLI setter, and
  relocate `TeslaTokens` out of `types/ev.ts`. **Naming decision (user,
  2026-11-06): prefer the token `vehicle` over `ev`** for that work — the
  plain word beats a lowercased acronym (`ctx.vehicle`,
  `initializeVehicle()`, never `ctx.ev`/`services.ev`); the same preference
  applies to any existing `ev*` renames decided then. The bounds seam itself
  already landed (Log, 2026-11-06).
- **Demo/remote access (decided 2026-11-13): Tailscale Serve** —
  `tailscale serve --bg 3002`, tailnet-only, verified live (Log, same date).
  Tailscale **Funnel** only for ephemeral no-install demo links (enable for the
  demo, `off` right after). This settles neither the ntfy VPS-vs-tunnel decision
  nor Phase-3 hosting; it's a transport choice, reversible with
  `tailscale serve reset`. Options analysis (DreamHost shared cannot host
  persistent processes, VPS paths, costs): `docs/hosting-research.md`.

## Open items carried from Phase 1

> Extracted from P1c when Phase 2 planning began (2026-11-10); detail in
> workplan-history.md Part 3. The manual step-5 checklist itself lives in TODO.md.

1. **P1c step-5 remainder** — manual checks B2 (target stop), B3 (explicit buffer-stop
   confirm), B6 (weather on-path), B7 (robustness) per the TODO.md runbook; README
   intelligence gap-check; closing step-5 Log entry.
2. **meter-reset-edge decision** — (a) implement quarantine (`monotonicDelta` reports a
   dropped negative step → session closes with `efficiency = NULL`) or (b) re-defer with
   the recorded bound (lost slice ≤ one 120-s sample interval ≈ 0.1–0.2 kWh, below the
   0.5 kWh clean-floor; >1 outcomes already self-exclude).
3. **Bug — `runtime.json` stale after reconnect-respawn** — the daemon records only at
   startup while `FranklinWHService.reconnect()` respawns the proxy with a new token;
   interactive-CLI attach then fails ("rejected this CLI's token") and the error's
   `lsof kill` advice does not fix it (the next respawn is still unrecorded). Fix:
   rewrite the record when `spawnedProxyPid` diverges (battery-tick check or an
   `onProxySpawned` hook) + error-text guidance toward `evcc daemon restart`.
   Live-verified 2026-11-07.
4. **Wording — re-target raise label** — `(solar surplus, …)` is unconditional
   (`reTarget.ts:137`), but raises can be discharge-driven (2026-11-06 session: battery
   fell 65→37 while the raw target rose). Make the label reflect the actual
   direction/cause.
5. **Franklin cloud-history backfill** — 1–2 Flask proxy methods + baseline ingestion
   (design §6; spike-verified 2026-11-06, 10/10 probes). **Absorbed into P2 step 8**
   (home-side history feeding the 1-year chart) — **closed 2026-12-31 (step 8b,
   Log 34).**

## P2 — graphical UX (active plan)

> Status: **steps 1–5 complete (steps 1–4 on 2026-11-11, step 5 on 2026-11-13);
> step 5b complete (session charging spans, 2026-12-02). Step 6 COMPLETE
> (6a system monitor + linked zoom on 2026-12-02, 6b weather history path +
> 6c weather bar overlay on 2026-12-03/04). Step 7 plan recorded 2026-12-11 —
> **7a COMPLETE (Messages history + session test messages, 2026-12-11);
> 7b COMPLETE (Web Push, 2026-12-20; live QA found + fixed APNs
> BadJwtToken on 2026-12-30 — Log 31, device retest pending); step 8
> COMPLETE (8a hourly rollups + 400-day retention and 8b history backfill,
> 2026-12-31 — Logs 33/34; live backfill verified 2027-01-01 — Log 35,
> wire-name bug found + fixed); next:
> step 9 (live validation + docs). See "Step 8 execution plan" below.**
> Design basis:
> [requirements.md](./docs/requirements.md) 2026.Nov.07 entry, [design.md](./docs/design.md)
> §3.9/§7 seams + §8, [charts-research.md](./docs/charts-research.md). Same discipline as
> Phase 1: each step = separate branch, gated on `npm run check`, dated Log entry.

**Scope:** responsive web app — mobile portrait first, landscape + desktop too — with
three tabs (**Now ⚡️ / Then 🔄 / Messages 💬**), served by the daemon's HTTP seam.
Display-only in v1. Out of scope: actuation (fast-follow), multi-user, native apps
(PWA only), hosting beyond the decided tunnel.

### Decided (user, decision pass recorded 2026-11-10)

- **Framework: Svelte 5 + Vite, SPA.** SSR considered and rejected: a private,
  data-driven single-user app gets zero first-paint benefit (content is API-bound
  after load anyway), while SSR would add a render server + hydration inside the
  daemon process. Not a one-way door — SSR/prerender can be adopted later via the
  appropriate adapter if a real need appears.
- **Hosting/access: Cloudflare Tunnel** — HTTPS everywhere (secure context for
  service workers + push), phone reaches home from anywhere, no origin move, free.
  *(2026-11-13: interim access runs on **Tailscale Serve** instead — tailnet-only,
  verified live; see Log. Tunnel plan unchanged for a future public origin.)*
- **Auth: shared bearer token**, stored per device.
- **Push: in-app Web Push (VAPID** + service worker + manifest/PWA); ntfy stays the
  CLI/daemon notifier (the queued self-hosted ntfy plan is untouched by this).
- **Charts: ECharts** (modular `echarts/core` imports for bundle size; Apache-2.0 →
  `NOTICE` attribution file next to the MIT `LICENSE`) — chosen over uPlot for
  built-in interaction: `dataZoom` (zoom/pan), `tooltip`, `legend`,
  `markLine`/`markArea` (session markers + tint bands).
- **UI: Noph UI (Material 3 Expressive for Svelte) + M3 spacing** — fallback
  hand-rolled M3 CSS if the young package misbehaves. App lives in `web/`.
- **API server: express inside the daemon**; display-only endpoints in v1; the
  actuator stays wrapped / seam-ready (design §7) for the start/stop fast-follow.
- **Live data: polling** (SSE later if wanted).
- **History depth:** raise `retentionDays` 90 → ~400 + hourly rollups for > 90 d;
  Franklin cloud-history backfill (home side) — **absorbs Open item 5**.
- **Weather bar:** rolling Open-Meteo `past_days` fetch cached daily, extending the
  current fetch with `weather_code` + `is_day` (archive API only if needed).
- **Actuation: display-only v1**; **start/stop and a manual-refresh UI are
  fast-follows**.
- **Scope = exactly the 2026.Nov.07 requirements**; Messages icon 💬.
- **Session-band semantics (user, 2026-11-13): Option B — charging spans inside
  the band** (decided from the 2026-11-12 sessions investigation in the Log
  below). Zero-charge plug-ins render like other sessions (edges + lighter
  outer band). Plan in step 5b below.

### Steps

1. **Scaffold + shell** — `web/`: Vite + Svelte 5; responsive 3-tab shell (bottom nav
   with labeled icons, M3/Noph theming); portrait/landscape/desktop breakpoints; dev
   proxy → daemon; `NOTICE` file (ECharts Apache-2.0); CI gate extended (app
   build/typecheck/tests run inside `npm run check`).
   *(Branch `p2/step1-scaffold-shell` — **complete 2026-11-11**; details in the Log.)*
2. **Daemon HTTP seam + read API** — express in the daemon: `GET /api/now`,
   `GET /api/series?metric&from&to&bucket` (server-side downsampling for the 2 h–1 yr
   zoom), `GET /api/sessions`, `GET /api/messages`; bearer auth; CORS/dev mode;
   actuator kept seam-ready for the fast-follow.
3. **Now tab** — big-number EV + home SoC, brief active-session text, poll refresh,
   stale-data indicator.
4. **BSoC + Sessions chart** — ECharts dual series; `dataZoom` (vertical = zoom,
   clamped 2 h–1 yr; horizontal = scrub); session `markLine` start/end + `markArea`
   tint band; touch/hover tooltip (start/end time, EV % start→end, home %
   start→end); legend below.
   *(Branch `p2/step4-bsoc-chart` — **complete 2026-11-11**; details in the Log.)*
5. **Sessions selector** — lazy/paginated dropdown (start date + time labels);
   select → 1 s eased `dataZoom` focus on the session.
   *(Branch `p2/step5-sessions-selector` — **complete 2026-11-13**; details in
   the Log. Decisions D1–D3: selected-session readout re-homes the removed
   tooltip content; `🔄` marks open sessions in the option label; focus window
   = session span + 10 % padding each side, 2 h floor centered.)*
5b. **Session charging spans inside the band (decided Option B)** — *decision
   (user, 2026-11-13; from the 2026-11-12 sessions investigation in the Log):*
   keep session semantics unchanged (plug→unplug rows; decision engine and
   closing aggregates untouched) and render **charging intervals inside the
   band**: derive `charging_start`→`charging_stop` intervals from `events`,
   expose them on `GET /api/sessions`, and draw the plug→unplug span as a
   lighter outer band with a stronger tint over each charging interval.
   - **Zero-charge plug-ins render like other sessions** (user, 2026-11-13):
     plug/unplug edge `markLine`s as usual, lighter outer-band shading across
     the whole plug→unplug span (no inner charging tint) — reads as "plugged
     in, not charging", not "missing data". (Answers the investigation's open
     question: yes, zero-charge plug-ins still tint.)
   - API: `sessions[].charging` intervals (`startTsMs`, `endTsMs`, optional
     `energyKwh`); plug/unplug fields pass through unchanged
     (`src/api/reads.ts`).
   - Chart: nested `markArea`s in `bsocChart.ts` (lighter outer + stronger
     inner); session `markLine`s and `sessionsInWindow` unchanged.
   - Copy: charging-vs-plugged-in distinction on whatever surface step 5's
     selector/readout provides (the hover tooltip is gone — readout row is
     sample-value only; refine at implementation).
   - Micro-decisions resolved at implementation (2026-12-02): per-interval
     energy = monotonic delta of `ev_samples.charge_energy_added_kwh` over
     the span's samples — the same method as session `energyKwh`, so spans
     sum consistently with the total; an unclosed interval clamps to the
     session edge (unplug / read-time now — the band's own edge rule).
   - Not adopted: Option C's rename/hatch affordances as its own workstream
     (cheap add-on later if the tint alone under-delivers).
   - Ordering: depends only on step 2 (API) + step 4 (chart) + the landed
     Then-tab readout/interaction work — independent of steps 6–8, slotted
     after the session-UX step 5 and targeted before step 9 so live QA covers
     it. (Numbered 5b so the Log's historical step references stay valid.)
6. **System monitor + weather bar** — ±kWh area charts around a centered zero line
   (grid export ↑, grid import ↓, solar ↑, home/vehicle use ↓; kWh buckets
   integrated server-side from the sampled W columns); weather bar overlaid
   (light-dark irradiance gradient at 60% alpha, `weather_code`/`is_day` icons
   ≤ 1/hour, thinning on zoom-out, shown only when ≤ 1 week is visible, 0.5 s fade).
7. **Messages + push** — `notifications` migration + write at the notifier fanout;
   Messages list; Web Push (VAPID keys, service worker, manifest). Verify iOS-PWA
   constraints before promising parity.
   *(Execution plan recorded 2026-12-11 — split into sub-steps 7a history /
   7b Web Push; see "Step 7 execution plan" below. **7a complete
   2026-12-11 — Log entry 29; 7b complete 2026-12-20 — Log entry 30.**)*
8. **History depth** — retention + rollups + Franklin home-side backfill feeding the
   1-year zoom (the EV BSoC line starts at our own sampling — "if available" per the
   requirement). Absorbs Open item 5.
   *(Execution plan recorded 2026-12-30 — sub-steps 8a/8b; see "Step 8 execution
   plan" below. **COMPLETE 2026-12-31 — 8a Log 33, 8b Log 34; live-verified
   2027-01-01 (Log 35, wire-name fix).**)*
9. **Live validation + docs** — cross-device QA (portrait/landscape/desktop,
   gestures), load/interaction perf budget (requirements 1b priorities), README
   "Graphical UX" section, closing Log entry.

### Step 6 execution plan (recorded 2026-12-02; sub-steps 6a → 6b → 6c)

Full plan for step 6 (system monitor + weather bar), recorded before
execution so the later sub-steps can be picked up cold. One branch per
sub-step (each independently landable); `npm run check` before every commit;
a dated Log entry per sub-step. No new npm dependencies; `docs/TODO.md`
untouched.

#### What recon found already in place

- **Server-side kWh integration is done**: `SERIES_METRICS` has
  `grid_import`, `grid_export`, `solar`, `home_load` as `integrate` metrics
  (trapezoid over the W columns, sign-split/clamped) with tests
  (`tests/api/series.test.ts`) and the `docs/api.md` metric table.
- **Weather store is forecast-only**: `weather_forecasts` = 3-day vintages
  (`shortwave_radiation`, `temperature_2m` — no `weather_code`/`is_day`),
  fetched by `src/daemon/WeatherSampler.ts`. History is a new fetch path
  (already flagged under Risks).
- **Chart interaction machinery**: `ChartHandle` (window/pointer/spinner
  seam), the pure math module (`bsocChart.ts`: `clampWindow`, `zoomAt`,
  `classifyWheel`, `needsRefetch`, `fetchWindowFor`, `xTicksMs`,
  `formatXTick`…), page-agnostic `createApiLoader`, per-series readout
  toggles, cursor rule + intersection dots in `bsocChartView.ts`.
- Migrations `001`–`006` exist → the weather-history table takes `007`
  (allocated at merge time per AGENTS).

#### Interaction decision (user, 2026-12-02) — "sync zoom" toggle, default LINKED

| State | Behavior |
|---|---|
| **Linked (default)** | One shared window + one shared cursor. A gesture on **either** chart drives both; one vertical cursor drives both charts' rules/markers and both legends; one prefetch refreshes everything; session-focus `animateTo` eases both charts. |
| **Toggle → unlinked** | **No snap** — neither chart's pan/zoom changes at the moment of unlinking. From the next interaction on, each chart has its own window, own cursor, own prefetch loop, own legend cursor. |
| **Toggle → linked (re-link)** | The **system monitor snaps to the session chart's current pan+zoom** (the BSoC/sessions chart is the reference and never moves as a result of toggling). Shared cursor/prefetch resume. |

Implementation shape: `linked = $state(true)`; two window vars kept equal
while linked; re-link does `sysWin = bsocWin` + `sysView.applyWindow(bsocWin)`;
unlink is a flag flip only. **Loop guards**: view→page→other-view dispatches
compare windows for equality before re-dispatching (both directions). Toggle
state resets to *linked* on tab remount (accepted; `localStorage`
persistence is a fast-follow).

#### DRY vs duplicate (user's explicit question)

**Shared (no duplication):**

- Pure window/gesture/bucket math + tick derivation from `bsocChart.ts` —
  the system spec imports it as-is. No rename/move: the file is already the
  designated pure chart-math module (cosmetic rename = fast-follow).
- Page infrastructure: `createApiLoader`, `fetchSeries`, refresh debounce +
  preload-window logic, readout markup/CSS classes (same Svelte file),
  spinner plumbing.
- `MARGIN` values must be **identical** in both views so the two SVGs'
  x-scales pixel-align (linked cursor alignment depends on it).

**Duplicated with justification:**

- **The view shell** (`sysChartView.ts`, ~350–400 lines copied from
  `bsocChartView.ts`): SVG scaffold, clip, x-axis, pointer/wheel/pinch
  handling, cursor rule, resize/dispose/spinner. Justification: the shipped
  view is stable (harness 14/14); a generic multi-scene refactor would put
  working code at risk for uncertain payoff, and the scenes structurally
  diverge (bipolar areas + weather overlay vs bands/gap-lines/sessions).
  Consolidating the shells is an explicit fast-follow if maintenance pain
  appears.
- **Spec modules stay separate** (`buildSysSpec`): different y-model
  entirely (bipolar dynamic domain vs fixed 0–100 ladder). Only tick helpers
  are shared.

**Linked cursor without touching the shipped view** (resolved at 6a
implementation): no `setCursorTs` after all — the shared `hoverTs` state
carries the linked cursor to BOTH readouts, while each chart keeps its own
pointer-driven down-only rule + intersection markers (the shipped
semantics; `bsocChartView.ts` ends up completely untouched). Cross-chart
rule mirroring is a fast-follow if wanted.

#### Sub-step 6a — System monitor chart core (branch `p2/step6a-system-monitor`)

- **Data & loader**: new `loadSys(win, bucketMs)` fetching the 4 integrate
  metrics → `SysData = { gridImport, gridExport, solar, homeLoad, bounds }`.
  **Two loaders, one page**: existing bsoc loader untouched + a second
  `createApiLoader` for sys (toggling unlink never re-plumbs loader state;
  each chart refreshes/fails independently). Page skeleton stays gated on
  the bsoc loader; sys chart shows its own "Loading…" hint; sys refresh
  failures surface in the existing `warn` line.
- **Spec** (new `web/src/pages/sysChart.ts`, pure): `SysSpec` with
  `window/domain`, shared `xTicks`, bipolar `yTicks`, symmetric nice
  `yDomain` (±max over **shown** series via `scaleLinear().nice()`, empty →
  small fallback), four null-broken point arrays, `shown` visibility map,
  colors. `formatKwh(v)` adaptive precision (`0.05` / `1.2` / `12`) —
  unit-tested. Gap semantics: break the series where consecutive samples
  exceed the same bucket-ratio gap the EV line uses.
- **View** (new `web/src/pages/sysChartView.ts`): copied shell (§DRY) + new
  scene — bipolar y scale, **zero line** (1 px), 4 `d3-shape` `area()`
  paths with `defined()` null-breaking (fill-opacity ≈0.35 + 1.5 px
  top-edge stroke), per-series cursor **intersection markers** at the value
  point, kWh y labels, testable classes (`area-*`, `zero-line`). Same
  `MARGIN` as the BSoC view; own `SysChartHandle` (same shape —
  `bsocChartView` untouched, see the cursor note above).
- **Page** (`Then.svelte`): markup order per requirements — BSoC chart →
  readout → selector → session-readout → **sys chart + sync toggle + sys
  readout**. Shared window/cursor while linked; `applyWindow` fan-out with
  equality guards; session focus animates both; debounced `rebuildSpec` for
  both. Sys legend reuses `.readout`/`.readout-item` classes:
  `☀️ solar · ⬆ export · ⬇ import · 🏠 home` values at cursor (new
  `sysReadoutAt()` mirroring `readoutAt`, newest-sample fallback) +
  per-series toggles. Proposed colors (tweakable): solar `#f59e0b`, grid
  export `#2f9e44`, grid import `#e03131`, home load `#868e96`, zero line
  `#9aa0a6`.
- **Tests**: new `web/tests/sysChart.test.ts` (domain/ticks/null-break/
  visibility/empty/formatKwh) and `web/tests/sysChartView.test.ts`
  (area geometry above/below zero, zero line, markers, cursor rule,
  resize/dispose — mirroring `bsocView.test.ts`); `then.test.ts` gains a
  `vi.mock('../src/pages/sysChartView')` hoisted-handle twin + tests for
  linked fan-out, re-link snap, unlink no-op, sys readout at cursor, series
  toggles. Harness: second chart mounts, areas + zero line, one wheel moves
  both windows, cursor x aligns.
- Gate → commit `feat(web): system monitor chart with linked zoom` → Log.

#### Sub-step 6b — Weather history data path, no UI (branch `p2/step6b-weather-history`)

1. Migration `007-weather-history.ts` + `schema.ts` manifest entry (the
   open-time schema guard requires it):
   `weather_history(site_id, hour_ts_ms, weather_code, is_day,
   irradiance_wm2, fetched_ts_ms, UNIQUE(site_id, hour_ts_ms))` — plain
   hourly history, **not** vintages (past hours are final; upsert-idempotent).
2. `WeatherHistoryStore.ts` + row types: `upsertHours()` + `readRange(from, to)`.
3. Fetcher `src/daemon/WeatherHistory.ts` (reuses `createOpenMeteoClient`
   retry policy): **recent tail** (last ~14 days) from the forecast API with
   `past_days=14&hourly=weather_code,is_day,shortwave_radiation` (archive
   latency can blank yesterday); **older** from the archive API, requested
   in ~monthly date-range chunks purely to bound each HTTP payload —
   chunking is request batching, NOT granularity: the archive API returns
   HOURLY rows for whatever range is asked, so every `weather_history` row
   stays hourly back to `now − 1 yr` and a user zooming anywhere in the
   domain gets the same resolution as the recent tail. Idempotent upserts;
   no-home-location → skip with one-time notice (same as `WeatherSampler`).
4. Daemon task beside the weather sampler in `runDaemon.ts`: start + every
   24 h (fixed constant — no new config knob; backfill is cheap/idempotent).
5. `GET /api/weather?from&to` → `{ hours: [{ tsMs, weatherCode, isDay,
   irradianceWm2 }] }` (native hourly, no bucketing), 400 on bad params,
   span cap; `server.ts` route; `docs/api.md` section.
6. Tests: store (upsert idempotence, range read, unique), fetcher (mocked
   client: URL params, mapping, nulls, chunking), `server.test.ts`
   (shape/auth/400s); schema-pin auto-covers via the manifest.

Gate → commit `feat(api): weather history fetch + GET /api/weather` → Log.

#### Sub-step 6c — Weather bar overlay (branch `p2/step6c-weather-bar`)

- **Fetch/gating**: weather loads only while `spanOf(sysWin) ≤ 7 d`,
  padded to day boundaries with a light coverage check (refetch only when
  the visible window escapes the loaded weather bounds — plain `$state` +
  debounced effect, no third loader).
- **Spec**: `buildSysSpec` gains `weather?: { hours: [...] }` +
  `weatherVisible: boolean` (span gate) — pure, testable.
- **View**: reserved **24 px strip** at the plot top (inside the clip,
  above where areas can reach — the "buffer" from the requirements);
  **gradient** = one `<rect>` per hour (fill = irradiance → dark→light ramp,
  `fill-opacity: 0.6`); **icons** via new pure
  `web/src/pages/weatherIcons.ts` — `wmoIcon(code, isDay)` full WMO table
  with day/night variants → emoji (zero deps, matches readout style);
  **thinning** `strideHours = max(1, ceil(minSpacingPx / hourWidth))`
  (never denser than 1/hour, evenly dropped as zoom widens); **fade** =
  class toggle + `transition: opacity .5s` in `app.css` (Svelte can't style
  view-created DOM — spinner precedent).
- **Tests**: `weatherIcons` table-driven; spec gate + stride inputs; view
  rect/icon counts + hidden class >7 d; `then.test` fetch-trigger (≤7 d
  fetches, >7 d doesn't); harness scene check (strip + icons at ≤1 week,
  hidden beyond).

Gate → commit `feat(web): weather bar overlay on the system monitor` →
final Log entry.

#### Step-6 risks / open items

- **Bucket-dependent magnitudes**: values are kWh *per bucket* (bucket
  grows with zoom) — inherent to the requirement; the nice bipolar domain
  adapts, legend reads `kWh`.
- **Linked fan-out loops**: equality guards both directions, explicitly tested.
- **Request volume while linked**: 6 series + sessions per refresh on
  loopback — fine locally.
- **`Then.svelte` growth** (586 → ~750 lines): acceptable; extracting page
  logic is a fast-follow if it hurts.
- **Archive API latency** for the most recent days — the forecast-API
  `past_days` tail covers it (6b).
- Toggle UX: compact checkbox row directly above the sys chart ("Sync zoom
  with BSoC", checked by default); colors are one-constant tweaks. Weather
  bar lives on the **sys chart only**; the BSoC chart is completely
  untouched.

### Step 7 execution plan (recorded 2026-12-11; sub-steps 7a → 7b)

Full plan for step 7 (Messages history + Web Push), recorded before
execution so the sub-steps can be picked up cold. One branch per
sub-step (each independently landable), `npm run check` before every
commit, a dated Log entry per sub-step. Supersedes the jump-ahead
branch `p2/step7-messages-push` (PR #89 — reference only; never landed
and never will — audit below). All decisions user, 2026-12-11 unless
noted.

#### Recon (verified 2026-12-11)

- **On `main` today:** `GET /api/messages` is a stub (`reads.ts` returns
  `{ messages: [] }`; the `ApiMessage` shape is already pinned in
  `src/api/types.ts` + `docs/api.md`); the Messages tab is placeholder
  copy; no store, no fanout write, no push wiring.
- **The live store already carries `notifications` + `push_subscriptions`** —
  leftovers stamped by the old branch's 006 run (12 rows, all 2026-11-15;
  `user_version` has since advanced to 7 via weather-history). The existing
  `notifications.type` CHECK predates `session-released`, and the schema
  manifest checks columns, not CHECKs — so `CREATE IF NOT EXISTS` alone
  would leave a table that rejects a live event type (the old branch's
  latent bug). Migration 008 must rebuild that table (SQLite cannot ALTER
  a CHECK) and clear the stale rows.
- **daemon.log holds history but is not a store:** launchd does not rotate
  it (docs/daemon.md — manual `: >` truncation), and ~738 timestamped
  `[notify]` event lines exist since 2026-10-29. **No backfill** — history
  starts when 7a lands (decision 3).
- **Push routing moved on since the old branch** (the audit the user
  asked for): `main` now owns `routing.ts` `shouldPush` + `createPushGate`
  (the curated push stream for ntfy/Slack; `minPriority` knob removed as
  a hard error; `[evcc] <message>` titles; merged decision pushes). The
  old branch's `format.ts`/`format.test.ts` deltas would revert all of
  that — discarded; main's `notificationTitle()`/`formatNotificationEvent()`
  are used as-is.

#### Old-branch reuse map (`p2/step7-messages-push`; merge base `91f50ea`, 188 main commits since)

- **Discard:** `format.ts` + its tests (would revert the push rework);
  the `docs/TODO.md` edit (user-maintained — never touch); every
  "P2 step 7" comment (the transient-sequencing rule postdates the
  branch).
- **Reuse as-is (pure additions):** `record.ts`, `NotificationStore.ts`,
  `PushSubscriptionStore.ts`, `web/src/lib/push.ts`, `web/public/sw.js`,
  `messagesText.ts`, `generate-icons.mjs` + icons + manifest.
- **Re-splice by hand (both sides moved):** `runDaemon.ts`,
  `server.ts`, `reads.ts`, `types.ts`, `express.d.ts`,
  `migrations/index.ts`, `schema.ts` manifest + pin fixtures,
  `store/types.ts`, `index.ts`, `credentials.ts`, `web/lib/api.ts`,
  `docs/api.md`, `NOTICE`, `package.json`s, `App.test.ts`, and the
  fanout/`notify test` wiring.
- **Not reused (redesigned below):** offset paging, the single-fetch
  `Messages.svelte`, the `retentionDays` prune of notifications, the
  migration number (007 → now **008**, allocated at merge time).

#### Decisions

1. **Split — 7a history, 7b native push.** Fetching/displaying the
   notification history must stand alone; push delivery rides on top
   (neither's correctness depends on the other).
2. **Record at the fanout, before the push gate** — a row = the fanout
   dispatched the event (all priorities; the log client's granularity,
   exactly what `routing.ts`'s header reserves for "the future Messages
   tab"). Recorder + (later) the webpush client are always-on app
   channels, independent of the `notifiers` config; `evcc notify test`
   records too. Failure-throttled events never reach the fanout —
   correctly absent from history ("dispatched" semantics).
3. **Fresh start:** migration 008 clears the 12 stale rows (they
   pre-date the feature and the push-routing rework — mostly noise that
   wouldn't be pushed today); no log backfill.
4. **Cursor pagination, both directions now:** `GET /api/messages` with
   `limit` + `before=<id>` (older) or `limit` + `after=<id>` (newer),
   mutually exclusive (400 otherwise), newest-first, `{ messages,
   hasMore }` (fetch limit+1). `after` earns its keep immediately
   (pull-to-refresh + poll); a future search / append-up *scroll anchor*
   stays out of scope, but the API is already shaped for it.
5. **Virtualization = `virtua` (`virtua/svelte`), a new `web/` dep.**
   Researched 2026-12-11 against `@tanstack/svelte-virtual` (headless;
   infinite scroll is a user-land pattern; Svelte adapter is the least
   polished surface) and `@humanspeak/svelte-virtual-list` (Svelte-5-native,
   built-in load-more, but young 0.x single-vendor). virtua: MIT,
   ~3 kB gz components, peer `svelte >= 5.0`, Svelte 5 in its CI, built-in
   infinite **and bi-directional** scroll (`anchorTo` — the future
   append-up path), dynamic measured heights incl. iOS reverse-scroll
   edge cases. Measure the bundle delta at the gate and record it.
   **Measured 2026-12-11 (stash-build baseline):** `web/dist` index.js
   73,378 → 79,515 gz (**+6.1 kB gz**; 219,501 → 236,292 raw) for the
   Messages tab + virtua.
6. **Rows: 2-line body clamp + tap-to-expand** — expanded rows are
   per-row height changes, which measured dynamic heights absorb; each
   row is a real `<button>` (focus/aria) toggling its own state.
7. **New arrivals:** append silently at the top of the virtualized
   list; a floating **"N new" pill** overlays the list top when
   arrivals land away from the top. Tap the pill → smooth-scroll to top
   (reduced-motion: instant); arriving at the top — by pill tap or
   manual scroll — dismisses the pill. If insertion-while-scrolled
   shifts the viewport, compensate scrollTop by the inserted rows'
   measured height (fallback: stage arrivals until top); verify on
   device in 7a QA.
8. **Pull-to-refresh, hand-rolled** (no maintained Svelte 5 PTR lib —
   Framework7 drags in a whole framework, `pull-to-refresh-svelte` is
   Svelte 3/4-era): touch-drag down while `scrollTop === 0` → indicator
   (the shared spinner) → release past threshold → `after`-cursor
   refresh loop until caught up. Desktop keeps focus + 30 s poll; a
   visible refresh button is a step-9 QA check. The list container
   carries `data-evcc-swipe-ignore` so PTR never fights swipe-tab nav.
9. **Shared loader spinner** (user request): extract the chart preload
   spinner's visual into one source of truth — a neutral class (renamed
   from `.chart-spinner`) + a `createSpinnerEl()` factory in
   `web/src/lib/spinner.ts`, plus a `<LoaderSpinner>` Svelte component
   for page/card contexts. `chartViewCore` consumes the factory (its
   data-space anchor and the `bsocView` test selectors update in the
   same commit); the Messages tab and any future "loading" spot use the
   component.
10. **Notifications are never pruned** — tiny row volume, consistent
    with decisions/events/sessions (the old branch's `retentionDays`
    prune is not carried over).
11. **Migration `008`** (allocated at merge time): `IF NOT EXISTS`
    fresh path + conditional rebuild when the live CHECK lacks
    `session-released` + stale-row clear; `schema.ts` manifest, pin
    fixtures, and the `database.test` table list move in the same
    commit (the manifest package deal).

#### Sub-feature: session-scoped test messages (user, 2026-12-11; rides 7a + one line in 7b)

`evcc notify test` must exercise every leg — Messages-tab row, ntfy,
Slack, native push — while **never polluting managed history**: no
`notifications` row, no `daemon.log` line. Mock rows exist **only for
the current daemon session** (gone after restart, by construction —
in-memory). Public channels are fire-and-forget (ntfy/Slack keep their
own history; accepted).

- **Composition, not workarounds:** each send context composes its own
  fanout targets —

  | Context | log client | durable recorder | session buffer | ntfy/Slack | web push |
  |---|---|---|---|---|---|
  | daemon events (normal) | yes | yes | — | gated | gated |
  | `notify test` (daemon dispatch) | **no** | **no** | yes | gated | gated |
  | `notify test` fallback (daemon down) | terminal only¹ | no | n/a (no tab) | yes | yes |

  ¹ the CLI's stdout is the terminal — it can't write `daemon.log`
  today either, and the CLI already writes no store rows today.
- **Daemon owns the buffer:** `sessionTestMessages: ApiMessage[]`
  (ring, cap ~200, synthetic negative ids) held by `runDaemon`; dies
  with the daemon.
- **`POST /api/messages/test`** — bearer-authed, body
  `{ count? (1–20, default 1), note?, channels? }` where `channels` ⊆
  `{app, ntfy, slack, push}` (default = all four). Builds `count` ×
  `TestEvent` (type stays `'test'`; `note` appended to the body by the
  formatter — no schema/CHECK change ever, since nothing durable is
  written), dispatches through `createNotifierFanout` with only the
  selected targets (log client never included; the fanout's error-log
  callback collects per-leg errors into the **response**, never
  `daemon.log`), appends to the buffer, returns
  `{ ok, buffered, legs: [{ channel, ok, error? }] }`. Needs
  `express.json()` + the ambient typing in `express.d.ts`.
- **`GET /api/messages` gains `testMessages: ApiMessage[]`** — buffer
  snapshot, newest-first, additive beside the durable cursors
  (`messages`/`hasMore` stay purely store-backed).
- **CLI:** daemon-first `POST` (bearer token from the credential
  store) → print the per-leg breakdown → exit 0 iff **every requested
  leg succeeded** (the untargeted default therefore = buffered + all
  configured channels delivered — stricter than today's attempt-based
  exit; README row updated). Daemon unreachable → fall back to
  today's direct fanout (configured channels only; `--only app` with
  no daemon = hard error — the app leg *is* the daemon). 401 → loud
  warning + fallback. Flags: `--count <n>` (1–20), `--note <text>`,
  `--only <app,ntfy,slack,push>`; unknown channel → commander error;
  requested-but-unconfigured channel → error, not a silent no-op.
- **Tab:** each refresh **replaces** the client's test-row set from
  `testMessages` (daemon restart → next poll carries `[]` → rows drop
  from the open app within one cycle — the required lifetime);
  display = pure merge with the loaded durable pages by `tsMs` desc
  (stable within source); test arrivals count toward the "N new" pill
  like any other arrival.
- **Sequencing:** all of the above in 7a except the webpush leg (one
  line in the dispatcher composition when 7b lands it). QA loop:
  `evcc notify test --count 5 --only app` = silent pill test; one
  untargeted run verifies every leg end to end.

#### Sub-step 7a — Messages history: store → record → API → tab (branch `p2/step7a-messages-history`)

- **Store:** migration `008-notifications.ts` per decision 11;
  `NotificationStore.ts` (`insertNotification`,
  `recentNotifications(db, { limit, before?, after? }, siteId)` — limit
  default 100 / cap 500, cursor windows, newest-first, limit+1 →
  `hasMore`); row types in `store/types.ts`.
- **Record:** `record.ts` (title = `notificationTitle()`, body =
  `formatNotificationEvent()` — main's, unchanged) + an optional
  `record` hook on `createNotifierFanout` running **first under the
  same isolation** (a failed write logs `[notify] record failed: …`,
  never blocks delivery). `runDaemon` attaches
  `createNotificationRecorder(db)` where the fanout is built —
  **daemon only**: CLI test sends never touch the store (see the
  session-scoped test-message sub-feature below; this replaces the
  earlier "notify test passes a recorder too" idea).
- **API:** `readMessages` with cursor params (400 on junk / both
  cursors / bad limit), route in `server.ts` inside the auth-route
  loop, `MessagesResponse` gains `hasMore`, `docs/api.md` messages
  section rewritten (drop the "always empty" language; document both
  cursors). Plus the test-message sub-feature's
  `POST /api/messages/test` route + the `testMessages` field (below);
  docs cover both.
- **Web:** `virtua` dep; `Messages.svelte` rewritten over its list
  component: accumulated cursor pages merged dedupe-by-id
  (incoming-wins) in a pure module `web/src/pages/messagesList.ts`
  (merge, pill count, cursor selection — the `bsocChart.ts` no-DOM
  pattern); infinite scroll via the view's end-range callback →
  `before=<oldest>` append; 30 s poll + focus refresh via
  `after=<newest>` (pill per decision 7); rows = `formatMessageTime` +
  2-line clamp + tap-expand (decision 6); hand-rolled PTR (decision
  8); initial-load `<LoaderSpinner>` (decision 9); 401 → app token gate
  preserved (`createApiLoader` or a cursor-aware sibling);
  `MESSAGES_EMPTY` state kept.
- **Tests:** store round-trip + cursor windows + rebuild fixture
  (006-era CHECK → 008 → `session-released` accepted, stale rows gone) +
  fresh-store idempotency; record/fanout isolation; `readMessages`
  shape/400 matrix (`server.test.ts`); pure `messagesList` tests;
  component tests (page append, pill show/dismiss, expand toggle, PTR
  threshold, swipe-ignore attr) with the virtual list rendered or
  `vi.mock`ed per the chart-view precedent (ResizeObserver is already
  shimmed in `web/tests/setup.ts`); spinner extraction keeps the
  `bsocView` spinner pins green under the renamed selector; schema pin
  auto-covers the manifest.
- Gate → commits (spinner / store+record / api / tab) → dated Log entry
  replacing the 2026-11-14 stub.

#### Sub-step 7b — Web Push (branch `p2/step7b-web-push`)

**COMPLETE 2026-12-20 — seven commits off main, Log entry 30 (live device QA
pending: real push to a phone + iOS home-screen flow → step 9).** Plan as
recorded:

- **Server:** `web-push` (MPL-2.0 → `NOTICE` entry); VAPID keypair
  mint-on-first-use persisted via `credentials.ts` (re-splice + comment
  cleanup); `GET /api/push/public-key`, `POST /api/push/subscribe`
  (UNIQUE-endpoint upsert), `POST /api/push/unsubscribe` — bearer,
  400s, auth-route loop, `docs/api.md` section.
- **Client:** `notifiers/webPush.ts` — same title/body the tab shows,
  TTL 1 h, per-event `tag` (newer stop supersedes), dead endpoints
  (404/410) dropped from the store — wired into the fanout **through
  `createPushGate`** (push = the curated actionable stream, same as
  ntfy/Slack; switching to the full stream later is a one-line wrapper
  change). Always-on app channel, independent of `notifiers` config
  (decision 2), and the test-message dispatcher's `push` leg (one
  line in its target composition).
- **Web:** `sw.js`, manifest + icons, `index.html` links (reuse);
  `lib/push.ts` `PushPlatform` seam + support matrix
  (`insecure`/`unsupported`/`needs-install`/`supported`); enable card
  on the Messages tab (permission prompt strictly from a click
  handler).
- **iOS-PWA caveat (carried as verified fact):** Web Push on
  iOS/iPadOS 16.4+ only inside the Add-to-Home-Screen app; plain
  Safari-tab parity explicitly not promised (`docs/api.md` + tab
  guidance).
- Tests: client (mocked send, gate-wrapped `shouldPush` filtering,
  dead-endpoint drop), platform-fake enable flow, route tests, support
  matrix. Gate → dated Log entry.

#### Step-7 risks / open items

- **Insert-while-scrolled anchoring** (decision 7's fallback) — device
  check in 7a; named fallbacks are scrollTop compensation, then
  stage-until-top.
- **virtua under jsdom** — render-or-mock decided at implementation;
  pure paging/pill logic stays outside the component and unit-tested.
- **Bundle delta** — measure `web/dist` gz at the 7a gate and record it.
- **PTR vs swipe-nav vs chart gestures** — `data-evcc-swipe-ignore` +
  the `scrollTop === 0` gate; on-device feel in step 9.
- **Tap-expand a11y + very long failure bodies** — button semantics,
  `aria-expanded`; clamp depth 2 (agreed).
- **PR #89** stays open as reference; the human closes it once 7a/7b
  land.
- **Spinner refactor** must not perturb the chart harness (visual
  identical; one class rename swept with its tests).

### Step 8 execution plan (recorded 2026-12-30; sub-steps 8a → 8b)

Full plan for step 8 (History depth: retention + rollups + home-side energy
backfill feeding the 1-year zoom), recorded before execution so the sub-steps
can be picked up cold. One branch per sub-step (each independently landable),
`npm run check` before every commit, a dated Log entry per sub-step. Absorbs
Open item 5 (cloud-history backfill; Franklin adapter is the first
implementation of a vendor-neutral seam). **No web-app changes expected** —
the 365 d chart domain (`MAX_SPAN_MS`) and auto-bucketing already exist; this
step is store + daemon + API.

#### Recon (verified 2026-12-30)

- **Raw retention today:** `retentionDays` default 90 (`daemonConfig.ts`),
  pruned daily (`retention-prune` task) from `home_battery_samples` /
  `home_energy_counters` / `ev_samples`; sessions/events/decisions/
  notifications never pruned.
- **Series read path:** `querySeries` aggregates raw tables per request —
  per-bucket `AVG` for `ev_soc`/`battery_soc`, trapezoid kWh (15-min gap cap)
  for the six energy metrics. The auto-bucket ladder tops out at 1 d, so a
  1-year window is ~365 daily buckets per series; `AUTO_MAX_POINTS` 400 bounds
  every response. GROUP BY over a year of raw rows × 8 metrics is the latency
  problem rollups solve.
- **Chart domain:** `web MAX_SPAN_MS` = 365 d (requirement 2b: minimum zoom
  shows one year "if available, and if performant"); server range cap ~3 y.
- **Franklin history surface** (spike 2026-11-06, 10/10 probes code 200):
  `getFhpElectricData` type 3 (`startDate` = 1st of month) returns per-day
  arrays keyed by `deviceTimeArray` — `kwhSu` (solar), `kwhUtiIn`/`kwhUtiOut`
  (grid import/export), `kwhFhpChg`/`kwhFhpDi` (battery charge/discharge),
  `kwhLoad` (home load) — a 1:1 map onto the six integrate metrics, back to
  commissioning (~2025). **Correction (2027-01-01, Log 35): the real keys
  carry an `Array` suffix (`kwhSuArray`, …) — this list was the spike log's
  abbreviation and shipped as a bug once.** ≈ 1 GET per month of history.
  5-min SoC detail exists (`getFhpPowerByDay` `socArray`, 1 GET/day) — not
  needed for energy backfill.
- **Migration numbers 001–008 taken** → the rollup table takes **009**
  provisionally (allocated at merge time per AGENTS).

#### Decisions (all user, 2026-12-30 unless noted)

1. **Raw retention: `retentionDays` default 90 → 400.** Covers the 365 d chart
   domain plus margin; knob semantics unchanged (raw-sample prune horizon).
   Deploy note: existing `daemon-config.json` files were written from the old
   template and carry `"retentionDays": 90` explicitly — the reconcile pass
   never overrides present values, so the raise reaches live stores only via a
   hand edit (`npm run daemon-config:open`). README row updated.
2. **Hourly rollups, all 8 metrics, one long-format table** (migration 009):
   `series_rollups(site_id, metric, source, provider, bucket_start_ms,
   bucket_ms, value, sample_count, UNIQUE(site_id, metric, source, provider,
   bucket_start_ms))` — `value` = kWh for integrate metrics, % for avg;
   `sample_count` = rows behind an avg (re-bucketing weight). `bucket_ms` =
   3_600_000 for sampled rollups, 86_400_000 for backfill day rows.
   **`source` is a provenance class, not a vendor**: `'sample'` (our own
   sensors) vs `'backfill'` (vendor cloud history); `provider` is the vendor
   tag (e.g. `'franklinwh'`, adapter's `getName()`), pure provenance. The
   query path keys on `source` only — vendor names never enter read logic.
3. **Rollups computed from raw by `querySeries` itself** — the rollup builder
   runs the same per-hour query (`bucketMs = 3_600_000`) the API would serve,
   via an extracted `queryRawSeries` used by both. One integration definition
   forever (gap cap, clamps, sign rules ride along).
4. **Read path (`querySeries`):** `bucketMs < 3_600_000` → raw only (unchanged
   path; raw now spans 400 d); `bucketMs ≥ 3_600_000` → rollups + a raw tail
   (samples newer than the last completed rolled-up hour, on the fly) +
   backfill rows. Re-bucketing: integrate = SUM over contained rows; avg =
   `SUM(value·sample_count)/SUM(sample_count)`.
5. **Backfill rows live in the same table** (`source = 'backfill'`,
   `bucket_ms` = 1 d) — one query surface. Per output bucket, **`sample` rows
   win** over `backfill` rows when both land in it (boundary-day overlap);
   within-source rows sum/average normally. Precedence keys on the provenance
   class, so a second vendor's backfill needs zero query changes.
6. **Sub-native split:** a source row coarser than the requested bucket spreads
   evenly across the target buckets it covers (preserves energy totals; keeps
   kWh-per-bucket honest for the sys chart). Only backfill day rows hit
   this in practice (they serve the pre-sampling era).
7. **SoC lines start at our own sampling** — EV *and* home BSoC. Backfill is
   energy-only (the requirement's "if available"); Franklin's per-day
   `socArray` backfill stays out of scope.
8. **`AUTO_MAX_POINTS` stays 400** — raising it re-opens the SVG render-cost
   question the D3 migration closed (Phase A decision 3).
9. **Migration numbering:** 009 provisional — renumber at merge if another
   branch stamps 009 first (AGENTS migration rule).

#### Sub-step 8a — hourly rollups + retention raise (branch `p2/step8a-history-rollups`)

1. Migration `009-series-rollups.ts` + `schema.ts` manifest + pin fixtures +
   `database.test` table list (the manifest package deal). Row types +
   `SeriesRollupStore.ts` (`upsertRollups`, `readRollups(range, metric)`).
2. Extract `queryRawSeries` (today's raw SQL) out of `querySeries`; the rollup
   builder (`src/daemon/SeriesRollups.ts`) computes every completed hour that
   has raw samples but no rollup rows (idempotent upserts; boot backfill over
   existing raw = one pass ≈ 400 d × 24 h × 8 metrics ≈ 77k rows), then hourly
   thereafter (task beside `retention-prune`).
3. `querySeries` dual path per decision 4 (+6); empty buckets still omitted.
4. `retentionDays` default 90 → 400 (`DEFAULT_DAEMON_CONFIG`, README row).
5. Tests: rollup builder (hour boundaries, gap cap inside hours, clamps match
   raw path), re-bucketing (sum vs weighted mean), raw-tail stitch, sub-native
   split, raw-vs-rollup parity (same window at bucket ≥ 1 h agrees within
   trapezoid-boundary tolerance), prune/rollup ordering safety (prune cutoff =
   min(retention, last rolled-up hour) so raw is never deleted un-rolled).

Gate → commit `feat(store): hourly series rollups + 400-day raw retention` →
Log.

#### Sub-step 8b — history backfill seam + Franklin adapter (branch `p2/step8b-history-backfill`)

1. Proxy route `GET /history/electric?startDate=YYYY-MM-DD` in
   `python/franklin_proxy.py` — rides the spike's path (`_client._get` on
   `api-energy/electric/getFhpElectricData`, `type=3`) and returns the day
   arrays as-is (envelope unwrapped like the other routes); `py_compile` in CI
   covers syntax.
2. **Neutral history seam** (the `EVService.getChargingSchedule?()` pattern):
   `src/types/battery.ts` gains `DailyEnergyRow` (vendor-neutral day-energy
   DTO: `dayStartTsMs` + the six energy metrics as kWh) and optional
   `BatteryService.getDailyEnergyHistory?(fromDate, toDate)` — date-range
   shaped so no vendor wire quirk (Franklin's month-start `startDate`) leaks
   upward. `FranklinWHService` implements it: proxy call + the vendor mapping
   `kwhSu/kwhUtiIn/kwhUtiOut/kwhFhpChg/kwhFhpDi/kwhLoad` → the DTO's
   `solar/gridImport/gridExport/batteryCharge/batteryDischarge/homeLoad`
   (null-array days dropped; month-chunked internally). A second battery
   vendor = implement the seam; nothing downstream changes.
3. Daemon task `HistoryBackfill` (boot + every 24 h beside `WeatherHistory`,
   consuming the **service seam, not the vendor**): walk back from `now − 1 d`
   to `now − 400 d`, upsert `source='backfill'` rows (`provider` = adapter
   `getName()`, `bucket_ms` = 1 d, `bucket_start_ms` = local-midnight epoch),
   idempotent; no seam / no-home / no-auth → skip with one-time notice
   (sampler pattern).
4. Query precedence + sub-native split from decisions 5–6 land with this
   sub-step (they only matter once backfill rows exist).
5. Tests: seam contract (`DailyEnergyRow` mapping, range shape), proxy-smoke
   additions (token + envelope), Franklin adapter (parallel arrays → rows,
   null-day skip, internal month-chunking), backfill idempotence, precedence
   (`sample` row beats `backfill` in one bucket), split-evenly math.

Gate → commit `feat(api): vendor-neutral home-side energy backfill for deep
history` → Log.

#### Step-8 risks / open items

- **Existing configs keep 90 d** (decision 1 deploy note) — the deep tail is
  rollup-only until hand-edited; README documents the one-line change.
- **Trapezoid boundary drift** raw-vs-rollup (±1 pair at hour edges) — parity
  test tolerance, not equality.
- **Backfill day rows at sub-day buckets** look sparse (1 point/day) —
  correct by construction; the gap-dash rendering already handles sparseness.
- **Storage growth:** +400 d raw ≈ order 1M rows total (charts-research budget
  holds); rollups ≈ 77k rows/yr. Measure at 8a's gate and record.
- **`sessions[].charging.energyKwh`** stays computable ~4.4× longer with 400 d
  raw (side effect, no change needed).

### Fast-follows (queued, not started)

- **Start/stop actuation from the app** — endpoints + consent semantics on the seam
  kept in step 2 (the CLI's explicit-flag consent is the model).
- **Manual refresh UI** — user-triggered fetch alongside polling.
- **Drag-following page-slide animation** (requested 2026-11-13; upgrades the
  instant switch of the swipe tab navigation shipped in `feat/swipe-tab-navigation`)
  — native-app-like tab transitions where the page track follows the finger:
  - **Track:** render the tab panels in a horizontal flex track with the two
    neighbor panels beside the active one (lazy-mounted at drag start);
    `touchmove` translates the track by the drag delta (`translate3d`,
    compositor-only — requirement 1b's interaction-perf budget).
  - **Settle:** on release, complete the slide when travel/velocity clears the
    threshold (reuse `classifySwipe` for direction; velocity picks hard-fling
    vs eased settle), else snap back; 200–300 ms eased transition on an M3
    expressive easing curve. `prefers-reduced-motion: reduce` keeps the
    current instant switch.
  - **Gestural isolation:** `touch-action: pan-y` on the track so vertical
    scrolling survives; gestures starting on `data-evcc-swipe-ignore`
    (charts, nav) never drag the track — the existing ignore rule stays the
    single gate.
  - **Open micro-decisions at implementation:** rubber-band resistance vs hard
    stop at the ends (no wrap-around stands, per the shipped decision);
    neighbor panel lifecycle while offscreen (Now's polling pause, Then's
    ECharts mount/dispose cost — the current pages remount on switch and the
    drag UX may want them kept alive across the gesture).
  - Validate drag frame time on-device in step 9's QA sweep.

### Risks / notes

- Web Push + service worker need a secure context — satisfied by the Tunnel decision.
- Noph UI is young (zero-dep M3E for Svelte); fallback is hand-rolled M3 CSS.
- ECharts bundle discipline via `echarts/core`; mobile load budget enforced in step 9.
- Weather history is a new fetch path (the store is forecast-only today).
- iOS PWA push constraints — same family as the ntfy iOS caveat; verify before
  promising parity.

## D3 migration — evaluation + plan (2026-11-30; **Phases A–E COMPLETE 2026-12-01** — ECharts removed; sequencing: before P2 step 6)

> Written 2026-11-30 at the user's request: an evaluation of switching the web app's
> charting from ECharts to D3, plus a phased migration plan. The user intends to
> delegate execution to subagents using the **Kickoff prompt** at the end of this
> section — tee it up in a later pass; nothing here has been executed yet.
> Do not start this work without the user re-confirming (it supersedes nothing in
> P2 until then).

### Why (user's rationale, 2026-11-30)

ECharts may not have been the best choice on three axes: **flexibility/customizability**,
**bundle size**, and **animation**. The workplan log backs the first point — a trail of
ECharts fights: `convertFromPixel` NaN in v6 (cursor-anchor zoom silently broken),
no `{coords}` markLine item form, `customValues` tick hacks to defeat nice-tick
interleave, zrender-level listener workarounds, `dataZoom` batch payload parsing.

### Current-state facts (verified 2026-11-30)

- ECharts 6.1 is seamed into exactly two files: `web/src/pages/bsocChartView.ts`
  (385 lines, sole runtime import, implements the `ChartHandle` interface) and
  `web/src/pages/bsocChart.ts` (639 lines pure; only `buildBsocOption` ~130 lines is
  ECharts-shaped — window math, tick ladder, readout, gap detection are
  renderer-agnostic). `Then.svelte` talks only to `ChartHandle`; `then.test.ts`
  mocks the view. **This seam contains the migration blast radius.**
- Built bundle: 648 kB raw / 218 kB gz (`web/dist/assets/index-*.js`).
- ECharts' share of that: **est. ~130–180 kB gz** (charts-research: 359 kB full, ~half
  via `echarts/core`) — *must be measured in Phase A; the estimate is the go/no-go basis*.
- D3 subset we'd actually ship (`d3-scale` 17.2 kB gz, `d3-shape` 8.3, `d3-zoom` 17.2,
  plus `d3-selection`, `d3-transition`, `d3-axis`, `d3-array`): **est. ~40–60 kB gz**
  (Bundlephobia, 2026-11-30). Realistic saving: **~100 kB gz ≈ 40–50% of the bundle**.
- Tests: `web/tests/bsoc.test.ts` (835 lines) pins pure logic (~600 lines survive
  untouched; the `buildBsocOption` block ~226 lines needs retargeting to the spec).

### Pros / cons of switching

**Pros**
1. **Control/customizability** — every ECharts fight becomes code we own; the custom
   tick ladder, cursor rule, dashed gap extensions, and nested session bands stop
   negotiating with an opinionated API.
2. **Testability** — canvas-only today means jsdom never inits the chart
   (`createChart` returns null; the view has never been unit-tested; behavior is
   verified via throwaway headless-Chrome scripts). An SVG renderer is DOM → jsdom-
   testable (avoid `getBBox`, which jsdom lacks — pass measured sizes in).
3. **Theming/animation** — SVG is CSS-styleable (fits the `currentColor` theme
   pattern); the 1 s eased window transition is already hand-rolled
   (`startTransition` in `sessionsSelector.ts`, reusable as-is); the future weather-bar
   0.5 s fade becomes a CSS transition.
4. **Upcoming custom charts are D3's home turf** — P2 step 6's system-monitor ±kWh
   area chart (centered zero line) and weather bar (irradiance gradient, icon layer,
   zoom-dependent thinning, fade) are bespoke composites; in ECharts each needs
   custom-series/render-API fights.
5. **Simpler debugging** — real DOM/SVG in devtools vs zrender's canvas abstraction.

**Cons / costs**
1. **D3 is not a chart library** — we own axes (hard part already exists:
   `xTicksMs`/`xTickStepMs`), hit-testing, resize; the 385-line view becomes ~450–600
   lines of owned code. (Legend is already static HTML; tooltip already removed in
   favor of the static readout.)
2. **Gesture parity is the real risk** — ECharts `dataZoom` gives pinch + mouse-drag
   free. With D3: either (a) `d3-zoom`, whose default wheel semantics don't match our
   direction-aware rule (vertical = cursor-anchored zoom, horizontal = scrub) so it
   needs heavy customization anyway, or (b) keep the tested pure
   `classifyWheel`/`zoomAt`/`panBy` and hand-roll two-pointer pinch (~100–150 lines).
   **Plan recommends (b).** Device feel is step-9 QA risk regardless.
3. **Renderer decision** — canvas keeps perf characteristics but loses jsdom
   testability and we own the render loop + DPR + hit-tests; **SVG + per-pixel
   min/max decimation** (recommended) keeps paths at ~2×width points and gains
   testability, but we write the decimation (ECharts' `sampling: 'lttb'` came free)
   and must watch 1-year-zoom density after step 8's history work.
4. **`buildBsocOption` + its ~226 test lines get rewritten** (as a spec builder).
5. **Animation is a weak argument *for* switching** — most ECharts animations are
   already disabled and the one transition that matters is already hand-rolled.
6. **ECharts strengths given up:** declarative docs, free pinch/drag, free series
   transitions, built-in large-data sampling.

**Alternatives acknowledged:** `docs/charts-research.md` originally recommended
**uPlot** (21 kB gz, MIT) — captures most of the bundle win with less code than D3,
but less customizability for step 6's bespoke charts and its own zoom semantics still
need adapting. **If bundle size alone were the goal, uPlot is cheaper; D3 is the pick
because customizability is the primary goal** (user's framing, 2026-11-30).

**Verdict: switch — well-timed** because (a) the view seam contains the blast radius,
(b) two bespoke charts are coming where ECharts fights us, (c) it likely halves the JS
bundle. Main costs: gesture-polish risk and ~4–5 days. **Sequence before P2 step 6** so
the system-monitor/weather chart is built once, natively.

### Phases (A–E; ~4–5 days total; Phase B independently shippable)

**Phase A — spike & measurement (½ day, no product code)**
1. Measure ECharts' actual share of `web/dist` (vite build with the chart module
   stubbed out, or rollup output analysis) — turns the ~100 kB estimate into a fact.
2. D3 prototype on a scratch branch: one line series + time scale + custom ticks +
   wheel zoom on SVG, importing only the modules we'd ship; measure gzipped delta.
3. Decide: SVG (recommended) vs canvas; gesture strategy — hand-rolled pinch over
   existing `classifyWheel` (recommended) vs `d3-zoom` with custom wheel filter; and
   the decimation approach (per-pixel min/max buckets recommended).
4. **Go/no-go** against measured numbers. If no-go: stop, record findings here.

**Phase B — renderer-agnostic spec extraction (½–1 day; ECharts still shipping)**
- Refactor `buildBsocOption` → pure `buildBsocSpec(...)` returning a renderer-neutral
  scene description (series points + gap segments, tick positions/labels, session
  lines/bands, colors, window) + thin `specToEcharts(spec)` adapter.
- Retarget the `buildBsocOption` test block to pin the spec (semantics unchanged;
  ECharts keeps rendering). Independently shippable; de-risks everything after.

**Phase C — D3 view behind `ChartHandle` (1.5–2.5 days; branch not yet wired)**
- New `bsocChartView.ts` consuming the spec: `d3-scale` (time + linear),
  `d3-shape` line/area, SVG axes from spec ticks, session bands/markers, cursor rule
  + intersection dots, hover/touch readout wiring, `ResizeObserver` → `resize()`,
  `dispose()` teardown.
- Keep the `ChartHandle` surface unchanged (`setSpec`/`applyWindow`/`animateTo`/
  `onDataZoom`/`onPointerMove`/`pixelToTs`/`width`/`resize`/`dispose`) so
  `Then.svelte` needs only an import/type touch.
- Gestures: reuse `classifyWheel`/`zoomAt`/`panBy`/`zoomFactorFor`/`panMsFor`
  verbatim; add drag-scrub + two-pointer pinch against `pixelToTs`; enforce the 2 h–1 y
  clamp; keep the capture-phase `preventDefault` guard already in `Then.svelte`.
- Keep `startTransition` for `animateTo` (reduced-motion path already handled).
- **Parity checklist (each item acceptance-tested):** dual lines + null-gap breaks +
  dashed edge extensions; nested session outer/inner bands; session edge-line
  visibility rule; custom x calendar ticks + 0–100 % y ticks with edge margins;
  direction-aware wheel zoom/scrub with cursor anchor; pinch/drag; series toggle
  flags; static legend/readout row; lazy-refetch event flow; resize; no dispose leaks.

**Phase D — swap + test migration (1 day)**
- Wire `Then.svelte` to the D3 view; port `then.test.ts`'s mock shape if the handle
  signature changed.
- Port the spec tests; **add new jsdom render tests** for what was previously
  untestable (SVG structure, tick placement, band geometry — no `getBBox`).
- Re-run the headless-Chrome interaction suite from the step-4 log (wheel/zoom/
  cursor-anchor/refetch checks).

**Phase E — remove ECharts + housekeeping (½ day)**
- `npm uninstall echarts` in `web/`; add the D3 module set.
- Update `NOTICE` (drop Apache ECharts entry; add D3 — ISC license), the AGENTS.md
  web/ bullet, `docs/charts-research.md` addendum with measured before/after sizes,
  and a workplan Log entry. **Do not touch `docs/TODO.md`** (user-maintained — leave
  the "Consider dropping echarts in favor of d3?" item to the user).
- Gate: `npm run check` green; record final bundle size; note perf/feel items for
  step-9 device QA.

### Phase A results (measured 2026-12-01; branches `spike/d3-phase-a` + `docs/d3-phase-a-results`)

**Bundle measurements** (vite production build, `gzip -9` over `web/dist/assets/index-*.js`):

| Build | raw | gz |
|---|---|---|
| Baseline (`main`) | 648,761 | 218,033 |
| All `echarts/*` aliased to a stub, rest unchanged | 120,753 | 42,419 |
| **ECharts' share (diff)** | **528,008** | **175,614 = 80.5 % of the bundle** |
| D3 spike (`d3-scale/shape/selection/axis`, ECharts out) | 185,082 | 63,068 |
| Spike + `d3-zoom` + `d3-transition` (rejected alternative, measured) | 212,981 | 71,831 |

- ⚠️ **Flagged deviation (favorable):** the plan estimated a realistic saving of
  ~100 kB gz (40–50 %); measured is **−154,965 gz = −71 %** (218,033 → 63,068) —
  **55 kB gz better than the estimate**, beyond the ±30 kB materiality threshold.
  Cause: ECharts sat at the top of its estimate (175.6 kB vs 130–180) while the
  D3 module set came in far below its estimate (20.6 kB gz for the four modules +
  the view-code swap vs the 40–60 kB estimate). Baseline reproduced the plan's
  648 kB raw / 218 kB gz exactly.

**Spike** (`spike/d3-phase-a`, throwaway — **not for landing**): `bsocChartView.ts`
rewritten over the four d3 modules only — dual SVG line paths (null-breaks via
`.defined()`), the real `xTicksMs`/`formatXTick` calendar ticks through
`axisBottom.tickValues`, 0–100 % y ticks, `pixelToTs` = `scale.invert` (so
cursor-anchored wheel zoom works through `Then.svelte`'s unchanged
`classifyWheel`/`zoomAt`/`panBy` path), `animateTo` on the existing hand-rolled
`startTransition`. `npm run check` green on the spike: root **1184 passed /
2 skipped**, web **152/152** (incl. 2 new spike tests: SVG/tick render +
cursor-anchor holds across a zoom), svelte-check 0/0. Out of spike scope (Phase C
parity items): session bands/edge lines, dashed EV-gap segments, cursor rule +
intersection dots, touch readout, pinch/drag gestures.

**Decisions (Phase A step 3):**
1. **SVG — confirmed** (renders and unit-tests in jsdom, impossible with canvas
   ECharts). **Per-pixel min/max decimation — revised to "not needed yet":**
   `fetchSeries` never sends `bucket`, so the server auto-buckets every window to
   ≤400 points (`AUTO_MAX_POINTS`; a 1-year window arrives as ~365 daily
   points/series), and today's ECharts option never used `sampling` either —
   parity needs no client decimation. Keep per-pixel min/max as the named
   contingency **only if step 8 raises `AUTO_MAX_POINTS` or the client starts
   sending explicit buckets**; it remains the recommended approach then (O(n),
   preserves spikes).
2. **Hand-rolled pinch over `d3-zoom` — confirmed**, but not for size reasons:
   `d3-zoom`+`d3-transition` measured only +8.8 kB gz. The architectural reasons
   hold: d3-zoom's default wheel semantics don't match the direction-aware
   vertical-zoom/horizontal-scrub rule (a custom filter either way), it would
   duplicate window state `Then.svelte` already owns, and `d3-transition` is
   redundant with the hand-rolled `startTransition` the spike reused verbatim.
   The wheel path already lives renderer-agnostically in `Then.svelte` — the
   spike needed zero changes there.
3. **1-year zoom density — resolved:** bounded server-side at ≤400 points/series
   regardless of history depth; the risk reduces to "step 8 must not raise
   `AUTO_MAX_POINTS` without re-checking SVG render cost."

**Recommendation: GO.** ECharts is 80.5 % of the bundle (175.6 kB gz); the
measured D3 replacement lands the whole app at **63 kB gz (−71 %)**, the seam
held in the spike with `ChartHandle`/`Then.svelte` untouched, and the jsdom
tests prove the testability argument. Touch pinch/drag feel remains the step-9
device-QA risk as planned. Phase B (spec extraction, ECharts still shipping) can
start on the user's explicit go.

### Phase B results (done 2026-12-01; branch `d3/phase-b-spec`, stacked on the Phase A docs commit)

Renderer-agnostic spec extraction, ECharts still shipping — executed as planned:

- **`buildBsocSpec(data, visible, domain, nowMs, widthPx, shown) → BsocSpec`**:
  `window` (visible + DOMAIN), `xTicks` (epoch ms + baked `formatXTick` labels),
  `yTicks` (0–100 % at 25 % steps), `series.ev` (null-broken solid runs +
  dashed gap segments) / `series.home`, `bands` (plug→unplug, open → now),
  `edgeLines` (empty past a week's span), `colors`. A hidden series keeps its
  slot with emptied points/dashes (same semantics as the option).
- **`specToEcharts(spec)`** reproduces the historical option field-for-field;
  **`buildBsocOption` is now the one-line composition** (`specToEcharts
  (buildBsocSpec(...))`) — `Then.svelte`, the `ChartHandle` seam, and ECharts
  rendering untouched. Bundle ~unchanged: 218,137 gz vs 218,033 (+104 B).
- **Tests retargeted** (`web/tests/bsoc.test.ts`, block 14 → 16 tests, file
  80 → 82): 11 pin the spec; a **golden** pins the full adapter output
  field-for-field (fixture: partial window, EV gap, closed + open sessions);
  4 ECharts-specific tests kept (dataZoom clamps + percent mapping, formatter
  wiring, legend/tooltip absence).
- Gate: `npm run check` green — root **1184 passed / 2 skipped**, web
  **152/152**, svelte-check 0/0. Phase C (D3 view behind `ChartHandle`)
  not started — awaiting the user's go.

### Phase C results (done 2026-12-01; branch `d3/phase-c-view`, stacked on main)

D3 view wired behind the unchanged `ChartHandle` seam — ECharts is out of the
runtime bundle:

- **`bsocChartView.ts` rewritten over `d3-scale`/`d3-shape`/`d3-selection`/
  `d3-axis`** (~490 lines): `setSpec(spec: BsocSpec)` replaces `setOption`
  (window rides in the spec); SVG lines with null-breaks, dashed EV segments +
  session edge lines under a clip-path, session band rects, `d3-axis` from the
  spec's baked tick labels (visible-window filtered, as ECharts clipped
  `customValues`); HTML down-only cursor rule + intersection dots (no
  `getBBox` — jsdom-testable). Gestures: wheel path untouched in
  `Then.svelte`; **new** mouse drag-scrub, single-finger touch scrub (with the
  ported `touchReadout` pin/freeze/reset), and two-pointer pinch
  (`zoomAt` anchored at the midpoint timestamp — 2 h–1 yr clamps free);
  non-passive `touchmove` + `preventDefault` replaces zrender's gesture
  consumption. `animateTo` keeps `startTransition`; `resize()` clears the
  rule; `dispose()` removes every listener/node.
- **`Then.svelte` minimal touch:** `buildBsocSpec` + `view.setSpec(...)`,
  `rebuildOption` → `rebuildSpec`, dead `createChart` null branch dropped,
  stale ECharts comments updated. Wheel/readout/refetch/`specKey` guard
  unchanged.
- **Kept until Phase E:** `buildBsocOption`/`specToEcharts` + the adapter
  golden (unused by the app, tree-shaken from the bundle).
- **Bundle: 188,064 raw / 64,041 gz — −153,992 gz (−70.6 %)** vs the 218,033
  baseline; no echarts/zrender markers (spike was 63,068 gz — +1 kB for
  pinch/drag/band code).
- **Tests:** `then.test.ts` mock ported to `setSpec`; new
  `web/tests/bsocView.test.ts` (3 smoke tests: scene render incl. ticks/band/
  dashes, cursor anchor holds through `zoomAt`→`applyWindow`, scale
  re-domains on pan). Gate green — root **1183 passed / 3 skipped**
  (`tesla-command-proxy` self-skips in this env; root code untouched),
  web **155/155**, svelte-check 0/0.
- **Parity checklist note:** "nested session outer/inner bands" is P2
  **step 5b**, not shipped (no `sessions[].charging` on the API yet) — Phase C
  renders today's single band; `BsocSpec.bands` stays additive for step 5b.
- **Next: Phase D** — parity render suite (SVG structure, tick placement, band
  geometry, no `getBBox`) + rebuilt headless-Chrome interaction checks
  (the step-4 harness was throwaway and must be recreated).

### Phase D results (done 2026-12-01; branch `d3/phase-d-e`)

Test migration + acceptance — the shipped chart is now pinned from jsdom to
real Chrome:

- **jsdom parity render tests** (`web/tests/bsocView.test.ts`, 6 → **14**;
  web total **166**): band geometry in plot coordinates, the ≤1-week edge-line
  rule at render level, null-break subpaths + dashed bridges, hidden-series
  empty path, x-tick placement inside the plot with the baked labels, resize
  re-render, `animateTo(…, 0)` immediate apply, and dispose teardown (svg +
  rule/dots removed; element **and** window listeners silent afterward). No
  `getBBox` anywhere — jsdom-safe by construction.
- **Headless-Chrome interaction suite — 13/13 in real Chrome** (step-4
  precedent: throwaway harness `/tmp/evcc-d3-harness/harness.mjs`, raw CDP
  over Node's global WebSocket + in-process static server with mocked `/api`
  and a planted 3 h EV data hole — **not landed**):
  1. SVG scene renders (4 paths, ticks, band tint, edge line)
  2. EV line splits over the 3 h hole with dashed bridges (2 runs + 2 dashes)
  3. hover pins the readout to the sample under the cursor
  4. wheel zoom-in ×1.25 measured exactly (21.6 h → 17.3 h)
  5. cursor anchor: the timestamp under the wheel pixel is unchanged across
     the zoom
  6. horizontal wheel scrubs (left edge −4.0 h) with the span stable
  7. zoom-out past the loaded bounds refetches (+2 requests) then goes quiet
     (loop-freedom)
  8. deep zoom-in triggers the coarseness refetch (3.9 h narrow fetch), quiet
  9. readout tap toggles a series off and back on
  10. two-finger pinch zooms, readout freezes mid-pinch, resets on release —
      and the span clamps at the 2 h floor (the harness's first run missed
      the clamp; the floor itself worked as designed)
  11. resize re-sizes the SVG to the chart box (1152 → 872 px)
  12. tab round-trip disposes and remounts exactly one chart (1 svg + 3
      overlays — no leaks)
  13. zero page/console errors across the whole run
- **Parity-checklist disposition:** every shipped item is covered by jsdom
  (structure/geometry) or headless Chrome (interaction); the step-4 suite's
  ECharts-root-cause probes (wheel zrender stop, `convertFromPixel` NaN) are
  obsolete by construction. "Nested session outer/inner bands" stays deferred
  to P2 step 5b (API not shipped).
- Gate: `npm run check` green — root **1184 passed / 3 skipped**, web
  **166/166**, svelte-check 0/0.

### Phase E results (done 2026-12-01; branch `d3/phase-d-e`)

ECharts removed + housekeeping — **Phases A–E complete:**

- **`npm uninstall -w evcc-web echarts`** — zero `echarts` references remain
  anywhere under `web/` (source, tests, package.json). The adapter
  (`buildBsocOption`/`specToEcharts`) and its dataZoom-era helpers
  (`windowToPercent`/`percentToWindow`, the series-name constants) went with
  their tests: **−422 lines**, web tests 166 → **159**. The `BsocSpec` doc no
  longer mentions ECharts.
- **Attributions:** `NOTICE` — the Apache ECharts entry is replaced by
  **D3/ISC** (the four shipped modules); `AGENTS.md`'s web bullet now says the
  Then chart is hand-rolled SVG over four D3 modules and its NOTICE bullet
  points at D3/ISC; `docs/charts-research.md` gains an addendum with the
  measured before/after table and the accepted trade-offs (canvas perf
  headroom given up; the API's auto-bucket made client decimation moot;
  customizability — the primary criterion — beat uPlot's smaller floor).
- **Final bundle: 188,581 raw / 64,284 gz vs the 218,033 gz baseline =
  −153,749 gz (−70.5 %)**, zero `echarts`/`zrender` markers. Byte-identical to
  the pre-E build (the adapter was already tree-shaken from the runtime
  bundle — only tests/package.json changed in E).
- `docs/TODO.md` untouched, per plan — the user's "Consider dropping echarts
  in favor of d3?" item can now be ticked by the user.
- **For step-9 device QA:** pinch/drag feel (inertia/anchoring — the least
  testable part), tick density/labels on real screens, touch-readout
  pin/freeze/reset cadence, wheel-scrub direction feel, and general
  load/interaction perf at 64 kB gz.
- Gate: `npm run check` green — root **1184 passed / 3 skipped**, web
  **159/159**, svelte-check 0/0.

### Risks to watch

- **Touch gesture feel** (pinch inertia/anchoring) is the least testable part —
  budget real-device time in step 9 regardless.
- **1-year zoom density** after step 8's history work — decimation strategy must be
  decided in Phase A, not discovered in QA.
- **Sequencing:** do this **before P2 step 6** — after that chart lands in ECharts,
  migration cost roughly doubles.

### Kickoff prompt (for delegating execution to subagents)

> Copy everything inside the quote block below as the starting prompt for a fresh
> agent/subagent session. It assumes the evaluation above lives in this file.

```
You are executing the ECharts → D3 migration planned in workplan.md ("D3 migration —
evaluation + plan" section, dated 2026-11-30). Read that section FIRST — it is the
spec: current-state facts, pros/cons, phases A–E, parity checklist, and risks. Also
read docs/charts-research.md (original library research) and skim workplan.md's P2
step-4/5 log entries for the ECharts friction history and the headless-Chrome
verification approach used previously.

Repo: /Users/ericsoco/Documents/lab/code/ev-charge-coordinator (git workflow: one
local branch per work item, local commits for logical chunks, never push to remote).

Your job: run Phase A (spike & measurement) and report back with a go/no-go
recommendation. Do NOT proceed to Phase B without the user's explicit go.

Phase A steps:
1. Measure ECharts' actual gzipped share of web/dist (e.g. build with
   web/src/pages/bsocChartView.ts stubbed out, diff the gzip sizes; or use rollup
   output analysis). Report exact numbers.
2. Build a throwaway D3 prototype (scratch branch or /tmp — do not land product
   code): one SVG line series with a d3-scale time axis, our custom tick approach
   (mirror web/src/pages/bsocChart.ts xTicksMs), and cursor-anchored wheel zoom.
   Import ONLY the modules the real migration would ship (d3-scale, d3-shape,
   d3-selection, d3-axis, d3-transition, d3-zoom or hand-rolled pinch — decide).
   Report the gzipped bundle delta vs today's 218 kB gz.
3. Confirm or revise the three Phase-A decisions recorded in the plan: SVG +
   per-pixel min/max decimation (recommended), hand-rolled pinch over existing
   classifyWheel (recommended), and the decimation approach for 1-year zoom density.
4. Update the plan section in workplan.md with measured numbers + your
   recommendation, commit locally, and stop for user review.

Constraints: run `npm run check` before any commit that lands; keep inline comments
succinct; do not edit docs/TODO.md; do not touch P2 step 6; if any measured number
contradicts the plan's estimates materially (±30 kB gz), flag it prominently rather
than glossing.

Parallelization note for the delegating user: Phase A steps 1 and 2 are independent
and can run as two parallel subagents; step 3 depends on both. Phase B can start in
parallel with the user's go/no-go review only if the user opts in (it is
ECharts-preserving and independently shippable). Phases C→E are strictly sequential.
```

## Log

<!-- Append dated entries below after each Act response, per AGENTS.md. -->

### 2027-01-01 (36) — sys chart: y-domain pinned by stale coarse-bucket peaks → slim band on zoom (branch `fix/sys-chart-y-domain-visible`)

User report: zooming the system chart often left the marks rendered in a
slim band around the zero line instead of filling the plot (repros: session
10-30 20:02 → 10-30 09:24 selection; repeated pinch-zoom at Dec 21 while the
y axis stayed at ±1.5 kWh) — the same symptom as TODO's "zooming in causes
domain to grow" note. Gate green (root **1308 passed / 2 skipped**, web
**359/359**, svelte-check 0/0, e2e **3/3**). Commit `sys chart: derive
y-domain from the visible window, not the whole cache`.

- **Root cause:** `buildSysSpec` accumulated `maxAbs` (the bipolar
  `yDomain`) over **every point in the merged session cache**. The six
  series are `integrate` metrics — kWh **per bucket** — and `Then.svelte`
  pins the bucket to the visible span's rung (`autoBucketMs`), so zooming
  in refetches finer buckets with proportionally smaller values. The cache
  punches only the fresh ±3-span window through older chunks
  (`dataCache.push`), so coarse peaks from earlier wide fetches stay loaded
  forever and pin the axis: after a zoom the drawn fine-bucket points are
  2–5× smaller than the stale domain → slim band; each pinch shrinks them
  again while the labels never move.
- **Fix** (`web/src/pages/sysChart.ts`): accumulate `maxAbs` only over
  points inside the `visible` window — exactly what the x clip can render
  (the clip bounds map 1:1 to `[win.from, win.to]`), so domain and marks
  always come from the same points at the same resolution and the chart
  fills the plot height at every rung (including mid-transition and after a
  failed refetch).
- **Trade-off:** y-axis labels now re-scale with the visible data (300 ms
  spec debounce) instead of staying frozen at the cache-global max — a
  truly constant domain needs rung-independent units (the open kW-vs-kWh
  question in TODO), deliberately left out of scope here.
- **Tests:** web **359** (+1: a stale 50-unit peak outside the view must
  not pin the domain; the visible peak governs; an empty window falls back
  to ±1).

### 2027-01-01 (35) — step 8b live bug: Franklin history field names carry an `Array` suffix (branch `p2/step8b-history-backfill`)

First live run of the 8b backfill came back empty — diagnosed against the
user's running system and fixed; gate green (root **1308 passed / 2
skipped**, web **358/358**, e2e **3/3**). Commit `fix(services): use
Franklin's real Array-suffixed history field names`.

- **Symptom:** boot ran `series-rollup` fine (9591 hourly rows) but the
  store got **0** `backfill` rows and **no log line** at all — while
  `daemon.log` showed 14 × `GET /history/electric` answering 200 in ~1 s.
- **Root cause:** the real payload keys are `kwhSuArray`, `kwhUtiInArray`,
  `kwhUtiOutArray`, `kwhFhpChgArray`, `kwhFhpDiArray`, `kwhLoadArray` —
  every metric column carries an **`Array` suffix**. The 2026-11-06 spike
  log (workplan-history) recorded them without it, the step-8 plan copied
  that, the adapter + its tests encoded the same wrong names (tests written
  from the plan can't catch a wrong plan), and `payload.kwhSu` was
  `undefined` → every day classified as an "all-null day" → seam returned
  `[]` → a bare `if (days.length === 0) return;` swallowed it.
- **Fix:** six field names corrected (comment pins the live verification
  date); **shape guard** in `mapHistoryMonth` — a payload with days but
  none of the six arrays now THROWS (keys listed) instead of degrading to
  zero rows; **loud empty fetch** — `history-backfill: no days returned for
  … — check Franklin history` always logs; test fixtures moved to the real
  names (incl. the proxy-smoke fake), + shape-mismatch and empty-log tests.
- **Live verification after `daemon restart` (19:13):**
  `history-backfill upserted 2400 daily rows (2025-11-27 → 2026-12-31,
  provider FranklinWH aPower)` = 400 d × 6 metrics (Franklin data reaches
  the full horizon — commissioning predates it); store shows `backfill`
  daily rows alongside the 9591 `sample` hourly rows.
  `/api/series?metric=solar` over 1 y @ 1 d → **367 points**, deep
  pre-sampling day 2026-03-15 = **29.1 kWh backfill-served**, last 75 d all
  present (sample-served); `battery_soc` over 1 y → 64 points starting
  **2026-10-21** (SoC depth unchanged, decision 7). App check queued for the
  user (Then tab at max zoom).
- **Lesson recorded:** a plan-recon field list is a claim, not ground truth
  — the fixture that pins a vendor wire shape must be captured from the
  live response (now done via the shape guard + verified names).

### 2026-12-31 (34) — P2 step 8b complete: history backfill seam + Franklin adapter → **step 8 DONE** (branch `p2/step8b-history-backfill`, stacked on 8a)

Executed the recorded 8b plan; gate green — root **1307 passed / 2 skipped**,
web **358/358**, e2e **3/3**, proxy-smoke **13/13**, `py_compile` clean.
Commit `feat(api): vendor-neutral home-side energy backfill for deep
history`. What landed:

- **Proxy route:** `GET /history/electric?startDate=YYYY-MM-DD` in
  `franklin_proxy.py` — rides `_client._get` on
  `api-energy/electric/getFhpElectricData` with `type=3` through `run_read`
  (retries), returns the envelope's `result` unwrapped (day arrays as-is;
  `result: null` → JSON null body), 400s a malformed `startDate`, and raises
  loudly on a non-200 envelope code (500 with details) instead of silently
  reading an error as "no data". The month-start quirk stays in the service
  (route only validates + passes through).
- **Seam:** `DailyEnergyRow` (six energy metrics + local-midnight
  `dayStartTsMs`, kWh — energy only, never SoC per decision 7) and optional
  `BatteryService.getDailyEnergyHistory?(fromDate, toDate)` — date-range
  shaped so no Franklin wire detail leaks upward (the
  `EVService.getChargingSchedule?()` pattern).
- **Adapter:** `FranklinWHService.getDailyEnergyHistory` month-chunks
  internally (one GET per month, ~14 for the horizon), filters to the
  requested inclusive range; pure exported `parseHistoryDay` (YYYY-MM-DD →
  local midnight; epoch/ISO accepted defensively) and `mapHistoryMonth`
  (parallel arrays → DTO; all-null days dropped, partial days 0-filled).
- **`HistoryBackfill` task** (`src/daemon/HistoryBackfill.ts`): boot + 24 h
  (fixed constant), range `[now−400d, now−1d]` as local dates, six
  `source='backfill'` rows per day (`bucket_ms` 1 d, `provider =
  adapter.getName()`), idempotent upserts; consumes the **seam only** —
  skip with one-time notice when the battery service is absent, seam-less,
  or unauthenticated (sampler pattern).
- **Query precedence (decision 5)** landed here as planned: the read path
  keeps a per-provenance-class map — `sample` rows + raw tail win per output
  bucket; backfill fills only buckets sampling never touched (pre-sampling
  era **and** intra-day gaps). (Sub-native split had already landed in 8a.)
- **Tests:** seam/mapping/range/chunking (`franklin-history.test.ts`),
  task idempotence + range shape + skip matrix (`history-backfill.test.ts`),
  precedence + split (`series-rollups.test.ts`), proxy token/envelope/400/500
  contract via Flask test client + no-token fetch (`proxy-smoke.test.ts`,
  11 → 13), run-daemon task count 6 → 7.
- **Interpretation flagged:** the plan's "no-home" skip condition — home
  location is not a dependency of Franklin cloud energy history (unlike the
  weather fetcher), so the implemented skip set is *no service / no seam /
  no auth*; no home-location gate added.
- **Open item 5 (Phase-1 carryover) is now fully absorbed and closed.**
- **For step 9 QA:** first live run happens at the next daemon boot — expect
  `[daemon] history-backfill upserted N daily rows (…)` in daemon.log and
  backfill-tinted deep history on the Then chart; a live route probe against
  the real account is the remaining verification.

Next: step 9 — live validation + docs.

### 2026-12-31 (33) — P2 step 8a complete: hourly rollups + 400-day raw retention (branch `p2/step8a-history-rollups`)

Executed the recorded 8a plan; gate green — root **1290 passed / 2 skipped**,
web **358/358**, e2e **3/3**. Commit `feat(store): hourly series rollups +
400-day raw retention`. What landed, and the implementation calls the plan
left open:

- **Store:** migration `009-series-rollups.ts` (long-format table + range
  index; `source` CHECK pins the provenance classes), `SeriesRollupStore`
  (`upsertRollups` / `readRollups` overlap-scan / `lastRolledHourMs`), the
  manifest-package deal (schema pin fixtures + read pin + source CHECK pin +
  `database.test` table list). `upsertRollups` joins an outer transaction via
  `db.isTransaction`, so the builder's whole pass commits atomically — no
  per-metric partial state is ever observable.
- **Read path:** `queryRawSeries` extracted (now returns bucket + value +
  row weight; avg/integrate both `COUNT`); `querySeries` gates on
  `bucketMs ≥ 1 h AND bucketMs % 1 h == 0` → `queryRollupSeries` (overlap
  scan → re-bucket: integrate SUM, avg sample-count-weighted, coarser rows
  split evenly across covered buckets — decision 6 landed here since its
  test called for it) + raw tail from `lastRolled + 1 h`; everything else
  (sub-hour, non-hour-aligned explicit buckets like 90 m) stays raw.
  Precedence (decision 5) stays with 8b as planned. No rollups yet → the
  ≥ 1 h path degrades to the raw tail over the whole window (existing
  series tests pass unchanged).
- **Builder (`src/daemon/SeriesRollups.ts`):** one transaction per pass,
  per-metric resume from that metric's newest rolled hour (or first raw
  sample), fast-path skip when current, `series-rollup` task pushed
  **before** `retention-prune`. **Deviation, flagged:** resume windows start
  `MAX_GAP_MS` (15 min) EARLIER than the first new hour with already-rolled
  rows filtered out — `LAG` is window-local, so a window beginning exactly
  at the new hour drops the pair straddling it, a ~one-sample-interval energy
  hole (~3 % at the 120-s cadence) in *every* created hour. The lookback
  covers every pair the gap cap could still admit; filtering keeps re-rolls
  of already-committed (correct) hours out.
- **Prune ordering safety:** both `prune()`s now cap the cutoff at
  `min(retentionCutoff, lastRolledHourMs ?? ∞)` — raw is never deleted
  un-rolled; with no rollups the plain retention cutoff applies (existing
  prune tests untouched and green).
- **Retention:** default 90 → 400 (`DEFAULT_DAEMON_CONFIG`, README row with
  the deploy note). `tests/daemon/run-daemon.test.ts` task count 5 → 6.
- **Provenance call:** sampled rows carry `provider = 'evcc'` (the adapter's
  `getName()` is 8b's backfill tag); the read path keys on `source` only, so
  no vendor name enters query logic.
- **Storage measured at the gate (risk item):** 77k rollup rows + index ≈
  **9.2 MiB (~126 B/row)** → ~9 MiB/year of rollups; raw-row growth at 400 d
  remains within the charts-research budget (live measurement is a step-9
  QA item).
- Deviations from plan wording: none others; migration 009 stayed free
  (no other branch stamped it).

Next: sub-step 8b (Franklin history route → `DailyEnergyRow` seam →
`HistoryBackfill` task → query precedence).

### 2026-12-30 (32) — P2 step 8 execution plan recorded (sub-steps 8a → 8b)

Plan written before execution (branch `docs/step8-history-depth-plan`, docs
only), at the user's request — same pattern as the step-7 plan so the
sub-steps can be picked up cold. **Step 8 = History depth**: hourly series
rollups + `retentionDays` 90 → 400 (raw depth for fine zooms) + Franklin
home-side energy backfill feeding the 1-year zoom; absorbs Open item 5.
Key decisions (all user, 2026-12-30): rollups for all 8 metrics in one
long-format table (`series_rollups`, migration 009 provisional) computed via
the same `queryRawSeries` the API serves; `querySeries` dual path — raw below
1 h buckets, rollups + raw tail + backfill day rows at/above; `sample` rows
beat `backfill` rows per bucket (provenance class, never a vendor name);
sub-native rows split evenly; SoC lines start at our own sampling (energy
backfill only); `AUTO_MAX_POINTS` stays 400. **Abstraction review (same day):
vendor identity confined to the adapter** — `DailyEnergyRow` +
optional `BatteryService.getDailyEnergyHistory?()` (the
`EVService.getChargingSchedule?()` pattern), `provider` column = provenance
tag, `HistoryBackfill` task consumes the seam; the Franklin wire quirks
(month-start `startDate`, `kwhSu/…`) live only in `FranklinWHService` + the
proxy route.
Deploy note flagged: existing `daemon-config.json` files pin
`"retentionDays": 90` explicitly and need a hand edit. Full plan: **Step 8
execution plan** above.

### 2026-12-30 (31) — 7b live QA: push never delivered → BadJwtToken root cause + honest-leg fix (branch `p2/step7b-web-push`)

Live device QA of 7b found zero push delivery even though `notify test
--only push` reported success. Diagnosis + fixes; gate green after each:
root **1265 passed / 3 skipped** (third skip environmental — the live
`tesla-http-proxy` holds :4443), web **358/358**, svelte-check 0/0, e2e
3/3.

- **Root cause — VAPID subject `mailto:evcc@localhost`:** every send hit
  APNs `403 {"reason":"BadJwtToken"}` (three attempts in daemon.log, all
  carrying web-push's codeless "Received unexpected response code").
  web-push's own localhost guard never fires for mailto subjects —
  WHATWG `URL` parses no hostname out of a `mailto:` URI — so the failure
  stays silent until APNs. A/B on the live subscription, same keys and
  payload: localhost → 403, `https://app.transmote.com` → **201** (diag
  push received on device). Subject pinned to `https://app.transmote.com`
  (user, 2026-12-30); subscriptions bind to the keypair, not the
  subject — no device re-subscribe needed. Regression pin:
  `VAPID_SUBJECT` must start `https://` and never contain `localhost`.
- **False `✓ push` leg:** the client swallowed send errors (log-only), so
  the test dispatcher's fanout never saw a failure and the CLI reported
  green while nothing delivered. Failures now rethrow after every
  subscription was attempted — the daemon fanout isolates + logs the
  rejection (same log line, now enriched), and `notify test --only push`
  reports `✗` with the reason.
- **Diagnosable errors:** `describeSendFailure` carries status code +
  push-service body — `Received unexpected response code (403):
  {"reason":"BadJwtToken"}` instead of web-push's codeless message.
- **Checks that came back clean:** stored VAPID pair coherent (public ==
  f(private)); subscription row present (Apple endpoint — iOS home-screen
  PWA); daemon + web both the branch build.
- **Decision (user, 2026-12-30): skip `/.well-known/security.txt`
  (Option C).** Verified during diagnosis: push providers do not fetch it
  (APNs accepted with no file), RFC 9116 security.txt is for
  vulnerability contact and is inherently robot-visible, and honest.txt
  is likewise optional. Revisit only if an external security-contact
  channel becomes wanted.
- **Retest pending (user):** `evcc daemon restart` (dist already rebuilt),
  then `evcc notify test --note testing-push --only push` — delivery in
  ~1–5 s plus an honest leg result either way. The home-screen badge
  follows delivered notifications (system-managed; no separate API).

### 2026-12-20 (30) — P2 step 7b complete: Web Push (branch `p2/step7b-web-push`)

Second half of the step-7 plan (above): seven commits off main, `npm run
check` green after each — final gate: root **1264 passed / 2 skipped**,
web **358/358**, svelte-check 0/0, Playwright e2e **3/3** (exit 0).

- **Store/credentials:** `PushSubscriptionStore` (endpoint-keyed upsert
  rotating keys, idempotent remove, list) + the `push_subscriptions`
  schema **read pin** the 7a manifest comment deferred to this wiring;
  `ensureVapidKeys()` mints the VAPID pair once into the credential
  store (lazy `import('web-push')`, persisted like `ensureApiToken` —
  daemon sends and `GET /api/push/public-key` agree across restarts).
- **API:** `GET /api/push/public-key` (async `routeAsync` — a keychain
  rejection maps to 500, never a hung request), `POST
  /api/push/subscribe` (400 on malformed, UNIQUE-endpoint upsert),
  `POST /api/push/unsubscribe` (idempotent) — all bearer + `jsonBody`
  per-route (main's parser, not the old branch's global
  `express.json()`), inheriting `Cache-Control: no-store`;
  `docs/api.md` gains the endpoints-table rows + a Web Push section with
  the iOS 16.4+ home-screen-only caveat.
- **Fanout:** `notifiers/webPush.ts` (old-branch reuse, title/body =
  `notificationTitle()`/`formatNotificationEvent()` as-is, TTL 1 h,
  per-event `tag`, 404/410 → row dropped, other failures logged
  per-subscription) — attached in `resolveNotifier` via a shared
  `webPushTarget()` helper **wrapped in `createPushGate`** (curated
  stream, identical to ntfy/Slack; unwrap = one line), always-on and
  independent of `notifiers` config (empty store → no keychain read, the
  common case). The test dispatcher gains a `webPush` dep; the `push`
  leg is the one-line composition the plan promised — wired in
  `startDaemon`. **Scope note:** the CLI's daemon-down fallback still
  treats `push` as a daemon-only leg (7a's `daemonLegs` + "needs the
  running daemon" message is untouched); the plan's context table reads
  "yes" for that row, but the plan's later, more specific line ("one
  line in the dispatcher composition") governs — revisit only if the
  human wants direct-dispatch push.
- **Web:** `lib/push.ts` (old-branch `PushPlatform` seam as-is:
  `insecure`/`unsupported`/`needs-install`/`supported` matrix, enable
  strictly from a click), `apiPost` + the three push calls, and the
  enable card on the Messages tab (noph `Card`, denied/dismissed/failed
  copy, iOS Add-to-Home-Screen + insecure-origin guidance instead of a
  button). jsdom shows the insecure hint honestly (its
  `isSecureContext` is undefined); the card's component suite lives in a
  new `messagesPush.test.ts` with a per-file `vi.mock('../src/lib/push')`
  so the fakery never leaks into the existing messages suite.
- **PWA assets:** `sw.js` (push → `showNotification` with per-type tag;
  click → focus-or-open), `manifest.webmanifest`, three icons +
  dependency-free `generate-icons.mjs` (`npm run icons --workspace=
  evcc-web`, verified idempotent), `index.html` gains theme-color /
  manifest / apple-touch links. SW registers only inside `enablePush` —
  no mount-time registration, so the e2e's exact-endpoint mocks stay
  hermetic.
- **Bundle delta (7b):** `web/dist/assets/index.js` 236,292 → 242,257
  raw, **79,515 → 81,492 gz (+1,977 gz ≈ +2.0 kB)** for the push card +
  push lib + API wrappers (PWA assets are outside the bundle).
- **New/extended suites:** webPush (payload/VAPID/TTL/no-subscription
  no-op/404-drop/keychain-propagation) + gate curation (log-only events
  never send; test/decision/completion do), push-subscription store,
  credentials VAPID mint-once, server push routes (injected VAPID so no
  test ever mints into the real credential store; auth matrix gained
  the public-key path), dispatcher push leg (wired/omitted/failure),
  `pushSupport` matrix + fake-platform flows, Messages card component
  (enable-from-click, denied copy, turn-off ordering, iOS/insecure
  guidance).
- **Live validation pending (user):** rebuild + restart the daemon from
  this branch, open the app over Tailscale/https (secure context),
  enable push from the Messages card, `evcc notify test --count 1` →
  notification arrives while the app is closed; iOS requires
  Add-to-Home-Screen first (16.4+). PR #89 stays open as reference
  until the human closes it.

### 2026-12-11 (29) — P2 step 7a complete: Messages history + session test messages (branch `p2/step7a-messages-history`)

First half of the step-7 plan (above): six commits off the plan branch,
`npm run check` green after each — final gate: root **1245 passed /
3 skipped**, web **333/333**, svelte-check 0/0.

- **Store (migration 008, allocated at merge time):** `notifications` +
  `push_subscriptions`; rebuilds the live store's stale
  pre-`session-released` CHECK (SQLite cannot ALTER one) and clears the
  12 old-branch rows — recording starts here, rows never pruned.
  `NotificationStore` cursor reads: `before` (older) / `after` (newer) /
  newest page, limit+1 probe → `hasMore`, and the probe row is always
  the one farthest from the cursor (no skips either direction).
  Manifest + schema-pin (fixtures, read pin, CHECK pin) + database-test
  table list move in the same commit.
- **Record:** the fanout `record` hook runs FIRST under the same
  isolation (failed write logs `[notify] record failed: …`, never blocks
  delivery); attached **daemon-side only** — CLI test sends never touch
  the store. `NotificationEventType` ↔ `NotificationEvent['type']`
  locked in both directions in `record.test.ts` (the migration CHECK
  depends on the parity).
- **API:** real `GET /api/messages` (`limit` 1–500 + mutually exclusive
  `before`/`after` → 400s, `hasMore`, `testMessages`) and the
  `POST /api/messages/test` seam (validated body → injected dispatcher,
  503 while unwired; `express.json()` + ambient typings + POST CORS;
  body-parse failures answer JSON too). `docs/api.md` rewritten for
  both; envelope tests retired the "always empty" pin.
- **Test-message sub-feature:** `daemon/testMessages.ts` — selected
  channels only; the log client and durable recorder are excluded **by
  composition**, app rows live in a ring buffer (cap 200, synthetic
  negative ids) that dies with the daemon; per-leg results travel in the
  response, never `daemon.log`. Wired in `startDaemon`. CLI
  `evcc notify test` is daemon-first with `--count/--note/--only`,
  prints the leg breakdown, exits 0 iff every selected attempted leg
  succeeded (an explicit unconfigured channel fails loudly — README row
  rewritten); direct fanout fallback when the daemon is down (classic
  secret-validation use unchanged). `--note` rides `TestEvent` through
  the shared formatter; REPL flags, completion, and drift pins added.
- **Web:** `virtua` (decision 5's research; bundle delta recorded
  there: **+6.1 kB gz** measured against a stash-built baseline). Pure
  `messagesList` (dedupe-by-id page merge, ts-desc display merge,
  cursors, pill count); the tab does infinite scroll (`before` near the
  bottom), silent top-merges with a floating **"N new"** pill (tap OR
  scroll-to-top dismisses — both paths tested), hand-rolled
  pull-to-refresh (48 px threshold, `data-evcc-swipe-ignore` on the
  container), 2-line clamp + tap-to-expand rows (`aria-expanded`),
  `<LoaderSpinner>` for the initial load, and 401 → the shared token
  flag through `createApiLoader` (focus/poll/token-save refetch all
  inherited).
- **New/extended suites:** notification-store (cursor windows, stale-CHECK
  rebuild, re-run), record, fanout record-hook, server (cursor pages +
  POST matrix + 503), dispatcher, notify daemon-first + validators +
  commander flags, repl parity/completion, messagesList, messages
  component (virtua mocked — jsdom has no layout), loaderSpinner.
- **Live validation pending (user):** rebuild + restart the daemon from
  this branch (migration 008 runs once, stale rows cleared), then
  `evcc notify test --count 5 --only app` while scrolled down in the tab
  → "5 new" pill QA (both dismissal paths + PTR gesture), then one
  untargeted run to exercise every leg. Web Push/iOS legs are 7b; device
  feel → step 9. PR #89 stays open as reference until the human closes
  it.
- **Follow-up (live browser QA, same branch):** two reports — "infinite
  scrolling does nothing at the bottom" and "304 Not Modified on
  /api/messages". Diagnosed against the live API: the store holds **98
  rows** (under the 100-row page) → `hasMore: false`, so the silent
  bottom was *correct* but completely uncommunicated; and express's
  default ETag served a **reproducible 304** for identical bodies — a
  304 that reaches `apiGet` throws (`!response.ok`), so cached bodies
  could mask fresh rows. Fixed in two commits: `Cache-Control:
  no-store` on every `/api` response + `cache: 'no-store'` fetches
  client-side (works without a daemon restart); a **paging spinner**
  ("Loading older messages…") while an older page is in flight, an
  **end-of-history marker** ("No older messages (N total)") when the
  loaded rows are all of them, and **auto-continue** paging while the
  bottom stays in reach (a fast fling no longer needs one scroll nudge
  per page). Gate green: root **1246 passed / 3 skipped**, web
  **334/334**, svelte-check 0/0.
- **Follow-up 2 (same QA pass):** the end-of-history marker moved from a
  floating bottom overlay **into the list itself** — it is now the
  scroller's last item (a discriminated `MessageItem` alongside the
  rows), so it scrolls with the content and only comes into view at the
  bottom of the list; under virtualization it isn't even mounted while
  the top is showing (it had been a viewport-pinned overlay visible on
  initial load). The transient paging spinner stays bottom-anchored — it
  only shows during an older-page fetch, which only triggers near the
  bottom. Structural test added: marker inside the scroller, after every
  row, no `.list-wrap > .end-of-list` overlay. Gate green: root
  **1246 passed / 3 skipped**, web **335/335**, svelte-check 0/0.
- **Follow-up 3 (live QA, CDP harness against the dev server):** two
  reports — pill-tap scroll "overshoots ~8 px then snaps back", and a
  demand that pull-to-refresh *check the server for new messages only*
  (no re-fetch of loaded pages). Verified headlessly over raw CDP
  (Node WebSocket → headless Chrome → the live vite+daemon): PTR works
  and is already exactly that — indicator + `translateY(80px)` during
  the gesture, then **one** `?limit=100&after=98` request, never a
  page-1 reload — now **pinned in tests** (both refresh paths assert
  `after=`). The overshoot was **Chrome scroll anchoring**: after
  `scrollTop = 1500` the scroller drifted 1500 → 1478 → 1464 with *zero*
  JS writes (browser-internal; 8 px = one row's padding-box delta),
  while the same flow with `overflow-anchor: none` held 1500 exactly.
  Fix: `overflow-anchor: none` on the virtua container (windowing owns
  scroll stability). Commits `9b3b387` (fix) + `4e2fcd1` (test pins).
  Gate green: root **1247 passed / 2 skipped**, web **335/335**.
  Remaining device check: smooth-scroll *feel* after the fix (headless
  Chrome animates scroll too slowly to judge) → step 9.
- **Follow-up 4 (live QA round 2 — both symptoms fixed + root-caused via
  CDP):** (a) **Trackpad two-finger pull never fetched** (user's actual
  gesture, confirmed) — PTR listened to touch events only. Added a wheel
  path: at-top + `deltaY < 0` accumulates pull → 150 ms debounce release →
  the same incremental `after=` refresh; wheel-down cancels; only the
  at-top pull-down is consumed (normal scrolling untouched). CDP-verified:
  indicator + `translateY(80px)` + exactly one `after=` GET. (b) **The
  eased pill-tap "overshoots ~8px then snaps" outlived the anchoring fix.**
  Captured over CDP: virtua's measurement corrections issue instant
  `scrollBy(±8…18)` (`virtua_svelte.js:564`) *during*
  `scrollTo({behavior:"smooth"})` — any instant scroll **cancels Chrome's
  smooth animation** (deep replay froze permanently at 3463/3524). Fix in
  two layers: a **resume drive** (200 ms stall watch re-armed by every
  scroll event → re-issues the smooth scroll until it lands; user touch/
  wheel aborts; 8-restart cap ends in instant alignment as a backstop) and
  — the actual source — **why corrections fired**: rows were bimodal:
  emoji titles (`"[evcc] ⚠️"`) inflate the line box (title 26 vs 18 px →
  row 88 vs 80 px; measured per-element), and every mode switch is a
  virtua correction. A **fixed title line box** (`height/line-height:
  1.6em` + nowrap/ellipsis) made all rows a uniform 87.59 px. Result,
  deep-tap replay before → after: corrections **9 → 0**, smooth-scroll
  calls **9 → 1**, visible bumps **7 → 0** — one uninterrupted ease
  3482 → 0 in ~1.1 s. `itemSize`/`scrollToIndex` experiments **not
  adopted** (corrections eliminated at the source; one `itemSize` cannot
  model real variance and risks estimator error); custom rAF scrubbing
  stays rejected (it would overwrite virtua's alignment compensation and
  *guarantee* visible jumps). Tests +4 (drive resume/abort, wheel
  threshold/cancel): gate green — root **1246 passed / 3 skipped**, web
  **339/339**, svelte-check 0/0. Commits `2314db0`, `790c128`,
  `a29069e`.
- **Follow-up 5 (live QA round 3 — arrival-scroll false fetch):** a
  trackpad scroll that *started below* the top and arrived at it fetched
  anyway — the wheel handler re-checked `atTop` on EVERY event, so once
  the scroll hit the top mid-gesture (momentum included) the remainder of
  the gesture registered as a pull. Fixed by **arming the burst once, at
  its first event**: a wheel burst (one continuous gesture; ends after
  `WHEEL_RELEASE_MS` of quiet or an opposite-direction event) only pulls
  if it BEGAN at the top; a burst that began below stays a plain scroll
  for its whole duration even after arriving (timer keeps it alive, no
  `preventDefault`), and touch/cleanup now also clear burst state. Touch
  is inherently per-gesture (`touchstart` gate) → mobile untouched, per
  the report. Verified two ways: a jsdom regression test (scroll→600 →
  wheels → arrival→0 → wheels → no indicator/no fetch; then a fresh
  top-started gesture does fetch) and **real Chrome over CDP**: PHASE 1
  arrival-scroll → indicator never shown, 0 requests; PHASE 2 pull-at-top
  → indicator + exactly one `after=` GET. Gate green: root **1246
  passed / 3 skipped**, web **340/340**, svelte-check 0/0. Commit
  `dbf086b`. Boundary note: gesture = wheel events with <150 ms gaps; a
  mouse wheel notched slowly at the top (gap >150 ms) starts a NEW burst
  — which began at the top, so per the user's own rule it may pull.

### 2026-12-11 (28) — P2 step 7 execution plan recorded (sub-steps 7a → 7b)

Plan written before execution (branch `docs/step7-plan`, docs only), at
the user's request: audit the old jump-ahead branch against current
`main`, research virtualization libraries, then commit the plan.
Supersedes `p2/step7-messages-push` / PR #89 (reference only — its
`format.ts` deltas predate the push-routing rework; its list UX was
single-page). Key decisions: history and Web Push split into 7a/7b;
record at the fanout pre-gate (all priorities, log granularity); fresh
start (stale live-store rows cleared in migration 008, no log
backfill); cursor API in both directions (`before`/`after` +
`hasMore`); virtualization on `virtua`; 2-line clamp + tap-expand;
silent top-append + floating "N new" pill; hand-rolled
pull-to-refresh; shared loader-spinner component (extracted from the
chart preload spinner); notifications never pruned. Amended the same
day with the **session-scoped test-message sub-feature** (`evcc notify
test --count/--note/--only`; daemon-owned in-memory buffer;
`POST /api/messages/test`; `testMessages` on the GET — mock rows never
touch the store or `daemon.log`, gone at daemon restart; see the
sub-feature section above). Full plan: **Step
7 execution plan** above.

### 2026-12-08 (27) — chart edge bounce: the spring starts at release/contact, not after the coast (branch `feat/chart-bounce-decaying-give`)

Feel feedback on (26): from touch release to snap-back took too long — on
BOTH ends. `touchend` always ran `startInertia()` first: a drag released
past the edge coasted on the EMA's residual `touchVelocityPx` (it persists
through a hold — no decay while stationary) for ~0.3 s before settling, and
a flick coast that ran INTO the edge pressed against it, resisted, until
the velocity bled out, then settled.

- **Change** (`chartViewCore.ts`, shared wiring): new `hangsPastEdge()`
  (`overshootMs(live window, domain) > 0`). `startInertia` settles at once
  when the release finds the window already stretched — residual velocity
  can never delay the spring — and every coast frame settles the moment
  the coast makes contact with the edge (spring from the contact hang).
  In-domain glides are untouched: they still decay to rest on
  `TOUCH_INERTIA_DECAY`, and a settle with no hang remains a no-op;
  mouse/scrub/multi releases already settled at once. Snap-back duration
  (`BOUNCE_SETTLE_MS = 320`) unchanged — the complaint was the start wait.
- **Tests:** `bsocView.test.ts` +1 (flick coast into the edge springs on
  contact: lands exactly at the edge within `BOUNCE_SETTLE_MS + 100`,
  where the old glide-then-settle order is still stretched, and stays
  put); the touch rubber-band test now lifts with real EMA velocity
  (50 ms between moves) so the release-at-once path is what it pins.
  In-domain inertia glide + reduced-motion tests unaffected.
- **Gate:** `npm run check` green — root 1207 passed / 3 skipped (extra
  skip vs last run is environmental: tesla-http-proxy binary/port), web
  316/316 (+1), svelte-check 0/0.

### 2026-12-07 (26) — chart edge bounce: decaying give replaces the overshoot cap (branch `feat/chart-bounce-decaying-give`)

Follow-up feel fix on the landed edge bounce (PR #129): the hard
`BOUNCE_MAX_PX = 64` clamp made the elastic pull stop dead at the cap;
mobile native keeps giving — ever less — so a drag follows the finger as
far as the gesture goes. Snap-back-on-release, the wiring set, and the
settled-window refetch math are untouched.

- **Pure math** (`chartViewCore.ts`): new `bounceStretchMs(over0, travel,
  fallMs)` — closed form of `d(hang)/d(travel) = BOUNCE_RESIST / (1 +
  hang/fallMs)`, so any step size lands on one curve: first contact still
  gives at `BOUNCE_RESIST` (0.35), each further push yields a smaller share
  (halving per falloff unit of hang), and the hang grows ~√travel with no
  saturation. `BOUNCE_MAX_PX` → **`BOUNCE_FALLOFF_PX`** (same 64 px value,
  new meaning: the hang at which the marginal give halves — pan px at the
  visible span). `panByBounce` routes every edge branch (crossing from
  inside, pressing on past a stretched edge, far-side re-crossing) through
  it; all `Math.min`/`Math.max` cap clamps removed. Full-speed return,
  full-domain no-op, zero-width guard, span preservation unchanged.
- **Tests:** `chartViewCore.test.ts` pins the exact closed form both edges,
  first-contact ≈ `BOUNCE_RESIST` at a hair of travel, composition of two
  pushes with diminishing yield, and no-cap growth (a −1 day slam passes
  the falloff scale and −10 days goes further; previously it saturated at
  64 px). `bsocView.test.ts` touch + mouse and `sysChartView.test.ts` touch
  now compose the same two-step curve instead of `2 × RESIST × delta`.
- **Gate:** `npm run check` green — root 1208 passed / 2 skipped, web
  315/315, svelte-check 0/0.

### 2026-12-07 (25) — chart edge bounce: rubber-band pans at the domain edge (branch `feat/chart-edge-bounce`)

TODO.md "Charts" mobile-native bounce item (docs/TODO.md untouched — user
ticks it). Two commits: `58a3279` (refetch math), `92e1659` (bounce). Both
charts get it identically — everything lives in the shared `chartViewCore`.
PR #129 (opened 2026-12-07 on the user's instruction; landing stays the
human's action).

- **Feel knobs + pure math** (`chartViewCore.ts`, beside `inertiaStep`):
  `BOUNCE_RESIST = 0.35` (THE feel knob — fraction of travel applied past a
  stretched edge), `BOUNCE_MAX_PX = 64` (stretch cap at the visible span),
  `BOUNCE_SETTLE_MS = 320`, plus `panByBounce` (panBy + rubber-band: full
  speed inside the domain, resisted travel past the edge being stretched,
  full-speed return that may cross into the domain; span preserved) and
  `overshootMs`.
- **Wiring:** every direct pan — single-finger, two-finger, mouse drag-pan,
  and inertia coasts — goes through `panByBounce`; on release (or when a
  coast rests) the stretch eases back to the domain edge on the transition
  clock (`startTransition` + easeOutCubic; superseded by the next
  interaction, applied at once under prefers-reduced-motion). A window
  spanning the whole domain never moves (panBy semantics kept).
- **Scope decisions:** the scrub edge auto-pan keeps its hard stop (the rule
  scrubs data under a parked finger — a stretch would scrub past the data
  end); wheel pans keep the hard stop (no release gesture to spring back
  on); programmatic `applyWindow`/`animateTo` unchanged.
- **Synced charts stay in step:** overshoot windows ride the window sink
  like any pan, so the linked fan-out mirrors the bounce into the peer chart
  and both settle together. Refetch math runs on `settledWindow(visible,
  domain)` — the same window the bounce springs back to (`58a3279`) — so a
  stretched edge can never read as a coverage gap and trip a pointless
  refetch while a finger parks past the edge.
- **Tests (+11):** `chartViewCore.test.ts` +7 pure (panBy parity, resisted
  stretch, cap, full-speed return, full-domain no-op, zero-width guard,
  overshootMs); `bsocView.test.ts` +2 and `sysChartView.test.ts` +1 (touch
  and mouse drags stretch past the edge and settle exactly on it, driven on
  fake rAF); `bsoc.test.ts` +1 (settled-view refetch pins at both edges).
- **Gate** (combined tree, rebased onto origin/main): `npm run check` green
  — root 1208 passed / 2 skipped, web 315/315 (+11), svelte-check 0/0.

### 2026-12-07 (24) — chart nits: weather-icon fit gate + y-tick min spacing (branch `fix/web-chart-icons-and-y-tick-spacing`)

TODO.md "Charts" block items 1–2 (user-maintained, left unticked there).

- **Icon fit gate (sys chart):** glyphs draw only while one fits inside its
  hour's irradiance rect — zoomed out past that width the rects (and the
  frame) alone carry the weather. Pure `iconFitsInRect(hourWidthPx)` plus
  `ICON_WIDTH_PX` / `ICON_FONT_PX` in `weatherIcons.ts` — the width is the
  vendored font's widest glyph advance (3132/2048 em × 12 px ≈ 18.35 px,
  measured from the subset) so no glyph can overhang a "fitting" rect.
  `sysChartView` gates the icon layer on it and pins the text `font-size` to
  `ICON_FONT_PX`. At the 600 px fallback width icons show at ≤ ~32 h spans
  (24 h → 25 px rects fit; 48 h → 12.5 px don't).
- **Y-tick min spacing (both charts):** new knob `Y_TICK_MIN_GAP_PX` (48)
  beside the x-tick knobs + pure `yTicksMinSpacing(values, domain,
  plotHeightPx, anchors, minGapPx)` in `bsocChart.ts`. The outermost pair and
  `anchors` always render (the sys chart anchors 0 — the zero line's label);
  interior ticks render only ≥ the floor from BOTH the previous rendered tick
  and the next always-rendered one, so a thinned ladder stays even
  (`0/25/50/75/100` → `0/50/100`; `-3…3` → `-3/0/3`). Both views thin
  `spec.yTicks` at draw time from the plot's pixel height (resize-correct,
  no spec/Then churn); the sys view's outer-label dy shift keys off the kept
  count, not the spec's. At the `.chart` height floor of 200 px (phone
  landscape) the BSoC ladder goes 5 → 3 ticks (39.5 → 79 px gaps); tall
  enough (≥ ~354 px) both ladders render unthinned.
- Tests: `weatherIcons` (font-metric pin + fit boundary, 2),
  `bsoc.test` (`yTicksMinSpacing` matrix, 5), `sysChartView` (icon drop/return
  across zoom + short/tall y ladder with dy, 2), `bsocView` (short-plot y
  ladder, 1). Gate: `npm run check` green — root 1208 passed / 2 skipped,
  web 298/298, svelte-check 0/0.
- PR [#128](https://github.com/ericsoco/ev-charge-coordinator/pull/128).


### 2026-12-06 (23) — integration: chart interaction + tick polish + sys legend on one branch (`fix/web-chart-fixes`)

Merged the three sibling streams onto `fix/web-chart-fixes` for a single
review PR: `feat/web-ticks-gutters` (TODO items 4–7),
`feat/web-rule-persistence-pan` (items 1–3), `feat/web-sys-legend-columns`
(item 8).

- **Provenance:** `feat/web-rule-persistence-pan`'s content had already been
  cherry-picked onto `main` (dc1114f group) by an automated landing the user
  did not authorize — its worktree was removed in the process. Its merge here
  is content-neutral (branch tree ≡ main tree). AGENTS.md git workflow now
  forbids agents landing to `main`; worktree cleanup is sanctioned only for
  Cline Kanban, only when the human moves a task to Done.
- **Conflicts kept, newest first:** workplan.md Log entries (from this
  merge and the mid-integration merge of origin/main, which carried PR
  #124's proxy entry) — proxy known-errors (2026-12-06) ahead of the
  rule-persistence entry (workplan commit 22:59) ahead of the sys-legend
  entry (22:13); both siblings self-numbered their entry "(4)" in the
  bottom per-day series, kept as written. `bsocView.test.ts` import block
  kept both sides (`TOUCH_PAN_RATE` + `xTicksInWindow`) in the two merges
  that touched it.
- **Coherence:** the bsocChart.ts knob block carries the gesture knobs
  (TOUCH_PAN_RATE / TOUCH_INERTIA_*) beside the tick/label knobs
  (X_TICK_MAX_GAP_PX / AXIS_LABEL_STRONG_COLOR / AXIS_LABEL_MUTED_COLOR);
  MARGIN is the full-bleed shape with the rule-persistence interaction code
  unchanged below it; the cursor rule keeps the persistence + cross-chart
  mirror shape on both charts. One test scenario re-anchored: the rule-scrub
  test used a window concentric with its anchored px — under the full-bleed
  MARGIN that maps to the same timestamp in both windows, so it now moves to
  a non-concentric window (test-only; behavior unchanged).
- Gate: `npm run check` green — root 1204 passed / 2 skipped, web 269/269,
  svelte-check 0/0.
- **Landed (2026-12-06, human instruction):** GitHub's merge UI stayed stuck
  reporting a conflict after #124 landed (already resolved on the branch in
  75e09a9), so `fix/web-chart-fixes` was fast-forward pushed to `main` and
  PR #123 closed manually. Final gate on the combined tree (incl. #124's
  work): root 1208 passed / 2 skipped, web 269/269, svelte-check 0/0.

### 2026-12-05 (22) — chart chrome: x-tick pipeline + full-bleed gutters (branch `feat/web-ticks-gutters`)

docs/TODO.md items 4–7, one commit per item. Sibling tasks own the
cursor-rule/touch interaction below `MARGIN` in chartViewCore and the sys
legend layout — untouched here.

- **Tick render buffer (item 4, 67f424f)**: `xTicksMs(coverage, stepMs)`
  bakes tick POSITIONS across `data.bounds` (the loaded bounds / preload
  runway the series cover) at the VISIBLE span's step (spacing unchanged);
  the views slice them to the live window every draw via pure
  `xTicksInWindow`, so a pan within loaded data is labeled at once while
  the debounced spec rebuild only refreshes labels/step. The grid is one
  uniform axis per local day (day midnights + step phase): any
  whole-fraction-of-a-day rung spaces uniformly and the grid never slides
  (on a DST boundary local roundness wins and a cross-day gap can drift an
  hour). No Then.svelte changes; view tests pin the pan-without-rebuild
  behavior.
- **Boundary emphasis everywhere (item 5, 8e00d73)**: `buildSysSpec` bakes
  `bold` via the shared `isSignificantXTick` rule and sysChartView renders
  the same bold label + thicker tick mark as the BSoC chart. New knobs
  `AXIS_LABEL_STRONG_COLOR` (#616161) / `AXIS_LABEL_MUTED_COLOR` (#a8a8a8)
  recolor x tick labels on both charts (boundary = strong, all others =
  muted); y labels keep `AXIS_LABEL_COLOR` (#909090).
- **Tick spacing cap (item 6, 760ed97)**: step ladder densified with
  intermediate whole-fraction-of-a-day rungs (40m, 75m, 2.5h, 5h, 10h,
  15h, 30h, 2.5d) and the missing day rungs (5/6/8/10/12/18/25/36/72/150/
  225 d) so consecutive rungs sit ≤ 1.43× apart → pixel-bound gaps land
  under the new exported `X_TICK_MAX_GAP_PX` (115 px).
  `X_TICK_MIN_GAP_PX` (80) and `X_TICK_MIN_INTERVAL_MS` (30 min) unchanged.
  Measured at 350 px portrait: 3–4 rendered x ticks at every span 2 h–1 yr
  (gaps 82–109 px) — previously as few as 2 where rungs doubled
  (gaps ~140–160 px).
- **Full-bleed gutters (item 7, 81db26e)**: shared `MARGIN` →
  { top: 16, right: 0, bottom: 26, left: 0 } — both charts plot [0, width]
  (x geometry identical via the shared const), so series, weather bar,
  axes, and zero line reach the svg edges and the .panel's 16 px padding is
  the only inset. Y tick labels move inside the plot (inset knob
  `Y_TICK_LABEL_INSET_PX`, inward tick marks; the bottom label block rides
  above its tick to clear the x tick row, the sys top block below it to
  clear the weather strip). Edge x labels anchor inward via pure
  `xTickLabelPlacement`, so labels cannot clip and
  `X_TICK_EDGE_MARGIN_PX` drops 30 → 6 (recovering edge ticks for the
  350 px density above). Sys corner labels move to the right inset,
  anchored inward. Axis chrome uniformly `AXIS_LABEL_FONT_PX` (11 px);
  geometry pins updated in the view tests.

Gate green: root **1204 passed / 2 skipped**, web **251/251**,
svelte-check 0/0.

### 2026-12-04 (21) — weather bar render buffer: paint loaded hours at draw time (branch `fix/web-weather-render-buffer`)

User report (post-#118): weather icons + irradiance backgrounds still
went missing on scroll after the ×3 preload fix (21145a1) — prefetch vs
render buffer. Diagnosis: **render buffer**. `buildSysSpec` trimmed
`weather.hours` to the last-settled visible window ±1 h while
`chartViewCore` re-renders every pan frame with the live window and the
stale spec; the series carry every loaded point (the plot clip cuts
overflow) but the bar's buffer was 1 h, and the spec rebuild is debounced
(300 ms, never mid-gesture) — sustained scrolling blanked the leading
edge for the whole gesture and the fetched hours never reached the DOM
until settle.

- **Fix** (`sysChart.ts` + `sysChartView.ts`): `buildSysSpec` passes the
  fetched hours through unchanged (the full fetched set is the bar's
  render buffer, like the series' loaded points); `sysChartView.render`
  filters to the live window ±1 h each draw via pure
  `weatherHoursInWindow` (the straddle rule, now against the window
  actually painted). DOM stays bounded to the visible slice (~26 rects at
  the 24 h view) regardless of preload width.
- **Re-link fix** (`Then.svelte`): `onSyncToggle` schedules
  `scheduleSysRefresh()` directly — the eased re-link's transition frames
  re-schedule it via the sys sink, but a reduced-motion jump lands on the
  echo guard (`sysLastVisible` is already the target) and never schedules,
  leaving the sys spec baked for the old window (stale ticks; pre-fix also
  the weather filter).
- Tests: `sysChart.test` retargeted (pass-through + straddle pin),
  `sysChartView.test` pan regression (26 rects at a 1-day window of 73
  loaded hours; `applyWindow` a day ahead with no new spec still paints
  26 + strided icons), `then.test` re-link pin (rebuild at the target
  window; the mocked view emits no transition frames). Gate green: root
  **1203 passed / 2 skipped**, web **226/226**, svelte-check 0/0.
- PR [#121](https://github.com/ericsoco/ev-charge-coordinator/pull/121) issued.
- Rebased over #120's sync-charts toggle: the re-link fix rides the eased
  `animateTo` re-link (the old `applyWindow` snap is gone) and its pin was
  retargeted to the new flow; entry renumbered to (21) for the landed (19)/(20).
- Noted, out of scope: x ticks bake to the settled window too
  (`xTicksMs(visible, widthPx)`), so long pans transiently thin the ticks
  at the leading edge in both charts (cosmetic, self-heals at the debounce).

### 2026-12-04 (20) — Sync-charts toggle: mobile-style switch + eased re-link (branch `feat/web-sync-charts-toggle`)

`docs/TODO.md` item 7 (both sub-items): the sync control is a pure-CSS
mobile-style switch (native checkbox kept for semantics/focus, visually
hidden behind a track + knob; focus ring on the track) titled "Sync charts",
and re-linking animates instead of snapping.

- **Re-link animation** (the 2026-12-02 interaction decision, now eased):
  the sys chart adopts the session chart's window over **0.5 s easeOutCubic**;
  the session chart is the reference and never moves. `onSyncToggle` calls
  `sysView.animateTo(target, SYNC_RELINK_DURATION_MS, easeOutCubic, onEnd)`
  instead of `applyWindow(target)`; `handleSysZoomWindow` suppresses the
  linked fan-out while `relinking` (frames still track `sysLastVisible`, so
  a mid-flight interrupt stays consistent) with the equality guards intact.
  `onEnd` settles exactly once — landed or superseded (gesture/applyWindow/
  dispose cancel through it) — so the suppression cannot wedge. Unlink is
  unchanged (flag flip, no snap).
- **Transition parameterization** (pure `sessionsSelector.ts` +
  `chartViewCore.ts`): `startTransition`/`easedWindow`/`animateTo` take an
  `ease` (+ `onEnd`); new `EaseFn`, `easeOutCubic`, `SYNC_RELINK_DURATION_MS
  = 500` beside `FOCUS_DURATION_MS`. Session focus unchanged (1 s
  easeInOutCubic defaults).
- Tests: `then.test.ts` text pin → "Sync charts"; re-link asserts
  `animateTo(winA, 500, easeOutCubic, …)` with the BSoC chart held still,
  frames don't fan out until settle, and the echo equality guard still
  dedupes; `then-toggle.test.ts` switch a11y (checked by default, focusable,
  flips on click); `sessionsSelector.test.ts` +5 (default-ease pin, easeOut
  frame math, onEnd land/cancel/reduced-motion). Gate green: root
  **1203 passed / 2 skipped**, web **218/218**, svelte-check 0/0. Scope
  guard honored: weather bar and sys legend untouched beyond the merged
  siblings. Landed to local `main` same day (cherry-pick, kanban delivery).

### 2026-12-04 (19) — weather icon contrast (branch `fix/web-weather-icon-contrast`)

User report: the weather-bar glyphs rendered in a dark stroke (theme
on-surface) on a dark irradiance background. Fix: each glyph now carries a
white/black fill chosen for contrast — white on darker backgrounds, black on
lighter ones.

- **Ink rule** (`web/src/pages/weatherIcons.ts`, pure): `iconColor(wm2)` —
  max-contrast white/black against the hour's *rendered* background, the
  `irradianceColor` ramp fill at its 60% opacity composited over the theme
  surface. Because the composite differs per color scheme (Noph
  `--np-color-surface` = `light-dark(#f7fafe, #0b0f12)`; the ink flips near
  **60 W/m²** under the light scheme but near **650 W/m²** under dark), each
  scheme's ink is computed against its own composite and both ride one CSS
  `light-dark(#light, #dark)` value the browser resolves at paint time — no
  runtime scheme probing, no staleness on a theme flip. The surface values
  are pinned from noph-ui's defaultTheme (sync comment in the source).
- **Gap hours** (null irradiance) return null → no fill override: the glyph
  sits on the bare surface, where the CSS `fill: currentColor` fallback (kept
  in `app.css`) is the theme-correct ink. Inline `style="fill: …"` overrides
  that fallback for glyphs over ramp fills (`sysChartView.ts` sets it on the
  glyph datum alongside the font glyph).
- Tests: web **211 → 216** — `iconColor` suite (4: gap null contract, the
  per-scheme ink pins at 0/300/600/800 W/m², ramp clamping, single
  white→black flip per scheme across 0–800 W/m²) + a render test pinning each
  glyph's inline fill across gap/night/mid/full-sun hours (12 h window →
  stride 1). Gate green: root **1203 passed / 2 skipped**, web **216/216**,
  svelte-check 0/0.
- PR [#120](https://github.com/ericsoco/ev-charge-coordinator/pull/120)
  issued at user request.


### 2026-12-04 (18) — sys chart legend rework (branch `feat/web-sys-legend-stack`)

Four legend changes (system-chart fixes items), one commit each:

- **Stack**: `.sys-readout` is now a timestamp row above one item per
  line; `|` separators dropped for this legend only (BSoC + session
  readouts unchanged).
- **Irradiance item** (fifth row): `☀️⬇️ ${val} W/m²` — the weather hour
  covering the readout timestamp (hour rows sampled at-or-before at hour
  resolution; a row covers `[ts, ts + 1 h)`), whole W/m². Em-dash when no
  hour covers the timestamp (weather loads only at narrow spans) or the
  hour has no value. Pure: `SysReadout.irradianceLabel` +
  `sysReadoutAt(data, ts, weatherHours?)`; `sampleAtOrBefore` is now
  generic so it can carry `WeatherHour` rows. The row is a non-toggle
  span (no chart series) with an empty swatch placeholder to keep rows
  aligned.
- **Icons**: solar `☀️🔋`, export `⚡️⬆️`, import `⚡️⬇️`, home `🏠⚡️`
  (irradiance keeps `☀️⬇️`).
- **kWh values**: `formatKwhReadout` truncates toward zero at hundredths
  and drops trailing zeroes (`0.004` → `0`, `0.019` → `0.01`, `0.10` →
  `0.1`, `12.345` → `12.34`, `12` → `12`), quantized to millionths so
  float noise cannot eat a real hundredth (`0.29` stays `0.29`).
  `kwhAtOrBefore` consumes it; the y-axis `formatKwh` is unchanged.
- Tests: web 199 → 205 (legend layout structure, irradiance incl. the
  em-dash fallback, icon strings, truncation matrix end-to-end — the
  then.test stub now serves per-metric series values and hour-aligned
  weather rows). Gate green: root **1203 passed / 2 skipped**, web
  **205/205**, svelte-check 0/0.
- PR [#119](https://github.com/ericsoco/ev-charge-coordinator/pull/119)
  issued, user-reviewed — the review note picked up (irradiance label now
  spaces the value from its unit: `412 W/m²`) — and landed to `main` same
  day, rebased over #117/#118 (this entry renumbered to (18) for their
  (16)/(17)).

### 2026-12-04 (17) — Weather bar: month-wide visibility gate + coverage-only refetch (branch `feat/web-weather-month-domain`)

`docs/TODO.md` item 1: the bar now stays visible (and fetches) for chart
domains up to one month of data (was one week).

- `WEATHER_MAX_SPAN_MS` 7 d → **30 d** (`sysChart.ts`; gate comments in
  `Then.svelte`/`app.css`; requirement text in `docs/requirements.md`).
  The 0.5 s fade and the span-proportional preload (`fetchWindowFor` =
  visible ±100 % clamped into the domain) are unchanged — narrow spans
  fetch only narrow windows; a month-wide fetch is 3× the month.
- **Coverage-only weather refetch** — pure `needsCoverageRefetch` in
  `bsocChart.ts` (the `EDGE_BUFFER_RATIO` runway + escape half of
  `needsRefetch`, which keeps its coarseness clause for the bucketed
  series). The weather rows are native hourly: a narrower view can never
  need a finer fetch, and with the wider gate `needsRefetch`'s coarseness
  rule (8×) over-fetched at narrow spans — any view under ~11 d after a
  month-scale load re-fetched rows already loaded and shrank the
  coverage. The debounce timer also re-checks coverage at fire time (same
  as the series loaders), so a fetch landing mid-debounce cannot be
  duplicated.
- Tests: `sysChart.test.ts` pin 30 d (+ renames); `bsoc.test.ts` pins the
  coarseness/coverage split and the kept edge-buffer/escape rules;
  `then.test.ts` fetch matrix sits on the gate boundary — just over
  (MONTH + 1 ms: no request, spec flag drops) and just under (MONTH − 1
  ms: month-wide fetch at exactly 3× the span, flag stays) — plus a
  narrow pan inside the loaded runway after the month fetch (no refetch —
  the over-fetch regression guard) and the coverage-escape refetch.
- Gate: `npm run check` green — root **1203 passed / 2 skipped**, web
  **201/201**, svelte-check 0/0. Scope: `weatherIcons.ts` and
  `sysChartView.ts` untouched (sibling weather-icons task); sys legend
  and sync toggle untouched.
- PR [#118](https://github.com/ericsoco/ev-charge-coordinator/pull/118)
  issued at user request, user-reviewed, and landed to `main` same day —
  rebased over #117's icon swap (this entry renumbered to (17) for
  #117's (16); no code overlap beyond an `app.css` comment).

### 2026-12-04 (16) — Weather bar: emoji → Weather Icons glyphs (branch `feat/web-weather-icons`)

- **Mapping** (`web/src/pages/weatherIcons.ts`, pure): `wmoIcon` now returns
  weather-icons icon names, replicating Open-Meteo Web's mapping
  (`open-meteo/open-meteo-website` PR #1144, `src/lib/utils/weather-codes.ts`)
  exactly — the full 79-code `weatherCodes` table and its day/night handling
  (`wi-day-*`/`wi-night-*` flip everywhere but `strong-wind`/`dust`/
  `snowflake-cold`/`tornado`). Deliberate divergence: unknown/missing codes
  map to no icon (upstream's `?? 'clear'` fallback would invent clear-sky
  icons); the upstream table's gap at code 97 is preserved (97 → no icon).
  New pure `iconGlyph(name)` maps icon names to the font's codepoints;
  `wi-day-clear` (the mapping's name) draws the font's `wi-day-sunny` glyph —
  the one name the font's classes don't define.
- **Rendering** (`sysChartView.ts`): SVG `text.wi-glyph` with the glyph char,
  `fill: currentColor` (theme intact). Font glyphs share one advance grid —
  every icon is exactly one width; the only width-related logic ever present
  was the stride thinning (unchanged: ≥ `MIN_ICON_SPACING_PX`, never denser
  than 1/hour). No width-compensation code existed to remove.
- **Font:** vendored 26-glyph subset of Weather Icons 2.0.10
  (`web/src/assets/weathericons-subset.woff2`, 10.7 kB) —
  `python3 -m fontTools.subset weathericons-regular-webfont.woff2
  --unicodes=U+F002,…,U+F076 --flavor=woff2` from erikflowers/weather-icons
  master + OFL 1.1 text (`OFL-1.1.txt`); `app.css` gains `@font-face` +
  `.wi-glyph`. npm `weather-icons` rejected — stale 1.3.2 (2015), not the
  2.0 icon set. `NOTICE` gains the Weather Icons entry (SIL OFL 1.1 font +
  MIT CSS/LESS/SASS).
- **Tests:** `weatherIcons.test.ts` pins the full mapping (every code × day +
  night), the agnostic set, the null contract, and glyph codepoints +
  name→glyph coverage (7 → 11 tests); `sysChartView.test.ts` pins the
  rendered glyph text per hour code + `wi-glyph` class (stride pins
  unchanged). Gate: `npm run check` green — root **1203 passed / 2 skipped**,
  web **203/203**, svelte-check 0/0. Scope guard honored: visibility gate,
  fetch logic, and the sys chart legend untouched.

### 2026-12-04 (15) — P2 step 6c: weather bar overlay (branch `p2/step6c-weather-bar`)

Third step-6 sub-step (plan above) — **step 6 is now complete** (6a
system monitor, 6b weather history, 6c this bar).

- **Helpers** (`web/src/pages/weatherIcons.ts`, pure): `wmoIcon` — WMO
  code → emoji with day/night variants for the sky-condition codes only
  (precipitation reads the same after dark), the structure of
  Open-Meteo's documented icon mapping adapted to zero-dep emoji;
  `irradianceColor` — clamped 3-stop night→twilight→full-sun RGB ramp;
  `iconStride` — ≥ 40 px between icons, never denser than 1/hour.
- **Spec** (`sysChart.ts`): `WEATHER_MAX_SPAN_MS` (one week) + the
  `weather` field (hours pre-filtered to the visible window — boundary
  hour kept, beyond-window dropped — plus the visibility flag; null
  until the first fetch).
- **View** (`sysChartView.ts`): a 24 px strip is reserved at the plot
  top and the areas' y-range stops below it — the requirement's
  buffer is structural and the geometry never shifts across the gate
  (zero line moves to the data-region center: `ZERO_Y` 145 → 157).
  Per-hour ramp rects at `fill-opacity: 0.6`, stride-thinned emoji
  icons on the absolute-hour grid (stable under panning), group
  `aria-hidden`, fade via the `weather-hidden` class.
- **Page** (`Then.svelte` + `lib/api.ts` + `app.css`): `fetchWeather`
  transport; `scheduleWeatherFetch` (one-week gate → coverage check
  against the loaded bounds → 300 ms debounce → ±1-day padded fetch,
  failures keep last-good rows) called imperatively from **every site
  that moves the sys window** (both zoom handlers, lifecycle init,
  re-link snap). Two reactive traps found and fixed en route, both
  stemming from `sysLastVisible` being a plain binding: an `$effect`
  on it never re-ran (→ imperative scheduling), and `$derived` gate
  state cached stale values (→ the gate is now read inline inside
  `rebuildSysSpec`). Weather arrivals rebuild through the existing
  lifecycle subscription to `$state` `weatherHours`. CSS: 0.5 s opacity
  transition, disabled under `prefers-reduced-motion`.
- Tests: `weatherIcons.test.ts` (7), spec gate/filter (+1), strip
  render (+1), then.test fetch matrix (+1: initial padded fetch, no
  request past the gate, refetch on coverage escape). Gate green: root
  **1203 passed / 2 skipped**, web **199/199** (+10 over 6b), svelte-check
  0/0. Harness **18/18** — strip renders (19 rects + 19 icons at the
  live view) and the hidden class lands after zooming past a week.
- **Follow-up fix (same branch, user review): the bar under-preloaded.**
  It fetched visible ±1 day with a hard escape check while the chart
  preloads 3× with a half-span buffer — panning outran the loaded hours
  and left empty stretches the series never show. It now reuses the
  chart's own primitives: `fetchWindowFor` for the pad (initial fetch =
  3× visible = 72 h at the default view; `clampWindow` shifts rather
  than truncates at the domain edge) and `needsRefetch` for the trigger
  (same `EDGE_BUFFER_RATIO` runway, debounce, and loop-freedom as the
  series loaders). The spec's window filter also gained a ±1 h edge
  margin so the straddling hour paints (the clip cuts the overflow) —
  previously the leading edge could miss up to an hour of bar. Tests
  pin the 3× span, the in-runway no-refetch, and both straddling-edge
  hours; gate unchanged (root 1203 / web 199) and harness still 18/18.
- Next: **step 7** (messages + push).

### 2026-12-03 (14) — P2 step 6b: weather history data path (branch `p2/step6b-weather-history`)

Second of the three step-6 sub-steps (plan above) — no UI: the storage,
fetch, and API plumbing the weather bar (6c) will read.

- **Store** — migration `007-weather-history`: hourly display-side rows
  (`weather_code`, `is_day`, `irradiance_wm2`) with
  `UNIQUE(site_id, hour_ts_ms)`; `WeatherHistoryStore` mirrors the
  forecast store (camelCase aliases, transactional `ON CONFLICT` upsert,
  bounded `readRange`). Schema-pin fixture + table list updated in the
  same commit (the pin's package deal).
- **Backfill** (`src/daemon/WeatherHistory.ts`, boot + every 24 h via the
  scheduler's immediate jobs): forecast-API `past_days=14` tail first
  (fresh recent hours the archive still lags on; future payload hours
  dropped), then archive-API chunks ≤ 30 days back to the one-year
  horizon, ending `now − 10 d` so the fresher tail hours win the
  overlap. Chunking bounds HTTP payloads only — every row stays hourly
  (the clarification recorded in the plan). A failed tail degrades to
  archive-only coverage out to `now` instead of aborting the run; no
  home location → one-time skip notice (sampler pattern). Both endpoints
  spike-verified live (`weather_code` / `is_day` / `shortwave_radiation`
  confirmed on the archive API; the forecast host timed out from this
  machine during the spike — params confirmed from docs, the runtime
  client retries transient failures).
- **API** — `GET /api/weather?from&to` (epoch ms; junk/inverted/oversized
  → 400 with a fix-it message, span cap 400 days) →
  `{ hours: [{ tsMs, weatherCode, isDay, irradianceWm2 }] }` in hour
  order, native hourly, read-only against the store (Open-Meteo calls
  live only in the daemon task). `WeatherHour`/`WeatherResponse` join the
  shared types; the auth-route loop covers the new path; `docs/api.md`
  gains the Endpoints row + section.
- Tests: `weather-history-store.test.ts` (3),
  `weather-history.test.ts` (5 — URL params, contiguous ≤30-day chunks,
  tail-first ordering, future-hour filtering, in-place re-runs, skip
  notice, tail-failure degradation, shape guard), server tests (+2 —
  shape + 400 matrix), run-daemon task-count +1. Gate green: root
  **1203 passed / 2 skipped**, web **189/189**, svelte-check 0/0.
- Next: sub-step **6c** (weather bar overlay on the system monitor:
  hourly irradiance gradient + WMO icons, ≤ 1/hour thinning, ≤ 7-day
  visibility gate + 0.5 s fade).

### 2026-12-03 (13) — PR #112 review: transient sequencing refs swept (branch `chore/drop-transient-step-refs`)

Addresses comment `4791825693` — user chose a repo-wide sweep on a
separate branch, stacked on `refactor/chart-view-core` so both land clean:

- **Rule added** (AGENTS.md → Comments): no step/phase numbers
  ("step 4", "Phase A", "P2 step 2") in code or comments — they describe
  build order, not behavior; state the enduring fact instead, sequencing
  lives in workplan.md. AGENTS.md's own step reference cleaned in the
  same commit.
- **Sweep** (62 files changed, ~90 sites): `src/`, `web/`, `tests/`,
  `AGENTS.md`, `docs/*.md` — both families: step refs (`step 5b`,
  `step-1 columns`, `P2 step 7`) and execution-phase tokens
  (`Phase 0…4`, `P1a/P1b/P1c`, `P2 decision`). Every comment keeps its
  logical context ("(P1c step 4) so both derive it identically" → "so
  both derive it identically"). One coupled behavior change: the Messages
  placeholder now says "arrive in a future update" (App.test matches).
- **Intentionally kept**: pair-tesla-key's user-facing "Step N of 3"
  wizard copy and VirtualKeyService's protocol-flow steps (durable
  process steps, not workplan refs); design.md's roadmap phase vocabulary
  (the definition site — other docs now describe it in enduring terms
  instead of pointing at phase numbers); charts-design.md P1/P2 (priority
  tiers); planning docs (workplan / TODO / requirements /
  charts-research).
- Gate green: root **1193 passed / 2 skipped**, web **189/189**,
  svelte-check 0/0. Verification grep: zero transient refs outside the
  intentional keeps.

### 2026-12-03 (12) — PR #112 review: shared chart view core (branch `refactor/chart-view-core`)

Addresses the three DRY comments from the pending review on PR #112:

- `4791730004` + `4791741645` (consts defined once): `MARGIN`,
  `FALLBACK_WIDTH/HEIGHT`, `DOT_SIZE/DOT_R`, and the clip-id counter now
  live only in the new `web/src/pages/chartViewCore.ts`; both views import
  them (the "MUST equal bsocChartView's MARGIN" comment is gone — there is
  only one definition). One shared clip counter also removes the
  `evcc-sys-plot-` prefix workaround.
- `4791877102` (interaction handling duplicated): the core owns the whole
  interaction surface — window transitions (`applyWindow`/`animateTo`),
  the down-only cursor rule + intersection markers, the preload spinner,
  mouse drag-scrub, two-pointer pinch, listener registration/teardown, and
  the handle plumbing. Each view now supplies only scene rendering + scale
  accessors via `ChartViewConfig` hooks (`window`, `render`, `tsAtX`,
  `xAtTs`, `markerPx`, `ruleBounds`, `markers`, `teardown`) — exactly the
  review's carve-out that rendering stays per-view.
- Sizes: `bsocChartView.ts` 560 → 195 lines, `sysChartView.ts` 540 → 194,
  core 442 (net −268 lines overall). Public seams unchanged
  (`createChart`/`createSysChart` + handle shapes) so `Then.svelte` and
  every test are untouched — the 189 web tests pass **unmodified** as the
  parity proof. Gate green: root **1193 passed / 2 skipped**, web
  **189/189**, svelte-check 0/0; headless harness **17/17**
  (interaction behavior identical end to end).
- Also on this branch: the step-6b plan's "Older: archive API" bullet is
  reworded — monthly chunks are **request batching only**; the archive API
  returns hourly rows for any date range, so `weather_history` stays
  hourly back to `now − 1 yr` (zoom anywhere = full hourly resolution).
  (Clarified after the user read "monthly chunks" as coarse granularity.)
- Comment `4791825693` (transient step references) is addressed on the
  stacked follow-up branch `chore/drop-transient-step-refs`, per the
  user's instruction to keep the repo-wide sweep separate.

### 2026-12-02 (11) — P2 step 6a: system monitor chart + linked zoom (branch `p2/step6a-system-monitor`)

First of the three step-6 sub-steps (plan above). A second D3 chart sits
below the sessions selector: four kWh area series (solar + grid export
above the centered zero line, grid import + home load below), fed by the
integrate metrics that were already shipped server-side.

- **Spec** (`web/src/pages/sysChart.ts`, pure): symmetric bipolar domain
  (±max over SHOWN series, d3-scale `nice`, empty → ±1 fallback), shared
  calendar x ticks (`xTicksMs`/`formatXTick` reused from `bsocChart.ts`),
  gap breaks at the EV line's 2.5 × bucket ratio, adaptive `formatKwh`
  (`0.05` / `1.2` / `12`), `sysReadoutAt` + `newestSysTs` mirroring the
  BSoC readout helpers.
- **View** (`web/src/pages/sysChartView.ts`): the `bsocChartView` shell
  duplicated per the plan's DRY section (shipped view stays stable; the
  scenes diverge structurally) + bipolar y scale, zero line, `d3-shape`
  area/edge paths with null-breaking, four cursor markers, kWh y labels.
  `MARGIN` identical to the BSoC view so both x-scales pixel-align; clip
  ids use a separate `evcc-sys-plot-` prefix (unique across views).
- **Page** (`Then.svelte`): second `createApiLoader` (independent
  refresh/failure; the window rides shared while linked), lifecycle +
  spinner effects mirroring the BSoC chart's, sys legend reusing the
  `.readout` classes with per-series `☀️ ⬆️ ⬇️ 🏠` toggles, and the
  **sync-zoom toggle** (default linked): gestures fan out both ways with
  equality guards on each sink (no loops), unlink is a flag flip only
  (no snap), re-link snaps the sys chart to the BSoC window (BSoC never
  moves). Session focus eases both charts through the existing
  animateTo → sink path.
- **Deviation from the recorded plan**: no `setCursorTs` on the shipped
  view — the shared `hoverTs` state drives BOTH readouts (the linked
  "legend at the cursor" requirement), while each chart keeps its own
  pointer-driven down-only rule + markers. `bsocChartView.ts` is
  completely untouched; cross-chart rule mirroring is a fast-follow. The
  plan section above is amended accordingly.
- Tests: `sysChart.test.ts` (8), `sysChartView.test.ts` (6),
  `then.test.ts` +5 (its view mocks now capture the page-registered sinks
  so tests can drive view events; linked fan-out, unlink no-op, re-link
  snap, cursor sharing, series toggle). Gate green: root **1193 passed /
  2 skipped**, web **189/189** (+19), svelte-check 0/0.
- Headless harness extended: **17/17** — second chart (4 areas + zero
  line + kWh legend + toggle), a wheel on either chart moves BOTH x-tick
  sets in lockstep, hovering the BSoC chart drives both legend timestamps,
  tab round-trip now remounts 2 svgs / 10 overlays.
- Next: sub-step **6b** (weather history data path: migration 007 + store
  + Open-Meteo backfill + `GET /api/weather`), then **6c** (weather bar
  overlay).

### 2026-12-02 (10) — P2 step 5b: session charging spans inside the band (branch `p2/step5b-charging-spans`)

Implements the 2026-11-13 Option-B decision. Spans are derived at read
time — no migration (events + ev_samples already carry everything):

- **API** — `SessionSummary.charging: ChargingSpan[]` (`startTsMs`,
  `endTsMs`, `energyKwh: number | null`); new pure `src/api/charging.ts`
  (event pairing + interval energy). Pairing: an unclosed start clamps to
  the session edge (unplug / read-time now — clock threaded from the
  server's injected `nowMs` so tests pin it), orphan stop ignored,
  duplicate start keeps the first, zero-length dropped. Energy = monotonic
  `charge_energy_added_kwh` delta over inclusive span samples — the same
  method as session `energyKwh`, so spans sum consistently with the total
  (resolves the decision's two open micro-decisions). Events are never
  pruned → spans always derivable; samples are → energy `null` past
  `retentionDays` (the optional field exists for exactly that). Samples
  queried only when a span exists (+2 queries/session row worst case,
  same accepted N+1 style as `socEdge`).
- **Chart** — `BsocSpec.bands` entries carry `charging` (mapped from the
  server-clamped API values; the client does no clamping); new
  `SESSION_TINT_INNER` (`rgba(76,110,245,0.22)` over the outer `0.10`)
  rendered as `.band-inner` rects in their own group so they stack above
  the outer tint and below the series lines; band rects now classed
  `.band-outer` / `.band-inner`. Zero-charge sessions render exactly as
  before (outer tint only).
- **Readout copy** — `sessionReadout` meta gains the charging-vs-plugged-in
  segment after `stopped:`: `charged <duration>` summed across spans
  (`formatChargingDuration`: `45 m` / `3 h` / `1 h 05 m`), with `(+X.X kWh)`
  partial span energy when the session total is still null (open
  sessions), `plugged in, not charging` for a zero-charge plug-in, and no
  claim at all when events are missing but session energy exists (daemon
  gap). Per-interval energy is API-only in v1 — there is no tooltip
  surface left to show it on.
- Tests: new `tests/api/charging.test.ts` (pairing edge cases, inclusive
  interval-energy boundaries, meter-reset safety), server fixtures
  (charging events + energy samples; injected-clock clamp assertion),
  selector copy matrix + duration units, spec band mapping, view inner
  geometry/nesting. Gate green: root **1193 passed / 2 skipped**, web
  **170/170**, svelte-check 0/0. Headless-Chrome harness re-run: **14/14**
  with the extended scene check (2 inner spans, correct fill, nested
  inside their outer bands).
- `docs/TODO.md` untouched (user's).

### 2026-12-01 (9) — Then chart: ×3 preload, earlier triggers, loading spinner (branch `feat/web-then-preload-spinner`)

User-requested lag reduction between pan/zoom and data display:

- **Preload window** — `FETCH_PAD_RATIO` 0.25 → **1** (every fetch = visible
  ±100 % → 3× visible; the initial load now fetches 72 h behind the unchanged
  24 h first paint, pinned via `initialVisible` instead of `bounds`).
  **Bucket pinned to the visible window's ladder rung**
  (`fetchSeries(..., bucketMs)`; the ladder + `autoBucketMs` moved to shared
  `src/api/types.ts`, `series.ts` re-exports) so a wider preload never
  coarsens the screen — same 5-min buckets at 24 h, ≤ ~1200 rows/request
  (server `MAX_POINTS` 4000; keep pad ≤ ~4.5).
- **Triggers** — `EDGE_BUFFER_RATIO` 0.1 → **0.5** (pan/zoom-out starts
  loading after half the runway is spent) and `REFRESH_COARSENESS_RATIO`
  16 → **8** (zoom-in refetches at ≈150 visible points instead of ≈38).
  Invariants documented at the constants: pad ≥ buffer, ratio > 1 + 2·pad,
  400·(1 + 2·pad) ≤ 4000. Tuning knobs live only in code: the three above
  (`bsocChart.ts`), `REFRESH_DEBOUNCE_MS` + `INITIAL_SPAN_MS` (`Then.svelte`
  / `bsocChart.ts`).
- **Loading spinner** — view-owned div in the chart container, anchored to
  the loading window's midpoint and re-anchored on every render (pans/zooms
  with the data; fixed 18 px; clipped offscreen by `.chart { overflow:
  hidden }`; `pointer-events: none` + `aria-hidden`), driven by the new
  `loader.state.refreshing`. Styles in `app.css` (Svelte scope can't reach
  view-created DOM), slowed under `prefers-reduced-motion`. First load keeps
  the skeleton — the view doesn't exist yet.
- Tests: bucket param (`api`), padded initial load + loader→spinner wiring
  (`then`), spinner anchor/reposition/dispose (`bsocView`), pad/rounding
  expectations retargeted (`bsoc`). Gate green: root **1185 passed /
  2 skipped**, web **164/164**, svelte-check 0/0. Bundle 65.4 kB gz (+1.1).
- Headless-Chrome harness re-run with 400 ms mocked latency: **14/14** —
  including the new spinner mid-flight check. The first run's 3 failures
  were stale harness expectations (4 zoom-out notches can't exhaust a 72 h
  runway; the spinner case hadn't crossed the coarseness ratio; pinch ran
  at the 2 h floor where zooming is impossible) — harness retuned, app
  unchanged.

### 2026-12-01 (8) — D3 migration Phase E: ECharts removed + housekeeping (branch `d3/phase-d-e`)

- `npm uninstall -w evcc-web echarts`; the ECharts adapter + dataZoom-era
  helpers (`windowToPercent`/`percentToWindow`, series-name constants) and
  their tests removed (−422 lines; web 166 → 159 tests). Zero `echarts`
  references left under `web/`.
- `NOTICE`: Apache ECharts → **D3/ISC**; `AGENTS.md` web + NOTICE bullets
  updated; `docs/charts-research.md` addendum with the measured before/after
  (218,033 → 64,284 gz, −70.5 %) and accepted trade-offs.
- `docs/TODO.md` untouched (user's "drop echarts?" item left to the user).
- Final bundle **188,581 raw / 64,284 gz** (zero echarts/zrender markers);
  gate green — root 1184 passed / 3 skipped, web 159/159, svelte-check 0/0.
- **Phases A–E complete.** Step-9 device-QA items recorded in the Phase E
  results above (pinch/drag feel, tick density, readout cadence).

### 2026-12-01 (7) — D3 migration Phase D: parity tests + headless-Chrome acceptance (branch `d3/phase-d-e`)

- jsdom parity render suite in `bsocView.test.ts` (6 → 14 tests; web 166):
  band geometry, edge-line rule, null-break subpaths, hidden series, tick
  placement, resize, `animateTo(0)`, dispose teardown (no `getBBox`).
- Rebuilt the throwaway step-4-style harness (raw CDP over Node's global
  WebSocket, in-process static + mocked `/api`, planted 3 h EV hole; lives at
  `/tmp/evcc-d3-harness/`, **not landed**): **13/13 checks in real Chrome** —
  scene/gap/band structure, hover readout, wheel ×1.25 (exact), cursor anchor
  unchanged, horizontal scrub (−4.0 h, span stable), zoom-out refetch +
  loop-freedom, coarseness refetch (3.9 h), series toggle, pinch
  freeze/reset with the 2 h floor clamp (first run caught the clamp — the
  floor works), resize (1152 → 872), tab round-trip leak check (1 svg +
  3 overlays), clean console. Full item list in the Phase D results above.
- Gate green: root 1184 passed / 3 skipped, web 166/166, svelte-check 0/0.
  Phase E (remove ECharts) next on this branch.

### 2026-12-01 (6) — D3 migration: multitouch-article review fixes (branch `fix/web-then-touch-gestures`)

At the user's request, reviewed `bsocChartView.ts` event handling against
*"Multitouch done right"* (Observable `@d3/multitouch`, via its public API —
the site itself rate-limited fetching). Architecture already matched the
article (touch events for pinch, store-previous-state deltas, midpoint
anchor, scroll suppression); four fixes landed as one-liner commits:

- **`d3.pointers` replaces all manual `clientX − rect` math** (d3-idiomatic;
  identical `getBoundingClientRect` path, minus our border oversight).
- **Pinch re-anchors on any touch-set change** (start/end) and tracks the
  first two touches at ≥2 fingers — fixes a real stale-baseline zoom jump
  when a third finger lands or lifts (the old `=== 2` / `< 2` logic left
  `pinchDist` stale; regression test verified to fail on the old code).
- **`touchstart` preventDefaults** (the article's "forgetting this line is
  bad™" lesson): kills emulated mousemove/click, the long-press callout on
  tick labels, and double-tap page zoom at the source — the `recentTouch()`
  500 ms clock and its three mouse guards are gone (real mouse input on
  hybrid devices is no longer swallowed for half a second).
- **Mouse drag-scrub pans via a window-level listener** so the scrub
  survives the cursor leaving the chart mid-drag (the article's
  pointer-capture note); `mouseup` was already on the window, the "rebase
  after re-entry" hack is gone. Touch needed no equivalent — touchmove keeps
  firing at the element where the touch started (the article confirms this
  is inherent to touch events).
- Not adopted (user): grab/grabbing cursor. Flagged separately, untouched:
  Safari `gesturestart` page-pinch (viewport has no `maximum-scale=1`; was
  equally true under ECharts — its own decision).
- Tests: 3 new in `bsocView.test.ts` (pinch re-anchor, touchstart cancel +
  live mouse, outside-chart drag) — each verified to fail on pre-fix code.
  Gate green: root **1184 passed / 3 skipped**, web **158/158**,
  svelte-check 0/0. Bundle 64,284 gz (+243 B vs Phase C's 64,041).

### 2026-12-01 (5) — D3 migration Phase C: D3 view behind ChartHandle (branch `d3/phase-c-view`)

`bsocChartView.ts` rewritten over `d3-scale`/`d3-shape`/`d3-selection`/
`d3-axis` consuming `BsocSpec` (`setSpec` replaces `setOption`); `Then.svelte`
touched minimally (`buildBsocSpec` + `setSpec`, `rebuildSpec` rename, stale
ECharts comments). Wheel path untouched; drag-scrub + two-finger pinch +
ported touch readout are new in the view. Adapter + golden kept until
Phase E. Bundle **64,041 gz (−70.6 % vs 218,033)**, no echarts markers.
Tests: mock ported, 3 new view smoke tests — gate green (root 1183/3 skipped
[env self-skip], web 155/155, svelte-check 0/0). "Nested bands" checklist
item deferred to P2 step 5b (API not shipped). Phase D (parity render suite +
rebuilt headless-Chrome checks) next.

### 2026-12-01 (4) — notifiers: decouple push routing from the ntfy priority label (branch `notifiers/decouple-push-routing`, PR #106)

Fixes the side effect of the 2026-11-28 signal-reduction work: with push
gated to `high` only, the ntfy `Priority` header (which echoed the event's
own priority) labeled every delivered push `high` — the phone stream looked
urgent end-to-end. Selection and presentation were the same value; they are
now orthogonal (user-approved plan: curated routing predicate + code-curated
display map, no new config knob):

- **Routing** (`src/notifiers/routing.ts`, replaces `priority.ts`):
  `shouldPush(event)` — the curated actionable stream (same membership as
  the old `high` set: real decisions, `charging-stopped` completion,
  `session-released` hand-overs, `failure` components `decision`/`ev-poll`,
  and the CLI `test`; dry-run verdicts, preambles, re-target churn, and
  transient failures stay log-only). `createPushGate` (was
  `createPriorityGate`) wraps the ntfy + Slack clients; `DEFAULT_PUSH_MIN_PRIORITY`
  and `meetsMinPriority` are gone.
- **Presentation** (`ntfy.ts`): `ntfyDisplayPriority(event)` — `failure` →
  `high`, everything else → `default` — feeds the ntfy `Priority` header,
  independent of routing. (`NotificationPriority` stays as the ntfy wire
  vocabulary only.)
- **Config:** `minPriority` parsing removed; `ENTRY_KEYS` shrink to
  `ntfy: ['type','server']` / `slack: ['type']`; both `priority` and
  `minPriority` hard-error (`knob removed — delete it; push selection is
  curated in code`), same refuse-and-stay-byte-untouched posture as the
  earlier knob removals. **Deploy note:** a live `daemon-config.json` still
  carrying `minPriority` will refuse at daemon start until the knob is
  deleted — the error names the fix. Dry-run validation guidance moved from
  the old `minPriority: "default"` escape hatch to watching `daemon.log` /
  the Messages tab.
- **Tests:** `priority.test.ts` → `routing.test.ts` (membership pins,
  unchanged contract); build/clients/config/daemon-config suites retargeted
  (header pins now `default` for non-failures; removed-knob rejection pins).
- Docs: README Notifications + daemon-config table, design.md §3.7.

### 2026-12-01 (3) — ntfy title reformat: `[evcc] <message>` (branch `fix/ntfy-title-plain-ascii`, PR #105)

The `·` separator in the ntfy `Title` header renders incorrectly in the iOS
ntfy app. `notificationTitle()` now emits `[evcc] <message>` for every event
type (e.g. `[evcc] plugged in`, `[evcc] charging stopped`, `[evcc] ⚠️`).
Push **body** strings unchanged — their ` · ` separators were not implicated.
Only consumer is the ntfy client's `Title` header; the API/web `title` field
is a separate stub (`readMessages()`), untouched.

- **Tests:** title expectations updated in `tests/notifiers/format.test.ts` +
  `tests/notifiers/clients.test.ts` (Title assertion lines only — the adjacent
  `Priority` assertions left byte-untouched to minimize merge conflicts with
  the notification-priorities work running in worktree 524be).
- Gate: `npm run check` green — root 1183 passed / 3 skipped, web 152/152,
  svelte-check 0/0.

### 2026-12-01 (2) — D3 migration Phase B: renderer-neutral spec extraction (branch `d3/phase-b-spec`)

Stacked on the Phase A docs commit. ECharts still shipping; `Then.svelte` and
the `ChartHandle` seam untouched (`buildBsocOption` kept as a one-line
composition of `buildBsocSpec` + `specToEcharts`).

- **Shipped:** `BsocSpec` (window, x/y ticks with baked labels, series points +
  dashed EV gap segments, session bands/edge lines, colors) + `buildBsocSpec`
  + `specToEcharts` reproducing the historical option field-for-field.
- **Tests:** the `buildBsocOption` block retargeted — 11 spec tests, an adapter
  golden pinning the full option (partial window + EV gap + closed/open
  sessions fixture), 4 ECharts-specific tests kept; file 80 → 82 tests.
- Bundle ~unchanged (218,137 gz vs 218,033 — pure refactor, +104 B).
- Gate: `npm run check` green — root 1184 passed / 2 skipped, web 152/152,
  svelte-check 0/0.
- **Stopped for review; Phase C (D3 view behind `ChartHandle`) awaits the
  user's go** per the phase sequencing (C→E strictly sequential).

### 2026-12-01 (1) — D3 migration Phase A: spike + measurements, GO recommended

Branches: `docs/d3-phase-a-results` (this docs commit) + `spike/d3-phase-a`
(throwaway prototype + measurement configs — **not for landing**). Phase A only;
Phase B not started (awaiting the user's explicit go).

- **Measured** (vite build, gzip -9): baseline 648,761 raw / 218,033 gz;
  echarts aliased out 120,753 / 42,419 → **ECharts share = 528,008 raw /
  175,614 gz (80.5 % of the bundle)**; D3 spike 185,082 / 63,068 →
  **−154,965 gz (−71 %) vs baseline**; spike + `d3-zoom` + `d3-transition`
  (rejected alternative) 71,831 gz (+8.8 kB).
- ⚠️ Saving is **55 kB gz better** than the plan's ~100 kB estimate (outside the
  ±30 kB flag threshold, favorable): ECharts landed at the top of its estimate
  while the d3 module set landed far under its 40–60 kB estimate.
- **Spike:** `bsocChartView.ts` over `d3-scale`/`d3-shape`/`d3-selection`/
  `d3-axis` only — SVG lines, real `xTicksMs` ticks, `pixelToTs` invert,
  `animateTo` via existing `startTransition`; wheel path in `Then.svelte`
  untouched. Gate green: root 1184 passed / 2 skipped, web 152/152 (2 new
  spike tests), svelte-check 0/0.
- **Decisions:** SVG confirmed; per-pixel min/max decimation deferred to a
  contingency (server auto-buckets to ≤400 pts — `AUTO_MAX_POINTS`; ECharts
  never used `sampling` either); hand-rolled pinch confirmed (architectural
  reasons, not size); 1-year density bounded server-side.
- **Recommendation: GO** — details in the "Phase A results" subsection above.
  Stopped for user review per the kickoff; `docs/TODO.md` and P2 step 6 untouched.

### 2026-11-30 (5) — D3 migration evaluation + plan written (branch `docs/d3-migration-plan`)

Planned-only, no code. Added the **"D3 migration — evaluation + plan"** section
(above): pros/cons of ECharts → D3, bundle estimates (218 kB gz today; ECharts share
est. ~130–180 kB; D3 subset est. ~40–60 kB), phases A–E (~4–5 days, Phase B
independently shippable), parity checklist, risks, and a **kickoff prompt** for
delegating execution to subagents — user will tee up execution in a later pass.
Sequencing decision: run **before P2 step 6**. No gate run needed (docs only).

### 2026-11-30 (4) — daemon: foreground output teed into daemon.log / daemon.err.log (branch `docs/daemon-todo-cleanup`)

Closes docs/TODO.md "daemon should write to daemon.log / .err.log in
foreground mode also": the foreground run printed to the Terminal only,
while `--bkgd`/launchd already wrote the log files through stdio redirection.

- **`daemonLifecycle.ts`** — `teeForegroundToLogs()` wraps
  `process.stdout.write`/`process.stderr.write` so every chunk is also
  `fs.writeSync`'d (synchronous: nothing lost on exit) to `logs/daemon.log`
  and `daemon.err.log`. Per-stream `fdReachesFile()` (dev+ino) skips a
  stream that already is the file — the `--bkgd` child and the launchd job —
  so no line ever lands twice. One stream failing to open doesn't stop the
  other; a runtime write error disables that tee, never the daemon. The two
  log-file names are now shared consts (spawn/showLogs/tee).
- **`daemon.ts`** — tee installed beside `installConsoleTimestamps()` in the
  foreground action, covering `--once` and continuous runs; the `--bkgd`
  parent returns before it. Setup problems print via `paint.error`.
- **Tests** — fd identity (true/false cases), tee writes string + Buffer
  chunks to both files, missing logs dir created, per-stream open failure
  keeps the other stream alive, failed setup patches nothing.
- **Docs** — README command table + run section, docs/daemon.md modes; the
  TODO item ticked (AGENTS.md leaves that file to the human — this was
  flagged and approved in the task's plan; revert that hunk if you'd rather
  tick it yourself).
- **Verified** — `npm run check` green; built-output smokes: Terminal case
  appends both files, stdio-already-the-file case writes each line exactly
  once.

### 2026-11-30 (3) — CLI invocations normalized to `npm run <command> -- <flags>`; `start --daemon` → `daemon --bkgd` (branch `feat/daemon-bkgd-npm-run-normalization`, PR #99)

Two TODO.md items done (human-maintained file left untouched — user ticks):
"Expose common commands in package.json to run via `npm run x`" and "Remove
`start --daemon` and move it to `daemon --bkgd`" (user confirmed interpretation
B: `--bkgd` runs the *collect daemon* detached; the vestigial stay-resident
mode is deleted outright, not relocated).

- **Scripts:** an npm script per CLI command, script name == command name;
  `start` runs `node dist/index.js start`, so `npm run start` really launches
  the interactive CLI (was `npm start start`). `npm start <command>` is gone.
- **Normalization:** every documented/hinted invocation now reads
  `npm run <command> -- <flags>` — ` -- ` is load-bearing (npm swallows dashed
  flags before it; negative coordinates look like flags). README, docs/daemon.md,
  docs/tesla.md, AGENTS.md, all `node dist/index.js …` hint strings in `src/`,
  `scripts/*.sh` echoes, `store-report.mjs`, `franklin_proxy.py`.
- **`daemon --bkgd`:** detached run of the daemon, stdio → `logs/daemon.log` +
  `daemon.err.log` (so `daemon logs` observes it like the launchd job);
  pre-checks `daemon.lock` (live holder / corrupt lock / `.ts` entry refused;
  `--bkgd --once` refused), then spawns `node <entry> daemon [--dry-run]
  [--debug]` detached + unref. **No new state** — the existing lockfile (already
  read by `status`) is the handle; `status` shows a bkgd daemon as running.
  **`daemon stop`** stops whatever runs: launchd bootout first (KeepAlive would
  resurrect a signaled launchd daemon), then any lock-holding process via
  `terminateProcess` (silent on nothing-to-stop / already-exiting).
- **Removed:** `start --daemon` + `keepResident()` + exit guidance. Key
  clarification recorded in the PR: the old stay-resident mode was
  services-only residency (never the collect daemon); its proxy-warming role is
  subsumed by the daemon's own Franklin-proxy ownership, and one-shots self-spawn.
- **Tests:** option pins updated; `start --daemon` guidance suite deleted
  (success-banner pin kept); +13 for `backgroundDaemonProblem` /
  `spawnBackgroundDaemon` / `stopBackgroundDaemon` (spawn/terminate seams,
  stale-lock via a real exited pid).
- Rebased onto PR #98 (`config:open` scripts, landed in parallel) — only
  AGENTS.md's Build Commands block and this Log conflicted; both intents kept,
  same-day entries renumbered per the established convention.
- Gate `npm run check` green post-rebase — root **1178 passed / 2 skipped**,
  web 150/150, svelte-check 0/0. Live read-only: `start --help` / `daemon --help` renders,
  `--bkgd --once` refusal, `--bkgd` already-running guard against the live
  launchd daemon. **Left for user validation:** a real `--bkgd` spawn + `daemon
  stop` background stop (would have touched the running daemon) — suggested
  smoke in the PR body.

### 2026-11-30 (2) — `config:open` / `daemon-config:open` npm scripts (branch `chore/config-open-scripts`, PR #98)

Closes the TODO.md item "Add convenience npm script to open config /
daemon-config json files in an editor" (TODO.md left untouched — user checks
it off). New `scripts/open-config.mjs` opens either hand-editable JSON in the
default editor — `$VISUAL` / `$EDITOR` first (shell-interpreted, like git;
the path is single-quoted so spaces survive), falling back to the platform
default (`open -t` / `xdg-open` / `start`). The config dir mirrors
`getConfigDir()` (`ECC_CONFIG_DIR` honored) but is resolved standalone so no
`npm run build` is required (unlike `store-report.mjs`); a test pins it
against `getConfigDir()` so the two cannot drift. The script never creates or
edits the file (consistent with the status-never-creates pin): an absent file
gets a how-it's-created hint (first `charge-from-battery` / `evcc config
--set-*`; `evcc daemon` for daemon-config) and still opens as an empty buffer.
npm wiring: `npm run config:open` / `npm run daemon-config:open`. Tests: +8 in
`tests/scripts/open-config.test.ts` (spawned-script + recorder-editor pattern
from store-report.test.ts — path resolution + ECC_CONFIG_DIR honoring, drift
pin, missing/existing notes, `~` default when unset, `$VISUAL` over `$EDITOR`,
space-quoting through the editor shell, usage + exit 2). Docs: README
`### Application config` + `### Daemon configuration`, AGENTS.md build
commands. Gate green (`npm run check`) — **1166 passed / 3 skipped** root, web
**150/150**.

### 2026-11-30 — README-agent diff cleanup: detail migrated to docs/; README-agent retired (branch `docs/readme-agent-migration`, PR #97)

Diffs `docs/README-agent.md` (2026.11.23 pre-rewrite backup) against the
user-rewritten README (based on `docs/readme-moar-cleanup`) and relocates every
omitted detail; README stays high-level install/use/develop per the new
AGENTS.md standing note. Where it landed: **`docs/tesla.md`** (new —
registration-vs-signin 412 gate, virtual-key pairing deep reference incl. the
three gates + options table, recreated-app recovery/rotation, VCP proxy
operation) and **`docs/daemon.md`** (new — launchd runbook, keeping the Mac
awake, verify/operate, caveats) hold the how-to/runbook depth;
**`docs/design.md`** absorbs behavior spec into existing sections (§3.1 startup
check, §3.3 geofence decline, §3.4 session-monitor spec + sleep/wake note,
§3.6.1 efficiency rule, §3.6.2 weather reserve, §3.6.4 re-targeting mechanics,
§3.7 priority/throttle) + **new §3.10 charging ownership + scheduled
charging**; knob defaults link the README `### Daemon configuration` table
rather than duplicating it. README gains only cross-links + the one-line
Tailscale caveat (user-approved). Deleted `docs/README-agent.md` +
`docs/tmp-README-notes.md`. Accuracy fixes in the move: the buffer-stop
contradiction resolved (unmanaged episodes are never stopped — 2026-11-14
ownership rule per `sessionMonitor.ts`, superseding "regardless of who
started"); `caffeinate -is` → `caffeinate -s` (launcher reality);
`DEPARTURE_LOOKBACK_MIN` documented attribution-only. Coordination: the
pending TODO "daemon-config.md" item should link design.md §3.10 for
`scheduledCharging` semantics (do not re-copy); README Development-section
trim remains a future pass. Gate `npm run check` green (web 150/150).

### 2026-11-29 — notifiers: drop the `priority`-knob migration; strict entry-knob validation (branch `notify/signal-reduction`)

Follow-up to the 2026-11-28 push-noise work (same PR #96): the user is the
only consumer and never used the deprecated `notifiers[].priority` knob, so
the compat layer is removed instead of maintained — `migrateLegacyNotifierKnobs`
and the `minPriority` alias are gone (the daemon-config reconcile no longer
rewrites knob names). The removed knob is now a hard error (`knob removed —
use "minPriority"`; the config refuses and the file stays byte-untouched),
and notifier entries validate every knob strictly (`ENTRY_KEYS` per type —
a typo like `minPrioriy` fails loudly instead of being silently ignored;
top-level unknown-key tolerance is unchanged and stays documented). Verified
before removal: the live `daemon-config.json` uses only `{"type": "log"}` /
`{"type": "ntfy"}` entries. Tests: alias/migration pins replaced with
rejection pins (config-level, resolve-level, and reconcile-untouched).
Gate green (`npm run check`).

**Follow-up (same day):** GitHub's rebase-and-merge reported conflicts on
PR #96 because the branch history carried the earlier conflict-resolution
merge commit (its workplan-Log resolution doesn't replay onto `main`).
Branch linearized onto `main` as 4 commits (tree verified byte-identical
to the pre-rebase tip via `git diff`), force-pushed — every GitHub merge
strategy is now conflict-free. Noted: PR #89 (`p2/step7-messages-push`) is
independently `CONFLICTING` against `main` (the known migration-007
retooling follow-up) — untouched here.

### 2026-11-28 — push-notification noise reduction: priority model + merged pushes (branch `notify/signal-reduction`)

**Goal (user request, approved plan):** reduce ntfy/Slack noise while keeping
logging granular — one notification per decision after a plug-in (fold in
plug-in + the decision-triggered charge start), no per-change re-target
pushes (aggregate into a session-completion summary), combine the scheduled
hand-over release with its expected charge start, and push only failures
where a planned session failed. Where useful, differentiate by priority (log
ships everything; push channels filter).

**Model:** every `NotificationEvent` now has a priority (`low`/`default`/
`high`) via the single `eventPriority` mapping (`src/notifiers/priority.ts`);
push clients (ntfy, Slack) are wrapped in a shared gate keyed on a per-entry
`minPriority` knob (default `"high"`); the log client is ungated. Pushed at
high: real decisions (accepted/declined/failed — dry-run verdicts are
`default`, log-only), `charging-stopped` completion (with `target a → b this
session` when the target moved — the only place re-targeting surfaces to
push), scheduled hand-overs (combined release + expected start), failures
component `decision` (incl. a new push when the consumer itself crashes —
previously silent) and `ev-poll` (a blind poller = sessions can't even
happen; user-approved deviation from "auto-start failures only"). Log-only:
`plug-in-detected` + `charging-started` (folded into the combined
`🔌✅/⛔/❌/⏭️` decision line), `session-retargeted` 📈/📉 (`low`), transient
failures (`battery-sample`, `session-monitor`, `re-target`, … — `low`; the
1/hr throttle stays).

**Config:** `notifiers[].priority` (static ntfy header) → `notifiers[].minPriority`
(shared ntfy+Slack filter); the deprecated key is accepted as an alias and
rewritten by the daemon-start reconcile pass (test pins byte-stable second
run). The ntfy `Priority` header now carries the event's own priority and the
`Title` header is humanized (`EVCC · plugged in`, …). README + README-agent
notification sections rewritten (two-push session example). Message
wording fixes: `scheduled_window` / `service_error` doubling removed;
`reasonDetail` renders after ` · ` with sentence prefixes (`starting: `,
`decision accepted — `) trimmed. D1 = completion rides `charging-stopped` (no
unplug-time push). Gate green (`npm run check`). Known limitation (documented
in format.ts/plan): the ✅ line reports the actuated start optimistically —
no confirm push if the car silently fails to charge afterwards.

### 2026-11-28 — README `### Daemon configuration` field reference (branch `docs/daemon-config-readme`)

Documented every `daemon-config.json` field in a new README `### Daemon
configuration` section immediately after `### Notifications`, in a
`| Field | Default | Description |` table styled like the CLI reference:
the 8 numeric tunables with defaults + integer ranges (from `FIELD_CHECKS` in
`src/utils/daemonConfig.ts`), the nested `autoStart` / `scheduledCharging` /
`notifiers` blocks (including the `scheduledCharging` yield/hand-over semantics
called out in TODO), and an 8-line intro covering file location, first-start
creation, reconcile-preserves-edits, hand-edit-only + `daemon restart`,
fail-loud validation, unknown-key tolerance, and the no-secrets rule. Docs
only; gate green. **Landed** on `main` 2026-11-28 via manual rebase +
fast-forward push (`git push origin docs/daemon-config-readme:main`) after
GitHub's rebase-and-merge failed with a server error; PR #95 closed.

### 2026-11-27 — proxy: compact one-liner for network-failure tracebacks (branch `fix/proxy-network-traceback-summary`)

**Cause (user report: long error in daemon logs):** `~/.ev-charge-coordinator/logs/daemon.log`
held ~1,148 full Python tracebacks — each ~40 frames of httpx/httpcore/franklinwh
forwarded line-by-line as `[proxy] ...` — nearly all ending
`httpx.ConnectError: [Errno 8] nodename nor servname provided, or not known`.
A Wi-Fi/DNS outage makes every Franklin call fail at connect; the proxy's
`handle_franklin_errors` catch-all suppressed flaky TypeErrors and httpx
*timeouts* via `_is_retried_transient`, but `ConnectError` is a `NetworkError`,
not a `TimeoutException`, so it fell through to `traceback.print_exc()` — and
Node forwards every stderr line into the daemon log. No local remedy exists
(run_read already retried reads — 2,164 `attempt N/3` lines in the same log;
`/auth` has nothing to fix; Node already logs its own compact
`ev-poll: getaddrinfo ENOTFOUND ...`).

**Change:** follow the existing `_is_retried_transient` precedent (one compact
line, traceback suppressed) —
- `python/franklin_proxy.py`: new `_is_network_failure()` →
  `isinstance(error, httpx.NetworkError)` (Connect/Read/Write/CloseError);
  `handle_franklin_errors` branches on
  `_is_retried_transient(e) or _is_network_failure(e)` with a 3-way reason,
  adding `network failure, no local action`. Output:
  `franklinwh gave up: ConnectError: [Errno 8] ... (network failure, no local action - traceback suppressed)`.
  Non-network errors keep their full traceback; the HTTP 500 body (`details`)
  is unchanged.
- `tests/proxy-smoke.test.ts`: predicate pins (`ConnectError`/`ReadError` →
  True; `ReadTimeout`/`ValueError` → False) + behavioral pin — a fake route
  raising `ConnectError` under `app_context` + `redirect_stderr` must yield
  status 500 with `franklinwh gave up` and **no** `Traceback` (and
  `ValueError` must still produce one). Direct call returns the
  `(response, status)` tuple Flask's route dispatch would unwrap — test
  handles both shapes.

**Gate:** `python3 -m py_compile` ✅; `npm run check` green — **1143 passed /
2 skipped** (root, incl. 11/11 proxy-smoke) + web **150/150**, svelte-check
0 errors / 0 warnings.

### 2026-11-17 — hand-over: restore at episode conclusion + idle release (branch `fix/handover-episode-conclusion-restore`)

**Incident (user report, evidence-backed):** the 2026-11-16 afternoon session
(40) charged to EVCC's 54% target, ended `Complete` at 17:41, and EVCC's 54%
stayed on the car all night — the user's 6am departure schedule found
SoC 54 ≥ limit 54, never started charging, and no foreign episode ever
appeared for the D4 restore to catch. Store: `user_charge_limit_percent = 60`
correctly snapshotted, `released_ts_ms` NULL, owners = `evcc` only, every
overnight `ev_sample.charge_limit_soc = 54`. Root cause: **both restore paths
are contingent on charging happening, but the leftover limit is what prevents
the charging**; the release path additionally required `Charging` (car was
`Complete`) and only detects start-at windows (their schedule is charge-by —
`DEPARTURE_LOOKBACK_MIN` is an attribution-only heuristic, documented as such
in README now; Tesla computes the real start `end − time-needed` internally
and exposes no window).

**Changes (user-approved Option A extended):**
- `daemon/handover.ts` job 1 (new): restore the user limit when EVCC's own
  episode **concludes** — managed session, not charging, limit ≠ user limit,
  and `lastOwner.fromTsMs ≤ latest charging_stop` (the claim predates the
  stop; the same shape as `needsOwnerAttribution`). The car just stopped and
  is still awake (~10 min post-charge), so the idle gap ahead holds the
  USER's limit before any scheduled charge evaluates it — the sleeping-car
  case resolves because the write lands *before* sleep, not at window time.
  Once per conclusion (keyed on the stop's ts, set only after a successful
  write → a failed write retries next tick); shadow logs `would restore`.
  Start/resume gaps are excluded by the claim-vs-stop test (a resumed
  episode re-claims with a newer ts, so the next conclusion re-arms it).
- Hand-over job 3: dropped the `chargingState === 'Charging'` gate —
  start-at activation and `handOverAt` now release an idle managed session
  too (its leftover limit would otherwise block the very schedule it hands
  over to); `restoredThisTick` suppresses the redundant second write when a
  conclusion restore landed in the same tick.
- Departure-window release trigger: **dropped** — the 12h lookback stays
  attribution-only (pinned by test); correctness no longer depends on
  catching an awake moment inside an arbitrary window.
- Tests: 8 new in `tests/daemon/handover.test.ts` (conclusion restore once /
  start-gap no-op / charging no-op / shadow / retry-after-failure / idle
  start-at release / idle handOverAt / departure-never-releases / incident
  night end-to-end). README "Charging ownership": conclusion-restore bullet,
  12h-provenance note, prioritize bullet now says charging-or-idle.
  Gate: `npm run check` green.

### 2026-11-16 — incident: migration-006 collision wedged the live store; schema guard + loud bookkeeping abort (branch `fix/store-schema-guard`)

**Incident (user report):** `[re-target] failed: no such column: user_charge_limit_percent`
every tick (ntfy + daemon logs) and the car would not auto-charge. **Root cause: two
branches shipped migration `006`** — `p2/step7-messages-push` (`006-notifications-push`,
version 6; stamped into the live store when the daemon ran from that branch 11-14/15)
and `feat/session-ownership` (`006-session-ownership`, version 6). `migrate()` trusts
`PRAGMA user_version`, saw 6, and skipped the ownership DDL forever: `sessions` lacked
`user_charge_limit_percent`/`released_ts_ms` and `session_owners` never existed. Every
session SELECT threw; the auto-start path threw in `recordSessionUserLimit`/
`appendSessionOwner` before any Tesla command — no start, no decision row.

**Repair (Phase 0, live 2026-11-16):** online `.backup` →
`~/.ev-charge-coordinator/backups/data-2026-11-16-pre-006-rewind.sqlite` →
`PRAGMA user_version = 5` (one stale read at the WAL/checkpoint boundary re-verified
clean) → daemon rebuild + restart applied `006-session-ownership` normally. Verified:
version 6, `session_owners` + both columns present, `decisions` CHECK gained
`scheduled_window`, no further column errors.

**Hardening (Phase 1, this branch):**

1. **Runtime schema guard** — `src/store/schema.ts` (expected-schema manifest, shared
   with `tests/store/schema-pin.test.ts`) + `verifySchema()` in `store/database.ts`
   (all three openers): the real tables/columns must match the manifest after
   migrate()/version checks, so a lying stamp fails loudly at open (missing artifacts +
   repair steps) instead of per-tick `no such column`. Regression tests reproduce the
   collision (v5 schema stamped 6).
2. **`decisionConsumer` bookkeeping abort** — arming / user-limit snapshot / ownership-
   claim failures now abort the start loudly (`auto-start aborted: store bookkeeping
   failed: …` + one `failure` push + a `service_error` decision row) instead of a
   silent log-only swallow with the car left uncharged.
3. AGENTS.md records the guard + the **migration numbers are allocated at merge time**
   rule (renumber a not-yet-landed branch's migration on rebase); the workplan conflict
   committed in `1698b48` is resolved here.

**Follow-up (owner: the `p2/step7-messages-push` agent, per user):** rebase + retool
that branch's migration on top of the ownership 006 — it must land as **007** and be
idempotent (`notifications`/`push_subscriptions` already exist in the live store from
its own earlier run).

### 2026-11-16 — consideration: where action-taking code lives (write-surface visibility)

**Question raised in PR #90 review:** `daemon/handover.ts` executes actions
(car limit restore, session release, notification) — should actions like these
be concentrated in one file rather than spread across modules, for
visibility/discoverability? (The premise was that actions so far lived in
`engine.ts`; they have not — `engine.ts` is pure by design, "pure, no I/O"
(design §3.3), and has never actuated.)

**Where writes actually live — the deliberate pure-policy / I/O-edge
convention.** Every daemon stage = pure policy module + edge module; the
edges own all I/O:

| Module | Actions it owns |
|---|---|
| `engine.ts` / `filters.ts` | none — pure verdicts |
| `daemon/decisionConsumer.ts` | `setChargeLimit`/`startCharging`, session arming, ownership claim, decision rows, notify |
| `daemon/sessionMonitor.ts` | `stopCharging`, stop-reason rows, notify |
| `daemon/reTarget.ts` | `setChargeLimit`/`startCharging`, target rows, ownership claims, notify |
| `daemon/handover.ts` | `setChargeLimit` (user-limit restore), release rows, notify |
| `daemon/EvPoller.ts` | events/session/owner rows, attribution, notify |
| `commands/vehicle.ts` (CLI) | `setChargeLimit`/`startCharging`/`stopCharging`, release/claim/limit bookkeeping |

Discoverability seam today: `runDaemon.ts` is the single assembly point where
each stage's write capabilities are injected as narrow typed deps — reading
that one file shows every write every stage can perform. The pure/edge split
is what keeps the policy layer testable with plain objects (the 1100+ unit
tests lean on it). **Do not move actions into `engine.ts`** — collapsing I/O
into the policy module would destroy that seam.

**Proposed follow-ups, in order of value (none implemented yet):**

1. **Extract a shared `releaseControl()`** (natural home: beside
   `daemon/ownership.ts`, or a small `release.ts`): the release sequence —
   `releaseSession` (store) + user-limit restore (car) + `session-released`
   notification — is currently implemented twice: `handover.ts`'s auto-release
   and the `release-charging` CLI handler (`vehicle.ts`). One function gives
   "what release means" a single home; the CLI keeps its extra UX around it
   (optional stop, `--limit`, prompting, reporting). This is genuine
   duplication — worth doing regardless of the rest.
2. **Converge car writes behind one port:** `api/server.ts` already defines
   `ActuatorPort` (`setChargeLimit`/`startCharging`/`stopCharging`), wired in
   `runDaemon` for the web-control fast-follow. Give every stage (daemon +
   CLI) that same port shape so the car-write surface has one definition to
   grep and document. Store writes stay in the repositories (already
   centralized); notifications stay behind the shared notify sink.
3. **"Who writes what" table in `design.md`** (the table above, kept current)
   — a cheap discoverability map for reviewers.

Scope: (1) is small and self-contained; (2) touches every stage's deps wiring
plus test fixtures; (3) is docs-only. If adopted: (1)+(3) first on a fresh
branch, (2) only if the extra indirection keeps paying for itself.


### 2026-11-15 — session ownership + scheduled-charging coexistence (branch `feat/session-ownership`)

**Problem (user report, evidence-backed):** EVCC aborted OEM-scheduled overnight
charging — `[session-monitor] stopped charging (battery_buffer)` at 2026-11-13
04:35 and 2026-11-14 01:35 killed scheduled sessions (sessions 36/37), and
EVCC's lowered charge limit left on the car capped any surviving scheduled
charge. Requirement reframed by the user around one rule: **if someone other
than EVCC starts a charging episode, EVCC must not manage it** — with an
ownership timeline per session and a `release-charging` command.

**Decisions (user-approved 2026-11-14/15):** D1 `session_owners` table (not a
JSON column — atomic cross-process appends, CHECK enum, queryable); D2
`start-ev-charging` counts as `manual`; D3 hands-off buffer interlock for
non-managed episodes (**this refines the 2026-11-03 "buffer stop regardless of
who started" decision** — Franklin hardware is the backstop for foreign
episodes, the accepted Mac-sleep posture); D4 restore the user charge limit
whenever EVCC doesn't own the active episode; D5 `scheduledCharging` config
block (`prioritize` default ON, `leadMinutes` 15, `handOverAt` fallback);
D6 `release-charging` (kebab-case), documented with all commands; D7 accept
the manual-vs-scheduled attribution heuristic (management treats both alike).

**What landed (8 commits):** migration 006 (`session_owners` +
`user_charge_limit_percent` + `released_ts_ms`; `decisions.reason_code` gains
`scheduled_window`) with schema-pin + `openStoreWritable` (CLI writes, never
migrates); OEM-neutral `EVService.getChargingSchedule?()` + `utils/schedule.ts`
window math + defensive Tesla wire mapping (legacy `scheduled_*` fields +
`charge_schedule_data` / `preconditioning_schedule_data`, unknown shapes
skipped); `daemon/ownership.ts` attribution (EVCC claims at command time cover
a later start; foreign starts label `scheduled` inside an active window else
`manual`; one rule covers observed transitions AND restart reconciliation);
monitor + re-targeter manage only EVCC-owned, unreleased episodes (resumes
claim as `evcc`); `daemon/handover.ts` (first in the chain) restores the user
limit on foreign episodes and auto-releases without stopping the car when a
start-at window activates (or `handOverAt` passes) — `session-released`
notification, TTL-cached schedule reads; engine `scheduled_window` decline
(fail-open on schedule-read errors); `release-charging` CLI (stop default,
`--keep-charging`, `--limit`, prompt fallback, ownership + schedule report);
`charge-from-battery --start` / `set-ev-charge-limit` record ownership
bookkeeping; `GET /api/sessions` gains `owners` (+ web fixtures); README
"Charging ownership" section + command table; docs/api.md. Gate green
(1126 + 150 web).

**Known limits / follow-ups:** manual-vs-scheduled labels are heuristic (a
manual start inside a schedule window reads `scheduled`); Tesla
`charge_schedule_data` / `preconditioning_schedule_data` shapes are mapped
defensively and need one live verification pass (misreads degrade safely to
`manual`); EVCC restores limits lazily (only while the car is awake — never
wakes a sleeping car just for a limit); web UI does not yet surface `owners`
(API serves it). Live validation runbook: an evening with (a) an EVCC session
ended by battery-buffer, (b) a manual app start, (c) the overnight schedule —
expect no `[session-monitor]` stop on the scheduled charge, limit restored to
the user value, `owners` timeline `evcc → scheduled`, and the car completing
to the user limit by the schedule's deadline.

**Review follow-ups (2026-11-16, same branch/PR #90):** the `15` lead-minutes
default hoisted to `DEFAULT_SCHEDULED_LEAD_MINUTES` (daemonConfig — one
source for the config default + both daemon fallbacks); the `managed` flag
renamed to `managedSession` (SessionStopInput/ReTargetInput fields, hand-over
local, test fixtures — `isManagedEpisode` kept as a distinct token). Gate
green both times. Open question answered in-thread: action-taking code stays
in the per-stage I/O edges (engine.ts is pure by design), with a proposed
follow-up to extract a shared `releaseControl()` (handover ↔ `release-charging`
duplicate the release sequence) and optionally converge car writes behind
the existing `ActuatorPort` seam.

### 2026-11-14 — PR #86 (P2 step 5) landed manually (GitHub mergeability flake)

GitHub's mergeability UI reported conflicts again after `origin/main` moved
twice (PR #84 + the tick-labels work), even though both rounds were resolved
on the branch (merge commits; last `11e9b16`) and CI was green on both Node
versions — the same flake as PR #78. Landed via git CLI from the main worktree
as merge commit **`dfe04f2`** ("Merge pull request #86: P2 step 5: Then-tab
sessions selector with 1s eased focus"; first parent `origin/main` at
`4a6763d`, second parent the branch head) — merge tree identical to the gated
branch tree (`ee4af9cc`), so the `npm run check` result transfers. GitHub
auto-marked PR #86 **MERGED**. The human's uncommitted `docs/TODO.md` edit in
the main worktree was not in the landing delta and stayed untouched.

### 2026-11-13 (4) — P2 step 5 complete: sessions selector

Branch `p2/step5-sessions-selector` (off latest `main`, which had gained the
axis-tick, integer-windows/touch-readout, and session-edge-line commits since
the plan was written). **Shipped** (requirements 2b "Sessions history
selector"; decisions D1–D3 agreed with the user): full-width Noph `Select`
below the Then chart (chart → readout row → selector → selected-session
readout); options carry the API `label` (`YYYY-MM-DD HH:MM`) + **`🔄` on the
open session** (D2); select → **1 s eased `dataZoom` focus** on the session
(window = session span + 10 % padding each side, 2 h floor centered on the
session, clamped into the domain — D3); **selected-session readout** re-homes
the removed hover tooltip's content (start → end time, same-day ends shorten
to `HH:MM`; `target … % · stopped: … · N kWh` meta with initial→final target
and missing parts omitted; EV/home SoC start→end with live-sample fallback for
open sessions — D1). Lazy pagination: one `catalog` unions the chart-coverage
pages and the selector's pages (`mergeSessions`, incoming-wins by id, newest
first) and pages in when the menu scrolls near its end (`nearListEnd` on a
capture-phase scroll listener).

**Structure:** pure `web/src/pages/sessionsSelector.ts` (labels/readout
formatting, `sessionFocusWindow`, `easeInOutCubic`/`easedWindow`,
`startTransition` over an injectable `TransitionClock`, `mergeSessions`,
`nearListEnd`; module named for the feature, plan had said `sessionFocus.ts`);
thin `bsocChartView.animateTo` (real rAF/performance clock, reduced-motion
jump, cancelled by wheel/pointerdown/touchstart or a newer call);
`Then.svelte` wiring. No API/schema change — `docs/api.md` already documented
the selector label contract.

**Two real bugs the render tests caught and this branch fixes:** (1) Noph
dispatches the Select's `change` after `await tick()`, so rapid re-selections
fire both events after the value already moved on — every handler then reads
the stale value and the focus silently no-ops. Focus is now driven by the
selection **value** (`$effect` on `selectedValue`; last selection wins).
(2) Noph's `bind:element` is the field box while the scrollable menu popover is
its **sibling**, so the pagination scroll listener never fired; it now anchors
on the Select's own listbox, resolved through the combobox's `aria-controls`
link.

**Tests:** web **125/125** (was 92) — 27 pure (`web/tests/sessionsSelector.test.ts`,
incl. frame-by-frame `startTransition` under a fake clock) + 6 render
(`web/tests/then.test.ts`, chart view mocked to expose `animateTo`; option
queries scoped to the menu container because the Select also renders a hidden
native `<option>` list and closed-popover items are `display: none` in jsdom).
`web/tests/setup.ts` gains popover-API + `scrollIntoView` + `CSS.supports`
shims (jsdom lacks all three; Noph Menu/Select need them). Browser smoke
(headless Chrome over raw CDP, mocked `/api`, throwaway harness — step-4
precedent): Then tab → select → eased frames (110 rAF ticks, settles) → lazy
refetch landing **byte-exact** on the focus window ± 25 % fetch pad — 4/4
checks. Touch/menu feel on real devices → step 9 QA.

Gate: `npm run check` green — root **1054 passed / 2 skipped**, web **125/125**,
svelte-check 0/0, vite build OK (644 kB raw / 219 kB gz).

### 2026-11-13 (6) — Then tab: tap readout labels to toggle BSoC series

Branch `feature/then-bsoc-series-toggle` (PR [#87](https://github.com/ericsoco/ev-charge-coordinator/pull/87)
issued on `origin/main`). User request: tapping the home
label/value in the Then readout row toggles the home BSoC chart series on/off;
same for the car (vehicle) label/value.

- **Pure `bsocChart.ts`:** new `SeriesVisibility` export (`{ ev, home }`);
  `buildBsocOption` takes a trailing optional `shown` arg (default both on). A
  hidden series renders `data: []` (EV's dashed gap `markLine` emptied too)
  and keeps its name/color slot, so `color: [EV_COLOR, HOME_COLOR]`, the
  readout swatches, and the view's find-by-name point extraction are all
  undisturbed — and the cursor-rule intersection dot hides itself (its points
  list comes from the emptied series data).
- **`Then.svelte`:** `shown` `$state` passed at both `buildBsocOption` call
  sites (the lifecycle `$effect` reads it, so a tap rebuilds the option
  immediately). The home/car readout items are now `<button>`s:
  `aria-pressed` = series visible, descriptive `aria-label` carrying the
  current value, `.off` dims the item when hidden, `::after` inflates the tap
  target ~6 px without affecting layout, plus a `:focus-visible` ring.
  Toggling affects only the chart line — the readout value keeps showing.
- **Tests:** 2 pure pins in `web/tests/bsoc.test.ts` (hidden EV → empty data +
  empty gap markLine, hidden home → empty data with names/colors stable) and
  `web/tests/then-toggle.test.ts` (jsdom render of `Then.svelte`, stubbed
  fetch per the App.test.ts pattern: both toggles start pressed and flip
  independently).
- **Rebased onto `origin/main` twice** (both rounds touched the same files):
  first onto `4a6763d` (MMM-DD tick labels + pixel-based tick spacing —
  `buildBsocOption` signature merged to `(..., nowMs, widthPx, shown)`;
  `shown` threaded through the new `rebuildOption`, whose `optionKey` guard
  now keys on window + width + visibility so a toggle is a key change on
  every rebuild path), then onto `dc1403a` after PR #86 (sessions selector)
  landed and moved main again — code replayed cleanly, only the Log entry
  region conflicted (both sides kept).
- Gate: `npm run check` green post-rebase — root **1053 passed / 3 skipped**,
  web **150/150** (+3 over main's 147), svelte-check 0/0.

### 2026-11-13 (4) — swipe tab navigation (touch)

Branch `feat/swipe-tab-navigation` (PR issued on `origin/main` at `051a98a`;
the `workplan.md` Log conflict with the (3) entry below resolved in the
rebase). On touchscreen devices, horizontal flicks navigate Now/Then/Messages;
mouse and trackpad behavior are unchanged (touch events only).

- **Pure `web/src/lib/swipe.ts`** (the `bsocChart.ts` no-DOM pattern):
  `classifySwipe` (deliberate flick = ≥ 48 px travel, ≥ 1.5× horizontal
  dominance over vertical, ≤ 700 ms; named constants) and `adjacentTabId`
  (TABS order — left = forward, right = back; **no wrap-around** at the ends,
  per agreed assumptions). 5 unit tests in `web/tests/swipe.test.ts`.
- **Wiring in `App.svelte`:** one-finger gesture tracking on the shell —
  `touchstart` in **capture** phase (chart libs that `stopPropagation` cannot
  hide where a gesture began) plus `touchend`/`touchcancel`; passive
  listeners, never `preventDefault`, so page scrolling and chart gestures are
  untouched. A second finger at `touchstart` (pinch attempt) cancels tracking.
- **Gestural isolation via `data-evcc-swipe-ignore`** (`SWIPE_IGNORE_ATTR`):
  the Then chart container (charts own their pan/pinch/readout interface) and
  the nav bar/rail (its own controls) ignore gestures starting on them; the
  start-time check is authoritative for the whole gesture (touch targets are
  fixed). Future charts opt in with the same attribute.
- **5 component tests** (`web/tests/swipe-gestures.test.ts`; jsdom
  `fireEvent` TouchEvent with plain coordinate touches — supported natively by
  jsdom 29's `TouchEvent`): both directions, no wrap at either end, chart +
  nav ignored, vertical / short-flick / two-finger ignored (with a sanity
  re-swipe on the same target).
- **Drag-following page-slide animation planned as a fast-follow** (see
  Fast-follows above) — not implemented here; the instant switch ships now.
- Test-invocation gotcha learned en route: `npx vitest run --root web` from
  the repo root externalizes noph-ui (Node chokes on raw `.svelte`); the npm
  scripts run vitest with cwd `web/` — that is the supported path.

Gate: `npm run check` green post-rebase (`051a98a`) — root **1054 passed /
2 skipped**, web **102/102** (+10), svelte-check 0/0. On-device swipe feel
pending user.

### 2026-11-13 (5) — Then chart: no bottom axis line, half-length label-colored ticks

User request (follow-up to the axis-tick work in 3ec9a09). `buildBsocOption`
now: **x-axis `axisLine.show: false`** (the horizontal line coincident with
the chart bottom is gone), **both axes' `axisTick` halved to 2.5 px**
(ECharts default is 5 — new exported `AXIS_TICK_LENGTH`) and recolored to
`AXIS_LABEL_COLOR` (`#909090`, same as the tick labels), and **y-axis gains
the same ticks with its `axisLine` explicitly suppressed**. Test pin added:
`suppresses both axis lines and draws half-length label-colored ticks`
(OptionShape grew `axisLine`/`axisTick` fields). Gate: `npm run check` green —
root **1054 passed / 2 skipped**, web **93/93**, svelte-check 0/0; `web/dist`
rebuilt for the Tailscale origin.

### 2026-11-13 (4) — cursor rule refinements: grey + y-axis bounds + line markers

Follow-up to the down-only cursor rule. The rule is now a fixed
**medium-light grey** (`#a6a6a6`, theme-independent) and **truncated to the
y-axis (grid) bounds** — top/bottom come from
`convertToPixel({gridIndex: 0}, [x, 100|0])` instead of spanning the whole
chart element (which included margins above/below the 0–100% axis). Two
**intersection markers** were added: a 9 px circle where the rule crosses
each BSoC line, stroked in the series color (`EV_COLOR` / `HOME_COLOR`,
2 px) with a 60% white fill; positioned via `sampleAtOrBefore` +
`convertToPixel`, so they sit exactly on the lines and hide when a series has
no sample at/before the rule (or during data gaps). Series points are
extracted from the option in `setOption` (name-matched, gap `null`s filtered);
markers re-align on every datazoom event and data reload while the pointer is
down (`currentPx`). Same canvas-gated manual-verify status as the rule itself.

Gate: `npm run check` green — root **1054 passed / 2 skipped**, web **92/92**,
svelte-check 0/0. `web/dist` rebuilt for the Tailscale origin.

### 2026-11-13 (3) — Then chart: hide session edge lines at wide zoom

Branch `fix/bsoc-hide-session-edges-wide-zoom` (user request): the dashed
session start/end `markLine`s clutter the chart when zoomed out, so they now
render only when the visible span is ≤ 1 week; the tinted `markArea` bands
stay at every zoom.

- Pure rule in `bsocChart.ts`: `SESSION_EDGE_MAX_SPAN_MS` (1 week) +
  `sessionEdgesVisible(visible)`; `buildBsocOption` emits session `markLine`
  data only when the predicate holds (empty otherwise).
- `Then.svelte`: the option is otherwise only rebuilt on data loads, so a
  zoom that crosses the week threshold without a refetch would leave stale
  lines — the debounced zoom callback (300 ms) now rebuilds the option when
  `sessionEdgesVisible` flips, riding the debounce so it never rebuilds
  mid-gesture. `edgesVisible` tracks the flag baked into the last option.
- Tests (`web/tests/bsoc.test.ts`, +3): predicate boundary (7 d shown,
  > 7 d hidden), option pins (empty markLine + intact band at 8 d span;
  both edge lines at exactly 7 d).

Gate: `npm run check` green on `main` (258c937, post-rebase) — root **1054
passed / 2 skipped**, web **92/92** (bsoc 66), svelte-check 0/0.

### 2026-11-13 (3) — Then chart: down-only cursor rule

Branch `feature/then-pointer-rule`. A 1 px vertical rule at the pointer's x
position, visible **only while the pointer is down** (user request): mouse
press-and-hold/drag (`buttons` bit in the zrender mousemove path + a DOM
`mousedown` that anchors the exact press point — covering click-without-move,
which also pins the readout there) and touch (`touchReadout` actions: `pin`
shows at the finger x, `freeze` keeps it during pinch, `keep`/`reset` hide it
on lift). Release (`mouseup` anywhere via `window`), pointer leave
(`globalout`), pinch-lift, and resize all clear it. A 500 ms `lastTouchAt`
guard keeps the compat mouse trail a tap leaves behind from re-showing the
rule. Overlay is a self-styled div created/removed with the chart
(`aria-hidden`, `pointer-events: none`, `currentColor` at 50% so it follows
the theme); `.chart` gains `position: relative` to anchor it. No tests —
`bsocChartView` is canvas-gated (jsdom `createChart` returns null) and has
never been unit-tested; behavior is manual-verify (below).

Gate: `npm run check` green — root **1054 passed / 2 skipped**, web **89/89**
(includes the axis-ticks additions from 3ec9a09), svelte-check 0/0. `web/dist`
rebuilt; manual check: press/drag on desktop shows the rule and hides on
release; tap/drag on phone shows it while down, hidden after lift.

### 2026-11-13 (2) — Then chart: zoom-refetch 400 + touch readout

Branch `fix/then-zoom-400-touch-readout` — both `docs/TODO.md` "CURRENT
CHART/APP BUGS":

1. **Zoom/pan froze the chart at 24 h** (`Refresh failed: read API responded
   400`). dataZoom windows are fractional (percent→time math); `fetchSeries`
   stringified them raw and the API's integer-epoch-ms contract rejected them
   (live-repro: `from=…5` → `400 {"error":"from must be an integer"}`, integer
   params → 200). `requested` stayed fractional, so every lazy refetch failed.
   Fixes: `fetchWindowFor` rounds the padded/clamped window, `fetchSeries`
   rounds both params, `apiGet` appends the server `{error}` body to the
   banner (`read API responded 400: from must be an integer` — the body was
   discarded, which hid the cause). Server unchanged.
2. **Static readout never updated on tap/drag.** zrender drops touch-derived
   `mousemove` on the pointer-events path (`isPointerFromTouch`) and its
   legacy synthesized events carry no `offsetX`; the old guard also reset to
   the newest sample on lift — on touch devices the row could only ever show
   the newest sample. Fix: pure `touchReadout` state machine in
   `bsocChart.ts` (single finger → `pin` at the touched x, persists after
   lift; second finger → `freeze` mid-pinch → `reset` to newest on full
   lift) wired by element-level touch listeners in `bsocChartView.ts`; the
   mouse path gained a `clientX`-rect fallback when `offsetX` is absent.

Gate: `npm run check` green — root **1054 passed / 2 skipped**, web **85/85**
(+8: rounding, error-body, integer-window, 5× touchReadout), svelte-check
0/0. `web/dist` rebuilt and live-served over Tailscale (`index-DFMLENfc.js`).
Manual regression (desktop wheel/hover; phone tap/drag/pinch) pending user.

### 2026-11-13 — demo access via Tailscale Serve (live-verified)

Branch `docs/tailscale-demo-access`. Immediate goal: show the WIP web app off-LAN
with ~no setup, without DNS/email moves. User executed setup steps 1–5 (Tailscale
on Mac + phone, same tailnet; `tailscale serve --bg 3002`; phone verified);
agent executed the verification matrix below. **No code changes** — the web client
fetches relatively (`/api/…`) and the server ignores `Host`, so same-origin holds
under any hostname.

- Serve config: `https://socobook-2025.taile3f535.ts.net (tailnet only)` →
  `proxy http://127.0.0.1:3002` (API + `web/dist`); `--bg` persists across reboots.
- Verification (2026-11-13, all pass): loopback `/api/now` no token → **401**;
  `web/dist/index.html` present (476 B); `tailscale status` node online;
  HTTPS `GET /` → **200** real app shell (hashed assets — not the placeholder);
  HTTPS `GET /api/now` no token → **401**; with `evcc api-token` bearer →
  **200** live JSON (vehicle 21% / battery 24%, fresh sample ages).
- Caveats: availability = Mac awake + Tailscale connected (daemon `caffeinate -is`
  covers idle sleep, not lid-close); free plan ≤ 6 users; viewer devices need the
  Tailscale app (or Funnel for a bare link); serve/funnel share the port — last
  command wins (`serve --bg 3002` restores private). Rollback:
  `tailscale serve reset`.

### 2026-11-11 — `dev:webhost` script added (LAN testing)

Branch `dev-webhost-script`. Root `package.json` gains **`dev:webhost`** =
`npm run dev --workspace=evcc-web -- --host`. The existing `dev:web` couldn't take a
`--host` flag: `npm run dev:web -- --host` appends the flag to the *inner* npm command
(`npm run dev --workspace=evcc-web --host`), where npm swallows it as unknown config
(`npm warn Unknown cli config "--host"`) — Vite then binds `127.0.0.1` only, so phones
on the LAN get "couldn't connect". Verified live: `dev:webhost` → `vite --host` →
`*:5173 (LISTEN)` + HTTP 200 at `http://192.168.42.43:5173/`; extra params also pass
through (`dev:webhost -- --port 5199` → `vite --host --port 5199`). Gate:
`npm run check` green.

### 2026-11-10 — workplan restructured for Phase 2; P2 plan + decisions recorded

Branch `docs/phase2-workplan-restructure`. **Phase 1 → history:** the P1c section and
all Log entries 2026-11-03 → 2026-11-09 moved to workplan-history.md as **Part 3**
(both headers and cross-pointers updated; history is now Parts 1–3). **workplan.md
now carries:** a refreshed Current state, the five **Open items carried from Phase 1**
(step-5 remainder per TODO.md, meter-reset-edge decision, `runtime.json` re-record bug,
re-target label wording, Franklin backfill → absorbed by P2 step 8), and the
**P2 — graphical UX** plan: scope = requirements 2026.Nov.07 exactly; steps 1–9
(scaffold → HTTP seam → Now → ECharts BSoC+Sessions → sessions selector → System
monitor + weather bar → Messages + Web Push → history depth → validation/docs);
fast-follows (start/stop actuation, manual refresh). All decisions resolved with the
user (Svelte 5 SPA, Cloudflare Tunnel, bearer token, in-app Web Push, ECharts over
uPlot, Noph UI, `web/`, express, polling, retention+rollups+backfill, `past_days`
weather, display-only v1) — rationale recorded in the decisions block, including the
SPA-vs-SSR answer (SSR adds a render server + hydration to a private data-driven app
for zero first-paint benefit; not a one-way door). design.md gains a §8 pointer. Also
retired the stale "Web GUI out of scope" bullet (superseded by Phase 2).
Gate: `npm run check` green — **1016 passed / 3 skipped** (docs only).

### 2026-11-11 — P2 step 1 complete: web scaffold + responsive shell

Branch `p2/step1-scaffold-shell`. `web/` added as npm workspace **`evcc-web`** —
single root lockfile, `npm ci` unchanged. Svelte 5 + Vite SPA: Noph UI
(`defaultTheme` + `NavigationBar`/`NavigationRail`), emoji tabs ⚡️/🔄/💬 exactly per
requirements, M3 4dp spacing, responsive swap at 840 px (bottom bar → left rail) with
safe-area insets; the three placeholder pages name the steps that fill them (3 / 4–6 /
7). Dev server proxies `/api` → `127.0.0.1:3002` (`ECC_API_PORT` overridable — the
step-2 contract). Root wiring: `check` now ends in `check:web` (vite build +
svelte-check + web vitest), new `dev:web`, `clean` covers `web/dist`, CI gains a
"Web app" step; root vitest was already scoped to `tests/**` (no change needed).
`NOTICE` created for ECharts (Apache-2.0, lands step 4). Fixes found while greening:
`.svelte` imports needed a local ambient shim (svelte's own `*.svelte` wildcard is
not pulled into the svelte-check program), tsconfig must include `src/**/*.svelte`,
vitest must resolve Svelte's **browser** build (server build throws
`lifecycle_function_unavailable`), and jsdom needs matchMedia/ResizeObserver/
IntersectionObserver/Web Animations polyfills (`web/src/test-setup.ts`). Noph license
read from its package at install — permissive (recorded here rather than NOTICE).
Gate: `npm run check` green — **1016 passed / 3 skipped** (root) + web build +
svelte-check **0 errors / 0 warnings** + **4/4 web tests**; `node dist/index.js --help`
OK. Dev-server smoke: index + `main.ts` 200, `/api/now` → 502 (proxy wired; step-2
server absent as expected). Known gap: README gets its "Graphical UX" section in
step 9 per plan.

### 2026-11-11 — P2 step 1 follow-up: web tests relocated to `web/tests/`

Review response: test files had been colocated under `web/src/` (a common modern
default) — but the repo pattern is a top-level `tests/` tree, and `web/` now mirrors
the root layout (`src/` + `tests/`). `git mv` moved `App.test.ts`, `tabs.test.ts`,
and `test-setup.ts` (→ `tests/setup.ts`, test infra out of shippable `src/`);
imports point at `../src/...`; `vite.config.ts` `test.include`/`setupFiles`
updated; `tsconfig` include gains `tests/**/*.ts` so svelte-check still typechecks
the tests. Root vitest is unaffected — its `tests/**` glob is root-relative and
does not match `web/tests/` (root count unchanged). Also answered for the record:
`vite-env.d.ts` in the scaffold is the standard Vite declaration file holding
`/// <reference types="vite/client" />` (import.meta.env/HMR + asset-import
typings); no runtime effect. Gate: `npm run check` green — **1016 passed /
3 skipped** (root) + web build + svelte-check **0/0** + **4/4 web tests**.

### 2026-11-11 — P2 step 2: daemon HTTP seam + read API

Branch `p2/step2-read-api` (3 commits; rebased onto main after step 1 landed).
**Shipped:** express read API inside the daemon (design §7): `GET /api/now`,
`/api/series` (server-side downsampling — bucketed AVG + W→kWh trapezoid
integration, 15-min gap cap, auto-bucket ladder ≤400 pts / hard cap 4000),
`/api/sessions` (paginated; label, target/stop_reason/SoC start–end tooltips),
`/api/messages` (final envelope, empty until step 7); bearer auth on every /api
route, dev-origin CORS, loopback `ECC_API_PORT ?? 3002`, static `web/dist` with
placeholder fallback, JSON 404s (no control endpoints), actuator wrapped on
`app.locals` for the start/stop fast-follow. Token:
`credentialStore.ensureApiToken()` (32-byte hex, notifiers-merge pattern)
surfaced via the daemon boot log + new `evcc api-token`; endpoint shapes in the
new `docs/api.md`.
Gate: `npm run check` green — **1053 passed / 3 skipped** (root) + web 4/4, svelte-check 0 errors.

### 2026-11-11 — P2 step 3 complete: Now tab live data

Branch `p2/step3-now-tab`. `GET /api/now` (step 2) now drives the Now tab:
single-column stack per the layout brief — vehicle card (giant SoC,
charging state + limit, freshness), home-battery card (SoC, solar/load,
freshness), brief session sentence ("Charging since 14:03, target 60%").
Stale badge when the battery sample is >5 min old (the sampler heartbeat —
vehicle age legitimately grows while the car sleeps). 10 s poll + refresh
on tab focus; skeleton first paint, friendly empty-store state, error +
retry, and a token panel on 401 (bearer token stored per device in
localStorage; paste from `evcc api-token`). New: `web/src/lib/api.ts`
(typed client), `web/src/lib/nowText.ts` (pure formatting),
`web/tests/now.test.ts` + `api.test.ts` (13 tests); App.test now stubs
/api/now.
Gate: `npm run check` green — **1053 passed / 3 skipped** (root) + web **17/17**, svelte-check 0 errors.

### 2026-11-11 — P2 step 3 follow-up: shared API types + page-agnostic load session

Branch `p2/step3-now-tab` (3 refactor commits). **Shared contract:** response
shapes lift to `src/api/types.ts` — one definition imported by the server
(`./types.js`, NodeNext) and the web app (bundler path; added to
`web/tsconfig.json` include); `docs/api.md` links it as the executable mirror.
**Colocation:** `nowText.ts` moves to `web/src/pages/` beside Now.svelte.
**Auth/refresh seam:** new `web/src/lib/apiSession.svelte.ts` — module-global
`session.needsToken` (any endpoint's 401, so whichever page is deeplinked first
gates the same way) + `createApiLoader` (initial fetch, interval, focus
refresh, keep-last-good-data, refetch-after-save); `TokenPanel.svelte` renders
from App off that flag; Now slims to rendering only.
Gate: `npm run check` green — **1054 passed / 2 skipped** (root) + web **18/18**, svelte-check 0 errors / 0 warnings.

### 2026-11-11 — P2 step 4 complete: BSoC + Sessions chart

Branch `p2/step4-bsoc-chart` (4 commits). **Shipped:** ECharts 6.1 (modular
`echarts/core` registration; `NOTICE` already credited it in step 1) driving the
Then tab per requirements 2b — dual BSoC line series (Vehicle + Home battery,
distinct colors) over one time x-axis, y-axis 0–100 %, **legend below**;
direction-aware wheel input (`classifyWheel`: vertical-dominant → zoom anchored
at the cursor pixel, horizontal-dominant → scrub) with ECharts pinch/mouse-drag
kept for touch/mouse, inside `dataZoom` clamped `minValueSpan`/`maxValueSpan`
2 h–1 yr plus axis bounds; session markers — dashed start/end `markLine`s (open
session: start line only) + tinted `markArea` band plug→unplug (open → now).
Axis tooltip carries the session block on hover/touch inside a band: start/end
time, EV % start→end, home % start→end (open → "in progress" / "→ now"; null
edges → "—"), then both series values. **Lazy loading** (requirements 2b): initial
24 h fetch, debounced refetch of the visible window +25 % padding when the view
leaves the loaded bounds or loaded data is >16× too coarse; sessions paged
(≤10 × 200, newest-first) until they cover the window; the user's window is
preserved and clamped into fresh bounds across refetches (also breaks the
fetch loop if bounds tighten).

**Plumbing:** the shared contract from the step-3 follow-up completed —
`SeriesResult` (+ `SeriesMetricName`/`Unit`/`Aggregation`), `SessionSummary`,
`SessionsResponse`, `ApiMessage`, `MessagesResponse` moved into the pure
`src/api/types.ts` (its header + docs/api.md already promised this; only `Now*`
lived there), server modules re-export so nothing downstream changes, and
`SERIES_METRICS satisfies Record<SeriesMetricName, MetricDef>` pins
registry↔union parity. `web/src/lib/api.ts` factors `apiGet` (same AuthError
semantics) and gains `fetchSeries`/`fetchSessions`.

**Structure:** pure `web/src/pages/bsocChart.ts` (option builder, window math,
tooltip formatter — 33 unit pins) + thin `bsocChartView.ts` (the only ECharts
runtime import; `createChart` returns null when the environment has no 2D
canvas, so jsdom never inits — it prints the expected `getContext`
not-implemented notice) + `Then.svelte` (skeleton / error+retry / keep-last-good
/ shared 401 gate mirror Now; ResizeObserver → `resize()`; chart element swap
disposes the old view). App shell test's fetch stub became route-aware
(`/api/now` | `/api/series` | `/api/sessions`).

Gate: `npm run check` green — **1054 passed / 2 skipped** (root) + web
**55/55** (was 18), svelte-check 0/0, vite build OK. Built JS after ECharts:
660 kB raw / 224 kB gz — step 9's load budget reviews this (modular imports
already applied). Known follow-ups for step 9 device QA: touch pinch/drag feel,
wheel scrub direction sign, legend/tooltip rendering on real screens.

### 2026-11-11 — P2 step 4 follow-up: helper header comments

Branch `p2/step4-bsoc-chart` — one-line `/** … */` headers on
`windowToPercent`/`percentToWindow` naming their semantics (displayed window ↔
dataZoom percent of the loaded `bounds`). Gate: web check green (55/55).

### 2026-11-12 — Then tab: static readout row replaces the hover tooltip + legend

Branch `fix/web-then-legend-readout` — docs/TODO.md "Then tab" legend +
tooltip-interaction items:
- The hover tooltip and the in-chart ECharts legend are both gone
  (`TooltipComponent`/`LegendComponent` unregistered). The page renders one
  static row below the chart:
  `Nov 12 09:35   [🟧] 🏠: 71.3% | [🟦] 🚗: 54.0%` — CSS squares colored with
  the `HOME_COLOR`/`EV_COLOR` exports (the missing color key), emoji glyphs in
  the labels, values rounded to the nearest tenth with exactly one decimal
  (em-dash when a series has no sample at or before the ts).
- X-only interaction: `ChartHandle.onPointerMove` (zrender `mousemove`/
  `globalout` → `convertFromPixel` on x) drives the readout, so session
  markLine/markArea hit areas cannot capture or affect it. On load and after
  pointer leave the row shows the newest loaded sample. Touch/pinch never
  emits mousemove, so values don't update mid-pinch (the TODO's mobile item).
- Pure logic lives in `bsocChart.ts` (`formatReadoutTs`, `formatBsocValue`,
  `sampleAtOrBefore`, `newestSampleTs`, `readoutAt`); deleted the tooltip
  formatter + helpers (`formatBsocTooltip`, `sessionAt`, `socSpan`,
  `sessionEndLabel`, `paramValue`, `TooltipParamLike`, `formatDateTime`).
- **Assumption:** the spec's ts format `MMM DD HH:SS` was read as a typo for
  `MMM DD HH:MM` and implemented as HH:MM.
- Gate: `npm run check` green — root **1053 passed / 3 skipped**, web **63/63**,
  svelte-check 0/0.

### 2026-11-13 — Then tab: chart interaction + lazy loading + dashed EV gaps

Branch `fix/web-then-chart-interaction` — the Then-tab chart interaction items
(follows the readout rework above):
- **Wheel dead at the chart**: zrender's dataZoom roam controller calls
  `eventTool.stop()` on every wheel over the grid (its per-dataZoom
  `zoomOnMouseWheel: false` filter runs *after* the stop, at another layer) on
  `painter.getViewportRoot()` — an inner div — so the bubble listener on the
  chart element never fired (root cause confirmed in-browser). The wheel path is
  now a capture-phase listener that owns the event (`preventDefault` +
  `stopPropagation`); zoom/scrub stay on `classifyWheel`/`zoomAt`/`panBy`.
- **Cursor-anchored zoom + hover readout were silently broken**: in ECharts 6
  `convertFromPixel({xAxisIndex: 0}, [px, 0])` returns NaN (the axis finder
  wants a scalar px), so `tsAtX` always returned null — the zoom anchor fell
  back to the window center and the readout to the newest sample. Fixed to the
  scalar form.
- **Zoom direction inverted**: `zoomAt` multiplied the span by its factor while
  its contract (and `ZOOM_PER_NOTCH`'s "×1.25 in") say factor > 1 zooms in —
  now divides; tests updated to the contract.
- **Lazy loading never fired**: the visible window was clamped into the loaded
  bounds, so `needsRefetch` could never see out of bounds and zoom-out stopped
  at the initial 24 h. Split the DOMAIN (now − 1 yr .. now, fixed at page init)
  from the loaded window: zoom/pan clamp into the domain, refetch
  (`fetchWindowFor(visible)`, 25 % pad) triggers when a visible edge enters a
  10 % buffer of a loadable loaded edge (or exceeds it) or on coarseness
  (unchanged); domain edges are excluded so a view parked at now cannot loop
  refetches. xAxis min/max follow the domain. Zoom-out past 24 h verified end
  to end in the browser.
- **Pinch freeze** (correcting the assumption in the entry above — zrender *does*
  synthesize `mousemove` from touch): the readout freezes while touches are down
  (capture-phase touch counting; fingers land one touchstart at a time) and
  resets to the newest-sample default when the last finger lifts.
- **Dashed EV gap lines**: pure `evGapLine` splits EV samples into runs at gaps
  > 2.5 × bucket width — solid runs with null breaks, dashed gap bridges, and
  dashed extensions from the first/last sample to the chart edges when the edge
  is more than a gap away; rendered as `[from, to]` coord-pair markLine items on
  the EV series (ECharts 6 has no `{coords}` item form — it logs "Invalid
  markLine data" and half-parses). Home series + session markers untouched.
- Window/refetch/gap math pinned in `web/tests/bsoc.test.ts`; canvas behavior
  verified in headless Chrome with mocked `/api` (18/18 checks: wheel root-cause
  probe, zoom/scrub, cursor anchor, zoom-out > 24 h, lazy-refetch coverage +
  loop-freedom, coarseness refetch, dashed segments over a planted 3 h EV hole,
  pinch freeze + resume).

### 2026-11-12 — Now tab: BSoC rounded to one decimal digit

Branch `fix/web-now-bsoc-rounding` — vehicle + home-battery big numbers rendered
raw `socPercent` (54.263). New pure `formatSocPercent` in `nowText.ts`
(`toFixed(1)`, null-safe "—") renders exactly one decimal (54.263 → 54.3,
54 → 54.0); `Now.svelte` routes both big numbers through it. Copy scan: the
captions/session line only show `chargeLimitSoc` and session `targetPercent` —
integer limit values, left unchanged. Tests: pure cases (rounding up/down,
54→54.0, 0/100, null/undefined) + a render-level case (54.263/54 → 54.3/54.0)
in `web/tests/now.test.ts`; existing render assertions updated to the
one-decimal form. Gate: `npm run check` green — 1053 passed / 3 skipped (root),
web 57/57, svelte-check 0/0.

### 2026-11-13 — Now tab BSoC rounding follow-up: trailing zero suppressed

Same branch `fix/web-now-bsoc-rounding`. Whole-number BSoC now renders `54%`,
not `54.0%`: `formatSocPercent` strips a trailing `.0` after `toFixed(1)`
(fractional values keep one decimal, `54.3`). Pure + render tests updated to
pin both forms. Gate: `npm run check` green — 1053 passed / 3 skipped (root),
web 57/57, svelte-check 0/0.

### 2026-11-12 — Then-tab session displays investigated: modeling, not rendering

Branch `fix/web-then-sessions-analysis` — read-only investigation, no code change.
Report (Nov 12, local): on the Then-tab BSoC chart, (a) a session ~09:30–15:40 with
EV BSoC flat the whole time while home battery BSoC rose significantly, and (b) a
session ~16:55 → still open at ~23:00 with EV BSoC rising until ~18:00 then flat.
Live store (`~/.ev-charge-coordinator/data.sqlite`) queried **read-only** and
compared against `ev_samples` / `home_battery_samples` / `events` / `decisions` in
those windows.

**1. What a session means today.** A session is one physical plug-in: opened on the
`plug_in` transition (Disconnected → anything) and closed on `unplug` (→
Disconnected) in `src/daemon/EvPoller.ts` (transition loop + `reconcileInitPlugIn`
for daemon-off plug-ins), persisted as `sessions.plug_ts_ms`/`unplug_ts_ms` by
`src/store/SessionStore.ts`, with closing aggregates computed over the full
plug→unplug span (`src/daemon/sessionAggregates.ts`). It **includes
plugged-in-but-not-charging (idle) stretches** — charging activity appears only as
`charging_start`/`charging_stop` rows in `events` *inside* the session, never as
its boundaries.

**2. What produced the two Nov 12 spans** (plug/unplug timestamps plausible in
both cases — observed live, precise to the second; `ev_samples` coverage is sparse
where the car slept, by design):
- **Session 35 — 09:32:14 → 15:38:15 (closed; 0.0 kWh / 0.0%):** `plug_in` at
  09:32:14 (Disconnected→Stopped). The decision engine declined to charge —
  `below_buffer`: "home battery 23.158% is at or below the 30% buffer". The car sat
  plugged in, `Stopped`, EV BSoC flat at 36% the entire window (no
  `charging_start` ever fired). Home battery BSoC rose 23.6%→80.9% on solar
  (~2.0–3.3 kW PV charging the battery). "Flat EV BSoC + rising home battery" is
  one real plug-in session with **zero charging activity** — the designed
  below-buffer behavior, folded into one tinted band.
- **Session 36 — 16:51:20 → open (~23:40):** `plug_in` 16:51:20, decision
  `started`, `charging_start` 16:53:17 — charged 32%→42% at ~22.8 kW (+6.3 kWh)
  until `charging_stop` 18:01:21 (`stop_reason: target_reached`, session target
  42%). The car then stayed plugged in (`Stopped`, SoC flat ~42→41%) with no unplug
  observed, so the session is still open and its band runs plug→now. "Rising until
  ~18:00 then flat" is charge-then-idle inside one plug-in session.
(Session 34 — Nov 10 19:27 → Nov 11 16:54, 14.98 kWh — has the same shape:
overnight idle after charging completes is folded into the session.)

**3. Does the chart render the rows correctly?** Yes. `web/src/pages/bsocChart.ts`
draws `markArea [plugTsMs, unplugTsMs ?? now]` + dashed `markLine` at plugTsMs
(+ unplugTsMs when closed), filtered by overlap with the loaded bounds
(`sessionsInWindow`); tooltip membership (`sessionAt`) matches the band bounds
exactly; `src/api/reads.ts` passes `plug_ts_ms`/`unplug_ts_ms` through unchanged;
`Then.svelte` pages sessions until they cover the fetch window. Bands cannot be
misplaced or mislabelled relative to the session rows — the chart faithfully
renders what the rows record. The mismatch is between what a tinted
"Charging session" band *implies* and what a plug→unplug row *means*.

**4. Root cause + options (NOT implemented — plan only).** Root cause is
data-modeling/semantics: "session" = plugged-in time, but users read the band as
"charging". Options for a future change:
- **A. Charge-scoped sessions** — session = `charging_start`→`charging_stop`
  (possibly several per plug-in). Fixes the reading directly but changes the
  semantics the decision engine and closing aggregates (energy/efficiency over
  plug→unplug) and the CLI `sessions` view are built on; would need a separate
  plug/visit concept.
- **B. Charging spans inside the band (recommended lean)** — keep session semantics
  (decisions/aggregates untouched); derive charging intervals from `events`
  (already records `charging_start`/`charging_stop`) or `ev_samples` charge-rate
  columns, expose them on `/api/sessions`, and render them as the tinted band with
  the plug→unplug span as a lighter outer band. Tooltip gains "charging
  16:53–18:01 (+6.3 kWh)" vs "plugged in 09:32–15:38 (0 kWh)".
- **C. Label/affordance only** — rename the band "Plugged in", dim/hatch idle
  portions, tooltip carries charging time + energy. Cheap, but flat lines inside
  bands still read as missing data.
- **D. Sample-derived spans** — as B, but charging spans computed at chart/API time
  from `ev_samples` charge-rate/SoC deltas; no event dependency, noisier across
  sleep gaps.

Recommendation: **B** (optionally +C): the `events` data already exists, session
semantics stay stable for the decision engine/aggregates, and the chart gains an
honest charging-vs-idle-plugged distinction. Also decide whether a zero-charge
plug-in like session 35 should tint at all.

Gate: `npm run check` green (no code change; verified before commit). Live-store
access strictly read-only (`sqlite3 …?mode=ro`); no data mutated.

### 2026-11-13 — Integration: web fixes merged onto one branch + PR

Branch `fix/web-now-then-fixes` merges `fix/web-then-chart-interaction` (which
itself carries `fix/web-then-legend-readout`), `fix/web-now-bsoc-rounding`, and
`fix/web-then-sessions-analysis`. The only conflict was workplan.md Log entries
added in parallel (both kept verbatim). Coherence pass over the merged chart code
confirmed one legend/readout implementation (the static readout row), no leftover
tooltip option or `TooltipComponent`/`LegendComponent` registration, and tests
against current exports. Gate: `npm run check` green — root 1053 passed / 3
skipped, web 77/77, svelte-check 0/0. PR opened for human review;
legend ts format `MMM DD HH:MM` flagged in the PR body for confirmation (the
spec's `HH:SS` was read as a typo). **Landed** 2026-11-13: GitHub's mergeability
UI stayed flaky on the merge-commit PR (transient conflict claims with base
`main` an ancestor of the head), so it was landed manually via git CLI as merge
commit `bcde073`; GitHub auto-marked PR #78 MERGED, CI green on Node 24.x + 26.x.

### 2026-11-13 — Session-band semantics decided: Option B (P2 step 5b planned)

Branch `docs/p2-charging-spans-plan` — the 2026-11-12 investigation's options
resolved with the user: **Option B, charging spans inside the band** — session
semantics unchanged (plug→unplug; decision engine + closing aggregates
untouched); charging intervals derived from `events`, exposed on
`GET /api/sessions`, rendered as a stronger tint inside the lighter plug→unplug
outer band. **Zero-charge plug-ins render like other sessions** (user): edge
`markLine`s + lighter outer band across the whole span — "plugged in, not
charging", answering the investigation's open question (yes, they tint). Option
C's rename/hatch affordances not adopted as a workstream. Written up as **P2
step 5b** (after step 5, targeted before step 9; numbered 5b so historical step
references stay valid) — see the plan section. Gate: `npm run check` green
(docs only).

### 2026-11-13 — Then tab: x-axis tick spacing + (H)H(:MM) am/pm format + lighter tick color

Branch `chart/axis-ticks` — the TODO.md "axis ticks" block (user-maintained, left
unticked there). All knobs live as exported constants/functions at the top of
`web/src/pages/bsocChart.ts` for user tweaking: `X_TICK_MIN_INTERVAL_MS` (30 min
floor on tick spacing via `xAxis.minInterval` — larger = wider spacing),
`AXIS_LABEL_COLOR` (`#616161` medium-dark grey, applied to x **and** y axis
labels since the TODO item is generic), and `formatXTick` (pure, local-time
`(H)H(:MM) am/pm` — no leading zero, no trailing `:00`; `12am`/`12pm` at
midnight/noon). Tests: 4 `formatXTick` cases (TZ-safe local construction) + 2
option pins (minInterval/color wiring, formatter output) — `web/tests/bsoc.test.ts`.
Known limitation: at multi-day+ zoom the formatter still emits time-only labels
(e.g. `12am` at midnight ticks) per the spec; if the wide view needs dates,
extend `formatXTick` (or make it span-aware). Gate: `npm run check` green —
root 1054 passed / 2 skipped, web 81/81, svelte-check 0/0. Re-validated after
merging `origin/main` (incl. `fix/then-zoom-400-touch-readout`, auto-merge no
conflicts): web 89/89.

### 2026-11-13 (2) — Then chart: MMM-DD tick labels at wide zoom + pixel-based tick spacing

Branch `fix/chart-tick-labels-spacing` — user report on the axis-ticks change
above: (a) tick labels no longer show MMM-DD, only time of day (the entry's
known limitation, confirmed as a bug), (b) ticks can still crowd — "in pixels,
not in time". Fixes both; the known limitation above is resolved.

- **Labels** (`formatXTick`): `MMM-DD` (e.g. `Nov-12`, zero-padded) at day
  boundaries — wide-zoom tick grids land on midnights, so dates appear exactly
  where the spacing is a day or more; `(H)H(:MM) am/pm` otherwise. The old
  `12am` midnight case is replaced (midnight IS the date case); separator is a
  one-line tweak in `formatXTick` if `MMM DD` is preferred.
- **Spacing** is now pixel-based: `xTickStepMs(spanMs, widthPx)` picks the
  smallest rung of a step ladder (30 min … 365 d) clearing both
  `X_TICK_MIN_GAP_PX` (80 px, new knob) and `X_TICK_MIN_INTERVAL_MS` (30 min
  time floor, kept); `xTicksMs(visible, widthPx)` places that step on a
  calendar grid (day+ rungs on local midnights via a global day-index anchor so
  panning never slides ticks; sub-day rungs on midnight-anchored round local
  times) and drops ticks within `X_TICK_EDGE_MARGIN_PX` (30 px) of the window
  edges so labels never clip the canvas. New knobs sit with the old ones at the
  top of `bsocChart.ts`.
- **Rendering** uses ECharts' public `axisTick/axisLabel.customValues` (exact
  tick positions) instead of `xAxis.minInterval`. Empirical probes against
  echarts 6.1.0's `TimeScale` showed its nice ticks cannot honor a pixel
  floor: multi-level interleave (month ticks against the day grid → 1-day
  gaps ≈ 28 px at 30 d/800 px) and "span overflow" phantom ticks leak into
  the tick set; `minInterval` is only a rough guide (its interval buckets
  round down at boundaries). `buildBsocOption` gained `widthPx`;
  `Then.svelte` passes `view.width()` and rebuilds the option after every
  debounced pan/zoom gesture and on resize (option-key guard keeps a
  setOption-echoed datazoom event from looping rebuilds). Mid-gesture the tick
  set derives from the previous window and snaps on settle (same staleness
  class as the old minInterval approach).
- Tests (`web/tests/bsoc.test.ts`): `formatXTick` midnight → `MMM-DD` (the
  `12am` pin moved to the sub-minute case), 5 `xTickStepMs`, 5 `xTicksMs`
  (midnight grid labels, sub-day round times, ≥80 px gap matrix over
  spans×widths, edge margin, global-anchor stability), option pins on
  `customValues` wiring. Gate: `npm run check` green — root 1053 passed /
  3 skipped, web 114/114, svelte-check 0/0. Render-level verification
  (throwaway jsdom + SVG-renderer probe): labels land exactly at
  `customValues`, no scale-tick leakage.

### 2026-12-04 — Sys chart: into/out-of-system direction, paired groups, table legend

Branch `feat/sys-chart-energy-direction` — resolves TODO.md "everything is
rendering above the centerline" with the user's clean into/out-of-system
divide. Two commits.

- **API** (`da8f8cd`): `battery_charge` / `battery_discharge` added as
  `/api/series` integrate metrics over `power_w` (`MAX(-power_w,0)` /
  `MAX(power_w,0)`) — the data was already ingested (the sampler writes
  `power_w` + the day-so-far counters every tick), only the series
  registry lacked them; no new Franklin call, no migration. **Sign
  finding:** the repo's "positive = charging" comments were wrong —
  verified against the live store: `power_w ≈ home_load − solar − grid`
  holds to 1.4 W mean residual over 20,415 samples (positive =
  discharging) and counter correlation agrees (1701:35 / 2011:46
  pure-charge/discharge intervals). Comments corrected in
  `BatterySampler`, `types/battery.ts`, `series.ts`, `docs/api.md`.
- **Chart** (`b80faf2`): six series in `SYS_SERIES_KEYS` order —
  solar, gridImport, batteryCharge | batteryDischarge, gridExport,
  homeLoad — with `SYS_DIRECTION` (+ above = into system, − below = out)
  applied in `buildSysSpec`; `SysData`/readout stay magnitudes. Visibility
  re-keyed to groups (`solar/grid/battery/homeLoad` via `SYS_GROUP_OF`):
  a pair shares one toggle + one `aria-pressed`, so charge/discharge and
  import/export can never diverge. One color per group (user-picked):
  solar `#f9a825`, grid `#9775fa`, battery `#94d82d`, home `#15aabf`.
- **Legend** (`Then.svelte`): the user's exact labels/order as a
  two-column table — `.sys-readout` grid of `max-content` label/value
  tracks, rows via `subgrid` (both gutters pinned to the 16 px token) so
  every kWh value left-aligns; `.sys-legend-sep` spans both tracks
  (labels+values width exactly) as a 1 px `#9aa0a6` border with 2 px
  margins between the into- and out-of-system groups. Irradiance row
  reworded to `☀️⬇️ Solar irradiance: <x W/m²>`, kept as the final
  non-toggle row. Chart aria-label updated.
- Tests: series-order + direction pins, group-exclusion from points and
  domain, pair-color equality (`sysChart`/`sysChartView`), readout-label
  splits + legend structure/order + linked-pair toggle end-to-end
  (`then.test.ts`), battery sign-split integration at exact 0.275 /
  0.1375 kWh (`tests/api/series.test.ts`). Gate: `npm run check` green —
  root 1203 passed / 2 skipped, web 229/229, svelte-check 0/0.
  Not done (deliberately): `docs/TODO.md` left for the user to tick;
  `docs/requirements.md` system-monitor section still lists the old
  four-value layout (dated-update style — user's call to append).

### 2026-12-04 (2) — Sys chart refinements: y-tick units, corner labels, legend single-line fix

Branch `feat/sys-chart-energy-direction` (same branch, commit `fb6a44f`) —
three user follow-ups on the change above.

- **y-axis units:** the outermost displayed y ticks (top and bottom only)
  now read `<value> kWh` — **kWh, not kW**: the series are energy per
  bucket (`aggregation: integrate`, `unit: kwh`), which also matches the
  legend's `<x kWh>`; the user's "I believe this should be kW" was
  corrected in-flight and they can override. The suffix needs gutter room
  the shared 46 px cannot hold, so the sys view gained a local
  `SYS_MARGIN = { ...MARGIN, left: 64 }` (BSoC untouched — note: the two
  charts' plot left edges now differ by 18 px; widening the shared
  MARGIN instead is a one-liner if the user prefers alignment) and the
  sys chart's tick text is pinned to 12 px (was the inherited 16 px body
  size — chosen to match the weather glyph; `:global` because Svelte
  prunes selectors whose nodes are d3-created at runtime).
- **Corner labels:** SVG `text.corner-label` pair overlaid above the
  areas — "Energy added" top-left (just under the reserved weather
  strip) and "Energy used" bottom-left (just above the x-axis), 11 px,
  `fill: light-dark(#a0a0a0, #5f5f5f)` — the literal inversion, so both
  schemes get ~2.6:1 low contrast. Dark mode exists (`<meta
  name="color-scheme" content="light dark">` in index.html; the weather
  icons already used `light-dark()`).
- **Legend single-line fix:** the user's screenshot showed items flowing
  side-by-side in two columns with values dropped to a second line —
  root cause: `.sys-readout .readout-item` was missing
  `grid-column: 1 / -1` (only `.readout-ts` and the separator had it),
  so buttons auto-flowed across the two `max-content` tracks and each
  button's subgrid collapsed to one column. One-line fix; the table
  layout (their chosen option) stays: one item per row, label cell |
  value cell, values left-aligned.
- Tests: outer-tick unit pin (interior ticks — including zero — stay
  bare), corner-label geometry + style pins (`PLOT_LEFT` 46 → 64 for the
  sys-local gutter). Gate: `npm run check` green — root 1203 passed /
  2 skipped, web 231/231, svelte-check 0/0.

### 2026-12-04 (3) — Sys chart: two-line kWh ticks, one-decimal labels, alpha-ramp fills

Branch `feat/sys-chart-energy-direction`, two commits (`201e7db`,
`c7e83d2`) — three user follow-ups; the gradient was isolated in its own
commit for easy iteration/rollback, as requested.

- **Two-line y-tick units** (`201e7db`): the suffix form was cramping
  the chart through a widened gutter, so `SysSpec.yTicks` gained an
  optional `unit` (outermost ticks only) and the view stacks it as a
  `<tspan>` under the value — `x` copied from the tick text (d3's
  `−(tickSize 2.5 + padding 3) = −5.5`) so both lines right-align; the
  axis resets `textContent` each call, so re-renders never duplicate it.
  The widened `SYS_MARGIN` is gone — shared 46 px gutter again, charts
  realigned — and the 12 px font pin is gone too (d3-axis itself sets
  `font-size: 10` on the axis group; the pin had existed only to fit the
  suffix).
- **One-decimal labels** (`201e7db`): `formatKwh` now rounds to at most
  one decimal below 10 — `0.5` (was `0.50`), `1.0` from `1.01`, `12`
  whole above. Readout formatting (`formatKwhReadout`) untouched.
- **Alpha-ramp fills** (`c7e83d2`, single commit): each series fills
  through its own `<linearGradient>` (`userSpaceOnUse`, `x1 = x2` —
  vertical): `AREA_FILL_OPACITY` 0.35 (the former flat fill) at the
  shown, in-window extreme pixel — peak above / trough below, i.e.
  reflected over the centerline — down to 0 **at** the centerline; below
  series carry the stops in reverse so the darkest end is the trough.
  `SYS_DIRECTION` is now exported for the side test. Edge strokes,
  zero line, weather bar unchanged.
- Tests: unit second-line geometry (`x = -5.5`, `dy = 1.15em`, exactly
  two tspans), `formatKwh` cases (`0.5`/`1.01`/`0.05`), gradient box
  pins (peak → `ZERO_Y`, `ZERO_Y` → trough `250.6`), stop
  order/opacity/color per side and group. Gate: `npm run check` green —
  root 1203 passed / 2 skipped, web 233/233, svelte-check 0/0.

### 2026-12-05 — BSoC home-line alpha fill + test sync for the user's tweaks

Branch `feat/sys-chart-energy-direction`, commits `ebb0b37` + `2ee45f9`.

- **Test sync** (`ebb0b37`): the user's `61234b7` ("Tweak colors and
  legend layout") renamed three legend labels (🔋⬆️/🪫⬇️/🏠⚡️ →
  🏠🔋📈/🏠🪫📉/🏠🔌⚡️) and raised `AREA_FILL_OPACITY` 0.35 → 0.75 —
  both without updating tests, so 3 failed. Tests now pin the new labels,
  and both views **export** `AREA_FILL_OPACITY` so the assertions read
  `String(AREA_FILL_OPACITY)` — future opacity tweaks can't break them.
- **BSoC home-line fill** (`2ee45f9`): a `path.home-area` layer sits
  above the session bands and below the two lines, filled through a
  `<linearGradient>` (`${clipId}-home-fill`, `userSpaceOnUse`,
  `x1 = x2` — vertical): dark at `AREA_FILL_OPACITY` from the home
  line's highest visible (in-window) point down to **0 at the 0%
  baseline** — the sys-chart ramp technique, box recomputed per render;
  `home: false` empties it with the line. bsoc's opacity set to **0.75**
  to match the user's sys-chart choice. New test pins box geometry
  (71% → `y = 90.82`, baseline `274`), stops, and the hidden case;
  three existing path-index assertions shifted for the added path.
- Gate: `npm run check` green — root 1203 passed / 2 skipped, web
  234/234, svelte-check 0/0. **Left uncommitted (user WIP):**
  `SOLAR_COLOR #f96525` in `sysChart.ts`, `SESSION_TINT` alpha 0.0 +
  commented alternates in `bsocChart.ts`.

### 2026-12-05 (2) — bsocChart: bold significant x-axis period-boundary ticks

Branch `feat/sys-chart-energy-direction`, commit `9c77030` — the
user's TODO.md item (ticked by them as done).

- **Rule** (`isSignificantXTick(ts, step)` in bsocChart.ts, step from
  `xTickStepMs`): only date labels (local midnight — the check extracted
  from `formatXTick` into shared `isLocalMidnight`) ever bold; every
  date label while the grid is sub-day, the first day of the month at
  the 1-day step, and nothing once the grid skips days (the 1st is then
  not necessarily on the grid at all). `buildBsocSpec` bakes
  `bold: boolean` onto each x tick (renderer-neutral, per the spec
  pattern); the view keeps a ts Set and sets `font-weight: bold` on the
  tick label plus `stroke-width: 2` on the tick mark for those ts only.
- **Tests**: 3 `isSignificantXTick` unit cases (4 h / 1 d / 4 d steps),
  one spec-level test covering all three regimes (sub-day → only the
  `Oct-13` midnight bolds and every other label reads am/pm; 1-day →
  only `Oct-01`; 30 d span → nothing), and a view test pinning the
  rendered `font-weight`/`stroke-width` on `Oct-01` vs `Sep-25`.
  (First run failed on 0-based months — `new Date(2026, 10, …)` is
  November — windows corrected to 8/9.)
- **Gate status (honest):** root 1203/2 ✓, svelte-check 0/0 ✓,
  lint/build/typecheck ✓, all web tests green **except3 in
  `weatherIcons.test.ts`** — those fail against the user's live,
  uncommitted irradiance-ramp edit (their new TODO block "weather/
  irradiance bar", incl. "ensure icon fill colors… sufficient
  contrast"). Deliberately not touched: mid-flight work with a stale
  comment in the diff; syncing its tests now would pin values they're
  about to change again.
- **Staging note:** `bsocChart.ts` carried both the user's
  `SESSION_TINT 0.10 → 0.04` WIP and this change — staged only my
  hunks via a filtered `git apply --cached` patch, so their tint edit
  stays unstaged in the working tree alongside `docs/TODO.md`,
  `sysChart.ts` (solar color), and `weatherIcons.ts`.

### 2026-12-05 (3) — Weather/irradiance bar: edge rules, 40% alpha, contrast ink, hourly recency

Branch `feat/sys-chart-energy-direction`, commits `b2d8423` +
`441daef` — the user's four-item weather-bar TODO block (their in-flight
`weatherIcons.ts` ramp edit was folded in and finished: stale stop
comments corrected).

- **Edge rules** (`b2d8423`): two `line.weather-edge` rules frame the
  strip (top = `MARGIN.top`, bottom = `+ WEATHER_STRIP_PX`, plot width)
  in `AXIS_LABEL_COLOR` — appended after the rects/glyphs each render so
  they paint on top, inside `weatherG` so they ride the one-month fade.
- **40% fill + contrast ink**: new `IRRADIANCE_FILL_ALPHA = 0.4` in
  weatherIcons is the single source for both the rect `fill-opacity`
  (was a literal 0.6) and `iconColor`'s composite, so the glyph ink is
  always chosen against what actually paints. `SURFACE_LIGHT/DARK` now
  exported for the test. At 40% the surface dominates each scheme's
  composite (light → black ink, dark → white ink across the whole ramp —
  the old white→black flip no longer exists), so the flip test was
  replaced with a **contrast sweep**: for every 25 W/m² from 0–800, the
  chosen ink must hit ≥ 4.5:1 against the alpha composite of that
  scheme's surface (worst case ≈ 5.2:1 at full sun/dark).
- **Recency fix** (`441daef`): the bar's missing most-recent ~12 h —
  diagnosed live: `weather_history` stopped at 04:00 UTC while the clock
  read 18:53, because `WeatherHistory` ran on a **24 h** cadence (and
  `WeatherSampler` writes only `weather_forecast`, which the chart never
  reads). The task now ticks **hourly** (`RECENT_INTERVAL_MS`) with the
  365-day archive sweep throttled to once a day
  (`ARCHIVE_INTERVAL_MS`, `lastArchiveMs` gate; first run still sweeps).
  Test pins: hourly tick → tail only (no archive URLs), day later →
  sweep again, `everyMs` = hourly.
- **Ops note:** the running daemon still has the old code —
  `evcc daemon restart` picks up the hourly cadence, and its immediate
  boot run backfills the current gap.
- Gate: `npm run check` green — root 1204 passed / 2 skipped, web
  239/239, svelte-check 0/0 (this also clears the 3 weatherIcons
  failures that were failing against the user's ramp WIP).

### 2026-12-06 — proxy known-errors: `ERROR:` marker + loud painting + no shutdown traceback

Branch `fix/proxy-error-loudness` — user report: repeated lines in
`daemon.log` during a laptop Wi-Fi outage; wanted the ConnectTimeout
condensed "like other known errors" and printed clearly as an error.

Findings against the live log (565 gave-up lines, 202 shutdown tracebacks):
- `ConnectTimeout` **was already condensed** — it's an `httpx.TimeoutException`,
  so `_is_retried_transient` routed it to the one-line `franklinwh gave up`
  form. What was missing: severity. The line was forwarded grey and had no
  marker, so in plain `daemon.log` it was indistinguishable from request logs.
- The multi-line `Exception ignored on threading shutdown` traceback was a
  **double-SIGTERM race**: `stopProxy()` SIGTERMs immediately after
  `POST /shutdown` returns, racing the route's own deferred SIGTERM (~0.2 s);
  the second lands inside threading's atexit join and prints ~14 frames on
  every proxy stop.

Changes:
- `python/franklin_proxy.py`: compact gave-up line prefixed `ERROR: ` (the
  severity marker that survives into plain log files); `_exit_on_sigterm`
  now disarms (`SIGTERM → SIG_IGN`) before raising `SystemExit`, so the
  racing repeat signal is a no-op — exit stays 0, stderr stays clean.
- `src/services/FranklinWHService.ts`: new `isProxyErrorLine()` (ERROR:
  prefix, traceback header, `Exception ignored`, Werkzeug 4xx/5xx status
  after the quoted request line) + `paintProxyLine()` → `paint.error` for
  failures, `paint.info` otherwise; the stderr forwarder uses it.
- `src/commands/start.ts` + `src/services/index.ts`: REPL sink paints via
  `paintProxyLine` too (was hard-wired `paint.info`); export wired.
- `docs/daemon.md`: log-glossary note — grep `ERROR:` for proxy failures.
- Tests: proxy-smoke behavioral pin gains a `ConnectTimeout` case
  (`ERROR: ... ConnectTimeout: no message (upstream timeout, already
  retried...)`, no Traceback, `details` fallback = type name) + the
  shutdown test now fires the production double-SIGTERM and asserts no
  `Exception ignored`; `franklin-error-reporting.test.ts` pins
  `isProxyErrorLine` classification (incl. prefix-independence) and
  `paintProxyLine` theme selection + non-TTY passthrough.
- Gate: `npm run check` green — root **1208 passed / 2 skipped**, web
  256/256.

### 2026-12-05 (4) — Web charts: persistent cursor rule + cross-chart mirror, touch grab-pan + inertia

Branch `feat/web-rule-persistence-pan` — the user's TODO items 1–3
(chart interaction).

- **1a Rule persistence**: rule + dots stay at their last anchor after
  release; a press inside a chart re-anchors, a press outside every
  chart (a module-level `mountedCharts` registry in chartViewCore —
  "the charts") clears, passive hover neither moves nor clears (the
  readout keeps following hover), and `draw()` re-applies the px anchor
  so the rule scrubs along the data as the window moves. `resize()`
  still clears. Interpreted: multi-finger touches never re-anchor
  (pinch unchanged); the readout resets exactly as before.
- **1b Cross-chart mirror**: new `CoreChartHandle.setRuleTs` /
  `onRuleChange` seam; Then.svelte mirrors gesture rule events to the
  peer while `linked` (same pattern as the window fan-out), so both
  charts show the rule at the same timestamp (x-scales pixel-align via
  the shared MARGIN) and clear together. Unlinked, each chart keeps its
  own rule.
- **2 Touch pan**: `TOUCH_PAN_RATE = 2` + `touchPanMsFor` in bsocChart —
  drag left moves the window forward (grab-the-chart), 2× the finger
  travel so the rule scrubs under the touch. Touch-only; mouse drag-scrub
  and wheel scrub untouched.
- **3 Touch inertia**: `TOUCH_INERTIA_DECAY = 0.85` (the feel knob) +
  `TOUCH_INERTIA_STOP_PX`; pure `inertiaStep` decay math, rAF glide on
  the transition clock after a single-finger flick lift, stopped by any
  press/touch/wheel, skipped under prefers-reduced-motion.
- Tests: bsocView/sysChartView rule pins, then-rule.test.ts real-view
  sync pins (both views show/clear together linked; independent
  unlinked), then.test.ts mocked mirror pins, bsoc.test.ts pure pins.
  Gate: `npm run check` green (root 1204 passed / 2 skipped — note
  tesla-command-proxy's real-binary boot test flakes under full
  parallel load and passes in isolation/re-run; web 256/256,
  svelte-check 0/0).

### 2026-12-05 (4) — Sys legend: responsive two-column split (branch `feat/web-sys-legend-columns`)

TODO item 8 — break the system-chart legend into two adjacent columns when the
viewport accommodates them. CSS-only switch over one shared DOM (markup
untouched): at `min-width: 768px` `.sys-readout` grows a five-track grid
(label|value pairs flanking an empty 8px gutter track = 40px between
columns), rows before `.sys-legend-sep` span the left pair (`1 / 3`) and rows
after it the right (`4 / 6`, sibling selector), the hairline is `display: none`
(the split replaces it), and `grid-auto-flow: row dense` top-aligns the columns
despite the groups' 3/4 row split (sparse flow staggers the right column down —
verified in Chrome). Below 768px the stacked layout is exactly as shipped.

- **Breakpoint measured, not eyeballed** (throwaway headless-Chrome layout
  probe `/tmp/legend-measure`, not landed — step-4 harness precedent).
  Two-column legend natural width: **650px** at today's values, 687px with
  `1234.56 kWh` values, 705px at a `12345.67 kWh` stress ceiling; the
  narrowest wide-mode `.panel` content box is **712px** (the 840px nav-rail
  margin dips content width; every viewport ≥ 768px has ≥ 712px). Column
  alignment, top alignment, and zero overflow verified across 360–1200px.
  Correction to the task premise: `.panel` is **not** max-width 640px (only
  `Now`/`.token-gate` are) — the legend is full container width.
- **Tests** `then.test.ts` +1 (stacked-structure pin kept unchanged):
  DOM-selector contract (`.sys-legend-sep ~ .readout-item` resolves to exactly
  the four out-of-system rows) + the wide-mode CSS contract pinned on the
  component source — jsdom runs no media queries, so the switch is asserted
  textually (`Then.svelte?raw`; `import.meta.url` is not a `file:` URL under
  the jsdom/vmThreads runner, which ruled out the fs-read approach).
  Mutation-checked: dropping `row dense` fails the test.
- **Gate:** `npm run check` green — root **1204 passed / 2 skipped**, web
  **240/240** (+1), svelte-check 0/0. Scope guard honored: only the
  `.sys-readout` legend styles + its tests touched (chart interaction, x-tick
  pipeline, MARGIN/gutter owned by sibling tasks).

### 2026-12-06 (1) — Web charts: touch pan vs long-hold scrub split, two-finger pan (branch `feat/touch-pan-scrub-split`)

TODO.md "Charts" touch-interaction redesign, three commits for review
(`6c2aa6e`, `36bc2f2`, `ce82e8e`), all in `chartViewCore.ts` so both charts
get it. `docs/TODO.md` untouched (user's file).

- **Refactor (`6c2aa6e`)**: the touch-pan/inertia knobs moved out of the pure
  `bsocChart.ts` into `chartViewCore.ts` beside the behavior they drive
  (`TOUCH_PAN_RATE`, `touchPanMsFor`, `TOUCH_INERTIA_FRAME_MS/DECAY/STOP_PX`,
  `inertiaStep`); their pure tests moved to the new
  `web/tests/chartViewCore.test.ts`.
- **Pan vs scrub (`36bc2f2`)**: single-finger gestures pick a mode per
  gesture — `pending → pan | scrub`, `multi` after a second finger. First
  meaningful drag (path > `TOUCH_TAP_MAX_MOVE_PX`) within
  `TOUCH_PAN_MAX_MS = 150 ms` of touchstart → **pan** (inertia untouched);
  holding still `TOUCH_SCRUB_HOLD_MS = 200 ms` — or a first drag after the
  cutoff — snaps to **scrub** with a `navigator.vibrate(SCRUB_HAPTIC_MS)`
  tick. Scrub pins rule + dots + readout under the finger and never pans
  from finger travel; parking within `SCRUB_EDGE_RATIO = 0.1` of an edge
  runs a rAF loop panning at `SCRUB_EDGE_PAN_SPEED_PX_PER_S` while the touch
  stays in the zone. A release before either decision repositions the rule +
  points at the touch (tap). In pan mode a shown rule rides its **data**
  timestamp (`rideRuleWithPan` captures the ts before the pan, re-emits the
  same ts so the cross-chart mirror stays put) — only a scrub moves the rule
  across the scene.
- **Two-finger pan (`ce82e8e`, separate commit for rollback)**: per-move
  classification in the ≥2-finger branch — pan iff pair-distance change ≤
  `TWO_FINGER_PAN_MAX_DIST_CHANGE_PX = 2` AND midpoint travel ≥
  `TWO_FINGER_PAN_MIN_DX_PX = 2`; everything else (incl. any distance change)
  keeps the pinch exactly as before, so centered pinches can't be stolen.
- **Assumptions**: haptic via `navigator.vibrate` (guarded — absent in
  jsdom/desktop, and iOS Safari ignores it; Android Chrome ticks). Edge
  auto-pan runs under reduced-motion (it is navigation, not decoration);
  the inertia glide still skips. Pan mode leaves the readout untouched; the
  readout pins only on scrub/tap.
- **Tests:** web **275** (+6: pan leaves rule unanchored, rule rides data
  with same-ts mirror emit, tap repositions, hold-snap + haptic + no pan,
  late-drag scrubs, edge auto-pan on/off, two-finger pan, moving-midpoint
  spread still zooms). **Gate:** `npm run check` green — root **1208 passed
  / 2 skipped**, web **275/275**, svelte-check 0/0.

### 2026-12-06 (2) — Web charts: session data cache (no eviction), wider runway, edge-pan flip, iOS haptic (branch `feat/session-data-cache`)

User's four follow-ups after landing the touch redesign; four commits
(`8abab3d`, `42e3606`, `322a5bc`, `e275db1`). `docs/TODO.md` untouched.

- **1+2 Cache + runway (`8abab3d`, `42e3606`)**: `web/src/lib/dataCache.ts`
  holds module-level chunk caches (bsoc/sys/weather — survive tab-switch
  remounts until SPA reload, per the user's decision; `resetDataCaches()`
  in every Then test's beforeEach). `push()` punches the fresh window
  through older chunks (split/trim, fresh points win inside their window;
  chunks stay disjoint + contiguous) — coverage only grows, a stale
  in-flight response can add never evict. Snapshots concat runs (sorted by
  construction) with union bounds; sessions ride the unioned catalog;
  weather hours merge the same way. `needsRefetch`/`needsCoverageRefetch`
  now take runs: coverage merges disjoint windows (seams/gaps handled);
  coarseness = "any run touching the view is coarser than
  autoBucketMs(visible span)" (loop-free — the fired refetch lands at the
  desired rung and punches the old runs out). Gap thresholds (evGapLine +
  sys brokenPoints) use the **median in-window point spacing** (mixed
  resolutions in one merged array; <3 deltas → fall back to the cached
  bucket so sparse views never gap-dominate). Views slice spec arrays to
  live window ±1 span per draw (`sliceBrokenRun`/`pointsInWindow`) —
  bounded path building at any cache size. Runway: `FETCH_PAD_RATIO`
  **1 → 3** (visible ×7, 2800 pts/request under the 4000 cap) and
  `EDGE_BUFFER_RATIO` **0.5 → 1.5** (refetch starts with 1.5 spans of
  headroom — a full-width ~2-span flick can't outrun it; loop-freedom
  pad ≥ buffer). Weather payload at pad 3 stays under the server's
  year-plus-margin range cap.
- **3 Edge direction (`322a5bc`)**: scrub edge auto-pan was inverted —
  now left edge → into the past, right edge → into the future (one sign
  in the edge frame + test).
- **4 iOS haptic (`e275db1`)**: `navigator.vibrate` does not exist in
  WebKit on ANY iPhone (the cause — not the SE's age). New
  `web/src/lib/haptics.ts`: vibrate first, else the
  `<input type="checkbox" switch">` + label-click trick (WebKit 266066,
  cobalt.tools pattern). Works unconditionally ≤ iOS 18.3; iOS ~18.4+
  (WebKit PR #38473) requires a trusted click in the preceding second,
  which an active preventDefault'ed touch-hold can't give — best-effort
  there; **device test on the user's iPhone pending**.
- **Assumption worth noting**: the new rung-based coarseness check is
  slightly more eager than the old span-ratio-8 heuristic (it refetches at
  every bucket-rung crossing on zoom-in instead of waiting for 8×) — one
  debounced fetch per zoom gesture, and it never ping-pongs on zoom-out.
- **Tests:** web **288** (+13: dataCache punch/split/extent/merge,
  rewritten needsRefetch suites with disjoint seams, the then.test
  covered-pans-never-refetch pin, haptics both channels, edge-direction
  flip). **Gate:** `npm run check` green — root **1208 passed / 2
  skipped**, web **288/288**, svelte-check 0/0.

### 2026-12-06 (3) — Touch gesture feel + landscape nav rail (branch `feat/touch-scroll-swipe-landscape-nav`)

Three Then-page/mobile feel items (vertical chart drags, greedy swipe
navigation, landscape navbar).

- **Vertical drags over charts now scroll the page** (`chartViewCore.ts`):
  the unconditional `touchstart`/`touchmove` `preventDefault`s were what
  pinned the page under a chart (no chart interaction uses `dy`). The
  `touchstart` cancel is gone — a cancel kills page scrolling for the
  whole gesture — and its protections moved to CSS on `.chart`
  (`touch-action: pan-y` = native vertical panning + no pinch/double-tap
  zoom; `user-select: none` = no long-press callout). New tunable
  **`TOUCH_SCROLL_DOMINANCE`** (1.5): at the first move past
  `TOUCH_TAP_MAX_MOVE_PX`, a vertical-dominant displacement (vs the
  touchstart anchor) locks the gesture into `scroll` mode — `touchmove`
  is then never cancelled (the browser scrolls) and the release is not a
  tap; `preventDefault` now fires only while the chart owns the gesture
  (`pan`/`scrub`/`multi`), so undecided sub-slop moves also reach the
  browser untouched. Compat mouse events after taps stay unguarded (a
  tap's emulated `mousedown` re-anchors at the same point — idempotent,
  so no recentTouch clock came back). Documented trade-off: a held
  (>200 ms, haptic-ticked) scrub keeps its gesture even if dragged
  vertically — the axis is decided pre-mode only.
- **Swipe nav less greedy** (`lib/swipe.ts`, all tunables in one block):
  `SWIPE_MIN_DISTANCE_PX` 48→64, `SWIPE_MAX_DURATION_MS` 700→500, new
  **`SWIPE_MIN_VELOCITY_PX_PER_MS`** 0.2 — a slow/small sideways
  tap-drag now fails distance and/or velocity (zero-duration gestures
  count as infinitely fast so the instant component-test gestures still
  qualify).
- **Landscape rail** (`Nav.svelte` + `App.svelte`, shared prelude
  `@media (min-width: 840px), (min-width: 600px) and (orientation: landscape)`):
  a small oblong viewport rotated to landscape moves the nav to the left
  rail instead of the bottom bar; App's panel margin/padding swap on the
  same query (the parity is pinned by test). Consequential fix: Then's
  wide sys-readout `min-width: 768px` assumed the 712px content box that
  only exists without the rail margin — in the new landscape-rail zone
  (768–839px) content would be 640–711px vs its measured ~705px need, so
  the prelude became `(min-width: 768px) and (orientation: portrait), (min-width: 840px)`.
- **Tests:** rewritten bsocView touchstart pin (uncancelled + real mouse
  still live), vertical-scroll handoff (no pan / no rule / no
  preventDefault; lift is not a tap), horizontal-pan `preventDefault`,
  velocity-floor swipe cases, dominance-test coords moved past the new
  distance floor, and a new `web/tests/layout-contracts.test.ts` pinning
  the App/Nav prelude, the Then readout prelude, and the `.chart`
  touch-action/user-select contract.
- **Gate:** `npm run check` green — root **1208 passed / 2 skipped**,
  web **294/294** (+6), svelte-check 0/0. On-device feel (scroll
  threshold, swipe strictness, landscape rail) pending user.


### 2026-12-20 — Messages panel fill: flex layout replaces the 168px fudge (branch `fix/messages-panel-fill`)

TODO 167 (and the 166 magic number it rode on): `<main class="panel">` was a
content-sized block, so it stopped short of the viewport bottom, and
`Messages.svelte` papered over the gap with `height: calc(100dvh - 168px)` —
panel padding + title + bottom-bar clearance rolled into one magic number. The
fudge drifted per nav mode: ~35px of dead space between list and footer bar,
~100px above the bottom under the side rail (whose panel padding-bottom is just
16px), and it shifted further with font scaling and safe-area insets.

- **App.svelte:** `.shell` is now a flex column and `.panel` a flex column
  with `flex: 1 1 auto` — the panel fills the viewport (or whatever the token
  gate leaves of it). The nav-clearance `padding-bottom` is unchanged, so a
  viewport-filling child ends a uniform `--evcc-space-3` (16px) above the
  footer bar — and the rail branch's 16px `padding-bottom` gives the same
  16px above the viewport bottom.
- **Messages.svelte:** `.messages` swaps the `168px` calc for `flex: 1`
  (keeping `min-height: 0`); `.list-wrap`'s existing flex bounds the scroller.
  No viewport-unit arithmetic remains on the page.
- **Tests:** two new pins in `web/tests/layout-contracts.test.ts` — the
  shell/panel flex-column contract, and `.messages` sizing via `flex: 1` with
  no viewport units or `calc()`.
- **Gate:** `npm run check` green (build, lint, typecheck, root vitest,
  vite build, svelte-check 0/0, web vitest incl. the 2 new pins).
- **Validation:** dev server on http://localhost:5199 (fresh port for this
  worktree); visual check of the Messages tab above the footer bar and at
  rail widths (≥840px / landscape ≥600px) pending user.
- **Follow-up, same day (empty-list regression found in browser QA):** the
  flex rewrite alone rendered NO rows — `.viewport`'s `height: 100%`
  computed to **0px**. Percentage heights resolve only down a DEFINITE
  chain; `.shell` was auto height + `min-height`, and virtua's scroller
  carries an inline `height: 100%` + `contain: strict`, so against the
  indefinite chain it landed at 0 and virtua rendered zero rows (jsdom tests
  can't see this — no layout). Root fix: `.shell` now sets a definite
  `height: 100vh/100dvh`; content taller than the viewport overflows it and
  the document scrolls (verified: Then's 1242px page still scrolls, Now
  fills exactly). The definite-height requirement is pinned in
  layout-contracts.test.ts. Also corrected the bar clearance: noph-ui's
  NavigationBar is `min-height: 4rem` (64px), not the assumed 80px — the
  calc now uses `4rem`, yielding the intended uniform 16px gap above the
  bar (matching the rail's 16px). Verified over CDP against the :5173 dev
  server at 500×845 portrait (16px gap, 714px scroller, 11 rows, no page
  scroll) and 1000×800 rail (16px to bottom, rail shown).


### 2026-12-20 (2) — Playwright layout e2e added to the gate (branch `test/playwright-e2e`)

Closing the gap the empty-list regression exposed: jsdom has no layout
engine, so height-chain bugs were invisible to every existing test (the
source pins only encode contracts already known). User chose the strong
option — Playwright in `npm run check` AND CI, plus a standalone script.

- **Tooling:** `@playwright/test` added as a web-workspace devDependency
  (first browser test tooling in the repo); Chromium downloaded via
  `npx playwright install chromium`. `web/playwright.config.ts` starts its
  own vite on **:5199** (never the usual :5173), portrait 430×932 default
  (bottom-bar branch); CI reporter/retries keyed off `CI`.
- **`web/e2e/messages-layout.spec.ts`** — hermetic (only `/api/now` and
  `/api/messages` mocked; no daemon, no token):
  - footer-bar + side-rail tests: scroller has real height with rows
    rendered (the exact regression), uniform 16px gutter above the nav /
    above the viewport bottom, panel fills to the bottom edge, rail
    offset 96px, and the document does NOT scroll on Messages;
  - a third test pins the other half of the definite-height contract:
    3000px of injected content still document-scrolls (the Then tab's
    paging behavior).
- **Trap worth remembering:** a catch-all api route glob (`**` + `/api/`
  + `**`) also matches vite's module import of `/src/api/types.ts` and
  hands the app JSON where it needs JavaScript — the app silently never
  mounts. Mock exact endpoints only.
- **Validated by reverting the fix:** with `.shell` back to `min-height`,
  both layout tests fail (no rows — the original symptom) AND
  layout-contracts' static pin fails; restored → all green. Both layers
  now guard the contract.
- **Wiring:** root `npm run test:e2e`; `check` chain extended with it;
  CI gains `npx playwright install --with-deps chromium` + e2e steps;
  web tsconfig includes `e2e/**` + `playwright.config.ts` (svelte-check
  typechecks them); Playwright artifacts gitignored; AGENTS.md command
  docs updated (flagged to the user).
- **Gate:** `npm run check` green — root **1247 passed / 2 skipped**,
  svelte-check 0/0, web vitest **342**, e2e **3/3** (~2.5 s).


## Queued plan — self-hosted ntfy (2026-11-01; NOT started)

Purpose: (1) kill the "anyone who learns the topic name can publish/read it"
weakness of ntfy.sh, (2) reuse the same infra when the whole app moves to the
cloud. Motivation and syntax researched 2026-11-01 against docs.ntfy.sh; the
EVCC config switch needs no daemon changes except the auth gap noted below.

### Decisions pending (user)
- Hosting target: **VPS + Docker Compose (recommended)** vs Cloudflare Tunnel
  to the Mac (zero cost; requires DNS on Cloudflare).
- Subdomain assumed: `ntfy.transmote.com`; DNS host for the record TBD.

### Steps (when started)
1. **DNS**: `A` record `ntfy` → VPS IP (or CNAME behind a tunnel).
2. **Provision**: minimal Ubuntu VPS; Docker + compose plugin; firewall only
   22/80/443.
3. **Layout** (`~/ntfy/`): `docker-compose.yml` (Caddy +
   `binwiederhier/ntfy` pinned tag; volumes for `./etc ./db ./cache`),
   `etc/server.yml`, `Caddyfile`.
   - `server.yml` (keys verified against docs):
     ```yaml
     base-url: "https://ntfy.transmote.com"
     behind-proxy: true                # real visitor IPs from X-Forwarded-For
     auth-file: "/var/lib/ntfy/user.db"
     auth-default-access: "deny-all"   # anonymous: no read, no write
     cache-file: "/var/cache/ntfy/cache.db"
     cache-duration: "24h"             # caches home-energy messages — cap it
     ```
   - `Caddyfile`: `ntfy.transmote.com { reverse_proxy ntfy:80 }` (automatic
     Let's Encrypt; TLS terminates at Caddy).
   - Verify at execution: `enable-registration` key name + visitor
     rate-limit defaults in the shipped sample `server.yml`; exact
     `ntfy token` CLI syntax.
4. **Users/ACL/tokens** (first boot via `docker exec`):
   ```bash
   docker exec -it ntfy ntfy user add --role=admin  eric      # management + web
   docker exec -it ntfy ntfy user add --role=user   evcc-pub  # publisher-only
   docker exec -it ntfy ntfy user add --role=user   phone     # subscriber-only
   docker exec -it ntfy ntfy access evcc-pub '<topic>' write-only
   docker exec -it ntfy ntfy access phone   '<topic>' read-only
   docker exec -it ntfy ntfy token evcc-pub   # tk_… → EVCC credential store
   ```
   Topic stays a secret anyway (defense in depth).
5. **EVCC code change** (branch `p1b/ntfy-auth`, one commit, gate green) —
   the ONLY gap: our ntfy client publishes unauthenticated, which
   `deny-all` would 403:
   - `src/notifiers/ntfy.ts`: `NtfyOptions.authToken?` → `Authorization:
     Bearer <token>` header when set (absent = today's behavior).
   - `src/utils/credentials.ts`: `notifiers.ntfyToken` (merged set/clear).
   - `src/notifiers/build.ts`: forwards `secrets.ntfyToken`.
   - `src/commands/notify.ts`: `evcc notify set ntfy --token …`, composes
     with `--topic`.
   - Tests: header present/absent pins, build wiring, CLI paths.
6. **Switch over** (Mac):
   `"notifiers": [{ "type": "ntfy", "server": "https://ntfy.transmote.com" }]`
   in daemon-config.json, then
   `evcc notify set ntfy --topic … --token tk_…` → `evcc notify test` →
   `evcc daemon restart`.
7. **Devices**: ntfy app/web → add server URL, log in as `phone`, subscribe.
8. **Verification matrix**: anonymous publish → 403; anonymous subscribe →
   401/403; wrong-token publish → 403; `evcc notify test` → 200 + push
   arrives on the phone.
9. **Hardening/ops**: visitor rate limits, cap `cache-size`, back up
   `user.db`, `docker compose pull` updates, optional fail2ban off Caddy.
10. **Cloud move later**: compose ships as-is; cloud EVCC points `server` at
    the same URL with its own secret.

### Caveats
- No `firebase-key-file`: Android app falls back to polling (later delivery,
  battery cost); iOS instant push for self-hosted servers has documented
  constraints — check docs "iOS instant notifications" before promising
  instant phone alerts.
- Cost: ~$4–6/mo VPS (or $0 via Cloudflare Tunnel).

