import { describe, expect, it } from 'vitest';
import { autoBucketMs, type SeriesResult, type SessionSummary } from '../../src/api/types';
import {
  buildBsocSpec,
  classifyWheel,
  clampWindow,
  EV_COLOR,
  evGapLine,
  fetchWindowFor,
  formatBsocValue,
  formatReadoutTs,
  formatXTick,
  HOME_COLOR,
  isSignificantXTick,
  MAX_EVENT_ZOOM,
  MAX_SPAN_MS,
  MIN_SPAN_MS,
  needsCoverageRefetch,
  needsRefetch,
  newestSampleTs,
  panBy,
  panMsFor,
  readoutAt,
  sampleAtOrBefore,
  SESSION_EDGE_MAX_SPAN_MS,
  SESSION_LINE_COLOR,
  SESSION_TINT,
  SESSION_TINT_INNER,
  sessionEdgesVisible,
  sessionsInWindow,
  spanOf,
  touchReadout,
  X_TICK_EDGE_MARGIN_PX,
  X_TICK_LABEL_HALF_PX,
  X_TICK_MAX_GAP_PX,
  X_TICK_MIN_GAP_PX,
  X_TICK_MIN_INTERVAL_MS,
  xTickLabelPlacement,
  xTickStepMs,
  xTicksInWindow,
  xTicksMs,
  Y_TICK_MIN_GAP_PX,
  yTicksMinSpacing,
  zoomAt,
  zoomFactorFor,
  type BsocData,
  type BsocSpec,
  type LoadRun,
  type SeriesVisibility,
  type TimeWindow,
  type TouchPhase,
} from '../src/pages/bsocChart';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 10, 10, 0, 0, 0);
const BOUNDS: TimeWindow = { from: T0, to: T0 + DAY };

function series(points: Array<[number, number]>): SeriesResult {
  return {
    metric: 'ev_soc',
    unit: 'percent',
    aggregation: 'avg',
    from: BOUNDS.from,
    to: BOUNDS.to,
    bucketMs: 5 * MINUTE,
    points,
  };
}

function session(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: 1,
    label: '2026-11-10 14:03',
    plugTsMs: T0 + 14 * HOUR,
    unplugTsMs: T0 + 17 * HOUR,
    open: false,
    targetPercent: 60,
    initialTargetPercent: 60,
    targetChangeReason: null,
    stopReason: 'target_reached',
    energyKwh: 12.5,
    charging: [],
    energyPercent: 18,
    efficiency: 0.87,
    evSocStartPercent: 54,
    evSocEndPercent: 62,
    batterySocStartPercent: 71,
    batterySocEndPercent: 58,
    owners: [],
    ...overrides,
  };
}

function data(sessions: SessionSummary[]): BsocData {
  return {
    ev: series([[T0 + HOUR, 54]]),
    home: series([[T0 + HOUR, 71]]),
    sessions,
    bounds: BOUNDS,
  };
}

describe('clampWindow', () => {
  it('raises a too-small span to the 2 h minimum', () => {
    const win = clampWindow({ from: T0, to: T0 + HOUR }, BOUNDS);
    expect(spanOf(win)).toBe(MIN_SPAN_MS);
    expect(win.from).toBe(T0);
  });

  it('caps a too-large span at the bounds (bounds win over 1 yr)', () => {
    const bounds = { from: T0, to: T0 + 100 * DAY };
    const win = clampWindow({ from: T0, to: T0 + 400 * DAY }, bounds);
    expect(spanOf(win)).toBe(100 * DAY);
  });

  it('caps a too-large span at 1 yr when the bounds allow it', () => {
    const bounds = { from: T0, to: T0 + 500 * DAY };
    const win = clampWindow({ from: T0, to: T0 + 500 * DAY }, bounds);
    expect(spanOf(win)).toBe(MAX_SPAN_MS);
  });

  it('shifts a window that hangs off the bounds back inside', () => {
    const win = clampWindow({ from: T0 - 6 * HOUR, to: T0 + 6 * HOUR }, BOUNDS);
    expect(win).toEqual({ from: T0, to: T0 + 12 * HOUR });
  });
});

describe('zoomAt', () => {
  it('keeps the anchor fraction under zoom-in (factor > 1 shrinks the span)', () => {
    const anchor = T0 + 6 * HOUR; // 25% into the 24 h window
    const win = zoomAt(BOUNDS, BOUNDS, anchor, 2);
    expect(spanOf(win)).toBe(12 * HOUR);
    expect(win.from).toBe(T0 + 3 * HOUR);
    expect(win.to).toBe(T0 + 15 * HOUR);
  });

  it('never zooms past the 2 h floor', () => {
    const win = zoomAt(BOUNDS, BOUNDS, T0 + 12 * HOUR, 1e9);
    expect(spanOf(win)).toBe(MIN_SPAN_MS);
  });

  it('never zooms out past the 1 yr ceiling', () => {
    const bounds = { from: T0, to: T0 + 500 * DAY };
    const win = zoomAt({ from: T0, to: T0 + 300 * DAY }, bounds, T0 + 150 * DAY, 0.01);
    expect(spanOf(win)).toBe(MAX_SPAN_MS);
  });

  it('clamps the anchored window into the bounds', () => {
    // Anchored at the right edge: zoom-out must not spill past bounds.to.
    const win = zoomAt(BOUNDS, BOUNDS, T0 + DAY, 2);
    expect(win.to).toBe(BOUNDS.to);
    expect(win.from).toBe(BOUNDS.to - 12 * HOUR);
  });
});

describe('panBy', () => {
  it('shifts the window by the given delta', () => {
    const bounds = { from: T0, to: T0 + 4 * DAY };
    const win = panBy({ from: T0 + DAY, to: T0 + 2 * DAY }, bounds, HOUR);
    expect(win).toEqual({ from: T0 + DAY + HOUR, to: T0 + 2 * DAY + HOUR });
  });

  it('clamps at the bounds edges without changing the span', () => {
    const win = panBy({ from: T0 + DAY, to: T0 + 2 * DAY }, BOUNDS, -10 * DAY);
    expect(win.from).toBe(BOUNDS.from);
    expect(spanOf(win)).toBe(DAY);
  });
});

