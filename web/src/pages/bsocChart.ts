/**
 * Pure chart logic for the Then tab's BSoC + Sessions chart (requirements
 * 2026.Nov.07 §2b) — window math, the ECharts option, and the static readout
 * helpers. No DOM/ECharts runtime here (only a type-only import), so every
 * rule below is unit-testable: the 2 h–1 yr zoom clamp, wheel gesture
 * direction (vertical = zoom, horizontal = scrub), session markers, EV gap
 * lines, the readout formatting/lookup, and touch→readout routing.
 *
 * Window model: the DOMAIN (now − 1 yr .. now, fixed at page init) is the
 * coordinate space — zoom/pan clamp into it, the time axis spans it, and the
 * dataZoom percent maps over it. The loaded window (what GET /api/series
 * returned) only gates lazy refetching via needsRefetch/fetchWindowFor.
 */
import {
  autoBucketMs,
  type SeriesResult,
  type SessionSummary,
} from '../../../src/api/types';

/** Maximum zoom-in: 2 hours visible (requirements 2b). */
export const MIN_SPAN_MS = 2 * 60 * 60 * 1000;
/** Maximum zoom-out: 1 year visible (requirements 2b). */
export const MAX_SPAN_MS = 365 * 24 * 60 * 60 * 1000;
/** First paint window before any interaction. */
export const INITIAL_SPAN_MS = 24 * 60 * 60 * 1000;
/** Wheel-notch zoom factor (ECharts-like): deltaY −100 → ×1.25 in. */
export const ZOOM_PER_NOTCH = 1.25;
/** Cap on a single wheel event's zoom factor (fast trackpad flings). */
export const MAX_EVENT_ZOOM = 4;
/**
 * Preload window: every (re)fetch expands the visible window by this
 * fraction of the visible span on each side, so the loaded window is
 * visible × (1 + 2·pad) (pad = 3 → 7× visible), clamped into the DOMAIN.
 * The server auto-buckets, but Then pins the bucket to the VISIBLE span
 * (fetchSeries' bucketMs) so a wider preload never coarsens the on-screen
 * resolution. Points per fetch ≈ AUTO_MAX_POINTS × (1 + 2·pad) (2800 at
 * pad 3) — keep pad ≤ ~4.5 under the server's MAX_POINTS (4000) cap — and
 * keep pad ≥ EDGE_BUFFER_RATIO so the fresh runway outlasts the trigger
 * (loop-freedom).
 */
export const FETCH_PAD_RATIO = 3;
/**
 * Refetch when a visible edge comes within this fraction of the visible span
 * of a loaded edge (or exceeds it) — smaller than FETCH_PAD_RATIO so a refetch
 * loads ahead of the view and cannot loop (the fresh bounds restore the gap).
 * With the defaults a fetch leaves a three-span runway and loading starts
 * once half of it is spent (1.5 spans of headroom): a full-width flick
 * (~2 spans at TOUCH_PAN_RATE) can trigger the refetch without outrunning
 * the runway, so the preload usually lands before a blank edge is reached.
 */
export const EDGE_BUFFER_RATIO = 1.5;
/** EV samples further apart than this multiple of the bucket width are a gap. */
export const EV_GAP_RATIO = 2.5;
/** Session start/end lines hide once the visible span exceeds one week. */
export const SESSION_EDGE_MAX_SPAN_MS = 7 * 24 * 60 * 60 * 1000;

export const EV_COLOR = '#9775fa';
export const HOME_COLOR = '#94d82d';
export const SESSION_LINE_COLOR = '#9aa0a6';
export const SESSION_TINT = 'rgba(151, 117, 250, 0.04)';
/** Stronger same-hue tint for the charging spans nested inside a session band. */
export const SESSION_TINT_INNER = 'rgba(151, 117, 250, 0.22)';
/** Axis tick label color (medium-dark grey). Y tick labels and tick marks. */
export const AXIS_LABEL_COLOR = '#909090';
/** X tick labels at significant period boundaries (bolded) — darker ink. */
export const AXIS_LABEL_STRONG_COLOR = '#616161';
/** All other x tick labels — lighter than AXIS_LABEL_COLOR for contrast. */
export const AXIS_LABEL_MUTED_COLOR = '#a8a8a8';
/** Axis tick label font size (px) — chart chrome is uniformly this size. */
export const AXIS_LABEL_FONT_PX = 11;
/** Axis tick length (px). */
export const AXIS_TICK_LENGTH = 2.5;
/**
 * X inset for y tick labels — inside the plot (the x axis is full-bleed, so
 * nothing may consume the left gutter or clip outside the svg).
 */
export const Y_TICK_LABEL_INSET_PX = 5.5;
/**
 * Half-width of the widest x tick label at AXIS_LABEL_FONT_PX (e.g.
 * `12:15am` ≈ 42 px) — inside this distance from an svg edge the label flips
 * to an inward anchor instead of centering on its tick.
 */
