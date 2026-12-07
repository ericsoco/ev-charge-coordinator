<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { Card, Select } from 'noph-ui';
  import type { SelectOption } from 'noph-ui/types';
  import {
    fetchSeries,
    fetchSessions,
    fetchWeather,
    AuthError,
    type SessionSummary,
    type WeatherHour,
  } from '../lib/api';
  import { createApiLoader, session } from '../lib/apiSession.svelte';
  import {
    bsocCache,
    extentOf,
    hoursOutside,
    mergeHoursChunks,
    mergeSeriesChunks,
    seriesListOutside,
    sysCache,
    weatherCache,
  } from '../lib/dataCache';
  import { autoBucketMs } from '../../../src/api/types';
  import {
    easeOutCubic,
    mergeSessions,
    nearListEnd,
    sessionFocusWindow,
    sessionOptionLabel,
    sessionReadout,
    SYNC_RELINK_DURATION_MS,
  } from './sessionsSelector';
  import {
    buildBsocSpec,
    classifyWheel,
    clampWindow,
    EV_COLOR,
    fetchWindowFor,
    HOME_COLOR,
    INITIAL_SPAN_MS,
    MAX_SPAN_MS,
    needsCoverageRefetch,
    needsRefetch,
    newestSampleTs,
    panBy,
    panMsFor,
    readoutAt,
    sampleAtOrBefore,
    spanOf,
    zoomAt,
    zoomFactorFor,
    type BsocData,
    type SeriesVisibility,
    type TimeWindow,
  } from './bsocChart';
  import { createChart, type ChartHandle } from './bsocChartView';
  import {
    BATTERY_COLOR,
    buildSysSpec,
    GRID_COLOR,
    HOME_LOAD_COLOR,
    newestSysTs,
    SOLAR_COLOR,
    sysReadoutAt,
    WEATHER_MAX_SPAN_MS,
    type SysData,
    type SysVisibility,
  } from './sysChart';
  import { createSysChart, type SysChartHandle } from './sysChartView';

  /** Newest-first page size (the server's max) for session markers. */
  const SESSIONS_PAGE = 200;
  /** Safety cap: 10 pages = 2000 sessions, far beyond realistic volume. */
  const MAX_SESSION_PAGES = 10;
  /** Debounce between zoom/pan interaction and a lazy refetch. */
  const REFRESH_DEBOUNCE_MS = 300;

  const now0 = Date.now();
  /**
   * The DOMAIN: now − 1 yr .. now, frozen at page init (a moving "now" would
   * make fetchWindowFor's right clamp outpace the loaded window and loop
   * refetches). Zoom/pan clamp into the domain and the axis spans it; the
   * loaded window only gates lazy refetching.
   */
  const domain: TimeWindow = { from: now0 - MAX_SPAN_MS, to: now0 };
  /** First-paint window — the visible view the user sees before any gesture. */
  const initialVisible: TimeWindow = { from: now0 - INITIAL_SPAN_MS, to: now0 };
  /** Window the next fetch loads — starts as the initial view preloaded ×7. */
  let requested: TimeWindow = fetchWindowFor(initialVisible, domain);

  /**
   * Session catalog for the selector: union of every session fetched (chart
   * coverage + selector pagination), newest first (mergeSessions). A fetched
   * row is immutable once closed, so the union only ever grows/re-freshens.
   */
  let catalog = $state<SessionSummary[]>([]);
  /** Total session count from the server; gates the selector's pagination. */
  let sessionsTotal = $state(Number.POSITIVE_INFINITY);

  /** Page sessions (newest first) until they cover the window. */
  async function fetchSessionsCovering(win: TimeWindow): Promise<SessionSummary[]> {
    const all: SessionSummary[] = [];
    let offset = 0;
    let total = Number.POSITIVE_INFINITY;
    for (let page = 0; page < MAX_SESSION_PAGES; page++) {
      const res = await fetchSessions(SESSIONS_PAGE, offset);
      total = res.total;
      sessionsTotal = res.total;
      all.push(...res.sessions);
      const oldest = res.sessions[res.sessions.length - 1];
      if (res.sessions.length < SESSIONS_PAGE || all.length >= total) break;
      if (oldest !== undefined && oldest.plugTsMs < win.from) break;
      offset += SESSIONS_PAGE;
    }
    return all;
  }

  /**
   * Load `win` at `bucketMs` — the ladder rung for the VISIBLE window, so
   * the preload's wider span never coarsens the on-screen resolution.
   * The fetch merges into the session cache (coverage only grows — a stale
   * in-flight response can add, never evict) and the snapshot is the merged
   * view of every run, so panning back renders what is already loaded.
   */
  async function loadBsoc(win: TimeWindow, bucketMs: number): Promise<BsocData> {
    const [ev, home, sessions] = await Promise.all([
      fetchSeries('ev_soc', win.from, win.to, bucketMs),
      fetchSeries('battery_soc', win.from, win.to, bucketMs),
      fetchSessionsCovering(win),
    ]);
    // Outside the loader's reactive state on purpose: the catalog is an
    // ever-growing union across refetches, not the latest fetch's slice.
    catalog = mergeSessions(catalog, sessions);
    bsocCache.push({ bounds: win, bucketMs, payload: [ev, home] }, seriesListOutside);
    const [evMerged, homeMerged] = mergeSeriesChunks(bsocCache.runs());
    return {
      ev: evMerged,
      home: homeMerged,
      // The catalog doubles as the chart's session set — same union
      // semantics; sessionsInWindow filters it to the bounds below.
      sessions: catalog,
      bounds: extentOf(bsocCache.runs())!,
    };
  }

  /** One trailing catalog page (selector pagination, newest first). */
  let loadingMore = false;
  async function loadMoreSessions(): Promise<void> {
    if (loadingMore || catalog.length >= sessionsTotal) return;
    loadingMore = true;
    try {
      const res = await fetchSessions(SESSIONS_PAGE, catalog.length);
      sessionsTotal = res.total;
      catalog = mergeSessions(catalog, res.sessions);
    } catch (cause) {
      // Pagination is opportunistic: transient failures keep what we have and
      // the next scroll retries; a 401 raises the shared token gate.
      if (cause instanceof AuthError) session.needsToken = true;
    } finally {
      loadingMore = false;
    }
  }

  /**
   * Menu scroll (capture phase — the Noph menu's inner scroller is the event
   * target and scroll events don't bubble): page in more sessions at the end.
   */
  function onMenuScroll(event: Event): void {
    const el = event.target as HTMLElement | null;
    if (el === null) return;
    if (nearListEnd(el.scrollTop, el.clientHeight, el.scrollHeight)) void loadMoreSessions();
  }

  /** The Noph Select root — the field box (its menu popover is a sibling). */
  let selectEl = $state<HTMLSpanElement | undefined>(undefined);
  $effect(() => {
    const el = selectEl;
    if (el === undefined) return;
    // Anchor the capture-phase scroll listener on the Select's own listbox,
    // reached through the combobox's aria-controls link (the scrollable menu
    // and its virtualized list are descendants of it). Capture catches inner
    // scrollers; scroll events don't bubble.
    const listboxId = el.querySelector('[role="combobox"]')?.getAttribute('aria-controls') ?? '';
    const menu = el.ownerDocument.getElementById(listboxId);
    const anchor = menu ?? el;
    anchor.addEventListener('scroll', onMenuScroll, { passive: true, capture: true });
    return () => anchor.removeEventListener('scroll', onMenuScroll, { capture: true });
  });

  /** Placeholder option (value '') — a picked session focuses the chart. */
  const sessionOptions = $derived.by<SelectOption[]>(() => [
    { value: '', label: 'Select a session…', selected: true },
    ...catalog.map((s) => ({ value: s.id, label: sessionOptionLabel(s) })),
  ]);

  let selectedValue = $state<string | number>('');
  const selectedSession = $derived(catalog.find((s) => s.id === selectedValue) ?? null);
  const selectedReadout = $derived.by(() => {
    const current = data;
    const s = selectedSession;
    if (current === null || s === null) return null;
    return sessionReadout(s, {
      evSoc: sampleAtOrBefore(current.ev.points, Date.now()),
      batterySoc: sampleAtOrBefore(current.home.points, Date.now()),
    });
  });

  /**
   * Selecting a session eases the chart to it (requirements 2b: "1 s eased
   * transition"). Driven by the selection VALUE, not the Select's change
   * event: Noph dispatches `change` after a `tick()`, so rapid re-selections
   * can fire their events after the value already moved on. Reacting to the
   * value makes the last selection win deterministically.
   */
  $effect(() => {
    const value = selectedValue;
    const s = untrack(() => catalog.find((x) => x.id === value) ?? null);
    const chart = untrack(() => view);
    if (chart === null || s === null) return;
    chart.animateTo(sessionFocusWindow(s, Date.now(), domain));
  });

  // Load/refresh/auth handling is page-agnostic (lib/apiSession.svelte); no
  // poll — history moves slowly and a tab switch remounts this page anyway.
  // Bucket = the rung for the visible window (the initial 24 h view until
  // the first gesture sets lastVisible); `requested` is the padded preload.
  const loader = createApiLoader(() =>
    loadBsoc(requested, autoBucketMs(spanOf(lastVisible ?? initialVisible)))
  );
  const data = $derived(loader.state.data);
  const empty = $derived(
    data !== null &&
      data.ev.points.length === 0 &&
      data.home.points.length === 0 &&
      data.sessions.length === 0
  );

  let chartEl = $state<HTMLDivElement | null>(null);
  let view: ChartHandle | null = null;
  let boundEl: HTMLDivElement | null = null;
  /** The window the user is looking at; preserved across refetches. */
  let lastVisible: TimeWindow | null = null;
  /** Window + width of the last applied scene (see rebuildSpec). */
  let specKey = '';
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  let observer: ResizeObserver | null = null;

  // ---- System monitor: second chart, linked to the BSoC chart
  // by default — one shared window + cursor; the sync toggle unlinks it.
  let sysEl = $state<HTMLDivElement | null>(null);
  let sysView: SysChartHandle | null = null;
  let boundSysEl: HTMLDivElement | null = null;
  /** The sys chart's window: mirrors the BSoC window while linked. */
  let sysLastVisible: TimeWindow | null = null;
  /** Window the next sys fetch loads — the visible view preloaded ×7. */
  let sysRequested: TimeWindow = fetchWindowFor(initialVisible, domain);
  /** Per-group sys visibility — toggled by tapping the sys readout items. */
  let sysShown = $state<SysVisibility>({
    solar: true,
    grid: true,
    battery: true,
    homeLoad: true,
  });
  /** Unlinked cursor; while linked the BSoC `hoverTs` drives both readouts. */
  let sysHoverTs = $state<number | null>(null);
  /** Sync-zoom toggle (default linked). */
  let linked = $state(true);
  /** Set while the re-link transition eases — its frames never fan out to the BSoC chart. */
  let relinking = false;
  let sysSpecKey = '';
  let sysRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  let sysObserver: ResizeObserver | null = null;
  /** Weather-bar history: fetched only at one-month spans or narrower. */
  let weatherHours = $state<WeatherHour[] | null>(null);
  let weatherTimer: ReturnType<typeof setTimeout> | null = null;

  /** Timestamp under the pointer; null (initial / pointer leave / post-pinch) = newest sample. */
  let hoverTs = $state<number | null>(null);
  /** Per-series chart visibility — toggled by tapping the readout label/value. */
  let shown = $state<SeriesVisibility>({ ev: true, home: true });
  const readout = $derived.by(() => {
    const current = data;
    if (current === null) return null;
    return readoutAt(current.ev, current.home, hoverTs ?? newestSampleTs(current.ev, current.home));
  });

  function handlePointerMove(tsMs: number | null): void {
    hoverTs = tsMs;
  }

  /**
   * Cross-chart cursor-rule mirror: while synced, a rule anchored/moved/
   * cleared in either chart drives the peer's rule at the same timestamp
   * (the x-scales pixel-align via the shared MARGIN). Unlinked, each chart's
   * rule is its own.
   */
  function handleRuleChange(tsMs: number | null): void {
    if (linked) sysView?.setRuleTs(tsMs);
  }

  /**
   * Rebuild + re-apply the full scene from the current data/window/width/
   * series visibility. The tick set and session-edge lines derive from the
   * window, so pan/zoom calls this too (debounced via scheduleRefresh);
   * `force` re-applies for fresh data even when the key inputs are unchanged.
   * The key guard (window + width + visibility) skips redundant rebuilds when
   * a window change already re-derived the same scene.
   */
  function rebuildSpec(force = false): void {
    const current = loader.state.data;
    if (view === null || current === null || lastVisible === null) return;
    const key = `${lastVisible.from}:${lastVisible.to}:${view.width()}:${shown.ev}:${shown.home}`;
    if (!force && key === specKey) return;
    specKey = key;
    view.setSpec(buildBsocSpec(current, lastVisible, domain, Date.now(), view.width(), shown));
  }

  function scheduleRefresh(): void {
    if (refreshTimer !== null) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      const current = loader.state.data;
      if (current === null || lastVisible === null) return;
      // The window changed under a pan/zoom gesture — re-derive the baked-in
      // ticks/edges (debounced, so never mid-gesture).
      rebuildSpec();
      if (!needsRefetch(lastVisible, bsocCache.runs(), domain)) return;
      requested = fetchWindowFor(lastVisible, domain);
      void loader.refresh();
    }, REFRESH_DEBOUNCE_MS);
  }

  function handleZoomWindow(win: TimeWindow): void {
    // Echo guard: the linked fan-out below round-trips through this sink.
    if (lastVisible !== null && lastVisible.from === win.from && lastVisible.to === win.to) {
      return;
    }
    lastVisible = win;
    if (linked) {
      sysLastVisible = win;
      sysView?.applyWindow(win);
      scheduleRefresh();
      scheduleSysRefresh();
      scheduleWeatherFetch();
      return;
    }
    scheduleRefresh();
  }

  function onWheel(event: WheelEvent): void {
    const current = loader.state.data;
    if (view === null || lastVisible === null || current === null) return;
    const gesture = classifyWheel(event.deltaX, event.deltaY);
    if (gesture.kind === 'none') return;
    // Capture phase + stop: own the wheel so chart zoom never scrolls the
    // page and classifyWheel/zoomAt/panBy stay the single wheel path.
    event.preventDefault();
    event.stopPropagation();
    if (gesture.kind === 'zoom') {
      // Wheel offsetX is relative to the event target (a canvas child of the
      // chart element) — rebase it on the chart box for the pixel lookup.
      const el = event.currentTarget as HTMLElement;
      const px = event.clientX - el.getBoundingClientRect().left;
      const anchor = view.pixelToTs(px) ?? (lastVisible.from + lastVisible.to) / 2;
      view.applyWindow(zoomAt(lastVisible, domain, anchor, zoomFactorFor(event.deltaY)));
    } else {
      // classifyWheel gives direction = sign(deltaX), so deltaX is already
      // the signed scrub distance in pixels.
      const deltaMs = panMsFor(event.deltaX, view.width(), spanOf(lastVisible));
      view.applyWindow(panBy(lastVisible, domain, deltaMs));
    }
  }

  // ---------------- System monitor ----------------
  /** Load the six integrate metrics over `win` at the visible rung's bucket — merged into the session cache (mirrors loadBsoc). */
  async function loadSys(win: TimeWindow, bucketMs: number): Promise<SysData> {
    const [solar, gridImport, batteryCharge, batteryDischarge, gridExport, homeLoad] =
      await Promise.all([
        fetchSeries('solar', win.from, win.to, bucketMs),
        fetchSeries('grid_import', win.from, win.to, bucketMs),
        fetchSeries('battery_charge', win.from, win.to, bucketMs),
        fetchSeries('battery_discharge', win.from, win.to, bucketMs),
        fetchSeries('grid_export', win.from, win.to, bucketMs),
        fetchSeries('home_load', win.from, win.to, bucketMs),
      ]);
    sysCache.push(
      { bounds: win, bucketMs, payload: [solar, gridImport, batteryCharge, batteryDischarge, gridExport, homeLoad] },
      seriesListOutside
    );
    const [solarM, gridImportM, batteryChargeM, batteryDischargeM, gridExportM, homeLoadM] =
      mergeSeriesChunks(sysCache.runs());
    return {
      solar: solarM,
      gridImport: gridImportM,
      batteryCharge: batteryChargeM,
      batteryDischarge: batteryDischargeM,
      gridExport: gridExportM,
      homeLoad: homeLoadM,
      bounds: extentOf(sysCache.runs())!,
    };
  }
  // Separate loader so unlinking never re-plumbs state and each chart
  // refreshes/fails independently (the window rides shared while linked).
  const sysLoader = createApiLoader(() =>
    loadSys(sysRequested, autoBucketMs(spanOf(sysLastVisible ?? initialVisible)))
  );
  const sysData = $derived(sysLoader.state.data);
  /** Sys readout cursor: shared with the BSoC chart while linked. */
  const sysCursorTs = $derived(linked ? hoverTs : sysHoverTs);
  const sysReadout = $derived.by(() => {
    const current = sysData;
    if (current === null) return null;
    return sysReadoutAt(current, sysCursorTs ?? newestSysTs(current), weatherHours);
  });

  /**
   * Rebuild + re-apply the sys scene from data/window/width/visibility.
   * The key guard skips redundant rebuilds when a window change already
   * re-derived the same scene (mirrors rebuildSpec).
   */
  function rebuildSysSpec(force = false): void {
    const current = sysLoader.state.data;
    if (sysView === null || current === null || sysLastVisible === null) return;
    // The gate is read inline: sysLastVisible is a plain binding, so this
    // stays fresh on every imperative rebuild instead of caching a value.
    const gate = spanOf(sysLastVisible) <= WEATHER_MAX_SPAN_MS;
    const weather =
      weatherHours === null ? null : { hours: weatherHours, visible: gate };
    const weatherKey =
      weather === null ? 'none' : `${weather.hours.length}:${weather.visible}`;
    const key = `${sysLastVisible.from}:${sysLastVisible.to}:${sysView.width()}:${sysShown.solar}:${sysShown.grid}:${sysShown.battery}:${sysShown.homeLoad}:${weatherKey}`;
    if (!force && key === sysSpecKey) return;
    sysSpecKey = key;
    sysView.setSpec(
      buildSysSpec(current, sysLastVisible, domain, sysView.width(), sysShown, weather)
    );
  }

  function scheduleSysRefresh(): void {
    if (sysRefreshTimer !== null) clearTimeout(sysRefreshTimer);
    sysRefreshTimer = setTimeout(() => {
      sysRefreshTimer = null;
      const current = sysLoader.state.data;
      if (current === null || sysLastVisible === null) return;
      rebuildSysSpec();
      if (!needsRefetch(sysLastVisible, sysCache.runs(), domain)) return;
      sysRequested = fetchWindowFor(sysLastVisible, domain);
      void sysLoader.refresh();
    }, REFRESH_DEBOUNCE_MS);
  }

  function handleSysZoomWindow(win: TimeWindow): void {
    // Echo guard: the linked fan-out below round-trips through this sink.
    if (
      sysLastVisible !== null &&
      sysLastVisible.from === win.from &&
      sysLastVisible.to === win.to
    ) {
      return;
    }
    sysLastVisible = win;
    // Re-link transition frames ease the sys chart alone: the session chart
    // is the reference and must not move as a result of toggling.
    if (linked && !relinking) {
      lastVisible = win;
      view?.applyWindow(win);
      scheduleRefresh();
      scheduleSysRefresh();
      scheduleWeatherFetch();
      return;
    }
    scheduleSysRefresh();
    scheduleWeatherFetch();
  }

  function handleSysPointerMove(tsMs: number | null): void {
    // Linked: the BSoC cursor drives BOTH readouts; unlinked: own cursor.
    if (linked) hoverTs = tsMs;
    else sysHoverTs = tsMs;
  }

  /** Sys-side rule mirror (see handleRuleChange). */
  function handleSysRuleChange(tsMs: number | null): void {
    if (linked) view?.setRuleTs(tsMs);
  }

  function onSysWheel(event: WheelEvent): void {
    const current = sysLoader.state.data;
    if (sysView === null || sysLastVisible === null || current === null) return;
    const gesture = classifyWheel(event.deltaX, event.deltaY);
    if (gesture.kind === 'none') return;
    // Own the wheel so chart zoom never scrolls the page (same as onWheel).
    event.preventDefault();
    event.stopPropagation();
    if (gesture.kind === 'zoom') {
      const el = event.currentTarget as HTMLElement;
      const px = event.clientX - el.getBoundingClientRect().left;
      const anchor = sysView.pixelToTs(px) ?? (sysLastVisible.from + sysLastVisible.to) / 2;
      sysView.applyWindow(zoomAt(sysLastVisible, domain, anchor, zoomFactorFor(event.deltaY)));
    } else {
      const deltaMs = panMsFor(event.deltaX, sysView.width(), spanOf(sysLastVisible));
      sysView.applyWindow(panBy(sysLastVisible, domain, deltaMs));
    }
  }

  /**
   * Sync toggle: re-link eases the sys chart to the session chart's window
   * (0.5 s easeOut). The session chart is the reference and never moves as a
   * result of toggling — the transition's frames are suppressed from the
   * linked fan-out until the transition settles (landed or superseded).
   */
  function onSyncToggle(event: Event): void {
    linked = (event.currentTarget as HTMLInputElement).checked;
    if (linked) {
      const target = lastVisible;
      sysHoverTs = null;
      if (target !== null) {
        sysLastVisible = target;
        if (sysView !== null) {
          relinking = true;
          sysView.animateTo(target, SYNC_RELINK_DURATION_MS, easeOutCubic, () => {
            relinking = false;
          });
        }
        // Transition frames re-schedule this via the sys sink, but a
        // reduced-motion jump lands on the echo guard (sysLastVisible is
        // already the target) and never schedules — do it directly so the
        // spec always rebuilds at the target window.
        scheduleSysRefresh();
        scheduleWeatherFetch();
      }
    }
  }

  /**
   * Fetch preloaded weather history for the sys window — the chart's own
   * runway (visible ±100%, clamped into the domain) so panning never
   * outruns the loaded hours. Failures keep the last good rows: the
   * overlay is decorative and the real loaders own auth/failure UX.
   */
  async function loadWeather(win: TimeWindow): Promise<void> {
    const padded = fetchWindowFor(win, domain);
    try {
      const res = await fetchWeather(padded.from, padded.to);
      if (Array.isArray(res.hours)) {
        weatherCache.push({ bounds: padded, bucketMs: 0, payload: res.hours }, hoursOutside);
        weatherHours = mergeHoursChunks(weatherCache.runs());
      }
    } catch {
      // Keep the last good rows; nothing to surface for a decorative overlay.
    }
  }

  /** The cache's coverage windows (weather is coverage-only — no rung math). */
  function weatherRuns(): TimeWindow[] {
    return weatherCache.runs().map((run) => run.bounds);
  }

  // Weather bar: fetch when the loaded runway is spent (same
  // EDGE_BUFFER_RATIO behavior as the series — debounced so gestures settle
  // first) and only then: the rows are native hourly, so a narrower view can
  // never need a finer fetch and must not re-fetch what a wider fetch already
  // loaded. Past the one-month gate this stops requesting entirely and the bar
  // fades via the spec's flag.
  // Called from every site that moves the sys window — `sysLastVisible`
  // is a plain binding, so an effect could not observe it.
  function scheduleWeatherFetch(): void {
    const win = sysLastVisible;
    if (win === null || spanOf(win) > WEATHER_MAX_SPAN_MS) return;
    const runs = weatherRuns();
    if (runs.length > 0 && !needsCoverageRefetch(win, runs, domain)) return;
    if (weatherTimer !== null) clearTimeout(weatherTimer);
    weatherTimer = setTimeout(() => {
      weatherTimer = null;
      const current = sysLastVisible;
      if (current === null || spanOf(current) > WEATHER_MAX_SPAN_MS) return;
      // Re-check at fire time (same as the series loaders): a fetch that
      // landed while this timer was pending may already cover the window.
      const runs = weatherRuns();
      if (runs.length > 0 && !needsCoverageRefetch(current, runs, domain)) return;
      void loadWeather(current);
    }, REFRESH_DEBOUNCE_MS);
  }

  // Chart lifecycle: init once per chart element, then re-apply the scene
  // whenever data (re)loads — preserving the user's window, clamped into the
  // domain (never back into the loaded bounds; lazy refetch fills the view).
  $effect(() => {
    const current = loader.state.data;
    const el = chartEl;
    if (el !== boundEl) {
      if (view !== null) {
        view.dispose();
        view = null;
      }
      observer?.disconnect();
      observer = null;
      boundEl?.removeEventListener('wheel', onWheel, { capture: true });
      boundEl = el;
    }
    if (current === null || el === null) return;
    if (view === null) {
      view = createChart(el, handleZoomWindow);
      el.addEventListener('wheel', onWheel, { passive: false, capture: true });
      // The tick interval derives from the chart width — rebuild on resize too.
      observer = new ResizeObserver(() => {
        view?.resize();
        rebuildSpec();
      });
      observer.observe(el);
    }
    // First paint uses the initial 24 h view (the first fetch preloads ×7
    // around it); later loads preserve the user's window, clamped into the
    // domain (never back into the loaded bounds; lazy refetch fills the view).
    lastVisible = lastVisible === null ? initialVisible : clampWindow(lastVisible, domain);
    view.onDataZoom(handleZoomWindow);
    view.onPointerMove(handlePointerMove);
    view.onRuleChange(handleRuleChange);
    // Sync the spinner state without subscribing this effect to `refreshing`
    // (its own effect below owns that; re-running this one would force a
    // full spec re-apply on every fetch start/stop).
    untrack(() => view?.setLoadingWindow(loader.state.refreshing ? requested : null));
    rebuildSpec(true);
  });

  // Preload spinner: shown at the window being fetched while the loader is
  // in flight, hidden when it settles. `requested` is what the fetcher reads.
  $effect(() => {
    const loading = loader.state.refreshing;
    untrack(() => view?.setLoadingWindow(loading ? requested : null));
  });

  // System chart lifecycle: same pattern as the BSoC chart — init once per
  // element, preserve the user's window clamped into the domain, re-apply
  // the scene on every (re)load.
  $effect(() => {
    const current = sysLoader.state.data;
    const el = sysEl;
    if (el !== boundSysEl) {
      if (sysView !== null) {
        sysView.dispose();
        sysView = null;
      }
      sysObserver?.disconnect();
      sysObserver = null;
      boundSysEl?.removeEventListener('wheel', onSysWheel, { capture: true });
      boundSysEl = el;
    }
    if (current === null || el === null) return;
    if (sysView === null) {
      sysView = createSysChart(el, handleSysZoomWindow);
      el.addEventListener('wheel', onSysWheel, { passive: false, capture: true });
      sysObserver = new ResizeObserver(() => {
        sysView?.resize();
        rebuildSysSpec();
      });
      sysObserver.observe(el);
    }
    sysLastVisible =
      sysLastVisible === null ? initialVisible : clampWindow(sysLastVisible, domain);
    scheduleWeatherFetch();
    sysView.onDataZoom(handleSysZoomWindow);
    sysView.onPointerMove(handleSysPointerMove);
    sysView.onRuleChange(handleSysRuleChange);
    untrack(() => sysView?.setLoadingWindow(sysLoader.state.refreshing ? sysRequested : null));
    rebuildSysSpec(true);
  });

  // Sys preload spinner (same wiring as the BSoC one above).
  $effect(() => {
    const loading = sysLoader.state.refreshing;
    untrack(() => sysView?.setLoadingWindow(loading ? sysRequested : null));
  });

  onMount(() => {
    const stop = loader.start();
    const stopSys = sysLoader.start();
    return () => {
      stop();
      stopSys();
      if (refreshTimer !== null) clearTimeout(refreshTimer);
      if (sysRefreshTimer !== null) clearTimeout(sysRefreshTimer);
      if (weatherTimer !== null) clearTimeout(weatherTimer);
      observer?.disconnect();
      sysObserver?.disconnect();
      boundEl?.removeEventListener('wheel', onWheel, { capture: true });
      boundSysEl?.removeEventListener('wheel', onSysWheel, { capture: true });
      view?.dispose();
      view = null;
      sysView?.dispose();
      sysView = null;
    };
  });