describe('classifyWheel (requirements 2b)', () => {
  it('classifies vertical-dominant scroll as zoom: up = in, down = out', () => {
    expect(classifyWheel(0, -12)).toEqual({ kind: 'zoom', direction: 1 });
    expect(classifyWheel(0, 12)).toEqual({ kind: 'zoom', direction: -1 });
  });

  it('classifies horizontal-dominant scroll as scrub: right = forward', () => {
    expect(classifyWheel(12, 0)).toEqual({ kind: 'pan', direction: 1 });
    expect(classifyWheel(-12, 2)).toEqual({ kind: 'pan', direction: -1 });
  });

  it('ignores sub-pixel jitter', () => {
    expect(classifyWheel(0.1, 0.1)).toEqual({ kind: 'none' });
  });

  it('still zooms on a vertical diagonal', () => {
    expect(classifyWheel(3, 30)).toEqual({ kind: 'zoom', direction: -1 });
  });
});

describe('zoomFactorFor / panMsFor', () => {
  it('turns a −100 wheel notch into ×1.25 and +100 into ×0.8', () => {
    expect(zoomFactorFor(-100)).toBeCloseTo(1.25, 10);
    expect(zoomFactorFor(100)).toBeCloseTo(0.8, 10);
  });

  it('clamps flings to the single-event cap', () => {
    expect(zoomFactorFor(-100_000)).toBe(MAX_EVENT_ZOOM);
    expect(zoomFactorFor(100_000)).toBe(1 / MAX_EVENT_ZOOM);
  });

  it('converts pixel deltas proportionally to the visible span', () => {
    expect(panMsFor(100, 1000, 10 * HOUR)).toBe(HOUR);
    expect(panMsFor(100, 0, 10 * HOUR)).toBe(0);
  });
});

describe('needsRefetch / fetchWindowFor (lazy loading)', () => {
  const DOMAIN: TimeWindow = { from: T0 - 100 * DAY, to: T0 + 2 * DAY };
  /** A run as a fetch leaves it. */
  const run = (bounds: TimeWindow, bucketMs: number): LoadRun => ({ bounds, bucketMs });
  /** Finer than any visible rung under test — isolates the coverage half. */
  const FINE = 60_000;

  it('accepts a view well inside an adequately detailed run', () => {
    const loaded = { from: T0 - 20 * HOUR, to: T0 + 20 * HOUR };
    const visible = { from: T0, to: T0 + 6 * HOUR };
    expect(needsRefetch(visible, [run(loaded, autoBucketMs(spanOf(visible)))], DOMAIN)).toBe(false);
  });

  it('refetches when the view moves within the buffer of a loadable edge', () => {
    const loaded = { from: T0, to: T0 + DAY };
    // 18 h visible → 9 h buffer (0.5); 1 h of headroom on the left is inside it.
    expect(
      needsRefetch({ from: T0 + 1 * HOUR, to: T0 + 19 * HOUR }, [run(loaded, FINE)], DOMAIN)
    ).toBe(true);
  });

  it('refetches when the view exceeds the loaded bounds', () => {
    const loaded = { from: T0, to: T0 + DAY };
    expect(
      needsRefetch({ from: T0 - HOUR, to: T0 + 12 * HOUR }, [run(loaded, FINE)], DOMAIN)
    ).toBe(true);
  });

  it('does not loop at the domain edge (nothing left to load there)', () => {
    // Parked at the right edge: fetchWindowFor's clamp lands exactly on
    // domain.to and the loaded edge can never move again.
    const visible = { from: DOMAIN.to - 10 * DAY, to: DOMAIN.to };
    const loaded = fetchWindowFor(visible, DOMAIN);
    expect(loaded.to).toBe(DOMAIN.to);
    expect(needsRefetch(visible, [run(loaded, autoBucketMs(spanOf(visible)))], DOMAIN)).toBe(false);
  });

  it('decides on the settled view: an edge-bounce overshoot never trips a refetch', () => {
    // The visible hangs past the domain start (a stretched edge); its settled
    // position — parked at the domain edge — is covered with runway, so the
    // transient stretch must not read as a coverage gap.
    const visible = { from: DOMAIN.from - 2 * HOUR, to: DOMAIN.from + 10 * HOUR };
    const loaded = { from: DOMAIN.from, to: DOMAIN.from + 40 * HOUR };
    expect(needsCoverageRefetch(visible, [loaded], DOMAIN)).toBe(false);
    expect(needsRefetch(visible, [run(loaded, autoBucketMs(spanOf(visible)))], DOMAIN)).toBe(false);
    // Same at the far edge.
    const right = { from: DOMAIN.to - 10 * HOUR, to: DOMAIN.to + 2 * HOUR };
    const rightLoaded = { from: DOMAIN.to - 40 * HOUR, to: DOMAIN.to };
    expect(needsCoverageRefetch(right, [rightLoaded], DOMAIN)).toBe(false);
  });

  it('still refetches away from the edge even when one side sits on the domain', () => {
    const loaded = { from: DOMAIN.from, to: DOMAIN.from + 20 * HOUR };
    const visible = { from: DOMAIN.from + 12 * HOUR, to: DOMAIN.from + 20 * HOUR };
    expect(needsRefetch(visible, [run(loaded, FINE)], DOMAIN)).toBe(true);
  });

  it('refetches when the loaded run is coarser than the view needs', () => {
    // Coverage is comfortable (10 d of runway each side) — only the rung
    // check can fire: the run was fetched for a ~13 d view (3 h buckets)
    // while the 1 d view wants 5 m.
    const loaded = { from: T0, to: T0 + 40 * DAY };
    const visible = { from: T0 + 10 * DAY, to: T0 + 11 * DAY };
    expect(needsRefetch(visible, [run(loaded, autoBucketMs(40 * DAY))], DOMAIN)).toBe(true);
  });

  it('needsCoverageRefetch ignores coarseness — native-resolution rows are already loaded', () => {
    const loaded = { from: T0 - 20 * DAY, to: T0 + 4 * DAY };
    const visible = { from: T0 + 6 * HOUR, to: T0 + 18 * HOUR };
    const runs = [run(loaded, autoBucketMs(20 * DAY))]; // coarse for a 12 h view
    expect(needsRefetch(visible, runs, DOMAIN)).toBe(true); // series: a finer rung is needed
    expect(needsCoverageRefetch(visible, runs.map((r) => r.bounds), DOMAIN)).toBe(false); // weather: nothing finer exists
  });

  it('needsCoverageRefetch keeps the edge-buffer and escape rules', () => {
    const loaded = { from: T0, to: T0 + DAY };
    // 18 h visible → 9 h buffer (0.5); 1 h of headroom on the left is inside it.
    expect(
      needsCoverageRefetch({ from: T0 + 1 * HOUR, to: T0 + 19 * HOUR }, [loaded], DOMAIN)
    ).toBe(true);
    expect(
      needsCoverageRefetch({ from: T0 - HOUR, to: T0 + 12 * HOUR }, [loaded], DOMAIN)
    ).toBe(true);
    const visible = { from: T0 + 6 * HOUR, to: T0 + 18 * HOUR };
    expect(needsCoverageRefetch(visible, [fetchWindowFor(visible, DOMAIN)], DOMAIN)).toBe(false);
  });

  it('treats disjoint loaded windows as one merged coverage (no refetch across a seam)', () => {
    const visible = { from: T0 + 6 * HOUR, to: T0 + 18 * HOUR };
    const left = { from: T0 - DAY, to: T0 + 12 * HOUR };
    const right = { from: T0 + 12 * HOUR, to: T0 + 5 * DAY };
    expect(needsCoverageRefetch(visible, [left, right], DOMAIN)).toBe(false);
    // A gap between the runs splits the coverage → the view is not loaded.
    const gapped = [left, { from: T0 + 13 * HOUR, to: T0 + 5 * DAY }];
    expect(needsCoverageRefetch(visible, gapped, DOMAIN)).toBe(true);
  });

  it('refetches when any run touching the view is too coarse (disjoint seam)', () => {
    const visible = { from: T0 + 6 * HOUR, to: T0 + 18 * HOUR };
    const fine = { from: T0 - DAY, to: T0 + 12 * HOUR };
    const coarse = { from: T0 + 12 * HOUR, to: T0 + 5 * DAY };
    // Coarse half of the view → rung refetch even though coverage is whole.
    expect(
      needsRefetch(visible, [run(fine, FINE), run(coarse, autoBucketMs(5 * DAY))], DOMAIN)
    ).toBe(true);
    // Both halves at/below the visible rung → quiet.
    expect(
      needsRefetch(
        visible,
        [run(fine, FINE), run(coarse, autoBucketMs(spanOf(visible)))],
        DOMAIN
      )
    ).toBe(false);
  });

  it('never loops: the fetch window it asks for satisfies it afterwards', () => {
    const visible = { from: T0 + 6 * HOUR, to: T0 + 18 * HOUR };
    const loaded = fetchWindowFor(visible, DOMAIN);
    expect(needsRefetch(visible, [run(loaded, autoBucketMs(spanOf(visible)))], DOMAIN)).toBe(false);
  });

  it('pads the fetch window and clamps it into the domain', () => {
    const visible = { from: T0 + 6 * HOUR, to: T0 + 18 * HOUR };
    const win = fetchWindowFor(visible, DOMAIN);
    // Padded ×7 (pad 3 → 84 h), shifted in so the span survives the clamp
    // at the domain edge.
    expect(win.from).toBe(T0 - 36 * HOUR);
    expect(win.to).toBe(T0 + 48 * HOUR);

    const old = { from: DOMAIN.from + DAY, to: DOMAIN.from + 11 * DAY };
    const clamped = fetchWindowFor(old, DOMAIN);
    expect(clamped.from).toBe(DOMAIN.from);
    expect(clamped.to).toBe(DOMAIN.from + 70 * DAY); // padded span shifts in, span preserved
  });

  it('rounds a fractional visible window to integer bounds (API contract)', () => {
    // Wheel-zoom/scale math yields fractions; the API 400s on them.
    const visible = { from: T0 + 6 * HOUR + 0.4, to: T0 + 18 * HOUR + 0.4 };
    const win = fetchWindowFor(visible, DOMAIN);
    expect(win).toEqual({ from: T0 - 36 * HOUR, to: T0 + 48 * HOUR });
    expect(Number.isInteger(win.from)).toBe(true);
    expect(Number.isInteger(win.to)).toBe(true);
  });
});