export const X_TICK_LABEL_HALF_PX = 24;
/**
 * Floor on the spacing between x-axis ticks, ms (30 min). Tweak here to change
 * tick density: larger = fewer, more widely spaced ticks (ECharts may still
 * space them wider at coarse zoom levels, never closer than this).
 */
export const X_TICK_MIN_INTERVAL_MS = 30 * 60 * 1000;
/**
 * Floor on the spacing between x-axis ticks in pixels. Tick density is a
 * pixel phenomenon — the same time span crowds on a narrower chart — so this
 * floor wins over X_TICK_MIN_INTERVAL_MS whenever the two disagree. Tweak
 * here: larger = fewer, more widely spaced ticks.
 */
export const X_TICK_MIN_GAP_PX = 80;
/**
 * Ceiling on the gap between adjacent x-axis ticks (px) — the step ladder's
 * overshoot budget over X_TICK_MIN_GAP_PX: consecutive rungs sit ≤ 1.43×
 * apart, so a pixel-bound step lands within 1.43 × 80 px ≈ this cap. That
 * keeps 3+ ticks across a 350 px chart (350 / 115 ≈ 3) at every span; only
 * the X_TICK_MIN_INTERVAL_MS time floor may space ticks wider (a span that
 * narrow cannot carry more ticks anyway).
 */
export const X_TICK_MAX_GAP_PX = 115;
/**
 * Floor on the spacing between y-axis ticks (px). Tick density is a pixel
 * phenomenon — the same value ladder crowds on a shorter chart (e.g. a
 * phone in landscape) — so the ladder thins to its outermost/anchor ticks
 * instead of crowding. Tweak here: larger = fewer, more widely spaced ticks.
 */
export const Y_TICK_MIN_GAP_PX = 48;

export interface TimeWindow {
  from: number;
  to: number;
}