</script>

<section class="then">
  <h1 class="title">Then</h1>

  {#if !loader.state.loaded}
    <div class="skeleton chart-skeleton" aria-hidden="true"></div>
    <p class="hint" role="status">Loading…</p>
  {:else if loader.state.error !== null && data === null}
    <Card variant="elevated" headline="Can't reach the read API">
      <p class="hint">{loader.state.error}</p>
      <button type="button" onclick={() => void loader.refresh()}>Retry</button>
    </Card>
  {:else if data !== null}
    {#if empty}
      <p class="empty" role="status">
        No samples yet — the daemon records one every 2 minutes once it's running.
      </p>
    {:else}
      <div
        class="chart"
        bind:this={chartEl}
        data-evcc-swipe-ignore
        role="img"
        aria-label="Vehicle and home battery state of charge over time, charging sessions marked"
      ></div>
      {#if readout !== null}
        <div class="readout">
          <span class="readout-ts">{readout.tsLabel}</span>
          <button
            type="button"
            class="readout-item"
            class:off={!shown.home}
            aria-pressed={shown.home}
            aria-label="Toggle home battery BSoC series, currently {readout.homeLabel}"
            onclick={() => (shown.home = !shown.home)}
          >
            <span class="swatch" style:background-color={HOME_COLOR}></span>
            <span>🏠: {readout.homeLabel}</span>
          </button>
          <span class="readout-sep" aria-hidden="true">|</span>
          <button
            type="button"
            class="readout-item"
            class:off={!shown.ev}
            aria-pressed={shown.ev}
            aria-label="Toggle vehicle BSoC series, currently {readout.evLabel}"
            onclick={() => (shown.ev = !shown.ev)}
          >
            <span class="swatch" style:background-color={EV_COLOR}></span>
            <span>🚗: {readout.evLabel}</span>
          </button>
        </div>
      {/if}
      <div class="selector">
        <Select
          label="Charging session"
          options={sessionOptions}
          bind:value={selectedValue}
          bind:element={selectEl}
          style="width: 100%"
        />
      </div>
      {#if selectedReadout !== null}
        <div class="session-readout">
          <div class="session-time">{selectedReadout.timeLabel}</div>
          {#if selectedReadout.metaLabel !== ''}
            <div class="session-meta">{selectedReadout.metaLabel}</div>
          {/if}
          <div class="readout">
            <span class="readout-item">
              <span class="swatch" style:background-color={EV_COLOR}></span>
              <span>🚗: {selectedReadout.evLabel}</span>
            </span>
            <span class="readout-sep" aria-hidden="true">|</span>
            <span class="readout-item">
              <span class="swatch" style:background-color={HOME_COLOR}></span>
              <span>🏠: {selectedReadout.homeLabel}</span>
            </span>
          </div>
        </div>
      {/if}
      <div class="sync-row">
        <label class="sync-label">
          <input type="checkbox" checked={linked} onchange={onSyncToggle} />
          <span class="switch" aria-hidden="true"></span>
          Sync charts
        </label>
      </div>
      <div
        class="chart sys-chart"
        bind:this={sysEl}
        data-evcc-swipe-ignore
        role="img"
        aria-label="Home energy flows over time: solar, grid import, and battery charge above zero; battery discharge, grid export, and home load below"
      ></div>
      {#if !sysLoader.state.loaded}
        <p class="hint" role="status">Loading energy flows…</p>
      {:else if sysLoader.state.error !== null}
        <p class="warn" role="alert">
          Energy flows refresh failed: {sysLoader.state.error} — showing the last good data.
        </p>
      {/if}
      {#if sysReadout !== null}
        <div class="readout sys-readout">
          <span class="readout-ts">{sysReadout.tsLabel}</span>
          <button
            type="button"
            class="readout-item"
            class:off={!sysShown.solar}
            aria-pressed={sysShown.solar}
            aria-label="Toggle solar series, currently {sysReadout.solarLabel}"
            onclick={() => (sysShown.solar = !sysShown.solar)}
          >
            <span class="legend-cell">
              <span class="swatch" style:background-color={SOLAR_COLOR}></span>
              <span class="legend-label">☀️⚡️ Solar produced:</span>
            </span>
            <span class="legend-value">{sysReadout.solarLabel}</span>
          </button>
          <button
            type="button"
            class="readout-item"
            class:off={!sysShown.grid}
            aria-pressed={sysShown.grid}
            aria-label="Toggle grid import series, currently {sysReadout.gridImportLabel}"
            onclick={() => (sysShown.grid = !sysShown.grid)}
          >
            <span class="legend-cell">
              <span class="swatch" style:background-color={GRID_COLOR}></span>
              <span class="legend-label">🏭➡️🏠 Imported from grid:</span>
            </span>
            <span class="legend-value">{sysReadout.gridImportLabel}</span>
          </button>
          <button
            type="button"
            class="readout-item"
            class:off={!sysShown.battery}
            aria-pressed={sysShown.battery}
            aria-label="Toggle battery charge series, currently {sysReadout.batteryChargeLabel}"
            onclick={() => (sysShown.battery = !sysShown.battery)}
          >
            <span class="legend-cell">
              <span class="swatch" style:background-color={BATTERY_COLOR}></span>
              <span class="legend-label">🏠🔋📈 Battery charged:</span>
            </span>
            <span class="legend-value">{sysReadout.batteryChargeLabel}</span>
          </button>
          <!-- Group separator: into-system rows above, out-of-system below. -->
          <span class="sys-legend-sep" aria-hidden="true"></span>
          <button
            type="button"
            class="readout-item"
            class:off={!sysShown.battery}
            aria-pressed={sysShown.battery}
            aria-label="Toggle battery discharge series, currently {sysReadout.batteryDischargeLabel}"
            onclick={() => (sysShown.battery = !sysShown.battery)}
          >
            <span class="legend-cell">
              <span class="swatch" style:background-color={BATTERY_COLOR}></span>
              <span class="legend-label">🏠🪫📉 Battery discharged:</span>
            </span>
            <span class="legend-value">{sysReadout.batteryDischargeLabel}</span>
          </button>
          <button
            type="button"
            class="readout-item"
            class:off={!sysShown.grid}
            aria-pressed={sysShown.grid}
            aria-label="Toggle grid export series, currently {sysReadout.gridExportLabel}"
            onclick={() => (sysShown.grid = !sysShown.grid)}
          >
            <span class="legend-cell">
              <span class="swatch" style:background-color={GRID_COLOR}></span>
              <span class="legend-label">🏠➡️🏭 Exported to grid:</span>
            </span>
            <span class="legend-value">{sysReadout.gridExportLabel}</span>
          </button>
          <button
            type="button"
            class="readout-item"
            class:off={!sysShown.homeLoad}
            aria-pressed={sysShown.homeLoad}
            aria-label="Toggle home load series, currently {sysReadout.homeLoadLabel}"
            onclick={() => (sysShown.homeLoad = !sysShown.homeLoad)}
          >
            <span class="legend-cell">
              <span class="swatch" style:background-color={HOME_LOAD_COLOR}></span>
              <span class="legend-label">🏠🔌⚡️ Home load:</span>
            </span>
            <span class="legend-value">{sysReadout.homeLoadLabel}</span>
          </button>
          <!-- Irradiance has no chart series: no toggle, empty swatch keeps the
               label column aligned with the items above. -->
          <span class="readout-item">
            <span class="legend-cell">
              <span class="swatch swatch-empty" aria-hidden="true"></span>
              <span class="legend-label">☀️⬇️ Solar irradiance:</span>
            </span>
            <span class="legend-value">{sysReadout.irradianceLabel}</span>
          </span>
        </div>
      {/if}
    {/if}
    {#if loader.state.error !== null}
      <p class="warn" role="alert">
        Refresh failed: {loader.state.error} — showing the last good data.
      </p>
    {/if}
  {/if}
</section>

<style>
  /* Full-container-width chart (requirements 2b) in a single-column stack. */
  .then {
    display: flex;
    flex-direction: column;
    gap: var(--evcc-space-3, 16px);
    width: 100%;
  }

  .title {
    margin: 0;
    font-size: 1.4rem;
    font-weight: 600;
  }

  .hint {
    margin: 0;
    opacity: 0.75;
    font-size: 0.95rem;
  }

  .empty {
    margin: var(--evcc-space-4, 24px) 0;
    text-align: center;
    opacity: 0.75;
  }

  .warn {
    margin: 0;
    font-size: 0.9rem;
    color: var(--np-color-error, #b3261e);
  }

  button {
    font: inherit;
    padding: var(--evcc-space-1, 4px) var(--evcc-space-3, 16px);
    cursor: pointer;
  }

  /* Chart box: full container width; the view sizes its SVG to it, the
     cursor rule overlay anchors here, and overflow clips the
     preload spinner when its data window pans offscreen.
     touch-action pan-y: vertical single-finger drags scroll the PAGE (the
     chart owns only horizontal gestures) and the browser never pinch- or
     double-tap-zooms; user-select keeps long-press off the tick labels —
     both replaced the old touchstart preventDefault (see chartViewCore).
     Every chart container must set these — the core no longer cancels
     touchstart. */
  .chart {
    position: relative;
    width: 100%;
    height: clamp(200px, 40vh, 360px);
    overflow: hidden;
    touch-action: pan-y;
    user-select: none;
    -webkit-user-select: none;
  }

  /* Static readout row (the chart's legend + tooltip replacement). */
  .readout {
    display: flex;
    align-items: center;
    gap: var(--evcc-space-3, 16px);
    font-size: 0.95rem;
    font-variant-numeric: tabular-nums;
  }

  /*
   * System-chart legend: timestamp row, then a label|value table. Rows
   * subgrid into two shared max-content tracks, so every kWh value starts
   * at the same x; the separator spans both tracks — exactly the labels +
   * values width.
   */
  .sys-readout {
    display: grid;
    grid-template-columns: max-content max-content;
    justify-content: start;
    align-items: center;
    column-gap: var(--evcc-space-3, 16px);
    row-gap: var(--evcc-space-1, 4px);
  }

  .sys-readout .readout-ts {
    grid-column: 1 / -1;
  }

  /* Each row spans both tracks and splits into them (label cell | value) —
     without the span, rows auto-flow side-by-side across the two tracks.
     Gutters restate the parent's: the base row gap of 6px would otherwise
     win the cascade over the inherited subgrid gutters. */
  .sys-readout .readout-item {
    grid-column: 1 / -1;
    display: grid;
    grid-template-columns: subgrid;
    column-gap: var(--evcc-space-3, 16px);
  }

  .sys-readout .legend-value {
    text-align: left;
  }

  .legend-cell {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  /* Between the into-system and out-of-system groups: medium-grey hairline,
     minimal vertical footprint. */
  .sys-legend-sep {
    grid-column: 1 / -1;
    border-top: 1px solid #9aa0a6;
    margin: 2px 0;
  }

  /*
   * Wide viewports: the separator's groups become side-by-side label|value
   * columns and the hairline is dropped — the split replaces it. Rows keep
   * their subgrid pairs, spanning the left track pair before the separator
   * and the right pair after (via the sibling selector); the empty middle
   * track is the inter-column gutter. Dense flow top-aligns the columns
   * despite the groups' 3/4 row split. 768px is where the pair fits the
   * narrowest wide-mode .panel content box (712px at the 840px nav-rail
   * margin) — measured in Chrome: 650px of columns at today's values, 705px
   * even with five-digit kWh values. Landscape ≥600px also carries the rail
   * (App/Nav), shrinking the content box below what a bare 768px viewport
   * width assumes — so the wide split waits for portrait (bottom bar, no
   * rail margin) or the ≥840px rail itself.
   */
  @media (min-width: 768px) and (orientation: portrait), (min-width: 840px) {
    .sys-readout {
      grid-template-columns:
        max-content max-content var(--evcc-space-2, 8px) max-content
        max-content;
      grid-auto-flow: row dense;
    }

    .sys-readout .readout-item {
      grid-column: 1 / 3;
    }

    .sys-readout .sys-legend-sep ~ .readout-item {
      grid-column: 4 / 6;
    }

    .sys-readout .sys-legend-sep {
      display: none;
    }
  }

  .readout-ts {
    opacity: 0.75;
  }

  .readout-item {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
    position: relative;
    font: inherit;
    color: inherit;
    background: none;
    border: 0;
    padding: 0;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }

  /* Enlarge the tap target without changing layout. */
  .readout-item::after {
    content: '';
    position: absolute;
    inset: -6px;
  }

  /* Series toggled off (chart line hidden) — dim the whole label/value. */
  .readout-item.off {
    opacity: 0.45;
  }

  .readout-item:focus-visible {
    outline: 2px solid var(--np-color-primary, #4c6ef5);
    outline-offset: 2px;
    border-radius: 4px;
  }

  .readout-sep {
    opacity: 0.4;
  }

  /* Color key: matches the series colors exported from bsocChart.ts. */
  .swatch {
    width: 10px;
    height: 10px;
    border-radius: 2px;
    flex: none;
  }

  .swatch-empty {
    box-shadow: inset 0 0 0 2px #9aa0a6;
  }

  /* Sessions selector (requirements 2b) — full container width. */
  .selector {
    width: 100%;
  }

  /* Selected-session readout: the removed hover tooltip's metadata, pinned. */
  .session-readout {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-variant-numeric: tabular-nums;
  }

  .session-time {
    font-size: 0.95rem;
  }

  .session-meta {
    font-size: 0.9rem;
    opacity: 0.75;
  }

  /* Sync toggle — compact row above the system chart. */
  .sync-row {
    display: flex;
    align-items: center;
    font-size: 0.9rem;
    opacity: 0.85;
  }

  .sync-label {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    user-select: none;
  }

  /* The native checkbox keeps the semantics and focus; visually hidden —
     the switch draws the state and its focus ring. */
  .sync-label input {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
    margin: 0;
  }

  /* Mobile-style switch: track + knob, pure CSS over the checkbox state. */
  .switch {
    position: relative;
    flex: none;
    width: 36px;
    height: 20px;
    border-radius: 10px;
    background: color-mix(in srgb, currentColor 30%, transparent);
    transition: background-color 0.15s ease;
  }

  .switch::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--np-color-surface, #fff);
    transition: transform 0.15s ease;
  }

  .sync-label input:checked + .switch {
    background: var(--np-color-primary, #4c6ef5);
  }

  .sync-label input:checked + .switch::after {
    transform: translateX(16px);
  }

  .sync-label input:focus-visible + .switch {
    outline: 2px solid var(--np-color-primary, #4c6ef5);
    outline-offset: 2px;
  }

  .skeleton {
    background: color-mix(in srgb, var(--np-color-on-surface, #1a1a1a) 8%, transparent);
    border-radius: 12px;
    animation: pulse 1.2s ease-in-out infinite alternate;
  }

  .chart-skeleton {
    height: clamp(200px, 40vh, 360px);
  }

  @keyframes pulse {
    from {
      opacity: 1;
    }
    to {
      opacity: 0.45;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .skeleton {
      animation: none;
    }
    .switch,
    .switch::after {
      transition: none;
    }
  }
</style>