describe('sessionsInWindow', () => {
  it('filters sessions to those overlapping the window', () => {
    const inside = session();
    const before = session({ id: 2, plugTsMs: T0 - 3 * DAY, unplugTsMs: T0 - 2 * DAY });
    const after = session({ id: 3, plugTsMs: T0 + 3 * DAY, unplugTsMs: T0 + 4 * DAY });
    const ids = sessionsInWindow([inside, before, after], BOUNDS, T0 + DAY).map((s) => s.id);
    expect(ids).toEqual([1]);
  });
});

describe('formatReadoutTs', () => {
  it('formats MMM DD HH:MM local time with zero padding', () => {
    expect(formatReadoutTs(new Date(2026, 10, 12, 9, 35).getTime())).toBe('Nov 12 09:35');
    expect(formatReadoutTs(new Date(2026, 10, 2, 9, 5).getTime())).toBe('Nov 02 09:05');
    expect(formatReadoutTs(new Date(2026, 11, 31, 23, 59).getTime())).toBe('Dec 31 23:59');
  });
});

describe('formatBsocValue', () => {
  it('rounds to the nearest tenth and renders exactly one decimal', () => {
    expect(formatBsocValue(71.34)).toBe('71.3%');
    expect(formatBsocValue(71.36)).toBe('71.4%');
    expect(formatBsocValue(54)).toBe('54.0%');
    expect(formatBsocValue(9.99)).toBe('10.0%');
  });

  it('renders an em-dash when the sample is absent', () => {
    expect(formatBsocValue(null)).toBe('—');
  });
});

describe('formatXTick', () => {
  /** Local-time wall clock → timestamp, so expectations hold in any TZ. */
  const ts = (h: number, m: number): number => new Date(2026, 10, 12, h, m).getTime();

  it('renders (H)H am/pm with no leading zero and no trailing :00', () => {
    expect(formatXTick(ts(8, 0))).toBe('8am');
    expect(formatXTick(ts(9, 0))).toBe('9am');
    expect(formatXTick(ts(23, 0))).toBe('11pm');
    expect(formatXTick(ts(12, 0))).toBe('12pm');
  });

  it('renders :MM when the tick is not on the hour', () => {
    expect(formatXTick(ts(8, 30))).toBe('8:30am');
    expect(formatXTick(ts(8, 5))).toBe('8:05am');
    expect(formatXTick(ts(23, 45))).toBe('11:45pm');
    expect(formatXTick(ts(0, 15))).toBe('12:15am');
  });

  it('renders zero-padded MMM-DD at day boundaries (midnight ticks)', () => {
    expect(formatXTick(ts(0, 0))).toBe('Nov-12');
    expect(formatXTick(new Date(2026, 10, 2, 0, 0).getTime())).toBe('Nov-02');
    expect(formatXTick(new Date(2026, 11, 31, 0, 0).getTime())).toBe('Dec-31');
    expect(formatXTick(new Date(2027, 0, 1, 0, 0).getTime())).toBe('Jan-01');
    // A non-zero sub-minute component is not a day boundary.
    expect(formatXTick(new Date(2026, 10, 12, 0, 0, 0, 1).getTime())).toBe('12am');
  });
});