export function spanOf(win: TimeWindow): number {
  return win.to - win.from;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/**
 * Fit a window into bounds: span ≤ [MIN_SPAN_MS, MAX_SPAN_MS] (bounds win
 * when tighter), then shift into the bounds. Callers pass the DOMAIN as
 * bounds, so the span clamps land exactly on [MIN_SPAN_MS, MAX_SPAN_MS] and
 * the position clamps to the domain — never to the loaded window.
 */
export function clampWindow(win: TimeWindow, bounds: TimeWindow): TimeWindow {
  const boundsSpan = spanOf(bounds);
  let span = Math.min(spanOf(win), boundsSpan, MAX_SPAN_MS);
  span = Math.max(span, Math.min(MIN_SPAN_MS, boundsSpan));
  let from = win.from;
  if (from < bounds.from) from = bounds.from;
  if (from + span > bounds.to) from = bounds.to - span;
  if (from < bounds.from) from = bounds.from;
  return { from, to: from + span };
}

/**
 * Zoom by `factor` (>1 zooms in — the span shrinks) keeping the window
 * anchored at `anchorTs` (cursor position), clamped to [MIN_SPAN_MS,
 * MAX_SPAN_MS] and the bounds. Matches zoomFactorFor: scroll up (deltaY
 * negative) gives factor > 1 and zooms in.
 */
export function zoomAt(
  win: TimeWindow,
  bounds: TimeWindow,
  anchorTs: number,
  factor: number
): TimeWindow {
  const span = spanOf(win);
  let nextSpan = clamp(span / factor, MIN_SPAN_MS, MAX_SPAN_MS);
  nextSpan = Math.min(nextSpan, spanOf(bounds));
  const frac = span > 0 ? clamp((anchorTs - win.from) / span, 0, 1) : 0.5;
  return clampWindow(
    { from: anchorTs - frac * nextSpan, to: anchorTs + (1 - frac) * nextSpan },
    bounds
  );
}

/** Shift the window by deltaMs, clamped into bounds (span preserved). */
export function panBy(win: TimeWindow, bounds: TimeWindow, deltaMs: number): TimeWindow {
  return clampWindow({ from: win.from + deltaMs, to: win.to + deltaMs }, bounds);
}

/**
 * The window `visible` settles to at rest: same span, shifted inside the
 * domain. A pan past the domain edge (the chart's edge bounce) transiently
 * hangs the view past it — refetch decisions must run on the settled view,
 * or a stretched edge reads as a coverage gap and refetches pointlessly.
 */
export function settledWindow(visible: TimeWindow, domain: TimeWindow): TimeWindow {
  const span = spanOf(visible);
  const from = Math.min(
    Math.max(visible.from, domain.from),
    Math.max(domain.from, domain.to - span)
  );
  return { from, to: from + span };
}

export type WheelGesture =
  | { kind: 'zoom'; direction: 1 | -1 }
  | { kind: 'pan'; direction: 1 | -1 }
  | { kind: 'none' };

/**
 * Requirements 2b: scrolling vertically zooms the time scale, scrolling
 * horizontally scrubs it. Dominant-axis classification; sub-pixel jitter is
 * ignored.
 */
export function classifyWheel(deltaX: number, deltaY: number): WheelGesture {
  const ax = Math.abs(deltaX);
  const ay = Math.abs(deltaY);
  if (ax < 0.5 && ay < 0.5) return { kind: 'none' };
  if (ax >= ay) return { kind: 'pan', direction: deltaX >= 0 ? 1 : -1 };
  return { kind: 'zoom', direction: deltaY >= 0 ? -1 : 1 };
}

/** deltaY → zoom factor: −100 → ×ZOOM_PER_NOTCH, clamped to MAX_EVENT_ZOOM. */
export function zoomFactorFor(deltaY: number): number {
  return clamp(Math.pow(ZOOM_PER_NOTCH, -deltaY / 100), 1 / MAX_EVENT_ZOOM, MAX_EVENT_ZOOM);
}

/** Horizontal pixel delta → time delta (positive = scrub forward). */
export function panMsFor(deltaX: number, pxWidth: number, span: number): number {
  return pxWidth > 0 ? (deltaX / pxWidth) * span : 0;
}

/**
 * One loaded window's metadata: its coverage extent and the bucket its
 * points were fetched at (the cache's chunks satisfy this structurally).
 */
export interface LoadRun {
  bounds: TimeWindow;
  bucketMs: number;
}

/**
 * Coverage-only refetch trigger over the LOADED WINDOWS (a cache may hold
 * several): refetch when the visible view is not fully inside one merged
 * covered interval, or comes within EDGE_BUFFER_RATIO of that interval's
 * edge (the runway is spent) while more of the domain can still load.
 * Domain edges are excluded — data can never load past them, so a view
 * parked at an edge cannot loop refetches. The decision runs on the settled
 * view (settledWindow) so the edge bounce's transient overshoot never reads
 * as missing coverage. This is the whole trigger for
 * data served at native resolution (the weather bar's hourly rows): a
 * narrower view can never need a finer fetch, so coarseness must not
 * re-fetch rows that a wider fetch already loaded.
 */
export function needsCoverageRefetch(
  visible: TimeWindow,
  loaded: readonly TimeWindow[],
  domain: TimeWindow
): boolean {
  if (loaded.length === 0) return true;
  const settled = settledWindow(visible, domain);
  // Merge the loaded windows into contiguous intervals (a cache's runs can
  // be disjoint — coverage is the union, not any single window).
  const sorted = [...loaded].sort((a, b) => a.from - b.from);
  const merged: TimeWindow[] = [];
  for (const win of sorted) {
    const last = merged[merged.length - 1];
    if (last !== undefined && win.from <= last.to) {
      if (win.to > last.to) last.to = win.to;
    } else {
      merged.push({ ...win });
    }
  }
  const buffer = spanOf(settled) * EDGE_BUFFER_RATIO;
  const hit = merged.find((win) => win.from <= settled.from && win.to >= settled.to);
  if (hit === undefined) return true; // a gap (or beyond coverage) in the view
  const leftNeeds = hit.from > domain.from && settled.from - hit.from < buffer;
  const rightNeeds = hit.to < domain.to && hit.to - settled.to < buffer;
  return leftNeeds || rightNeeds;
}

/**
 * Refetch trigger for the series caches: the coverage runway is spent (see
 * needsCoverageRefetch) or any loaded run touching the view is coarser than
 * the rung the visible span would fetch at (autoBucketMs) — the cache-local
 * form of the old span-ratio coarseness check, which union bounds would
 * otherwise trip on every pan. Runs are disjoint, so "any" means "part of
 * the view is too coarse". Loop-free: the refetch it fires lands a run
 * covering the view at the desired rung, and the punch removes the older
 * runs from that window.
 */
export function needsRefetch(
  visible: TimeWindow,
  runs: readonly LoadRun[],
  domain: TimeWindow
): boolean {
  if (needsCoverageRefetch(visible, runs.map((run) => run.bounds), domain)) return true;
  // Same settled view as the coverage half (an edge-bounce overshoot must
  // not widen the rung check past the domain either).
  const settled = settledWindow(visible, domain);
  const desired = autoBucketMs(spanOf(settled));
  return runs.some(
    (run) =>
      run.bucketMs > desired &&
      run.bounds.from < settled.to &&
      run.bounds.to > settled.from
  );
}

/** Fetch window for a visible view: padded, clamped into the domain. */
export function fetchWindowFor(visible: TimeWindow, domain: TimeWindow): TimeWindow {
  const pad = spanOf(visible) * FETCH_PAD_RATIO;
  // Round: zoom/pan windows are fractional and GET /api/series rejects
  // non-integer epoch ms (the 400 that froze the chart at 24 h).
  const win = clampWindow({ from: visible.from - pad, to: visible.to + pad }, domain);
  return { from: Math.round(win.from), to: Math.round(win.to) };
}

/** Sessions overlapping a window (for markers). */
export function sessionsInWindow(
  sessions: SessionSummary[],
  win: TimeWindow,
  nowMs: number
): SessionSummary[] {
  return sessions.filter(
    (s) => s.plugTsMs <= win.to && (s.unplugTsMs ?? nowMs) >= win.from
  );
}

/**
 * Whether session start/end lines render: at spans wider than one week the
 * edge lines clutter the chart (the tinted bands alone mark the sessions).
 */
export function sessionEdgesVisible(visible: TimeWindow): boolean {
  return spanOf(visible) <= SESSION_EDGE_MAX_SPAN_MS;
}

const MONTH_ABBRS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/** Local `MMM DD HH:MM` for the readout timestamp (e.g. `Nov 12 09:35`). */
export function formatReadoutTs(tsMs: number): string {
  const d = new Date(tsMs);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${MONTH_ABBRS[d.getMonth()]} ${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Readout value label: one decimal + `%`, em-dash when the sample is absent. */
export function formatBsocValue(value: number | null): string {
  return value === null ? '—' : `${(Math.round(value * 10) / 10).toFixed(1)}%`;
}

/**
 * X-axis tick label: local `MMM-DD` at day boundaries (e.g. `Nov-12` — wide
 * zooms space ticks at midnights, so dates appear exactly where the tick
 * spacing is a day or more), local `(H)H(:MM) am/pm` otherwise — no leading
 * zero, no trailing `:00` (e.g. `8am`, `8:30am`, `11pm`); `12pm` at noon.
 */
/** Exact local midnight — where `formatXTick` renders a date, not a time. */
function isLocalMidnight(tsMs: number): boolean {
  const d = new Date(tsMs);
  return d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0 && d.getMilliseconds() === 0;
}

export function formatXTick(tsMs: number): string {
  const d = new Date(tsMs);
  if (isLocalMidnight(tsMs)) {
    return `${MONTH_ABBRS[d.getMonth()]}-${String(d.getDate()).padStart(2, '0')}`;
  }
  const hour12 = d.getHours() % 12 || 12;
  const suffix = d.getHours() < 12 ? 'am' : 'pm';
  const minutes = d.getMinutes();
  return minutes === 0
    ? `${hour12}${suffix}`
    : `${hour12}:${String(minutes).padStart(2, '0')}${suffix}`;
}

/**
 * Value of the nearest sample at or before `tsMs` (points sorted oldest
 * first); null before the first sample or with no samples.
 */
export function sampleAtOrBefore<T>(points: Array<[number, T]>, tsMs: number): T | null {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] <= tsMs) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 ? points[lo - 1][1] : null;
}

/** Newest loaded sample timestamp across both series, if any. */
export function newestSampleTs(ev: SeriesResult, home: SeriesResult): number | null {
  const lastTs = (points: Array<[number, number]>): number | null =>
    points.length > 0 ? points[points.length - 1][0] : null;
  const newest = Math.max(
    lastTs(ev.points) ?? Number.NEGATIVE_INFINITY,
    lastTs(home.points) ?? Number.NEGATIVE_INFINITY
  );
  return Number.isFinite(newest) ? newest : null;
}

export interface BsocReadout {
  /** Timestamp of the displayed values; null when no samples are loaded. */
  tsMs: number | null;
  tsLabel: string;
  homeLabel: string;
  evLabel: string;
}

/** Static readout row content: ts + both series values at `tsMs`. */
export function readoutAt(
  ev: SeriesResult,
  home: SeriesResult,
  tsMs: number | null
): BsocReadout {
  return {
    tsMs,
    tsLabel: tsMs === null ? '—' : formatReadoutTs(tsMs),
    homeLabel: tsMs === null ? '—' : formatBsocValue(sampleAtOrBefore(home.points, tsMs)),
    evLabel: tsMs === null ? '—' : formatBsocValue(sampleAtOrBefore(ev.points, tsMs)),
  };
}

/** Touch gesture state for routing chart touches to the readout (pure). */
export interface TouchPhase {
  /** Fingers currently down. */
  fingers: number;
  /** A multi-finger moment occurred in this gesture — frozen until full lift. */
  multi: boolean;
}

export type TouchAction =
  /** Set the readout to the gesture's x position (tap / single-finger drag). */
  | 'pin'
  /** Leave the readout untouched (mid-pinch: the scale is moving). */
  | 'freeze'
  /** Single-finger gesture over: the pinned value persists so it can be read. */
  | 'keep'
  /** Multi-finger gesture over: fall back to the newest sample. */
  | 'reset';

/**
 * Decide how a touch event moves the static readout. Single-finger tap/drag
 * pins values at the touched x (tooltip-like); a second finger freezes
 * updates and, on full lift, resets — the pre-pinch position is stale once
 * the scale has moved. `fingerCount` = `event.touches.length` (for `end`,
 * the fingers still down).
 */
export function touchReadout(
  phase: TouchPhase,
  kind: 'start' | 'move' | 'end',
  fingerCount: number
): { phase: TouchPhase; action: TouchAction } {
  if (kind === 'end' && fingerCount === 0) {
    return { phase: { fingers: 0, multi: false }, action: phase.multi ? 'reset' : 'keep' };
  }
  if (fingerCount === 0) return { phase, action: 'freeze' }; // no position to read
  const multi = phase.multi || fingerCount > 1;
  return { phase: { fingers: fingerCount, multi }, action: multi ? 'freeze' : 'pin' };
}

export interface BsocData {
  ev: SeriesResult;
  home: SeriesResult;
  sessions: SessionSummary[];
  /** The fetched (loaded) window — gates refetching and session filtering. */
  bounds: TimeWindow;
}

/**
 * Per-series visibility toggles — the readout row's label/value tap targets.
 * A hidden series keeps its slot in the option (name + color mapping intact)
 * but renders no line: its data is emptied, and for the EV series so are the
 * dashed gap segments.
 */
export interface SeriesVisibility {
  /** Vehicle BSoC line (solid runs + dashed gap/edge segments). */
  ev: boolean;
  /** Home battery BSoC line. */
  home: boolean;
}

/** `[epochMs, value]` sample, as served by GET /api/series. */
export type BsocPoint = [number, number];
/** Dashed segment endpoints (gap bridge or edge extension). */
export type BsocSegment = [BsocPoint, BsocPoint];

export interface EvGapLine {
  /** EV series data: contiguous runs separated by `null` line breaks. */
  solid: Array<BsocPoint | null>;
  /** Dashed segments bridging gaps and extending to the chart edges. */
  dashed: BsocSegment[];
}

/**
 * Median inter-point spacing (ms) of `points` inside `win` — the gap
 * threshold basis for session-cached, possibly multi-resolution data
 * (threshold = EV_GAP_RATIO × this). Median of the consecutive deltas in
 * view: single-resolution views land exactly on their bucket spacing; a
 * mixed view takes its majority resolution. Below three in-window deltas
 * the median would be dominated by the gaps themselves (a two-point view's
 * only delta IS the gap), so it falls back to `fallbackMs` (the cached
 * bucket) — never looser than the pre-cache behavior.
 */
export function medianSpacingMs(
  points: readonly BsocPoint[],
  win: TimeWindow,
  fallbackMs: number
): number {
  const deltas: number[] = [];
  let prev: number | null = null;
  for (const [ts] of points) {
    if (ts < win.from) {
      prev = ts; // the spacing across the window's left edge counts too
      continue;
    }
    if (ts > win.to) break;
    if (prev !== null) deltas.push(ts - prev);
    prev = ts;
  }
  if (deltas.length < 3) return fallbackMs;
  deltas.sort((a, b) => a - b);
  return deltas[Math.floor(deltas.length / 2)];
}

/**
 * Split EV points (oldest first) into contiguous runs wherever consecutive
 * samples are more than `gapThresholdMs` apart. Runs render solid (separated by
 * `null` breaks so ECharts does not connect across gaps); each gap renders as a
 * dashed bridge, and the space before the first / after the last sample renders
 * as a dashed extension at that sample's value when the `edgeFrom`/`edgeTo`
 * chart edge is itself more than one gap away ("as needed" — a stub shorter
 * than a gap would just flicker at the edge of live data).
 */
export function evGapLine(
  points: BsocPoint[],
  gapThresholdMs: number,
  edgeFrom: number,
  edgeTo: number
): EvGapLine {
  const solid: Array<BsocPoint | null> = [];
  const dashed: BsocSegment[] = [];
  for (let i = 0; i < points.length; i++) {
    if (i > 0 && points[i][0] - points[i - 1][0] > gapThresholdMs) {
      dashed.push([points[i - 1], points[i]]);
      solid.push(null);
    }
    solid.push(points[i]);
  }
  const first = points[0];
  const last = points[points.length - 1];
  if (first !== undefined && first[0] - edgeFrom > gapThresholdMs) {
    dashed.push([[edgeFrom, first[1]], first]);
  }
  if (last !== undefined && edgeTo - last[0] > gapThresholdMs) {
    dashed.push([last, [edgeTo, last[1]]]);
  }
  return { solid, dashed };
}

/**
 * Draw-time render-buffer slice: the spec carries every cached point (the
 * session cache is unbounded), so each draw narrows to the live window plus
 * one span of line-entry context per side — bounded path building at any
 * cache size, while a pan between spec rebuilds still draws from context.
 */

/** Plain points within `[from, to]` (inclusive). */
export function pointsInWindow(
  points: readonly BsocPoint[],
  from: number,
  to: number
): BsocPoint[] {
  return points.filter((p) => p[0] >= from && p[0] <= to);
}

/**
 * Null-broken run slice: keeps the in-window points and only the nulls
 * that separate two kept points (a break at the slice edge is dropped —
 * the path simply starts/ends there).
 */
export function sliceBrokenRun<E extends { 0: number }>(
  run: ReadonlyArray<E | null>,
  from: number,
  to: number
): Array<E | null> {
  const kept = (entry: E | null | undefined): entry is E =>
    entry !== null && entry !== undefined && entry[0] >= from && entry[0] <= to;
  const out: Array<E | null> = [];
  for (let i = 0; i < run.length; i++) {
    const entry = run[i];
    if (entry === null) {
      if (kept(run[i - 1]) && kept(run[i + 1])) out.push(null);
    } else if (kept(entry)) {
      out.push(entry);
    }
  }
  return out;
}

/**
 * Keep x ticks this far from the chart's left/right edges (px) so their tick
 * marks are not glued to the svg border (labels themselves cannot clip — edge
 * labels anchor inward, see xTickLabelPlacement). Applied at render time
 * (xTicksInWindow), against the live window.
 */
export const X_TICK_EDGE_MARGIN_PX = 6;

/**
 * The tick steps the x axis snaps to — rounded up to the next rung so the
 * rendered spacing always clears both floors. Every rung is a whole number of
 * days or a rational fraction of one (45 min = 1/32 day, 2.5 d = 5/2 day), so
 * the grid lands on round local times. Consecutive rungs sit ≤ 1.43× apart —
 * intermediate rungs keep the gap between X_TICK_MIN_GAP_PX and
 * X_TICK_MAX_GAP_PX on narrow viewports instead of doubling it.
 */
const TICK_STEP_LADDER_MS = [
  30 * 60 * 1000,
  40 * 60 * 1000,
  45 * 60 * 1000,
  60 * 60 * 1000,
  75 * 60 * 1000,
  90 * 60 * 1000,
  2 * 60 * 60 * 1000,
  2.5 * 60 * 60 * 1000,
  3 * 60 * 60 * 1000,
  4 * 60 * 60 * 1000,
  5 * 60 * 60 * 1000,
  6 * 60 * 60 * 1000,
  8 * 60 * 60 * 1000,
  10 * 60 * 60 * 1000,
  12 * 60 * 60 * 1000,
  15 * 60 * 60 * 1000,
  18 * 60 * 60 * 1000,
  24 * 60 * 60 * 1000,
  30 * 60 * 60 * 1000,
  36 * 60 * 60 * 1000,
  2 * 24 * 60 * 60 * 1000,
  2.5 * 24 * 60 * 60 * 1000,
  3 * 24 * 60 * 60 * 1000,
  4 * 24 * 60 * 60 * 1000,
  5 * 24 * 60 * 60 * 1000,
  7 * 24 * 60 * 60 * 1000,
  10 * 24 * 60 * 60 * 1000,
  14 * 24 * 60 * 60 * 1000,
  20 * 24 * 60 * 60 * 1000,
  25 * 24 * 60 * 60 * 1000,
  30 * 24 * 60 * 60 * 1000,
  36 * 24 * 60 * 60 * 1000,
  45 * 24 * 60 * 60 * 1000,
  60 * 24 * 60 * 60 * 1000,
  72 * 24 * 60 * 60 * 1000,
  90 * 24 * 60 * 60 * 1000,
  120 * 24 * 60 * 60 * 1000,
  150 * 24 * 60 * 60 * 1000,
  180 * 24 * 60 * 60 * 1000,
  225 * 24 * 60 * 60 * 1000,
  270 * 24 * 60 * 60 * 1000,
  365 * 24 * 60 * 60 * 1000,
];

/**
 * The x tick step for a `spanMs`-wide view on a `widthPx`-wide chart: the
 * smallest step whose pixel spacing clears X_TICK_MIN_GAP_PX, never below
 * X_TICK_MIN_INTERVAL_MS (a non-positive `widthPx` falls back to the time
 * floor alone). The step derives from the VISIBLE span only — tick positions
 * cover the wider coverage window and are sliced to the live window at render
 * time — so spacing never changes while panning.
 */
export function xTickStepMs(spanMs: number, widthPx: number): number {
  const pixelFloorMs = widthPx > 0 ? (spanMs * X_TICK_MIN_GAP_PX) / widthPx : 0;
  const desired = Math.max(X_TICK_MIN_INTERVAL_MS, pixelFloorMs);
  return (
    TICK_STEP_LADDER_MS.find((rung) => rung >= desired) ??
    TICK_STEP_LADDER_MS[TICK_STEP_LADDER_MS.length - 1]
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The x tick POSITIONS across `coverage` at `stepMs`, unfiltered — the render
 * buffer (the loaded bounds / preload runway the data series cover) that the
 * views slice to the live window at draw time via `xTicksInWindow`. A calendar
 * grid: day steps land on local midnights (a global day-index grid), sub-day
 * steps on midnight-anchored round local times. Each local day takes its share
 * of one uniform axis anchored at the local-epoch midnights, so the grid never
 * slides while panning and any whole fraction of a day spaces uniformly (on a
 * DST boundary the local roundness wins and a cross-day gap can drift an hour
 * off `stepMs`).
 */
export function xTicksMs(coverage: TimeWindow, stepMs: number): number[] {
  const out: number[] = [];
  if (!(stepMs > 0) || coverage.to < coverage.from) return out;
  const day = new Date(coverage.from);
  day.setHours(0, 0, 0, 0);
  for (; day.getTime() <= coverage.to; day.setDate(day.getDate() + 1)) {
    const dayIndex = Math.round(
      Date.UTC(day.getFullYear(), day.getMonth(), day.getDate()) / DAY_MS
    );
    // The day's slot on the global grid axis (local-epoch ms), re-mapped to
    // real time through that day's midnight so DST never moves the wall clock.
    const axisStart = dayIndex * DAY_MS;
    for (let v = Math.ceil(axisStart / stepMs) * stepMs; v < axisStart + DAY_MS; v += stepMs) {
      const t = day.getTime() + (v - axisStart);
      if (t < coverage.from || t > coverage.to) continue;
      if (out.length > 0 && t <= out[out.length - 1]) continue; // DST-day overlap
      out.push(t);
    }
  }
  return out;
}

/**
 * The baked tick positions that render for the LIVE window: inside it, minus
 * X_TICK_EDGE_MARGIN_PX at either edge (derived from the live span/width so
 * labels never clip as the window moves). Views call this every draw — a pan
 * within the baked coverage is labeled at once, without a spec rebuild.
 */
export function xTicksInWindow(
  ticks: readonly number[],
  win: TimeWindow,
  widthPx: number
): number[] {
  const marginMs = widthPx > 0 ? (spanOf(win) * X_TICK_EDGE_MARGIN_PX) / widthPx : 0;
  return ticks.filter((t) => t >= win.from + marginMs && t <= win.to - marginMs);
}

/**
 * The y ticks that render for a `plotHeightPx`-tall axis over `domain`: the
 * outermost values plus `anchors` (e.g. the zero line's tick) always render;
 * interior values render only when at least `minGapPx` from BOTH the previous
 * rendered value and the next always-rendered one, so a thinned ladder stays
 * evenly spaced around its anchors. `values` must be ascending — spacing
 * derives from the linear value→pixel map.
 */
export function yTicksMinSpacing(
  values: readonly number[],
  domain: { min: number; max: number },
  plotHeightPx: number,
  anchors: readonly number[] = [],
  minGapPx: number = Y_TICK_MIN_GAP_PX
): number[] {
  const span = domain.max - domain.min;
  if (values.length <= 2 || !(plotHeightPx > 0) || !(span > 0)) return [...values];
  const minGapValue = (minGapPx * span) / plotHeightPx;
  const always = new Set([values[0], values[values.length - 1], ...anchors]);
  const kept: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    const prev = kept.length === 0 ? undefined : kept[kept.length - 1];
    const gapPrev = prev === undefined ? Infinity : value - prev;
    let gapNext = Infinity;
    for (let j = i + 1; j < values.length; j++) {
      if (always.has(values[j])) {
        gapNext = values[j] - value;
        break;
      }
    }
    if (always.has(value) || (gapPrev >= minGapValue && gapNext >= minGapValue)) kept.push(value);
  }
  return kept;
}

export interface XTickLabelPlacement {
  textAnchor: 'start' | 'middle' | 'end';
  /** x offset from the tick (px) — keeps an anchored label off the tick mark. */
  dxPx: number;
}

/**
 * Label placement for an x tick at `xPx` on a `widthPx`-wide chart: within
 * X_TICK_LABEL_HALF_PX of an svg edge the label hugs its tick inward ('start'
 * at the left, 'end' at the right) so it can never clip; interior labels
 * center on the tick.
 */
export function xTickLabelPlacement(xPx: number, widthPx: number): XTickLabelPlacement {
  if (xPx < X_TICK_LABEL_HALF_PX) return { textAnchor: 'start', dxPx: AXIS_TICK_LENGTH + 0.5 };
  if (xPx > widthPx - X_TICK_LABEL_HALF_PX) {
    return { textAnchor: 'end', dxPx: -(AXIS_TICK_LENGTH + 0.5) };
  }
  return { textAnchor: 'middle', dxPx: 0 };
}

/**
 * Whether an x tick marks a significant period boundary worth bolding:
 * only date labels (local midnight) ever bold; every date label while the
 * grid is sub-day (hours + occasional dates), the first day of the month
 * at the 1-day step, and nothing once the grid skips days — the 1st is
 * then not necessarily on the grid at all.
 */
export function isSignificantXTick(tsMs: number, stepMs: number): boolean {
  if (!isLocalMidnight(tsMs)) return false;
  if (stepMs > DAY_MS) return false;
  if (stepMs < DAY_MS) return true;
  return new Date(tsMs).getDate() === 1;
}

/**
 * Renderer-neutral scene description of the Then chart: every fact a
 * renderer needs — window, ticks with labels, series points + gap segments,
 * session bands/edge lines, colors — and nothing renderer-shaped. The D3
 * view (`bsocChartView.ts`) consumes it directly. Pinned by the
 * `buildBsocSpec` block in bsoc.test.ts.
 */
export interface BsocSpec {
  /** Displayed window and the DOMAIN (axis extent / percent base). */
  window: { visible: TimeWindow; domain: TimeWindow };
  /** X calendar ticks: epoch-ms positions + preformatted labels. */
  xTicks: Array<{ ts: number; label: string; bold: boolean }>;
  /** Y value ticks: percent values + preformatted labels. */
  yTicks: Array<{ value: number; label: string }>;
  /** Dual BSoC lines: null-broken solid runs + dashed EV gap segments. */
  series: {
    ev: { points: Array<BsocPoint | null>; dashed: BsocSegment[] };
    home: { points: BsocPoint[] };
  };
  /**
   * Tinted session bands (plug → unplug; open sessions run to `nowMs`),
   * each carrying its charging spans (rendered as the nested inner tint).
   */
  bands: Array<{
    from: number;
    to: number;
    charging: Array<{ from: number; to: number }>;
  }>;
  /** Session start/end lines (epoch ms; empty when the span exceeds a week). */
  edgeLines: number[];
  /** Series/marker colors — same values as the module exports. */
  colors: {
    ev: string;
    home: string;
    sessionLine: string;
    sessionTint: string;
    sessionTintInner: string;
  };
}

/** Y tick ladder: 0–100 % at 25 % steps (the option's `interval: 25`). */
const Y_TICK_VALUES = [0, 25, 50, 75, 100];

/**
 * The renderer-neutral scene: dual BSoC lines (EV split at gaps > 2.5 × bucket
 * into solid runs + dashed bridges/edge extensions), calendar x ticks for the
 * visible window, 0–100 % y ticks, session bands for every session overlapping
 * the loaded window (start/end lines only at spans ≤ a week — see
 * `sessionEdgesVisible`), and the exported colors. A hidden series keeps its
 * slot but carries no points (and no dashed segments).
 */
export function buildBsocSpec(
  data: BsocData,
  visible: TimeWindow,
  domain: TimeWindow,
  nowMs: number,
  widthPx: number,
  shown: SeriesVisibility = { ev: true, home: true }
): BsocSpec {
  const evGaps = evGapLine(
    data.ev.points,
    EV_GAP_RATIO * medianSpacingMs(data.ev.points, visible, data.ev.bucketMs),
    domain.from,
    domain.to
  );
  const sessions = sessionsInWindow(data.sessions, data.bounds, nowMs);
  const tickStep = xTickStepMs(spanOf(visible), widthPx);
  return {
    window: { visible, domain },
    // Positions cover the loaded bounds (the render buffer the series cover)
    // at the VISIBLE span's step; the views slice to the live window each draw.
    xTicks: xTicksMs(data.bounds, tickStep).map((ts) => ({
      ts,
      label: formatXTick(ts),
      bold: isSignificantXTick(ts, tickStep),
    })),
    yTicks: Y_TICK_VALUES.map((value) => ({ value, label: `${value}%` })),
    series: {
      ev: {
        points: shown.ev ? evGaps.solid : [],
        dashed: shown.ev ? evGaps.dashed : [],
      },
      home: { points: shown.home ? data.home.points : [] },
    },
    bands: sessions.map((s) => ({
      from: s.plugTsMs,
      to: s.unplugTsMs ?? nowMs,
      charging: s.charging.map((span) => ({ from: span.startTsMs, to: span.endTsMs })),
    })),
    edgeLines: sessionEdgesVisible(visible)
      ? sessions.flatMap((s) =>
          s.unplugTsMs !== null ? [s.plugTsMs, s.unplugTsMs] : [s.plugTsMs]
        )
      : [],
    colors: {
      ev: EV_COLOR,
      home: HOME_COLOR,
      sessionLine: SESSION_LINE_COLOR,
      sessionTint: SESSION_TINT,
      sessionTintInner: SESSION_TINT_INNER,
    },
  };
}


