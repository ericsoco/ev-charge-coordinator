****
AFTER ZOOX -- CONTINUE TASK:
"let's jump ahead to step 7. We'll come back later to pick up steps 5.5 and 6. I'm starting you directly in Act mode, go ahead and do the work locally n a branch but tell me both the complete plan and output when you're done."
****

# FEATURES
[X] Trigger charging math + session on vehicle plugged in (at home) event. Does Tesla provide a way to push this event?
    [X] Need to (re?) design application as a long-running process
    [-] Maybe better to start with a GUI to manually trigger when plugged in?
    [-] Switch to Fleet Telemetry to receive pushes?
[ ] Auto-start charging refinements
    [ ] Add analytics to ensure the poll-while-awake algo does not regress and cause
        unintended vehicle wake (watch for lack of poll requests returning 'asleep')
    [X] enable long-running process during sleep via /usr/bin/caffeinate (in plist, with `-is` flags)
[ ] Base charge amount on:
    [ ] Solar battery historical usage (average / seasonal / day of week) -- build local record over time and/or try to find an API?
    [ ] weather forecast (solar irradiation)
        [ ] start with simple threshold: if irradiance is < threshold, raise home battery buffer a fixed amount
        [ ] refine logic to map various amounts of (forecast) irradiance to various buffer adjustments (may not be linear)
    [ ] projected amount of battery storage accrued during EV charging session (based on both of the above)
    [ ] TOU pricing (should be irrelevant if only pulling from battery, but give it some thought)
    [ ] Related -- Franklin poller needs to observe not just battery level but also
        how much energy the house consumes, in order to dynamically set battery buffer
[ ] Create dashboard to display time series of the various stores
    [X] Research charting libs (done -- see docs/charts-research.md)
        Use eCharts: licensing, bundle size (tree-shaking), some advanced func.
    [X] review stores and decide on included data sources + functionality
    [ ] design layout
        [ ] Now page big number charts: start with this:
            https://codefronts.com/motion/css-number-counter-animations/svg-stroke-dash-progress-ring-counter/
            but slow down counter tick animation, since numbers will change infrequently

# CHART/APP REFINEMENTS
[X] Consider dropping echarts in favor of d3?
    Smaller bundle size, more control, less API + bundle bloat?
[X] display window should extend beyond screen edges (prob one full viewport to left and right? or even more, maybe all loaded content?) for better visual continuity; currently e.g. the EV BSOC path is truncated at screen edges when the next measured point is at all off-screen.
[X] two-finger pinch-zoom increments are too small on desktop + trackpad, too large on mobile (is it a viewport size issue?)
[X] Use the icons from https://github.com/erikflowers/weather-icons instead of emoji
[X] system chart fixes
    [X] legend spills off right edge of viewport
    [X] seeing "0.00 kWh", "0.01 kWh" -- just takes up horizontal space...
    [X] Sync zoom toggle
        [X] Animate system chart to new position when toggling on
        [X] Style as a (mobile-style) toggle instead of checkbox
    [X] Refine colors / styling on system chart
[X] everything is rendering above the centerline, not both above+below
    data:
        * 🔋⬆️ energy stored in battery (⬆️ INTO SYSTEM; 👍 positive)
        * 🪫⬇️ energy discharged from battery (⬇️ OUT OF SYSTEM; neutral)
        * 🏠➡️🏭 energy exported to grid (⬇️ OUT OF SYSTEM; 👍 positive)
        * 🏭➡️🏠 energy imported from grid (⬆️ INTO SYSTEM; 👎 negative)
        * 🏠⚡️ energy used by house (⬇️ OUT OF SYSTEM; 👎 negative)
        * ☀️⚡️ solar energy produced (⬆️ INTO SYSTEM; 👍 positive -- closely related to energy stored?)
    do we want above to be INTO the system, or POSITIVE connotation?
    do we want below to be OUT OF the system, or NEGATIVE connotation?
    FranklinWH app displays Discharged/Imported above, and Charged/Exported below.
        This is confusing, since extra energy (charged, exported) is mostly below, but solar produced is above;
        used energy (discharged, imported, home) is above, but solar produced is above.
    I think we want to keep it a clean divide between into / out of system:
    above: INTO SYSTEM
        * solar energy produced
        * energy stored in battery
        * energy imported from grid
    below: OUT OF SYSTEM
        * energy discharged from battery
        * energy exported to grid
        * energy used by home
