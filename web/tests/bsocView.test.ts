/**
 * D3 view smoke tests (Phase C): the SVG scene renders from a real spec
 * (lines, calendar ticks, session band, dashed EV segments/edge line) and
 * the cursor anchor holds through a wheel-style zoom — the exact
 * pixelToTs → zoomAt → applyWindow path Then.svelte drives. The full parity
 * render suite lands in Phase D.
 */
import { describe, expect, it, vi } from 'vitest';
import type { SeriesResult, SessionSummary } from '../../src/api/types';
import { createChart } from '../src/pages/bsocChartView';
import {
  buildBsocSpec,
  SESSION_TINT,
  zoomAt,
  zoomFactorFor,
  type BsocData,
  type TimeWindow,
} from '../src/pages/bsocChart';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 10, 10, 0, 0, 0);
const BOUNDS: TimeWindow = { from: T0, to: T0 + DAY };
const NOW = T0 + 20 * HOUR;
/** jsdom has no layout — the view falls back to 600 px wide (FALLBACK_*). */
const WIDTH = 600;
/** The view's left plot margin (space for the y labels). */
const PLOT_LEFT = 46;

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

function mount(): HTMLDivElement {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return el;
}

describe('d3 chart view (ChartHandle)', () => {
  it('renders the spec: lines, calendar ticks, band, dashed segments, edge line', () => {
    const el = mount();
    const view = createChart(el, () => {});
    const spec = buildBsocSpec(data([session()]), BOUNDS, BOUNDS, NOW, WIDTH);
    view.setSpec(spec);
    const svg = el.querySelector('svg');
    expect(svg).not.toBeNull();

    // ev line, home line, dashed EV segments, session edge line
    const paths = [...svg!.querySelectorAll('path')];
    expect(paths.length).toBe(4);
    expect(paths[0].getAttribute('d')).toBeTruthy();
    expect(paths[1].getAttribute('d')).toBeTruthy();
    expect(paths[2].getAttribute('d')).toContain('M'); // gap/edge dashes
    expect(paths[3].getAttribute('d')).toContain('M'); // session edge line

    // Session band carries the exported tint.
    expect(svg!.querySelector('g rect')?.getAttribute('fill')).toBe(SESSION_TINT);

    // x calendar ticks = the spec's baked tick set (all inside the window).
    const xGroup = [...svg!.querySelectorAll('g')].find((g) =>
      (g.getAttribute('transform') ?? '').startsWith('translate(0,')
    );
    const xTexts = xGroup?.querySelectorAll('.tick text') ?? [];
    expect(xTexts.length).toBe(spec.xTicks.length);
    expect(xTexts.length).toBeGreaterThan(0);

    // y ticks: 0–100 % at 25 % steps.
    const yGroup = [...svg!.querySelectorAll('g')].find((g) =>
      (g.getAttribute('transform') ?? '').startsWith(`translate(${PLOT_LEFT},`)
    );
    expect(yGroup?.querySelectorAll('.tick text').length).toBe(5);

    view.dispose();
    expect(el.querySelector('svg')).toBeNull();
    el.remove();
  });

  it('keeps the cursor timestamp anchored through a wheel zoom', () => {
    const el = mount();
    const sink = vi.fn();
    const view = createChart(el, sink);
    view.setSpec(buildBsocSpec(data([]), BOUNDS, BOUNDS, NOW, WIDTH));
    const px = 300;
    const anchor = view.pixelToTs(px);
    expect(anchor).not.toBeNull();
    // Mirror Then.svelte's onWheel zoom branch with deltaY −100 (zoom in).
    const next = zoomAt(BOUNDS, BOUNDS, anchor!, zoomFactorFor(-100));
    view.applyWindow(next);
    expect(sink).toHaveBeenCalledWith(next);
    // The same pixel maps to the same timestamp after an anchored zoom.
    expect(view.pixelToTs(px)).toBeCloseTo(anchor!, 5);
    expect(next.to - next.from).toBeCloseTo(DAY / 1.25, -3);
    view.dispose();
    el.remove();
  });

  it('re-domains the scale on applyWindow (window tracks pan/zoom)', () => {
    const el = mount();
    const view = createChart(el, () => {});
    view.setSpec(buildBsocSpec(data([]), BOUNDS, BOUNDS, NOW, WIDTH));
    const win: TimeWindow = { from: T0 + 6 * HOUR, to: T0 + 18 * HOUR };
    view.applyWindow(win);
    // The left plot edge maps to the new window start.
    expect(view.pixelToTs(PLOT_LEFT)).toBeCloseTo(win.from, 2);
    view.dispose();
    el.remove();
  });
});