describe('xTickStepMs', () => {
  it('takes the smallest tick step clearing the pixel floor', () => {
    // 1 d on 350 px → 5.5 h desired → the 6 h step.
    expect(xTickStepMs(DAY, 350)).toBe(6 * HOUR);
    // 1 d on 800 px → 2.4 h desired → the 2.5 h step.
    expect(xTickStepMs(DAY, 800)).toBe(2.5 * HOUR);
    // 8 d on 800 px → 19.2 h desired → the 1 d step.
    expect(xTickStepMs(8 * DAY, 800)).toBe(DAY);
  });

  it('never goes below the X_TICK_MIN_INTERVAL_MS time floor', () => {
    expect(xTickStepMs(2 * HOUR, 2560)).toBe(30 * MINUTE);
  });

  it('grows the step as the chart narrows (pixel floor, not time floor)', () => {
    const wide = xTickStepMs(DAY, 1400);
    const narrow = xTickStepMs(DAY, 350);
    expect(narrow).toBeGreaterThan(wide);
  });

  it('falls back to the time floor when the width is unusable', () => {
    expect(xTickStepMs(DAY, 0)).toBe(30 * MINUTE);
    expect(xTickStepMs(DAY, -5)).toBe(30 * MINUTE);
  });

  it('clears both floors for any span/width', () => {
    for (const spanMs of [2 * HOUR, DAY, 30 * DAY, 365 * DAY]) {
      for (const widthPx of [200, 350, 800, 1400, 2560]) {
        const step = xTickStepMs(spanMs, widthPx);
        expect(step).toBeGreaterThanOrEqual(X_TICK_MIN_INTERVAL_MS);
        expect(step).toBeGreaterThanOrEqual((spanMs * X_TICK_MIN_GAP_PX) / widthPx);
      }
    }
  });

  it('caps the pixel-bound gap at X_TICK_MAX_GAP_PX (dense rungs, tiny overshoot)', () => {
    for (const spanMs of [
      2 * HOUR,
      3 * HOUR,
      8 * HOUR,
      DAY,
      3 * DAY,
      8 * DAY,
      30 * DAY,
      120 * DAY,
      MAX_SPAN_MS,
    ]) {
      for (const widthPx of [350, 800, 1400, 2560]) {
        const step = xTickStepMs(spanMs, widthPx);
        const gapPx = (step / spanMs) * widthPx;
        expect(gapPx).toBeGreaterThanOrEqual(X_TICK_MIN_GAP_PX);
        // Only the 30 min time floor may space ticks wider than the cap.
        if (step > X_TICK_MIN_INTERVAL_MS) {
          expect(gapPx).toBeLessThanOrEqual(X_TICK_MAX_GAP_PX);
        }
      }
    }
  });

  it('keeps 3+ ticks across a 350 px chart wherever the time floor allows', () => {
    // An interval of n grid steps always holds ≥ n ticks; the capped gap
    // keeps span/step ≥ 3 at 350 px at every zoom level down to the 2 h floor.
    for (const spanMs of [
      2 * HOUR,
      4 * HOUR,
      8 * HOUR,
      12 * HOUR,
      DAY,
      2 * DAY,
      3 * DAY,
      5 * DAY,
      7 * DAY,
      10 * DAY,
      30 * DAY,
      90 * DAY,
      365 * DAY,
      MAX_SPAN_MS,
    ]) {
      expect(Math.floor(spanMs / xTickStepMs(spanMs, 350))).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('xTicksMs', () => {
  /** Local-time window helpers so expectations hold in any TZ. */
  const at = (y: number, mo: number, d: number, h = 0, mi = 0): number =>
    new Date(y, mo, d, h, mi).getTime();

  it('lands day-or-coarser steps on local midnights (so labels read MMM-DD)', () => {
    // 5.5 d of coverage at the 1 d step: one tick per midnight in range
    // (the window's own edges are not midnights).
    const coverage = { from: at(2026, 10, 10, 3), to: at(2026, 10, 15, 15) };
    const ticks = xTicksMs(coverage, DAY);
    expect(ticks.map((t) => formatXTick(t))).toEqual([
      'Nov-11',
      'Nov-12',
      'Nov-13',
      'Nov-14',
      'Nov-15',
    ]);
  });

  it('lands sub-day steps on round local times', () => {
    const coverage = { from: at(2026, 10, 12, 8, 7), to: at(2026, 10, 12, 10, 7) };
    const ticks = xTicksMs(coverage, 30 * MINUTE);
    expect(ticks.map((t) => formatXTick(t))).toEqual(['8:30am', '9am', '9:30am', '10am']);
  });

  it('spans the whole coverage window — the render buffer, not just the view', () => {
    // 3 d of loaded bounds at the 4 h step: positions on both sides of the
    // middle day, so a pan inside the buffer finds ticks at its new edges.
    const coverage = { from: at(2026, 10, 10, 0), to: at(2026, 10, 13, 0) };
    const ticks = xTicksMs(coverage, 4 * HOUR);
    expect(ticks[0]).toBe(coverage.from);
    expect(ticks[ticks.length - 1]).toBe(coverage.to);
    const middleDay = { from: at(2026, 10, 11, 0), to: at(2026, 10, 12, 0) };
    expect(ticks.some((t) => t < middleDay.from)).toBe(true);
    expect(ticks.some((t) => t > middleDay.to)).toBe(true);
  });

  it('keeps consecutive ticks at least X_TICK_MIN_GAP_PX apart', () => {
    for (const [from, to] of [
      [at(2026, 10, 10, 0), at(2026, 10, 10, 2)],
      [at(2026, 10, 10, 0), at(2026, 10, 11, 0)],
      [at(2026, 10, 10, 0), at(2026, 10, 13, 0)],
      [at(2026, 10, 10, 0), at(2026, 11, 9, 0)],
    ]) {
      for (const widthPx of [350, 800, 1400]) {
        const visible = { from, to };
        const ticks = xTicksMs(visible, xTickStepMs(spanOf(visible), widthPx));
        for (let i = 1; i < ticks.length; i++) {
          const gapPx = ((ticks[i] - ticks[i - 1]) / spanOf(visible)) * widthPx;
          expect(gapPx).toBeGreaterThanOrEqual(X_TICK_MIN_GAP_PX);
        }
      }
    }
  });

  it('anchors the grid globally so panning does not slide the ticks', () => {
    const step = xTickStepMs(2 * DAY, 800);
    const a = xTicksMs({ from: at(2026, 10, 10, 0), to: at(2026, 10, 12, 0) }, step);
    const b = xTicksMs({ from: at(2026, 10, 11, 0), to: at(2026, 10, 13, 0) }, step);
    const shared = a.filter((t) => b.includes(t));
    expect(shared.length).toBeGreaterThanOrEqual(2);
  });
});

describe('xTicksInWindow (live render slice)', () => {
  /** Local-time window helpers so expectations hold in any TZ. */
  const at = (y: number, mo: number, d: number, h = 0, mi = 0): number =>
    new Date(y, mo, d, h, mi).getTime();

  it('drops ticks within X_TICK_EDGE_MARGIN_PX of either edge of the live window', () => {
    // Window edges sit ON grid ticks so the margin demonstrably drops them.
    const win = { from: at(2026, 10, 12, 0, 0), to: at(2026, 10, 12, 23, 30) };
    const ticks = xTicksMs(win, 30 * MINUTE);
    const shown = xTicksInWindow(ticks, win, 800);
    const marginMs = (spanOf(win) * X_TICK_EDGE_MARGIN_PX) / 800;
    expect(shown.length).toBeGreaterThan(0);
    for (const t of shown) {
      expect(t - win.from).toBeGreaterThanOrEqual(marginMs);
      expect(win.to - t).toBeGreaterThanOrEqual(marginMs);
    }
    expect(shown.length).toBeLessThan(ticks.length);
  });

  it('labels the new edges at once as the window pans inside the baked coverage', () => {
    // Baked over 3 d of loaded bounds at the 4 h step (what buildBsocSpec
    // does); the live window starts as the middle day and pans a day right
    // with no rebake — the leading edge must still carry ticks.
    const coverage = { from: at(2026, 10, 10, 0), to: at(2026, 10, 13, 0) };
    const step = 4 * HOUR;
    const baked = xTicksMs(coverage, step);
    const panned = { from: at(2026, 10, 12, 0), to: at(2026, 10, 13, 0) };
    const shown = xTicksInWindow(baked, panned, 600);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown[0]! - panned.from).toBeLessThanOrEqual(step);
    expect(panned.to - shown[shown.length - 1]!).toBeLessThanOrEqual(step);
  });

  it('yields nothing outside the baked coverage (no data there either)', () => {
    const coverage = { from: at(2026, 10, 10, 0), to: at(2026, 10, 11, 0) };
    const baked = xTicksMs(coverage, 2 * HOUR);
    const beyond = { from: at(2026, 10, 12, 0), to: at(2026, 10, 13, 0) };
    expect(xTicksInWindow(baked, beyond, 600)).toEqual([]);
  });
});

describe('xTickLabelPlacement (edge labels never clip)', () => {
  it('flips near-edge labels inward and centers interior labels on the tick', () => {
    const pad = 3; // AXIS_TICK_LENGTH + 0.5
    expect(xTickLabelPlacement(0, 350)).toEqual({ textAnchor: 'start', dxPx: pad });
    expect(xTickLabelPlacement(X_TICK_LABEL_HALF_PX - 1, 350)).toEqual({
      textAnchor: 'start',
      dxPx: pad,
    });
    expect(xTickLabelPlacement(X_TICK_LABEL_HALF_PX, 350)).toEqual({
      textAnchor: 'middle',
      dxPx: 0,
    });
    expect(xTickLabelPlacement(350 - X_TICK_LABEL_HALF_PX, 350)).toEqual({
      textAnchor: 'middle',
      dxPx: 0,
    });
    expect(xTickLabelPlacement(350, 350)).toEqual({ textAnchor: 'end', dxPx: -pad });
    expect(xTickLabelPlacement(350 - X_TICK_LABEL_HALF_PX + 1, 350)).toEqual({
      textAnchor: 'end',
      dxPx: -pad,
    });
  });
});

describe('sampleAtOrBefore', () => {
  const points: Array<[number, number]> = [
    [100, 10],
    [200, 20],
    [300, 30],
  ];

  it('returns the sample at the exact timestamp', () => {
    expect(sampleAtOrBefore(points, 200)).toBe(20);
  });

  it('returns the previous sample between timestamps', () => {
    expect(sampleAtOrBefore(points, 250)).toBe(20);
    expect(sampleAtOrBefore(points, 299)).toBe(20);
  });

  it('returns the newest sample past the end', () => {
    expect(sampleAtOrBefore(points, 999)).toBe(30);
  });

  it('returns null before the first sample or with no samples', () => {
    expect(sampleAtOrBefore(points, 99)).toBeNull();
    expect(sampleAtOrBefore([], 150)).toBeNull();
  });
});

describe('newestSampleTs', () => {
  it('returns the newest sample across both series', () => {
    expect(newestSampleTs(series([[100, 1]]), series([[200, 2]]))).toBe(200);
    expect(newestSampleTs(series([[300, 1]]), series([[200, 2]]))).toBe(300);
    expect(newestSampleTs(series([]), series([[200, 2]]))).toBe(200);
  });

  it('returns null when neither series has samples', () => {
    expect(newestSampleTs(series([]), series([]))).toBeNull();
  });
});

describe('readoutAt', () => {
  const ts = new Date(2026, 10, 12, 9, 35).getTime();

  it('shows the ts and both series values at or before it', () => {
    const ev = series([[ts - 30 * MINUTE, 53.96]]);
    const home = series([[ts - MINUTE, 71.34]]);
    expect(readoutAt(ev, home, ts)).toEqual({
      tsMs: ts,
      tsLabel: 'Nov 12 09:35',
      homeLabel: '71.3%',
      evLabel: '54.0%',
    });
  });

  it('shows an em-dash for a series without a sample at or before the ts', () => {
    const ev = series([[ts + MINUTE, 55]]);
    const home = series([[ts - MINUTE, 71]]);
    const readout = readoutAt(ev, home, ts);
    expect(readout.evLabel).toBe('—');
    expect(readout.homeLabel).toBe('71.0%');
  });

  it('shows em-dashes when there is no timestamp at all', () => {
    const emptyEv = series([]);
    const emptyHome = series([]);
    const readout = readoutAt(emptyEv, emptyHome, newestSampleTs(emptyEv, emptyHome));
    expect(readout).toEqual({ tsMs: null, tsLabel: '—', homeLabel: '—', evLabel: '—' });
  });
});

describe('touchReadout (touch → static readout)', () => {
  const IDLE: TouchPhase = { fingers: 0, multi: false };

  it('pins on a single-finger tap and keeps the value when it lifts', () => {
    const down = touchReadout(IDLE, 'start', 1);
    expect(down).toEqual({ phase: { fingers: 1, multi: false }, action: 'pin' });
    const up = touchReadout(down.phase, 'end', 0);
    expect(up).toEqual({ phase: { fingers: 0, multi: false }, action: 'keep' });
  });

  it('keeps pinning along a single-finger drag', () => {
    const move = touchReadout({ fingers: 1, multi: false }, 'move', 1);
    expect(move.action).toBe('pin');
    expect(move.phase).toEqual({ fingers: 1, multi: false });
  });

  it('freezes when a second finger lands and stays frozen while any remains', () => {
    const two = touchReadout({ fingers: 1, multi: false }, 'start', 2);
    expect(two).toEqual({ phase: { fingers: 2, multi: true }, action: 'freeze' });
    const oneLeft = touchReadout(two.phase, 'end', 1);
    expect(oneLeft).toEqual({ phase: { fingers: 1, multi: true }, action: 'freeze' });
  });

  it('resets to the newest sample when a multi-finger gesture fully lifts', () => {
    const up = touchReadout({ fingers: 1, multi: true }, 'end', 0);
    expect(up).toEqual({ phase: { fingers: 0, multi: false }, action: 'reset' });
  });

  it('stays frozen mid-pinch even with one finger left', () => {
    expect(touchReadout({ fingers: 2, multi: true }, 'move', 1).action).toBe('freeze');
  });
});
describe('evGapLine (dashed EV gap segments)', () => {
  const THRESHOLD = 12 * MINUTE; // 2.5 × a 5 min bucket in these fixtures
  const pts = (...entries: Array<[number, number]>) => entries;

  it('keeps close samples in one run and extends both edges past the threshold', () => {
    const points = pts([T0 + 2 * HOUR, 50], [T0 + 2 * HOUR + 5 * MINUTE, 51]);
    const line = evGapLine(points, THRESHOLD, T0, T0 + DAY);
    expect(line.solid).toEqual(points);
    expect(line.dashed).toEqual([
      [[T0, 50], points[0]],
      [points[1], [T0 + DAY, 51]],
    ]);
  });

  it('bridges a gap with a dashed segment and breaks the solid run', () => {
    const points = pts(
      [T0 + HOUR, 50],
      [T0 + HOUR + 5 * MINUTE, 51],
      [T0 + 6 * HOUR, 60],
      [T0 + 6 * HOUR + 5 * MINUTE, 61]
    );
    const line = evGapLine(points, THRESHOLD, T0, T0 + DAY);
    expect(line.solid).toEqual([points[0], points[1], null, points[2], points[3]]);
    // Bridge first (run order), then the two edge extensions.
    expect(line.dashed).toEqual([
      [points[1], points[2]],
      [[T0, 50], points[0]],
      [points[3], [T0 + DAY, 61]],
    ]);
  });

  it('splits every sample into its own run when all gaps exceed the threshold', () => {
    const points = pts([T0 + HOUR, 50], [T0 + 3 * HOUR, 55], [T0 + 5 * HOUR, 60]);
    const line = evGapLine(points, THRESHOLD, T0, T0 + DAY);
    expect(line.solid).toEqual([points[0], null, points[1], null, points[2]]);
    expect(line.dashed).toHaveLength(2 + 2); // 2 bridges + 2 extensions
  });

  it('skips edge extensions shorter than a gap ("as needed")', () => {
    const points = pts([T0 + 5 * MINUTE, 50], [T0 + 3 * HOUR, 60]);
    const line = evGapLine(points, THRESHOLD, T0, T0 + 3 * HOUR + 5 * MINUTE);
    expect(line.dashed).toEqual([[points[0], points[1]]]);
  });

  it('extends from a lone sample and renders no solid line', () => {
    const points = pts([T0 + 12 * HOUR, 42]);
    const line = evGapLine(points, THRESHOLD, T0, T0 + DAY);
    expect(line.solid).toEqual(points);
    expect(line.dashed).toEqual([
      [[T0, 42], points[0]],
      [points[0], [T0 + DAY, 42]],
    ]);
  });

  it('returns nothing without samples', () => {
    expect(evGapLine([], THRESHOLD, T0, T0 + DAY)).toEqual({ solid: [], dashed: [] });
  });
});

describe('sessionEdgesVisible', () => {
  it('is true at spans up to one week and false beyond', () => {
    expect(sessionEdgesVisible({ from: T0, to: T0 + DAY })).toBe(true);
    expect(sessionEdgesVisible({ from: T0, to: T0 + SESSION_EDGE_MAX_SPAN_MS })).toBe(true);
    expect(sessionEdgesVisible({ from: T0, to: T0 + SESSION_EDGE_MAX_SPAN_MS + 1 })).toBe(false);
    expect(sessionEdgesVisible({ from: T0, to: T0 + 8 * DAY })).toBe(false);
  });
});

describe('isSignificantXTick', () => {
  /** Local-time construction so expectations hold in any TZ. */
  const at = (y: number, mo: number, d: number, h = 0, mi = 0): number =>
    new Date(y, mo, d, h, mi).getTime();

  it('bolds date labels only while the grid is sub-day', () => {
    const subDay = xTickStepMs(DAY, 800); // the 2.5 h step
    expect(subDay).toBeLessThan(DAY);
    expect(isSignificantXTick(at(2026, 10, 12), subDay)).toBe(true); // midnight → date
    expect(isSignificantXTick(at(2026, 10, 12, 4), subDay)).toBe(false);
    expect(isSignificantXTick(at(2026, 10, 12, 12, 30), subDay)).toBe(false);
  });

  it('bolds month starts — and only them — at the 1-day step', () => {
    const dayStep = xTickStepMs(8 * DAY, 800); // the 1 d step
    expect(dayStep).toBe(DAY);
    expect(isSignificantXTick(at(2026, 11, 1), dayStep)).toBe(true);
    expect(isSignificantXTick(at(2026, 11, 2), dayStep)).toBe(false);
    // A non-midnight is a time label, never a bolding candidate.
    expect(isSignificantXTick(at(2026, 11, 1, 12), dayStep)).toBe(false);
  });

  it('bolds nothing once the grid skips days', () => {
    const skipped = xTickStepMs(30 * DAY, 800); // the 3 d step
    expect(skipped).toBeGreaterThan(DAY);
    expect(isSignificantXTick(at(2026, 11, 1), skipped)).toBe(false);
    expect(isSignificantXTick(at(2026, 11, 12), skipped)).toBe(false);
  });
});

describe('buildBsocSpec (renderer-neutral scene, requirements 2b)', () => {
  const NOW = T0 + 20 * HOUR;
  /** Chart width passed to the builder (tick spacing is pixel-based). */
  const WIDTH = 800;
  /** The DOMAIN — the scene's axis extent / percent base. */
  const DOMAIN: TimeWindow = { from: T0, to: T0 + DAY };

  const spec = (
    sessions: SessionSummary[],
    visible: TimeWindow = BOUNDS,
    evPoints: Array<[number, number]> = [[T0 + HOUR, 54]],
    shown: SeriesVisibility = { ev: true, home: true },
    // Loaded bounds default to the visible window (in the app they are the
    // padded preload around it); the tick pipeline bakes over the bounds.
    bounds: TimeWindow = visible
  ): BsocSpec => {
    const base = data(sessions);
    return buildBsocSpec(
      { ...base, ev: { ...base.ev, points: evPoints }, bounds },
      visible,
      DOMAIN,
      NOW,
      WIDTH,
      shown
    );
  };

  it('carries both series slots with the exported colors and the window', () => {
    const s = spec([]);
    expect(Object.keys(s.series)).toEqual(['ev', 'home']);
    expect(s.series.ev.points).toEqual([[T0 + HOUR, 54]]);
    expect(s.series.home.points).toEqual([[T0 + HOUR, 71]]);
    expect(s.colors).toEqual({
      ev: EV_COLOR,
      home: HOME_COLOR,
      sessionLine: SESSION_LINE_COLOR,
      sessionTint: SESSION_TINT,
      sessionTintInner: SESSION_TINT_INNER,
    });
    expect(s.window).toEqual({ visible: BOUNDS, domain: DOMAIN });
  });

  it('carries x ticks at the xTicksMs positions with preformatted labels', () => {
    const s = spec([]);
    expect(s.xTicks.map((t) => t.ts)).toEqual(
      xTicksMs(BOUNDS, xTickStepMs(spanOf(BOUNDS), WIDTH))
    );
    // Labels are baked at build time, exactly as formatXTick would render them
    // (formatXTick's own rules are pinned in its block above).
    expect(s.xTicks.every((t) => t.label === formatXTick(t.ts))).toBe(true);
  });

  it('bakes tick positions across the loaded bounds, not just the visible window', () => {
    const visible: TimeWindow = { from: T0 + DAY, to: T0 + 2 * DAY };
    const bounds: TimeWindow = { from: T0, to: T0 + 3 * DAY };
    const s = spec([], visible, undefined, undefined, bounds);
    const step = xTickStepMs(spanOf(visible), WIDTH);
    expect(s.xTicks.map((t) => t.ts)).toEqual(xTicksMs(bounds, step));
    expect(s.xTicks.some((t) => t.ts < visible.from)).toBe(true);
    expect(s.xTicks.some((t) => t.ts > visible.to)).toBe(true);
  });

  it('flags significant period-boundary x ticks for bolding', () => {
    const at = (y: number, mo: number, d: number, h = 0): number =>
      new Date(y, mo, d, h).getTime();

    // Sub-day grid (1.5 d on 800 px → the 4 h step): every date label
    // bolds (here both window-edge midnights), round-time labels never do.
    // (Months are 0-based: 9 = October.)
    const subDay = spec([], { from: at(2026, 9, 12, 0), to: at(2026, 9, 13, 12) });
    expect(subDay.xTicks.filter((t) => t.bold).map((t) => t.label)).toEqual([
      'Oct-12',
      'Oct-13',
    ]);
    expect(subDay.xTicks.filter((t) => !t.bold).every((t) => /am|pm/.test(t.label))).toBe(true);

    // 1-day grid (8 d on 800 px): all labels are dates; only the month start bolds.
    const dayStep = spec([], { from: at(2026, 8, 24, 6), to: at(2026, 9, 2, 6) });
    expect(dayStep.xTicks.filter((t) => t.bold).map((t) => t.label)).toEqual(['Oct-01']);
    expect(dayStep.xTicks.find((t) => t.label === 'Sep-25')?.bold).toBe(false);

    // Skipped days (30 d on 800 px → the 3 d step): nothing bolds, even
    // though the window crosses a month boundary.
    const skipped = spec([], { from: at(2026, 8, 25), to: at(2026, 9, 25) });
    expect(skipped.xTicks.some((t) => t.bold)).toBe(false);
  });

  it('carries the 0–100 % y ticks at 25 % steps', () => {
    expect(spec([]).yTicks).toEqual([
      { value: 0, label: '0%' },
      { value: 25, label: '25%' },
      { value: 50, label: '50%' },
      { value: 75, label: '75%' },
      { value: 100, label: '100%' },
    ]);
  });

  it('spans the DOMAIN in window.domain even when the loaded bounds differ', () => {
    const base = data([]);
    const loadedElsewhere: BsocData = {
      ...base,
      bounds: { from: T0 + 2 * HOUR, to: T0 + 3 * HOUR },
    };
    const s = buildBsocSpec(loadedElsewhere, BOUNDS, DOMAIN, NOW, WIDTH);
    expect(s.window).toEqual({ visible: BOUNDS, domain: DOMAIN });
  });

  it('renders EV gaps as solid runs plus dashed segments', () => {
    const evPoints: Array<[number, number]> = [
      [T0 + 2 * HOUR, 50],
      [T0 + 2 * HOUR + 5 * MINUTE, 51],
      [T0 + 6 * HOUR, 60],
    ];
    const s = spec([], BOUNDS, evPoints);
    expect(s.series.ev.points).toEqual([evPoints[0], evPoints[1], null, evPoints[2]]);
    expect(s.series.ev.dashed).toEqual([
      [evPoints[1], evPoints[2]],
      [[T0, 50], evPoints[0]],
      [evPoints[2], [T0 + DAY, 60]],
    ]);
    // Home battery series is untouched (plain points, no gap decoration).
    expect(s.series.home.points).toEqual([[T0 + HOUR, 71]]);
  });

  it('carries edge lines and bands for a closed and an open session', () => {
    const open = session({ id: 2, plugTsMs: T0 + 19 * HOUR, unplugTsMs: null, open: true });
    const s = spec([session(), open]);
    expect(s.edgeLines).toEqual([T0 + 14 * HOUR, T0 + 17 * HOUR, T0 + 19 * HOUR]);
    // Bands: closed session spans plug→unplug; open session runs to now.
    expect(s.bands).toEqual([
      { from: T0 + 14 * HOUR, to: T0 + 17 * HOUR, charging: [] },
      { from: T0 + 19 * HOUR, to: NOW, charging: [] },
    ]);
  });

  it('carries charging spans into the band', () => {
    const s = spec([
      session({
        charging: [{ startTsMs: T0 + 15 * HOUR, endTsMs: T0 + 16 * HOUR, energyKwh: 3.2 }],
      }),
    ]);
    expect(s.bands).toEqual([
      {
        from: T0 + 14 * HOUR,
        to: T0 + 17 * HOUR,
        charging: [{ from: T0 + 15 * HOUR, to: T0 + 16 * HOUR }],
      },
    ]);
  });

  it('drops sessions entirely outside the loaded window', () => {
    const outside = session({ id: 9, plugTsMs: T0 - 5 * DAY, unplugTsMs: T0 - 4 * DAY });
    const s = spec([session(), outside]);
    expect(s.edgeLines).toHaveLength(2);
    expect(s.bands).toHaveLength(1);
  });

  it('hides session edge lines at spans wider than a week, keeping the bands', () => {
    const wideDomain: TimeWindow = { from: T0, to: T0 + 30 * DAY };
    const wide: TimeWindow = { from: T0, to: T0 + 8 * DAY };
    const s = buildBsocSpec(data([session()]), wide, wideDomain, NOW, WIDTH);
    expect(s.edgeLines).toEqual([]);
    expect(s.bands).toEqual([
      { from: T0 + 14 * HOUR, to: T0 + 17 * HOUR, charging: [] },
    ]);
  });

  it('keeps session edge lines at a visible span of exactly one week', () => {
    const wideDomain: TimeWindow = { from: T0, to: T0 + 30 * DAY };
    const week: TimeWindow = { from: T0, to: T0 + 7 * DAY };
    const s = buildBsocSpec(data([session()]), week, wideDomain, NOW, WIDTH);
    expect(s.edgeLines).toEqual([T0 + 14 * HOUR, T0 + 17 * HOUR]);
  });

  it('empties the EV series (points and dashed) when toggled off', () => {
    const evPoints: Array<[number, number]> = [
      [T0 + 2 * HOUR, 50],
      [T0 + 6 * HOUR, 60],
    ];
    const s = spec([], BOUNDS, evPoints, { ev: false, home: true });
    // Slot stays put; the gap in the points proves dashed empties too.
    expect(s.series.ev.points).toEqual([]);
    expect(s.series.ev.dashed).toEqual([]);
    expect(s.series.home.points).toEqual([[T0 + HOUR, 71]]);
  });

  it('empties the home series when toggled off, keeping slots and colors', () => {
    const s = spec([], BOUNDS, [[T0 + HOUR, 54]], { ev: true, home: false });
    expect(Object.keys(s.series)).toEqual(['ev', 'home']);
    expect(s.series.ev.points).toEqual([[T0 + HOUR, 54]]);
    expect(s.series.home.points).toEqual([]);
    expect(s.colors).toEqual({
      ev: EV_COLOR,
      home: HOME_COLOR,
      sessionLine: SESSION_LINE_COLOR,
      sessionTint: SESSION_TINT,
      sessionTintInner: SESSION_TINT_INNER,
    });
  });
});

describe('yTicksMinSpacing (short-viewport y ladder thinning)', () => {
  const LADDER = [0, 25, 50, 75, 100];
  const DOMAIN = { min: 0, max: 100 };

  it('keeps the full ladder when the plot already spaces ticks ≥ the floor', () => {
    expect(Y_TICK_MIN_GAP_PX).toBe(48);
    expect(yTicksMinSpacing(LADDER, DOMAIN, 200)).toEqual(LADDER); // 50 px gaps
  });

  it('thins to wider rungs once gaps fall under the floor', () => {
    expect(yTicksMinSpacing(LADDER, DOMAIN, 158)).toEqual([0, 50, 100]); // 39.5 px gaps
    expect(yTicksMinSpacing(LADDER, DOMAIN, 80)).toEqual([0, 100]); // midpoint crowds both ends
  });

  it('always renders anchors and spaces interior ticks from both sides', () => {
    // Symmetric sys-style ladder on a 134 px plot: ±2 sit under the floor
    // from the outer end and ±1 under it from the zero anchor.
    expect(yTicksMinSpacing([-3, -2, -1, 0, 1, 2, 3], { min: -3, max: 3 }, 134, [0])).toEqual([
      -3, 0, 3,
    ]);
  });

  it('honors a custom min gap', () => {
    expect(yTicksMinSpacing(LADDER, DOMAIN, 200, [], 60)).toEqual([0, 50, 100]);
  });

  it('renders every value unchanged on degenerate input', () => {
    expect(yTicksMinSpacing(LADDER, DOMAIN, 0)).toEqual(LADDER);
    expect(yTicksMinSpacing([5], DOMAIN, 200)).toEqual([5]);
    expect(yTicksMinSpacing([], DOMAIN, 200)).toEqual([]);
    expect(yTicksMinSpacing(LADDER, { min: 100, max: 100 }, 200)).toEqual(LADDER);
  });
});