[X] For bsocChart x-axis ticks, bold the ticks and tick labels that indicate the start/end of a significant period of time.
    - When zoomed in to the point where tick labels display hour of day and sometimes date, bold the labels that display dates.
    - When zoomed out where tick labels display only date, bold the labels that display the first day of the month.
    - When zoomed out where tick labels skip some days and the first day of the month is not necessarily visible, don't bold any labels.
[X] Make changes to the weather/irradiance bar:
    - Draw a line along the top and bottom of the bar of the same color used for axis tick labels
    - Reduce alpha of irradiance background rects to 40%
    - Ensure icon fill colors are chosen to provide sufficient contrast even after the alpha change
    - Fix: No weather/irradiance values appear for the most recent ~12h, even after pan/zoom
[X] Is there value in shading bands for session spans (as opposed to charging spans, where energy is actually transferred)?
    Need to take a step back and think about the value of sessions generally, as defined by plugin-to-unplug...
    E.g. see sessionsSelector.ts::103 -- `// No spans + real session energy means events said nothing — make no claim.`
    --> addressed by lowering opacity significantly for session bands. Still useful to see plug/unplug spans,
    just want to minimize visual noise.
[X] List of small tasks for you. Please parallelize / batch among sub-agents as you see fit.
    Be sure to avoid merge conflicts + provide instructions for landing to minimize conflicts.
    1. For both bsoc and system charts:
        a. Leave the vertical rule + intersection points visible after touch/click is removed, 
        until the next interaction (inside or outside the chart).
        b. When charts are synced, render the rule + points in both charts when interacting in one.
    2. Touch-drag to pan is backwards -- should feel (skeuomorphically) like touching a physical printed chart
        and sliding sideways -- dragging to the left should move the chart window forward through time,
        and vice-versa for dragging to the right to move the chart window backwards through time.
        While dragging, the rule + intersection points should move more slowly than the chart drag-pan;
        i.e., the chart should pan faster than the touch drag, so while the rule stays fixed to the touch
        x-position, the chart is gliding under the touch faster and so the rule is scrubbing along the chart.
            --> commit 15567fc
    3. Add some slight inertia to horizontal pan via touches. Make the amount of inertia easily tunable
        via a single const (in code).
            --> `TOUCH_INERTIA_DECAY`
    4. Tick labels are not obeying the same viewport buffer logic as the chart data series -- as I pan
        and zoom, they don't refresh quickly enough, leaving empty space at chart edges.
    5. Bolding on more important / boundary tick labels:
        a. Appears to only have been applied to bsoc chart -- it should be applied the same on system chart also
        b. `font-weight: bold` is insufficient. Make the boundary labels a bit darker, and the other labels a bit lighter.
    6. Max tick spacing on small viewports (e.g. mobile in portrait mode) is too wide; only two ticks appear sometimes.
        Reduce the max spacing, but keep min spacing as-is.
    7. Chart gutters (to the viewport bounds) are too wide. They should be full-width up to the container edge
        (up to the main.panel.svelte 16px padding). The <svg> container is full-width, but the <g> containers within
        are not positioned right up against the container edges, resulting in wasted whitespace along the left/right
        edges of the charts.
    8. Responsive system chart legend layout: When the viewport is wide enough to accommodate it, break the
        system chart legend into two adjacent columns with content before the separator on the left, and
        content after the separator on the right (and remove the separator).
[X] For both charts (implement in chartViewCore so it's applicable to all charts) --
    Chart touch device interaction redesign: separate pan (immediate touch drag) from scrub (long-hold touch drag).
    * When touchstart --> touchmove < 150ms: pan the chart. Maintain current momentum/inertia settings.
    * When touchstart held for ~150-250ms, scrub the chart (update rule + interaction points).
        * Trigger a light haptic feedback tick to indicate to the user we've "snapped" into scrub mode
        * When scrubbing to within 10% of the viewport edge, automatically pan the chart while the
            touch position remains close to the edge. Make the pan speed here tunable via a code constant.
    * On tap (quick touchstart --> touchend with minimal movement), reposition the
        rule + interaction points to the location of the touch
    * Two-finger left/right movement pans the chart. Note this may interfere with two-finger pinch+zoom,
        so we should only add this if we can implement it in a way that does not cause interference.
        As such, this should be done on a separate commit in case it needs rollback; tell me about any
        relevant tunables so I can try adjusting thresholds manually as needed.
    * Cleanup note: I see some inertia settings were added to bsocChart.ts, but this behavior should exist
        for all charts and therefore should be in chartViewCore. We may need a refactor to DRY this out
        before starting on the above work.
[X] Followups
    * It seems that chart content left and right (before and after) the current viewport is being
        evicted rather than cached -- scrolling left and right repeatedly is displaying blank space
        and causing repeated fetches, even when the content has already been fetched. Once data is
        loaded on the client, it should remain in memory through the current session.
    * A single pan (left/right swipe) is enough to end up seeing an empty chart and a spinner.
        It seems the current viewport buffer is not wide enough? Scrolling approximately a half-day
        left or right displays blank chart + spinner, we should be prefetching more aggressively.
    * Panning activated when scrubbing to the screen edge (within SCRUB_EDGE_RATIO) is panning
        the wrong direction. Flip the direction (scrubbing to the right edge pans into the future;
        scrubbing to the left edge pans into the past).
    * I don't feel any haptic feedback on scrub activation. I'm not sure if this is because the
        code is incorrect, the haptic API for mobile is not implemented correctly, or if my phone
        (iPhone SE 2022) is too old to support it? Is there a workaround involving 
        `<input type="checkbox" switch>` that we could use?
[X] Handful of changes on Then page:
    1. Charts take up a lot of real estate on Then page, as designed; this means that
        scrolling the page vertically can be challenging, as the user needs to find space
        in the viewport that is _not_ a chart, in order to scroll the page. Vertical
        single-touch drags on the chart aren't mapped to any chart interaction, can we
        detect these and treat as page scrolls instead of chart interactions? Note this
        will need to be tunable (via code) so I can dial in the feel.
    2. Gesture detection for swipe between pages is too greedy -- a slow/small sideways
        tap-drag (to scroll) is interpreted as a swipe, causing unintentional navigation
        and interfering with the ability to pull the viewport left/right when needed
    3. When rotating a small oblong viewport to landscape, move the navbar to the left side
        instead of covering up a lot of valuable horizontal real estate
[X] Handful of small chart-related changes:
    1. [System chart only] Do not display weather icons when zoomed out to the point where the icons don't fit within
        their irradiance rects. In that case, only display the irradiance rects.
    2. [Both charts] Min spacing between y-axis ticks needs to be greater.
        On a small viewport (e.g. iphone SE in landscape), the y-axis ticks are too cramped.
[X] Add a mobile native-style bounce to pans at the edge of the overall domain

## App overall
[ ] Native style page swipe peek + scroll on page-to-page nav
[ ] Design Now page
[ ] Add start/stop charging controls to Now page
[ ] Add refresh button to Now page
[ ] Add settings icon and replace "Push notifications" banner+toggle at top of Messages tab
[ ] Need to design Then page container, to make information hierarchy clearer
[ ] Remove `.messages` use of magic number `168px`, and magic numbers elsewhere in Messages.svelte CSS. The agent wrote "tuned in device QA" -- is there an expectation for me to do some specific QA?
[X] Padding on the <main class="panel"> element on Messages tab appears designed to accommodate the footer nav, but the container doesn't fill the viewport, it stops before the bottom. This results in wasted whitespace between the bottom of the scrolling list and the footer nav. Also, similar behavior exists across viewport sizes, and even when the footer nav is replaced with the side rail nav.

## Charts
[ ] Simplify the legend to show only a single lineitem for grid export/import, and a single lineitem
    for battery dis/charge. Give a bit more thought after playing with the current impl.
[ ] y-axis domain should not change on pan/zoom, it should remain constant.
    ...but then how do we set it? smaller values will never scale, they'll be pinned to the domain
    set by the annual min/max...
    [ ] maybe it's ok if y-axis domain changes, as long as it animates? the jump is what's awkward.
    [ ] also now seeing some weird behavior where zooming in causes domain to grow,
        effectively shrinking (vertically) the rendered area chart and making it difficult to see.
        why is this happening + how can we fix it?
[ ] take a careful look at the chart, some charging sessions appear strange.
    e.g. Nov 23-27: marked as a session, but no actual charging during the time (darker band).
        however, the BSoC increases during this time...what happened here?
[ ] Should y-axis be in kW or kWh? FranklinWH uses kW, evcc uses kWh.
    It seems the data are measured in kWh, so could use kW but would require conversion?

## Session selector
[ ] Session selector refinements
    [ ] Add amount charged (% BSoC? kWh? both are shown beneath selector)
    [ ] Omit short sessions?
    [ ] Make datestamp smaller:
        - instead of YYYY-MM-DD, it's just Mmm-DD
        - instead of HH:mm, it's just <(H)H>a/p
    [ ] Clean up SessionReadout (below selector, for selected session) --
        it has a lot of content, and the display is cluttered.



SCALING
[ ] Host application online somewhere
    Ideally this is part of the install + build process, and can leverage publicly available tooling for hosting (GH pages?)
    Need to think about what other functionality we'll need in the future,
    e.g. limited data storage for historical battery usage, past charging sessions, etc
    [ ] Host ntfy on ntfy.transmote.com -- plan written to workplan.md (2026-11-01)
    [ ] If I host on dreamhost / transmote.com, will need to upgrade to VPS
        https://panel.dreamhost.com/index.cgi?tree=server.dashboard#/marketing/selfmanaged-vps
        (DH admin panel > Serves & Usage > Add Service)
[ ] Evaluate other similar apps:
    - evcc.io
    - HACS: https://github.com/antbald/ha-ev-smart-charger
    - Home Assistant integrations (for both, for my app)

TASKS / BUGS
[X] Recreate ev-charge-coordinator application on Tesla dev portal to expire the client secret that was leaked into LLM logs. Will require rerunning `pair-tesla-key` and `authenticate`.
[X] Rename `npm start config --clear-all` to `--clear-credentials`
[X] Tab completion for flags
[X] Replace `keytar` (deprecated) with...? Need to clarify specific needed functionality.
[X] Replace messy Franklin error logs/tracebacks in daemon log
[X] Daemon logging
    [X] should show charging progress on every poll during a session
    [X] should start every log with a timestamp first, formatted the same for all logs[ ] Rename ambiguous battery-related commands like `get-battery-soc`, `charge-from-battery`, and `set-battery-buffer`
[X] Every `npm start daemon restart` throws an error the first run, succeeds the second.
    Error: bootstrap of /Users/ericsoco/Library/LaunchAgents/com.transmote.ev-charge-coordinator.daemon.plist failed: Bootstrap failed: 5: Input/output error Try re-running the command as root for richer errors.
[X] Deconflict EVCC session management with manual+scheduled charging starts
[X] Refine ntfy messaging
    [X] More human-readable and helpful
    [X] Remove noisy logs
[X] Clean up README (remove slop; make dev setup steps clear and contiguous; same for end-user steps; ensure unified docs across CLI + REPL, as there is some divergence)
    [X] prompt to validate accuracy of updated README
    [X] prompt to write documentation for daemon-config.json and insert into new
        `### Daemon configuration` after `### Notifications`
        Be sure to pick up deleted logic for `scheduledCharging`.
    [X] diff README-agent.md against README.md; move any details omitted into:
        api.md, design.md, or a new to-be-named markdown file as appropriate.
        README.md should be reserved for high-level information about installing
        and using the application only. Avoid duplicating content that already
        exists in other docs.
[X] Expose common commands in package.json to run via `npm run x`
[X] Add convenience npm script to open config / daemon-config json files in an editor
[X] Remove `start --daemon` and move it to `daemon --bkgd`.
    This functionality launches the daemon (in the background), and so it should be
    an option on the `daemon` command rather than hung off of `start`.
[X] daemon should write to daemon.log / .err.log in foreground mode also

[ ] Refine ntfy messaging again -- take a careful look at the notifications and be more explicit about refinements
[ ] Create config.json early in usage lifecycle -- it's currently only the first time `charge-from-battery` is run, but it should probably be the first time the CLI is run, and possibly even the first time the web app is run. Think about and identify the earliest moment this can/must be done from an end-user perspective.
    [ ] Update TODO > Configuration accordingly
[ ] Consider removing `get-ev-bsoc` in favor of `get-charging-state`
[ ] Validate README install+setup:
    Clone the repo to family laptop and run thru ### 5. Setup + first run
[ ] Codebase audit (legibility, organization)
    [ ] Move daemonConfig.ts from utils into src/daemon
    [ ] Organize /services into one folder per service, with only index + ProcessManager in root folder
        [ ] Franklin gets its own folder
        [ ] TeslaService + TeslaCommandProxy move into /tesla
    [X] Move various .md files into /docs: utils/REPLThemes.md, design.md, requirements.md, README.md
        [X] possible to move root-level agentic files? workplan/-history, AGENTS...
    [X] Clean up index.ts?
        Very bloated now, can individual commands be moved out?
        How are REPL + one-shot / Commander kept in sync?



---------------------------------------------------------------------------------------------------

# MANUAL TESTS post-Phase 1c
**2026-11-06 22:41 PST**

# How to validate — detailed runbook

**Your live config (read just now):** `bufferPercent: 30`, `chargeEfficiency: 0.9`, `weatherBufferAdjPercent: 0` (off), auto-start **enabled** with 25 m geofence, notifiers log + ntfy, sample cadences 120 s battery / 60 s EV-while-plugged.

## ✅ Phase A — Pre-flight (10 minutes, no charging needed)

1. ✅ **Fresh main + gate:** `git checkout main && git pull && npm run check` → expect 1005/3 green; `npm run build` (dist is what launchd runs).
2. ✅ **Daemon restart + health:** `evcc daemon restart` → `evcc status` (daemon alive, battery/EV sample ages fresh, store attached). Watch `evcc daemon logs` for sampler errors.
3. ✅ **Notifications:** `evcc notify test` → push must arrive on the phone. Every validation below produces an ntfy event; if test fails, fix before trusting "no notification arrived" as evidence of anything.
4. ✅ **Baseline store snapshot** (so you can diff after): `npm run store` and note session/decision counts; optionally `sqlite3 ~/.ev-charge-coordinator/data.sqlite 'SELECT id, reason_detail FROM decisions ORDER BY id DESC LIMIT 3;'`.

## ⭕️ Phase B — Feature validations

### ✅ B1. Observed efficiency (safe, zero-risk, do first)
- `evcc charge-from-battery --dry-run` → the output must print **`Charge efficiency: 0.xxx (measured, N sessions)`** once N ≥ 5 clean sessions (you almost certainly cleared the gate months ago). Sanity-check the value is plausible (roughly 0.85–0.95, not 0.9 exactly — you're checking *measured*, not config).
- Confirm it flows into real decisions: trigger a plug-in decision (arrive home, plug in), then read the newest `decisions.reason_detail` — it must contain the same `efficiency 0.xxx (measured, N sessions)` clause, and the `decision-made` ntfy should carry it too.
- **Pass =** clause present with N ≥ 5 and value ≠ hard-coded 0.9; target math uses it (visible in the computed target on the decision).

### ✅ B2. Session monitor — target stop (`target_reached`)
The sub-50% case is *the normal case* here: your 13.5 kWh battery over a 30% buffer yields ~9.5 kWh max → targets around **SoC + ~11 EV points**, always below Tesla's 50% clamp. So any charge-from-battery / auto-start session exercises it.

- Start a session (`evcc charge-from-battery --start`, or let auto-start fire on plug-in). Note the planned target in `evcc sessions` (`target N% (from M%)` display) and on the decision row.
- Let it charge to N. **Expected within ~1 EV poll (≤ 60 s):** signed `stop-ev-charging` issued, session closes with **`stop_reason = 'target_reached'`**, `charging-stopped` notification with the reason, log line.
- Verify the clamp split: Tesla limit shown ≥ 50 (or whatever was set), yet the stop happened at N < 50 — that's the polling stop working, the whole point of requirements Oct 10 phase 2.
- **Pass =** stop at N (±1 poll), reason recorded, notification arrived.

### ⭕️ B3. Session monitor — buffer stop (`battery_buffer`)
Waiting for a natural evening drain to exactly 30% is slow; use the **controlled trick** (stop-direction is the conservative/safe direction):

1. During an active charging session, raise the buffer to just above current battery SoC: `evcc config --set-buffer <SoC−1>` (e.g. battery at 62 → set 61).
2. **Expected:** within a couple of ticks the monitor stops charging, `stop_reason = 'battery_buffer'`, notification with that reason.
3. Then restore `--set-buffer 30`.
- **Pass =** reason recorded correctly and the stop is attributed to battery, not target (check the session row + notification wording).

### ⭕️ B4. Resume after a monitor stop (step 4)
The B3 test sets up resume for free — monitor-stopped session, then you lower the buffer so battery is now > `buffer + 2%` (your known-constants: resume margin **2 points**, deadband **1 EV point**, `RETARGET_MIN_DELTA_PERCENT = 1`):

- **Expected within a few ticks:** charging restarts (no new limit command needed if unchanged), `charging-started` notification, session continues (same session row — it resumes, not re-creates).
- **Known limitation — do NOT file as a bug:** a session the *car itself* ended (`Complete`, `stop_reason` null) is deliberately never resumed; next plug-in re-decides.

### ⭕️ B5. Solar-surplus re-target (the hardest to catch naturally — monitor a live session)
Needs battery SoC *moving* during EV charging. Realistic windows: daytime charging under sun (battery rising → **raise**), or evening discharge (battery falling → **lower**).

While charging, watch `evcc sessions` and ntfy:
- ✅ **Raise:** new Tesla limit issued → session `target_percent` updated → **📈** `session-retargeted` notification whose text matches `target_change_reason` exactly, phrased **"initial → new current"** (e.g. *"increasing the session target from an initial value of 45% to 55%"*). `initial_target_percent` stays at 45.
- ⭕️ **Lower:** target row updated **only** (no Tesla command) and the monitor enforces it next tick — if EV SoC is already ≥ the new target, the session stops with `target_reached` in the same/next tick (that ordering — re-target evaluation *before* the stop check — is the seam step 4 built).
- ✅ **Hysteresis:** over a 20+ min stretch, no more than ~1 change (deadband 1 EV point vs the **raw** target). Repeated identical evaluations must not re-notify.
- ⭕️ **Stale-data guard:** put the Mac to sleep mid-session ≥ a few sample periods, wake it — the first evaluation must **not** fire a spurious re-target from old samples, and hysteresis is measured from the last actual change (sleep satisfies it). This is the "spotty uptime" analysis from step 4; catch it if your session spans a lid-close.
- ⭕️ **Overlays:** the raise/lower math should reflect observed efficiency + effective buffer (weather, if enabled) rather than raw config — visible via the battery % in the 📈/📉 text and the decision reason.

### ⭕️ B6. Weather reserve (step 3) — two states
⭕️ **Off-path (current config):** with `weatherBufferAdjPercent: 0`, confirm `reason_detail` has **no** weather clause (your live decisions today should show none — that's half the test).

⭕️ **On-path (controlled):**
1. Hand-edit `daemon-config.json`: `"weatherBufferAdjPercent": 10`. To *guarantee* the "low solar" condition regardless of actual forecast, also temporarily set `"weatherSolarThresholdWhM2": 100000` (validated max — any next-24h integral counts as low).
2. `evcc daemon restart` (knobs are read at daemon start).
3. Trigger a decision (plug in). **Expected:** `reason_detail` ends with **` — weather +10%: <detail>`**; effective buffer = 30 + 10 = 40 drives the `below_buffer` interlock wording *(base + weather)* and **shrinks** the computed target (more reserve kept). `evcc charge-from-battery --dry-run` should print **`Reserve: buffer 30% — weather +10%: …`**.
4. Set the threshold back to 2000, decide your real-world `weatherBufferAdjPercent` (0 = stay off, or a modest 5), restart again.
- Stale (>36 h)/missing/thin forecasts → ignored: covered by unit tests; you only need the on-path live.

⭕️ ### B7. Robustness spot-checks
- ⭕️ **Restart mid-session:** `evcc daemon restart` while charging — session target persists (store), monitor re-arms, no double-stop, no lost reason.
- ⭕️ **Dry-run authority:** optionally run a `--dry-run` daemon across a charging window — the monitor must **not** stop anything (monitor authority is live-only: `autoStart.enabled && !dryRun`).
- After any anomaly, `evcc daemon logs` + `sqlite3 … data.sqlite` are the evidence trail.

