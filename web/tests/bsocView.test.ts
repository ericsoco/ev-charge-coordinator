/**
 * D3 view render tests (smoke + parity): the SVG scene
 * renders from a real spec — lines with null breaks, calendar ticks inside
 * the plot, session band geometry, dashed EV segments, the edge-line
 * visibility rule — plus cursor-anchor zoom, gesture handling, resize, and
 * dispose teardown. No `getBBox` anywhere (jsdom-safe by construction).
 */
import { describe, expect, it, vi } from 'vitest';
import type { SeriesResult, SessionSummary } from '../../src/api/types';
import { SPINNER_CLASS } from '../src/lib/spinner';
import { createChart, AREA_FILL_OPACITY } from '../src/pages/bsocChartView';
import {
  buildBsocSpec,
  AXIS_LABEL_MUTED_COLOR,
  AXIS_LABEL_STRONG_COLOR,
  EV_COLOR,
  HOME_COLOR,
  SESSION_LINE_COLOR,
  SESSION_TINT,
  SESSION_TINT_INNER,
  xTicksInWindow,
  zoomAt,
  zoomFactorFor,
  type BsocData,
  type TimeWindow,
} from '../src/pages/bsocChart';
import {
  BOUNCE_FALLOFF_PX,
  BOUNCE_RESIST,
  BOUNCE_SETTLE_MS,
  SCRUB_HAPTIC_MS,
  TOUCH_PAN_MAX_MS,
  TOUCH_PAN_RATE,
  TOUCH_SCRUB_HOLD_MS,
  bounceStretchMs,
} from '../src/pages/chartViewCore';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 10, 10, 0, 0, 0);
const BOUNDS: TimeWindow = { from: T0, to: T0 + DAY };
const NOW = T0 + 20 * HOUR;
/** jsdom has no layout — the view falls back to 600 px wide (FALLBACK_*). */
const WIDTH = 600;
/** Full-bleed x: the plot starts at the svg edge (y labels live inside). */
const PLOT_LEFT = 0;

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

function mount(): HTMLDivElement {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return el;
}

/** Synthetic TouchEvent stand-in: jsdom lacks the constructor, but the view
 *  only reads `touches` (and d3.pointers maps over it). */
function touch(type: string, touches: Array<{ clientX: number; clientY: number }>): Event {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'touches', { value: touches.map((t) => ({ ...t })) });
  return ev;
}

describe('d3 chart view (ChartHandle)', () => {
  it('renders the spec: lines, calendar ticks, band, dashed segments, edge line', () => {
    const el = mount();
    const view = createChart(el, () => {});
    const spec = buildBsocSpec(data([session()]), BOUNDS, BOUNDS, NOW, WIDTH);
    view.setSpec(spec);
    const svg = el.querySelector('svg');
    expect(svg).not.toBeNull();

    // home-area fill, ev line, home line, dashed EV segments, session edge line
    const paths = [...svg!.querySelectorAll('path')];
    expect(paths.length).toBe(5);
    expect(paths[0].getAttribute('d')).toBeTruthy();
    expect(paths[1].getAttribute('d')).toBeTruthy();
    expect(paths[2].getAttribute('d')).toBeTruthy();
    expect(paths[3].getAttribute('d')).toContain('M'); // gap/edge dashes
    expect(paths[4].getAttribute('d')).toContain('M'); // session edge line

    // Session band carries the exported tint.
    expect(svg!.querySelector('.band-outer')?.getAttribute('fill')).toBe(SESSION_TINT);

    // x calendar ticks = the live slice of the spec's baked tick set (the
    // render buffer spans the loaded bounds; the view filters each draw).
    const xGroup = [...svg!.querySelectorAll('g')].find((g) =>
      (g.getAttribute('transform') ?? '').startsWith('translate(0,')
    );
    const xTexts = xGroup?.querySelectorAll('.tick text') ?? [];
    expect(xTexts.length).toBe(
      xTicksInWindow(
        spec.xTicks.map((t) => t.ts),
        BOUNDS,
        WIDTH
      ).length
    );
    expect(xTexts.length).toBeGreaterThan(0);

    // y ticks: 0–100 % at 25 % steps (y axis at x=0; the x axis is
    // translate(0,bottom), so pin the exact transform).
    const yGroup = [...svg!.querySelectorAll('g')].find(
      (g) => g.getAttribute('transform') === `translate(${PLOT_LEFT},0)`
    );
    expect(yGroup?.querySelectorAll('.tick text').length).toBe(5);

    view.dispose();
    expect(el.querySelector('svg')).toBeNull();
    el.remove();
  });

  it('fills under the home line with an alpha ramp to the 0% baseline', () => {
    const el = mount();
    const view = createChart(el, () => {});
    view.setSpec(buildBsocSpec(data([session()]), BOUNDS, BOUNDS, NOW, WIDTH));
    const svg = el.querySelector('svg')!;
    const fill = svg.querySelector('path.home-area');
    expect(fill).not.toBeNull();
    expect(fill?.getAttribute('stroke')).toBe('none');
    const url = fill?.getAttribute('fill') ?? '';
    expect(url).toMatch(/^url\(#[^)]+-home-fill\)$/);
    const gradient = svg.querySelector(`#${url.slice(5, -1)}`) as SVGLinearGradientElement;
    expect(gradient.getAttribute('gradientUnits')).toBe('userSpaceOnUse');
    expect(gradient.getAttribute('x1')).toBe('0');
    expect(gradient.getAttribute('x2')).toBe('0'); // vertical — never angled
    // Box: the home line's highest visible point (71% → its y pixel) down
    // to the 0% baseline (the fallback-height plot bottom, 274).
    expect(Number(gradient.getAttribute('y1'))).toBeCloseTo(90.82, 5);
    expect(Number(gradient.getAttribute('y2'))).toBe(274);
    // Dark at the peak, clear at the baseline, home color throughout.
    const stops = [...gradient.querySelectorAll('stop')];
    expect(stops[0]?.getAttribute('stop-opacity')).toBe(String(AREA_FILL_OPACITY));
    expect(stops[0]?.getAttribute('stop-color')).toBe(HOME_COLOR);
    expect(stops[1]?.getAttribute('stop-opacity')).toBe('0');
    expect(stops[1]?.getAttribute('stop-color')).toBe(HOME_COLOR);

    // Hidden home: the fill empties along with the line.
    view.setSpec(buildBsocSpec(data([]), BOUNDS, BOUNDS, NOW, WIDTH, { ev: true, home: false }));
    expect(el.querySelector('path.home-area')?.getAttribute('d')).toBe('');
    view.dispose();
    el.remove();
  });

  it('bolds significant period-boundary x ticks: mark + label', () => {
    const el = mount();
    const view = createChart(el, () => {});
    const localAt = (y: number, mo: number, d: number, h = 0): number =>
      new Date(y, mo, d, h).getTime();
    // 8 d on 800 px → the 1-day step; the window holds Oct 1 (a month
    // start, months are 0-based: 8 = September) plus ordinary days, well
    // clear of the edge margins.
    const visible = { from: localAt(2026, 8, 24, 6), to: localAt(2026, 9, 2, 6) };
    view.setSpec(buildBsocSpec({ ...data([]), bounds: visible }, visible, visible, NOW, 800));
    const xGroup = [...el.querySelectorAll('svg g')].find((g) =>
      (g.getAttribute('transform') ?? '').startsWith('translate(0,')
    );
    expect(xGroup).toBeTruthy();
    const tickOf = (label: string): Element | undefined =>
      [...xGroup!.querySelectorAll('.tick')].find(
        (tick) => tick.querySelector('text')?.textContent === label
      );

    const monthStart = tickOf('Oct-01');
    expect(monthStart).toBeTruthy();
    expect(monthStart!.querySelector('text')!.getAttribute('font-weight')).toBe('bold');
    expect(monthStart!.querySelector('line')!.getAttribute('stroke-width')).toBe('2');
    // Boundary ink is darker; the rest of the labels are lighter than before.
    expect(monthStart!.querySelector('text')!.getAttribute('fill')).toBe(
      AXIS_LABEL_STRONG_COLOR
    );

    const plainDay = tickOf('Sep-25');
    expect(plainDay).toBeTruthy();
    expect(plainDay!.querySelector('text')!.getAttribute('font-weight')).toBeNull();
    expect(plainDay!.querySelector('line')!.getAttribute('stroke-width')).toBeNull();
    expect(plainDay!.querySelector('text')!.getAttribute('fill')).toBe(
      AXIS_LABEL_MUTED_COLOR
    );

    view.dispose();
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

  it('re-anchors the pinch when the touch set changes (no stale-distance jump)', () => {
    const el = mount();
    const sink = vi.fn();
    const view = createChart(el, sink);
    const visible: TimeWindow = { from: T0 + 6 * HOUR, to: T0 + 18 * HOUR };
    view.setSpec(buildBsocSpec(data([]), visible, BOUNDS, NOW, WIDTH));
    const initialSpan = visible.to - visible.from;
    const lastSpan = (): number => {
      const call = sink.mock.calls.at(-1);
      if (call === undefined) return initialSpan;
      const win = call[0] as TimeWindow;
      return win.to - win.from;
    };

    const f1 = { clientX: 100, clientY: 100 };
    const f2 = { clientX: 200, clientY: 100 }; // baseline distance 100
    el.dispatchEvent(touch('touchstart', [f1]));
    el.dispatchEvent(touch('touchstart', [f1, f2]));
    el.dispatchEvent(touch('touchmove', [f1, f2]));
    sink.mockClear();

    // A third finger lands and wiggles while the first two hold still —
    // the baseline re-anchors on start, so no zoom jump (span unchanged).
    const f3 = { clientX: 150, clientY: 180 };
    el.dispatchEvent(touch('touchstart', [f1, f2, f3]));
    el.dispatchEvent(touch('touchmove', [f1, f2, { clientX: 150, clientY: 190 }]));
    expect(lastSpan()).toBeCloseTo(initialSpan, -3);

    // One finger lifts; the next move at a *different* distance must
    // re-anchor, not zoom against the stale pre-lift baseline of 100 px
    // (the old code jumped to 12 h × 100/160 here).
    const f2b = { clientX: 260, clientY: 100 }; // distance 160
    el.dispatchEvent(touch('touchend', [f1, f2b]));
    el.dispatchEvent(touch('touchmove', [f1, f2b]));
    expect(lastSpan()).toBeCloseTo(initialSpan, -3);

    // A real spread from the re-anchored baseline zooms by the distance ratio.
    el.dispatchEvent(touch('touchmove', [f1, { clientX: 400, clientY: 100 }])); // 300 / 160
    expect(lastSpan()).toBeCloseTo(initialSpan * (160 / 300), -3);
    view.dispose();
    el.remove();
  });

  it('two-finger left/right movement pans the chart when the pair distance is stable', () => {
    const el = mount();
    const sink = vi.fn();
    const view = createChart(el, sink);
    const visible: TimeWindow = { from: T0 + 6 * HOUR, to: T0 + 18 * HOUR };
    view.setSpec(buildBsocSpec(data([]), visible, BOUNDS, NOW, WIDTH));
    const f1 = { clientX: 200, clientY: 100 };
    const f2 = { clientX: 300, clientY: 100 }; // 100 px apart
    el.dispatchEvent(touch('touchstart', [f1]));
    el.dispatchEvent(touch('touchstart', [f1, f2]));
    el.dispatchEvent(touch('touchmove', [f1, f2])); // establishes the baseline
    sink.mockClear();
    // Both fingers slide left 30 px at a constant distance → grab-the-chart
    // pan at TOUCH_PAN_RATE× the midpoint travel (same as a single finger).
    el.dispatchEvent(
      touch('touchmove', [{ clientX: 170, clientY: 100 }, { clientX: 270, clientY: 100 }])
    );
    const delta = ((TOUCH_PAN_RATE * 30) / WIDTH) * (12 * HOUR);
    expect(sink).toHaveBeenCalledWith({ from: visible.from + delta, to: visible.to + delta });
    // Vertical pair drift (no sideways travel) is not a pan: the window
    // stays exactly where the pan left it.
    const last = sink.mock.calls.at(-1)![0] as TimeWindow;
    el.dispatchEvent(
      touch('touchmove', [{ clientX: 170, clientY: 140 }, { clientX: 270, clientY: 140 }])
    );
    expect(sink.mock.calls.at(-1)![0]).toEqual(last);
    el.dispatchEvent(touch('touchend', []));
    view.dispose();
    el.remove();
  });

  it('a moving-midpoint spread still zooms — the two-finger pan never steals the pinch', () => {
    const el = mount();
    const sink = vi.fn();
    const view = createChart(el, sink);
    const visible: TimeWindow = { from: T0 + 6 * HOUR, to: T0 + 18 * HOUR };
    view.setSpec(buildBsocSpec(data([]), visible, BOUNDS, NOW, WIDTH));
    const initialSpan = visible.to - visible.from;
    const f1 = { clientX: 100, clientY: 100 };
    const f2 = { clientX: 200, clientY: 100 }; // dist 100, mid 150
    el.dispatchEvent(touch('touchstart', [f1]));
    el.dispatchEvent(touch('touchstart', [f1, f2]));
    el.dispatchEvent(touch('touchmove', [f1, f2])); // baseline
    sink.mockClear();
    // Spread 100 → 160 px while the midpoint ALSO drifts 60 px right: the
    // distance change dominates the classifier → pinch wins, zooming by the
    // distance ratio exactly as before the pan existed.
    el.dispatchEvent(
      touch('touchmove', [{ clientX: 130, clientY: 100 }, { clientX: 290, clientY: 100 }])
    );
    const call = sink.mock.calls.at(-1)![0] as TimeWindow;
    expect(call.to - call.from).toBeCloseTo(initialSpan * (100 / 160), -3);
    el.dispatchEvent(touch('touchend', []));
    view.dispose();
    el.remove();
  });

  it('lets touchstart through (so the page can scroll) and keeps real mouse input live', () => {
    const el = mount();
    const view = createChart(el, () => {});
    view.setSpec(buildBsocSpec(data([]), BOUNDS, BOUNDS, NOW, WIDTH));
    // touchstart must NOT be cancelled: cancelling it would also cancel page
    // scrolling for the whole gesture, and a vertical drag over the chart is
    // a page scroll (touchMode 'scroll'). The CSS `touch-action: pan-y` +
    // `user-select: none` on .chart replace the protections the cancel used
    // to buy (no pinch/double-tap zoom, no long-press callout).
    const start = touch('touchstart', [{ clientX: 100, clientY: 100 }]);
    el.dispatchEvent(start);
    expect(start.defaultPrevented).toBe(false);
    // A real mouse press straight after a touch is not swallowed — no
    // recentTouch() clock guards the mouse handlers.
    el.dispatchEvent(
      new MouseEvent('mousedown', { clientX: 120, button: 0, buttons: 1, bubbles: true })
    );
    const rule = el.querySelector<HTMLDivElement>('div[aria-hidden]');
    expect(rule?.style.display).toBe('block');
    view.dispose();
    el.remove();
  });

  it('a vertical-dominant drag is handed to the page: no chart action, no preventDefault', () => {
    const el = mount();
    const sink = vi.fn();
    const view = createChart(el, sink);
    const visible: TimeWindow = { from: T0 + 6 * HOUR, to: T0 + 18 * HOUR };
    view.setSpec(buildBsocSpec(data([]), visible, BOUNDS, NOW, WIDTH));
    const rule = el.querySelector<HTMLDivElement>('div[aria-hidden]');
    el.dispatchEvent(touch('touchstart', [{ clientX: 300, clientY: 60 }]));
    const move = touch('touchmove', [{ clientX: 306, clientY: 180 }]);
    el.dispatchEvent(move);
    // dy 120 > dx 6 × TOUCH_SCROLL_DOMINANCE → the browser owns the
    // gesture: the touchmove stays uncancelled so the page can scroll…
    expect(move.defaultPrevented).toBe(false);
    expect(sink).not.toHaveBeenCalled(); // …so the window does not pan…
    expect(rule!.style.display).toBe('none'); // …and no rule/readout appears
    el.dispatchEvent(touch('touchend', []));
    expect(rule!.style.display).toBe('none'); // a scroll lift is not a tap
    view.dispose();
    el.remove();
  });

  it('keeps the mouse drag-scrub alive outside the chart', () => {
    const el = mount();
    const sink = vi.fn();
    const view = createChart(el, sink);
    const visible: TimeWindow = { from: T0 + 6 * HOUR, to: T0 + 18 * HOUR };
    view.setSpec(buildBsocSpec(data([]), visible, BOUNDS, NOW, WIDTH));
    el.dispatchEvent(
      new MouseEvent('mousedown', { clientX: 300, button: 0, buttons: 1, bubbles: true })
    );
    sink.mockClear();
    // The cursor left the chart; the window-level tracker keeps panning.
    window.dispatchEvent(
      new MouseEvent('mousemove', { clientX: 360, buttons: 1, bubbles: true })
    );
    expect(sink).toHaveBeenCalledTimes(1);
    const delta = (60 / 600) * (12 * HOUR); // panMsFor(dx, fallback width, span)
    expect(sink).toHaveBeenCalledWith({ from: visible.from + delta, to: visible.to + delta });
    // Over-chart moves pan exactly once (the element handler), not twice.
    el.dispatchEvent(
      new MouseEvent('mousemove', { clientX: 400, buttons: 1, bubbles: true })
    );
    expect(sink).toHaveBeenCalledTimes(2);
    // Release stops the pan for any later move.
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    window.dispatchEvent(
      new MouseEvent('mousemove', { clientX: 500, buttons: 1, bubbles: true })
    );
    expect(sink).toHaveBeenCalledTimes(2);
    view.dispose();
    el.remove();
  });

  it('keeps the cursor rule after release; a press re-anchors or clears it', () => {
    const el = mount();
    const view = createChart(el, () => {});
    view.setSpec(buildBsocSpec(data([]), BOUNDS, BOUNDS, NOW, WIDTH));
    const rule = el.querySelector<HTMLDivElement>('div[aria-hidden]');
    el.dispatchEvent(
      new MouseEvent('mousedown', { clientX: 300, button: 0, buttons: 1, bubbles: true })
    );
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    expect(rule!.style.display).toBe('block');
    expect(rule!.style.left).toBe('300px');
    // A press inside the chart re-anchors the rule there.
    el.dispatchEvent(
      new MouseEvent('mousedown', { clientX: 120, button: 0, buttons: 1, bubbles: true })
    );
    expect(rule!.style.left).toBe('120px');
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    expect(rule!.style.display).toBe('block');
    // A press outside every chart clears it.
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(rule!.style.display).toBe('none');
    view.dispose();
    el.remove();
  });

  it('passive hover neither moves nor clears a shown rule (the readout keeps following)', () => {
    const el = mount();
    const pointerSpy = vi.fn();
    const view = createChart(el, () => {});
    view.setSpec(buildBsocSpec(data([]), BOUNDS, BOUNDS, NOW, WIDTH));
    view.onPointerMove(pointerSpy);
    const rule = el.querySelector<HTMLDivElement>('div[aria-hidden]');
    el.dispatchEvent(
      new MouseEvent('mousedown', { clientX: 300, button: 0, buttons: 1, bubbles: true })
    );
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    pointerSpy.mockClear();
    // Hover without buttons: the readout follows the cursor x, the rule stays.
    el.dispatchEvent(new MouseEvent('mousemove', { clientX: 500, buttons: 0, bubbles: true }));
    expect(rule!.style.display).toBe('block');
    expect(rule!.style.left).toBe('300px');
    expect(pointerSpy).toHaveBeenCalledWith(view.pixelToTs(500));
    // Leaving keeps the rule; only the readout falls back to the newest sample.
    el.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    expect(rule!.style.display).toBe('block');
    expect(rule!.style.left).toBe('300px');
    expect(pointerSpy).toHaveBeenLastCalledWith(null);
    view.dispose();
    el.remove();
  });

  it('touch-drag pans grab-the-chart: drag left moves the window forward, faster than the finger', () => {
    const el = mount();
    const sink = vi.fn();
    const view = createChart(el, sink);
    const visible: TimeWindow = { from: T0 + 6 * HOUR, to: T0 + 18 * HOUR };
    view.setSpec(buildBsocSpec(data([]), visible, BOUNDS, NOW, WIDTH));
    el.dispatchEvent(touch('touchstart', [{ clientX: 300, clientY: 100 }]));
    sink.mockClear();
    // Drag left 30 px → the window moves FORWARD by TOUCH_PAN_RATE× the
    // finger travel (touchPanMsFor; the mouse drag-scrub keeps its own sign).
    const move = touch('touchmove', [{ clientX: 270, clientY: 100 }]);
    el.dispatchEvent(move);
    // The chart owns this gesture — the touchmove is cancelled so the page
    // cannot scroll underneath a horizontal pan.
    expect(move.defaultPrevented).toBe(true);
    const delta = ((TOUCH_PAN_RATE * 30) / WIDTH) * (12 * HOUR);
    expect(sink).toHaveBeenCalledWith({ from: visible.from + delta, to: visible.to + delta });
    // Drag right 30 px back → the window moves BACKWARD to where it started.
    el.dispatchEvent(touch('touchmove', [{ clientX: 300, clientY: 100 }]));
    expect(sink).toHaveBeenLastCalledWith(visible);
    // PAN does not anchor the rule — a quick drag never enters scrub mode.
    expect(el.querySelector<HTMLDivElement>('div[aria-hidden]')!.style.display).toBe('none');
    view.dispose();
    el.remove();
  });

  it('rubber-bands past the domain edge on a touch pan and springs back on release', () => {
    const el = mount();
    const sink = vi.fn();
    const view = createChart(el, sink);
    // Parked at the left domain edge.
    const visible: TimeWindow = { from: T0, to: T0 + 12 * HOUR };
    view.setSpec(buildBsocSpec(data([]), visible, BOUNDS, NOW, WIDTH));
    vi.useFakeTimers({
      toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'],
    });
    try {
      el.dispatchEvent(touch('touchstart', [{ clientX: 300, clientY: 100 }]));
      sink.mockClear();
      // Touch drags run grab-the-chart: drag RIGHT pulls the window BACKWARD,
      // past the left edge — resisted by the decaying give, never at full speed.
      el.dispatchEvent(touch('touchmove', [{ clientX: 330, clientY: 100 }]));
      // Let time pass so the lift below carries a real glide velocity —
      // residual EMA velocity must not delay the spring on a stretched edge.
      vi.advanceTimersByTime(50);
      el.dispatchEvent(touch('touchmove', [{ clientX: 360, clientY: 100 }]));
      const stretched = sink.mock.calls.at(-1)![0] as TimeWindow;
      const delta = TOUCH_PAN_RATE * (30 / WIDTH) * (12 * HOUR); // one 30 px move
      // Both pushes land on the pure decaying-give curve: the first hang,
      // then the second resumed from it (no cap — just a smaller yield).
      const fallMs = ((12 * HOUR) / WIDTH) * BOUNCE_FALLOFF_PX;
      const hang = bounceStretchMs(bounceStretchMs(0, delta, fallMs), delta, fallMs);
      expect(stretched.from).toBeCloseTo(visible.from - hang, 6);
      expect(stretched.to - stretched.from).toBeCloseTo(12 * HOUR, 6);
      // Release while stretched: the spring starts at once (no coast sits
      // on the hang) and lands exactly on the edge within the settle.
      el.dispatchEvent(touch('touchend', []));
      vi.advanceTimersByTime(BOUNCE_SETTLE_MS + 100);
      const settled = sink.mock.calls.at(-1)![0] as TimeWindow;
      expect(settled.from).toBeCloseTo(visible.from, 6);
      expect(settled.to).toBeCloseTo(visible.to, 6);
    } finally {
      vi.useRealTimers();
      view.dispose();
      el.remove();
    }
  });

  it('the mouse drag-scrub bounces too and springs back on mouseup', () => {
    const el = mount();
    const sink = vi.fn();
    const view = createChart(el, sink);
    const visible: TimeWindow = { from: T0, to: T0 + 12 * HOUR };
    view.setSpec(buildBsocSpec(data([]), visible, BOUNDS, NOW, WIDTH));
    vi.useFakeTimers({
      toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'],
    });
    try {
      el.dispatchEvent(
        new MouseEvent('mousedown', { clientX: 300, button: 0, buttons: 1, bubbles: true })
      );
      sink.mockClear();
      // Mouse drags pan with the finger: drag LEFT pulls the window BACKWARD
      // past the left edge — resisted like the touch pan.
      el.dispatchEvent(
        new MouseEvent('mousemove', { clientX: 270, buttons: 1, bubbles: true })
      );
      const stretched = sink.mock.calls.at(-1)![0] as TimeWindow;
      // Resisted: the hang is the decaying-give share of the raw 30 px pan,
      // strictly less than travel × BOUNCE_RESIST (never a full-speed move).
      const raw = (30 / WIDTH) * (12 * HOUR);
      const fallMs = ((12 * HOUR) / WIDTH) * BOUNCE_FALLOFF_PX;
      expect(stretched.from).toBeCloseTo(visible.from - bounceStretchMs(0, raw, fallMs), 6);
      expect(stretched.from).toBeGreaterThan(visible.from - BOUNCE_RESIST * raw);
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      vi.advanceTimersByTime(BOUNCE_SETTLE_MS + 50);
      const settled = sink.mock.calls.at(-1)![0] as TimeWindow;
      expect(settled.from).toBeCloseTo(visible.from, 6);
      expect(settled.to).toBeCloseTo(visible.to, 6);
    } finally {
      vi.useRealTimers();
      view.dispose();
      el.remove();
    }
  });

  it('pan keeps a shown rule on its data timestamp (the scene moves, not the rule)', () => {
    const el = mount();
    const view = createChart(el, () => {});
    const visible: TimeWindow = { from: T0 + 6 * HOUR, to: T0 + 18 * HOUR };
    view.setSpec(buildBsocSpec(data([]), visible, BOUNDS, NOW, WIDTH));
    const ruleSpy = vi.fn();
    view.onRuleChange(ruleSpy);
    const rule = el.querySelector<HTMLDivElement>('div[aria-hidden]');
    // Anchor the rule with a mouse press, then pan the window with a touch.
    el.dispatchEvent(new MouseEvent('mousedown', { clientX: 300, button: 0, buttons: 1, bubbles: true }));
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    const anchoredTs = view.pixelToTs(300);
    ruleSpy.mockClear();
    el.dispatchEvent(touch('touchstart', [{ clientX: 300, clientY: 100 }]));
    el.dispatchEvent(touch('touchmove', [{ clientX: 270, clientY: 100 }]));
    // 30 px drag × TOUCH_PAN_RATE shifts the scales by 60 px — the rule
    // rides its data left with the scene instead of staying screen-fixed…
    expect(rule!.style.left).toBe('240px');
    // …and re-emits the SAME timestamp, so the mirrored chart stays put.
    expect(ruleSpy).toHaveBeenLastCalledWith(anchoredTs);
    view.dispose();
    el.remove();
  });

  it('glides with inertia after a flick and stops at the next interaction', () => {
    const el = mount();
    const sink = vi.fn();
    const view = createChart(el, sink);
    const visible: TimeWindow = { from: T0 + 6 * HOUR, to: T0 + 18 * HOUR };
    view.setSpec(buildBsocSpec(data([]), visible, BOUNDS, NOW, WIDTH));
    vi.useFakeTimers({
      toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'],
    });
    try {
      // Two moves 16 ms apart, 16 px left each → a real flick velocity.
      el.dispatchEvent(touch('touchstart', [{ clientX: 300, clientY: 100 }]));
      vi.advanceTimersByTime(16);
      el.dispatchEvent(touch('touchmove', [{ clientX: 284, clientY: 100 }]));
      vi.advanceTimersByTime(16);
      el.dispatchEvent(touch('touchmove', [{ clientX: 268, clientY: 100 }]));
      el.dispatchEvent(touch('touchend', []));
      sink.mockClear();
      // The window keeps gliding FORWARD (flick left) after the lift…
      vi.advanceTimersByTime(20);
      expect(sink).toHaveBeenCalled();
      expect((sink.mock.calls[0]![0] as TimeWindow).from).toBeGreaterThan(visible.from);
      // …decays across frames, and comes to rest on its own.
      vi.advanceTimersByTime(2000);
      const atRest = sink.mock.calls.length;
      vi.advanceTimersByTime(200);
      expect(sink.mock.calls.length).toBe(atRest);
      // The next press stops the glide at once.
      el.dispatchEvent(touch('touchstart', [{ clientX: 300, clientY: 100 }]));
      el.dispatchEvent(touch('touchmove', [{ clientX: 268, clientY: 100 }]));
      el.dispatchEvent(touch('touchend', []));
      el.dispatchEvent(
        new MouseEvent('mousedown', { clientX: 300, button: 0, buttons: 1, bubbles: true })
      );
      sink.mockClear();
      vi.advanceTimersByTime(500);
      expect(sink).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      view.dispose();
      el.remove();
    }
  });

  it('a flick coast that runs into the edge springs back on contact, not at rest', () => {
    const el = mount();
    const sink = vi.fn();
    const view = createChart(el, sink);
    // Parked 0.7 h inside the right edge — the coast crosses it mid-glide.
    const visible: TimeWindow = { from: T0 + 10 * HOUR, to: T0 + 22 * HOUR };
    view.setSpec(buildBsocSpec(data([]), visible, BOUNDS, NOW, WIDTH));
    vi.useFakeTimers({
      toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'],
    });
    try {
      // Same flick as the inertia test: two 16 px left moves, 16 ms apart.
      el.dispatchEvent(touch('touchstart', [{ clientX: 300, clientY: 100 }]));
      vi.advanceTimersByTime(16);
      el.dispatchEvent(touch('touchmove', [{ clientX: 284, clientY: 100 }]));
      vi.advanceTimersByTime(16);
      el.dispatchEvent(touch('touchmove', [{ clientX: 268, clientY: 100 }]));
      el.dispatchEvent(touch('touchend', []));
      sink.mockClear();
      // The coast reaches the edge within a few frames and the spring must
      // take over AT CONTACT — the old order (glide until the velocity
      // bleeds out, then settle) would still be stretched at this point.
      vi.advanceTimersByTime(BOUNCE_SETTLE_MS + 100);
      expect(sink).toHaveBeenCalled();
      const settled = sink.mock.calls.at(-1)![0] as TimeWindow;
      expect(settled.from).toBeCloseTo(T0 + 12 * HOUR, 6); // exactly at the edge
      expect(settled.to - settled.from).toBeCloseTo(12 * HOUR, 6);
      // And it stays there: no coast resumes after the spring.
      const calls = sink.mock.calls.length;
      vi.advanceTimersByTime(500);
      expect(sink.mock.calls.length).toBe(calls);
    } finally {
      vi.useRealTimers();
      view.dispose();
      el.remove();
    }
  });

  it('skips the inertia glide under prefers-reduced-motion', () => {
    const el = mount();
    const sink = vi.fn();
    const view = createChart(el, sink);
    view.setSpec(buildBsocSpec(data([]), BOUNDS, BOUNDS, NOW, WIDTH));
    vi.useFakeTimers({
      toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'],
    });
    const matchMedia = vi
      .spyOn(window, 'matchMedia')
      .mockReturnValue({ matches: true } as MediaQueryList);
    try {
      el.dispatchEvent(touch('touchstart', [{ clientX: 300, clientY: 100 }]));
      vi.advanceTimersByTime(16);
      el.dispatchEvent(touch('touchmove', [{ clientX: 284, clientY: 100 }]));
      vi.advanceTimersByTime(16);
      el.dispatchEvent(touch('touchmove', [{ clientX: 268, clientY: 100 }]));
      el.dispatchEvent(touch('touchend', []));
      sink.mockClear();
      vi.advanceTimersByTime(500);
      expect(sink).not.toHaveBeenCalled(); // no glide at all
    } finally {
      matchMedia.mockRestore();
      vi.useRealTimers();
      view.dispose();
      el.remove();
    }
  });

  it('a tap (quick touchstart → touchend, minimal movement) repositions the rule at the touch', () => {
    const el = mount();
    const view = createChart(el, () => {});
    view.setSpec(buildBsocSpec(data([]), BOUNDS, BOUNDS, NOW, WIDTH));
    const pointerSpy = vi.fn();
    view.onPointerMove(pointerSpy);
    const rule = el.querySelector<HTMLDivElement>('div[aria-hidden]');
    el.dispatchEvent(touch('touchstart', [{ clientX: 200, clientY: 100 }]));
    // Pre-mode: nothing anchors until the gesture proves itself.
    expect(rule!.style.display).toBe('none');
    el.dispatchEvent(touch('touchend', []));
    expect(rule!.style.display).toBe('block');
    expect(rule!.style.left).toBe('200px');
    expect(pointerSpy).toHaveBeenCalledWith(view.pixelToTs(200));
    // A tiny drift (within TOUCH_TAP_MAX_MOVE_PX) still counts as a tap and
    // anchors at the touch's final position.
    el.dispatchEvent(touch('touchstart', [{ clientX: 400, clientY: 100 }]));
    el.dispatchEvent(touch('touchmove', [{ clientX: 404, clientY: 100 }]));
    el.dispatchEvent(touch('touchend', []));
    expect(rule!.style.left).toBe('404px');
    view.dispose();
    el.remove();
  });

  it('holding still snaps into scrub: haptic tick, rule pins under the finger, no window pan', () => {
    const el = mount();
    const sink = vi.fn();
    const view = createChart(el, sink);
    const visible: TimeWindow = { from: T0 + 6 * HOUR, to: T0 + 18 * HOUR };
    view.setSpec(buildBsocSpec(data([]), visible, BOUNDS, NOW, WIDTH));
    const vibrate = vi.fn();
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: vibrate });
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'],
    });
    try {
      const rule = el.querySelector<HTMLDivElement>('div[aria-hidden]');
      el.dispatchEvent(touch('touchstart', [{ clientX: 300, clientY: 100 }]));
      expect(rule!.style.display).toBe('none'); // still pre-mode
      vi.advanceTimersByTime(TOUCH_SCRUB_HOLD_MS);
      // The snap ticks so the user feels the mode change…
      expect(vibrate).toHaveBeenCalledWith(SCRUB_HAPTIC_MS);
      expect(rule!.style.display).toBe('block');
      expect(rule!.style.left).toBe('300px');
      sink.mockClear();
      // …and dragging now scrubs the rule WITHOUT panning the window.
      el.dispatchEvent(touch('touchmove', [{ clientX: 270, clientY: 100 }]));
      expect(sink).not.toHaveBeenCalled();
      expect(rule!.style.left).toBe('270px');
      el.dispatchEvent(touch('touchend', []));
      expect(rule!.style.left).toBe('270px'); // persists after lift
      vi.advanceTimersByTime(500);
      expect(sink).not.toHaveBeenCalled(); // a scrub lift never glides
    } finally {
      vi.useRealTimers();
      delete (navigator as { vibrate?: unknown }).vibrate;
      view.dispose();
      el.remove();
    }
  });

  it('a first meaningful drag after the pan cutoff scrubs instead of panning', () => {
    const el = mount();
    const sink = vi.fn();
    const view = createChart(el, sink);
    const visible: TimeWindow = { from: T0 + 6 * HOUR, to: T0 + 18 * HOUR };
    view.setSpec(buildBsocSpec(data([]), visible, BOUNDS, NOW, WIDTH));
    const vibrate = vi.fn();
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: vibrate });
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'],
    });
    try {
      const rule = el.querySelector<HTMLDivElement>('div[aria-hidden]');
      el.dispatchEvent(touch('touchstart', [{ clientX: 300, clientY: 100 }]));
      // First movement arrives past the pan cutoff (but before the hold
      // timer) — that alone decides scrub.
      vi.advanceTimersByTime(TOUCH_PAN_MAX_MS + 10);
      el.dispatchEvent(touch('touchmove', [{ clientX: 270, clientY: 100 }]));
      expect(vibrate).toHaveBeenCalledWith(SCRUB_HAPTIC_MS);
      expect(sink).not.toHaveBeenCalled(); // window stays put
      expect(rule!.style.left).toBe('270px'); // rule follows the finger
    } finally {
      vi.useRealTimers();
      delete (navigator as { vibrate?: unknown }).vibrate;
      view.dispose();
      el.remove();
    }
  });

  it('scrubbing at the viewport edge auto-pans the window under the touch', () => {
    const el = mount();
    const sink = vi.fn();
    const view = createChart(el, sink);
    const visible: TimeWindow = { from: T0 + 6 * HOUR, to: T0 + 18 * HOUR };
    view.setSpec(buildBsocSpec(data([]), visible, BOUNDS, NOW, WIDTH));
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'],
    });
    try {
      const rule = el.querySelector<HTMLDivElement>('div[aria-hidden]');
      // Snap into scrub (hold), then drag into the left edge zone
      // (SCRUB_EDGE_RATIO × 600 px = 60 px).
      el.dispatchEvent(touch('touchstart', [{ clientX: 300, clientY: 100 }]));
      vi.advanceTimersByTime(TOUCH_SCRUB_HOLD_MS);
      sink.mockClear();
      el.dispatchEvent(touch('touchmove', [{ clientX: 30, clientY: 100 }]));
      expect(rule!.style.left).toBe('30px'); // rule parked at the touch
      vi.advanceTimersByTime(100); // rAF frames: parked left → window into the past
      expect(sink).toHaveBeenCalled();
      expect((sink.mock.calls[0]![0] as TimeWindow).from).toBeLessThan(visible.from);
      // Still in the zone → keeps panning; the rule holds the touch x while
      // its timestamp scrubs through the data.
      vi.advanceTimersByTime(100);
      expect(sink.mock.calls.length).toBeGreaterThan(2);
      expect(rule!.style.left).toBe('30px');
      // Move out of the zone → the auto-pan stops.
      el.dispatchEvent(touch('touchmove', [{ clientX: 300, clientY: 100 }]));
      const at = sink.mock.calls.length;
      vi.advanceTimersByTime(200);
      expect(sink.mock.calls.length).toBe(at);
    } finally {
      vi.useRealTimers();
      view.dispose();
      el.remove();
    }
  });

  it('scrubs a shown rule along the data when the window moves (px-anchored)', () => {
    const el = mount();
    const view = createChart(el, () => {});
    const base = data([]);
    const home: Array<[number, number]> = [
      [T0 + HOUR, 20],
      [T0 + 11.5 * HOUR, 80],
    ];
    view.setSpec(
      buildBsocSpec({ ...base, home: { ...base.home, points: home } }, BOUNDS, BOUNDS, NOW, WIDTH)
    );
    const rule = el.querySelector<HTMLDivElement>('div[aria-hidden]');
    el.dispatchEvent(
      new MouseEvent('mousedown', { clientX: 300, button: 0, buttons: 1, bubbles: true })
    );
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    // Home dot = second marker (overlay order: rule, ev dot, home dot).
    const homeDot = el.querySelectorAll<HTMLDivElement>('div[aria-hidden]')[2]!;
    const before = homeDot.style.top;
    // Move the window so the anchored px lands on a different timestamp
    // (a window concentric with the anchor px would leave its ts fixed):
    // the rule keeps its px while its timestamp scrubs.
    view.applyWindow({ from: T0 + 6 * HOUR, to: T0 + 15 * HOUR });
    expect(rule!.style.display).toBe('block');
    expect(rule!.style.left).toBe('300px');
    expect(homeDot.style.top).not.toBe(before);
    view.dispose();
    el.remove();
  });

  it('a press in another chart re-anchors there; a press outside clears every rule', () => {
    const elA = mount();
    const elB = mount();
    const viewA = createChart(elA, () => {});
    const viewB = createChart(elB, () => {});
    const spec = buildBsocSpec(data([]), BOUNDS, BOUNDS, NOW, WIDTH);
    viewA.setSpec(spec);
    viewB.setSpec(spec);
    const ruleA = elA.querySelector<HTMLDivElement>('div[aria-hidden]');
    const ruleB = elB.querySelector<HTMLDivElement>('div[aria-hidden]');
    elA.dispatchEvent(
      new MouseEvent('mousedown', { clientX: 300, button: 0, buttons: 1, bubbles: true })
    );
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    // A press inside chart B is "inside the charts": it re-anchors B and
    // never clears A's rule.
    elB.dispatchEvent(
      new MouseEvent('mousedown', { clientX: 150, button: 0, buttons: 1, bubbles: true })
    );
    expect(ruleB!.style.display).toBe('block');
    expect(ruleB!.style.left).toBe('150px');
    expect(ruleA!.style.display).toBe('block');
    expect(ruleA!.style.left).toBe('300px');
    // A press outside every chart clears them all.
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(ruleA!.style.display).toBe('none');
    expect(ruleB!.style.display).toBe('none');
    viewA.dispose();
    viewB.dispose();
    elA.remove();
    elB.remove();
  });

  it('clears the shown rule on resize (px anchors break across a resize)', () => {
    const el = mount();
    const view = createChart(el, () => {});
    view.setSpec(buildBsocSpec(data([]), BOUNDS, BOUNDS, NOW, WIDTH));
    const rule = el.querySelector<HTMLDivElement>('div[aria-hidden]');
    el.dispatchEvent(
      new MouseEvent('mousedown', { clientX: 300, button: 0, buttons: 1, bubbles: true })
    );
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    expect(rule!.style.display).toBe('block');
    view.resize();
    expect(rule!.style.display).toBe('none');
    view.dispose();
    el.remove();
  });

  it('positions the session band in plot coordinates', () => {
    const el = mount();
    const view = createChart(el, () => {});
    view.setSpec(buildBsocSpec(data([session()]), BOUNDS, BOUNDS, NOW, WIDTH));
    const rect = el.querySelector('g rect');
    // Fallback box 600×300; MARGIN {top 16, right 0, bottom 26, left 0} —
    // full-bleed x, so the inner width is the whole svg width.
    const innerW = 600;
    expect(Number(rect!.getAttribute('x'))).toBeCloseTo((14 / 24) * innerW, 1);
    expect(Number(rect!.getAttribute('width'))).toBeCloseTo((3 / 24) * innerW, 1);
    expect(Number(rect!.getAttribute('y'))).toBe(16);
    expect(Number(rect!.getAttribute('height'))).toBe(300 - 16 - 26);
    view.dispose();
    el.remove();
  });

  it('draws session edge lines only at spans of a week or less', () => {
    const el = mount();
    const view = createChart(el, () => {});
    view.setSpec(buildBsocSpec(data([session()]), BOUNDS, BOUNDS, NOW, WIDTH));
    const edge = el.querySelector(`path[stroke="${SESSION_LINE_COLOR}"]`);
    expect(edge?.getAttribute('d')).toContain('M');
    expect(edge?.getAttribute('stroke-dasharray')).toBe('5 5');
    // Past a week the spec drops the edge lines but keeps the band.
    const wide: TimeWindow = { from: T0, to: T0 + 8 * DAY };
    const wideDomain: TimeWindow = { from: T0, to: T0 + 30 * DAY };
    view.setSpec(buildBsocSpec(data([session()]), wide, wideDomain, NOW, WIDTH));
    expect(el.querySelector(`path[stroke="${SESSION_LINE_COLOR}"]`)?.getAttribute('d')).toBe('');
    expect(el.querySelector('.band-outer')).not.toBeNull();
    view.dispose();
    el.remove();
  });

  it('layers charging spans as inner tints inside the session band', () => {
    const el = mount();
    const view = createChart(el, () => {});
    const span = { startTsMs: T0 + 15 * HOUR, endTsMs: T0 + 16 * HOUR, energyKwh: 3.2 };
    view.setSpec(buildBsocSpec(data([session({ charging: [span] })]), BOUNDS, BOUNDS, NOW, WIDTH));
    const inner = [...el.querySelectorAll('.band-inner')];
    expect(inner).toHaveLength(1);
    expect(inner[0]!.getAttribute('fill')).toBe(SESSION_TINT_INNER);
    // Strictly nested inside the outer band (same y/height — a true overlay).
    const outer = el.querySelector('.band-outer')!;
    const outerX = Number(outer.getAttribute('x'));
    const outerW = Number(outer.getAttribute('width'));
    const innerX = Number(inner[0]!.getAttribute('x'));
    const innerW = Number(inner[0]!.getAttribute('width'));
    expect(innerX).toBeGreaterThanOrEqual(outerX);
    expect(innerX + innerW).toBeLessThanOrEqual(outerX + outerW);
    expect(innerW).toBeGreaterThan(0);
    expect(inner[0]!.getAttribute('y')).toBe(outer.getAttribute('y'));
    expect(inner[0]!.getAttribute('height')).toBe(outer.getAttribute('height'));
    // Zero-charge session: no inner rects.
    view.setSpec(buildBsocSpec(data([session()]), BOUNDS, BOUNDS, NOW, WIDTH));
    expect(el.querySelectorAll('.band-inner')).toHaveLength(0);
    view.dispose();
    el.remove();
  });

  it('breaks the EV line at nulls and bridges the gap with dashes', () => {
    const el = mount();
    const view = createChart(el, () => {});
    const evPoints: Array<[number, number]> = [
      [T0 + 2 * HOUR, 50],
      [T0 + 2 * HOUR + 5 * MINUTE, 51],
      [T0 + 6 * HOUR, 60],
    ];
    const base = data([]);
    view.setSpec(
      buildBsocSpec({ ...base, ev: { ...base.ev, points: evPoints } }, BOUNDS, BOUNDS, NOW, WIDTH)
    );
    const paths = [...el.querySelectorAll('svg path')]; // [home-area, ev, home, ev-dashes, edge]
    const [, evSolid, homeSolid, evDashed] = paths;
    // Two solid runs around the null break → two subpaths.
    expect((evSolid!.getAttribute('d')!.match(/M/g) ?? []).length).toBe(2);
    expect(evDashed!.getAttribute('d')).toContain('M');
    expect(homeSolid!.getAttribute('d')).toBeTruthy();
    view.dispose();
    el.remove();
  });

  it('empties the hidden series path while the visible one stays', () => {
    const el = mount();
    const view = createChart(el, () => {});
    view.setSpec(buildBsocSpec(data([]), BOUNDS, BOUNDS, NOW, WIDTH, { ev: false, home: true }));
    const paths = [...el.querySelectorAll('svg path')]; // [home-area, ev, home, ev-dashes, edge]
    expect(paths[1]!.getAttribute('d')).toBe(''); // ev line
    expect(paths[3]!.getAttribute('d')).toBe(''); // its dashes
    expect(paths[2]!.getAttribute('d')).toBeTruthy(); // home line
    view.dispose();
    el.remove();
  });

  it('places every x tick inside the plot with the baked spec label', () => {
    const el = mount();
    const view = createChart(el, () => {});
    const spec = buildBsocSpec(data([]), BOUNDS, BOUNDS, NOW, WIDTH);
    view.setSpec(spec);
    const labels = new Set(spec.xTicks.map((t) => t.label));
    const xGroup = [...el.querySelectorAll('g')].find((g) =>
      (g.getAttribute('transform') ?? '').startsWith('translate(0,')
    );
    const ticks = [...xGroup!.querySelectorAll('g.tick')];
    expect(ticks.length).toBe(
      xTicksInWindow(
        spec.xTicks.map((t) => t.ts),
        BOUNDS,
        WIDTH
      ).length
    );
    for (const tick of ticks) {
      const match = /^translate\(([^,]+),/.exec(tick.getAttribute('transform') ?? '');
      const x = Number(match?.[1]);
      expect(x).toBeGreaterThanOrEqual(0); // full-bleed plot left edge
      expect(x).toBeLessThanOrEqual(600); // …and right edge
      expect(labels.has(tick.querySelector('text')?.textContent ?? '')).toBe(true);
    }
    view.dispose();
    el.remove();
  });

  it('keeps y labels inside the plot and edge x labels from clipping', () => {
    const el = mount();
    const view = createChart(el, () => {});
    const spec = buildBsocSpec(data([]), BOUNDS, BOUNDS, NOW, WIDTH);
    view.setSpec(spec);
    const yGroup = [...el.querySelectorAll('svg g')].find(
      (g) => g.getAttribute('transform') === 'translate(0,0)'
    );
    expect(yGroup).toBeTruthy();
    const yTexts = [...yGroup!.querySelectorAll('.tick text')];
    expect(yTexts.length).toBe(5);
    for (const text of yTexts) {
      // Inside the plot: inset from the axis, anchored inward (nothing left
      // of the svg edge to clip).
      expect(text.getAttribute('x')).toBe('5.5');
      expect(text.getAttribute('text-anchor')).toBe('start');
    }
    // The bottom label rides above its tick — clear of the x tick row.
    expect(yTexts[0]!.getAttribute('dy')).toBe('-0.5em');
    expect(yTexts[1]!.getAttribute('dy')).toBe('0.32em');

    const xGroup = [...el.querySelectorAll('g')].find((g) =>
      (g.getAttribute('transform') ?? '').startsWith('translate(0,')
    );
    const textAtX = (xPx: number): Element | undefined =>
      [...xGroup!.querySelectorAll('.tick')].find((tick) => {
        const match = /^translate\(([^,]+),/.exec(tick.getAttribute('transform') ?? '');
        // d3 snaps ticks +0.5 px for crisp low-DPI lines — match within 1 px.
        return match !== null && Math.abs(Number(match[1]) - xPx) < 1;
      });

    // Pan so a grid tick lands 10 px from the left edge: its label flips to
    // start (inward) while the interior stays centered on the tick. Second
    // pan mirrors it at the right edge (end anchor).
    view.applyWindow({ from: T0 + 3 * HOUR + 36 * MINUTE, to: T0 + 27 * HOUR + 36 * MINUTE });
    expect(textAtX(10)?.querySelector('text')?.getAttribute('text-anchor')).toBe('start');
    expect(textAtX(110)?.querySelector('text')?.getAttribute('text-anchor')).toBe('middle');
    view.applyWindow({ from: T0 + 24 * MINUTE, to: T0 + 24 * HOUR + 24 * MINUTE });
    expect(textAtX(590)?.querySelector('text')?.getAttribute('text-anchor')).toBe('end');
    expect(textAtX(490)?.querySelector('text')?.getAttribute('text-anchor')).toBe('middle');

    view.dispose();
    el.remove();
  });

  it('thins the y ladder to the min-gap floor on short plots', () => {
    const el = mount();
    Object.defineProperty(el, 'clientHeight', { value: 150, configurable: true });
    const view = createChart(el, () => {});
    view.setSpec(buildBsocSpec(data([]), BOUNDS, BOUNDS, NOW, WIDTH));
    const yGroup = [...el.querySelectorAll('svg g')].find(
      (g) => g.getAttribute('transform') === 'translate(0,0)'
    );
    expect(yGroup).toBeTruthy();
    const labels = [...yGroup!.querySelectorAll('.tick text')].map((t) => t.textContent);
    // 150 px box → 108 px plot; the 25%-step ladder would sit 27 px apart —
    // thinned to the outer pair + the midpoint (54 px apart).
    expect(labels).toEqual(['0%', '50%', '100%']);

    view.dispose();
    el.remove();
  });

  it('keeps the new window edges labeled across pans without a spec rebuild', () => {
    const el = mount();
    const view = createChart(el, () => {});
    // Loaded bounds span 3 days around the visible middle day — the tick
    // positions bake over the bounds; the live window slices them per draw.
    const bounds: TimeWindow = { from: T0, to: T0 + 3 * DAY };
    const visible: TimeWindow = { from: T0 + DAY, to: T0 + 2 * DAY };
    const spec = buildBsocSpec({ ...data([]), bounds }, visible, bounds, NOW, WIDTH);
    view.setSpec(spec);
    const baked = spec.xTicks.map((t) => t.ts);
    expect(baked.some((t) => t < visible.from || t > visible.to)).toBe(true);

    const xTexts = (): number =>
      [...el.querySelectorAll('g.tick text')].filter((t) => {
        const axis = t.parentElement?.parentElement?.getAttribute('transform') ?? '';
        // The x axis is translate(0,bottom); the y axis is translate(0,0).
        return axis.startsWith('translate(0,') && axis !== 'translate(0,0)';
      }).length;

    // Pan to the last loaded day — no setSpec in between (Then rebuilds
    // debounced). Ticks must already sit at both new edges.
    const panned: TimeWindow = { from: T0 + 2 * DAY, to: T0 + 3 * DAY };
    view.applyWindow(panned);
    const shown = xTicksInWindow(baked, panned, WIDTH);
    expect(shown.length).toBeGreaterThan(0);
    expect(xTexts()).toBe(shown.length);
    expect(shown[0]! - panned.from).toBeLessThanOrEqual(5 * HOUR);
    expect(panned.to - shown[shown.length - 1]!).toBeLessThanOrEqual(5 * HOUR);

    // Beyond the loaded bounds there is nothing to label (and no data either).
    view.applyWindow({ from: T0 + 4 * DAY, to: T0 + 5 * DAY });
    expect(xTexts()).toBe(0);
    view.dispose();
    el.remove();
  });

  it('re-renders at the new size on resize', () => {
    const el = mount();
    Object.defineProperty(el, 'clientWidth', { value: 900, configurable: true });
    const view = createChart(el, () => {});
    view.setSpec(buildBsocSpec(data([]), BOUNDS, BOUNDS, NOW, WIDTH));
    expect(el.querySelector('svg')?.getAttribute('width')).toBe('900');
    Object.defineProperty(el, 'clientWidth', { value: 700, configurable: true });
    view.resize();
    expect(el.querySelector('svg')?.getAttribute('width')).toBe('700');
    view.dispose();
    el.remove();
  });

  it('applies an animateTo target at once when duration is 0', () => {
    const el = mount();
    const sink = vi.fn();
    const view = createChart(el, sink);
    view.setSpec(buildBsocSpec(data([]), BOUNDS, BOUNDS, NOW, WIDTH));
    const target: TimeWindow = { from: T0 + 6 * HOUR, to: T0 + 18 * HOUR };
    view.animateTo(target, 0);
    expect(sink).toHaveBeenCalledWith(target);
    expect(view.pixelToTs(PLOT_LEFT)).toBeCloseTo(target.from, 2);
    view.dispose();
    el.remove();
  });

  it('dispose removes every node and stops callbacks', () => {
    const el = mount();
    const windowSink = vi.fn();
    const pointerSpy = vi.fn();
    const view = createChart(el, windowSink);
    view.setSpec(buildBsocSpec(data([]), BOUNDS, BOUNDS, NOW, WIDTH));
    view.onPointerMove(pointerSpy);
    el.dispatchEvent(new MouseEvent('mousemove', { clientX: 120, bubbles: true }));
    expect(pointerSpy).toHaveBeenCalledTimes(1);
    view.dispose();
    expect(el.querySelector('svg')).toBeNull();
    expect(el.querySelector('div[aria-hidden]')).toBeNull(); // rule + dots
    el.dispatchEvent(new MouseEvent('mousemove', { clientX: 120, bubbles: true }));
    expect(pointerSpy).toHaveBeenCalledTimes(1); // element listener gone
    // The window-level drag listeners are gone too: a fresh press + move
    // must not reach the window sink.
    el.dispatchEvent(
      new MouseEvent('mousedown', { clientX: 120, button: 0, buttons: 1, bubbles: true })
    );
    window.dispatchEvent(
      new MouseEvent('mousemove', { clientX: 200, buttons: 1, bubbles: true })
    );
    expect(windowSink).not.toHaveBeenCalled();
    el.remove();
  });

  it('anchors the loading spinner to the loading window and hides it on null', () => {
    const el = mount();
    const view = createChart(el, () => {});
    view.setSpec(buildBsocSpec(data([]), BOUNDS, BOUNDS, NOW, WIDTH));
    const spinner = el.querySelector<HTMLDivElement>(`div.${SPINNER_CLASS}`);
    expect(spinner).not.toBeNull();
    expect(spinner!.getAttribute('aria-hidden')).toBe('true');
    expect(spinner!.style.pointerEvents).toBe('none');
    expect(spinner!.style.display).toBe('none'); // hidden until a fetch is in flight
    view.setLoadingWindow({ from: T0 + 6 * HOUR, to: T0 + 18 * HOUR });
    expect(spinner!.style.display).toBe('block');
    // Midpoint T0+12h of the 0–24 h window → x = 0.5 × 600 (full-bleed);
    // y(50) = plot center of the 600×300 fallback box; −9 centers the 18 px
    // CSS box.
    expect(spinner!.style.left).toBe(`${0.5 * 600 - 9}px`);
    expect(spinner!.style.top).toBe(`${16 + (300 - 16 - 26) / 2 - 9}px`);
    view.setLoadingWindow(null);
    expect(spinner!.style.display).toBe('none');
    view.dispose();
    expect(el.querySelector(`div.${SPINNER_CLASS}`)).toBeNull();
    el.remove();
  });

  it('moves the spinner with the window but never resizes it', () => {
    const el = mount();
    const view = createChart(el, () => {});
    view.setSpec(buildBsocSpec(data([]), BOUNDS, BOUNDS, NOW, WIDTH));
    view.setLoadingWindow({ from: T0 + 6 * HOUR, to: T0 + 18 * HOUR });
    const spinner = el.querySelector<HTMLDivElement>(`div.${SPINNER_CLASS}`)!;
    const before = spinner.style.left;
    // Pan to [0, 12 h]: the loading midpoint (12 h) now maps to the right edge.
    view.applyWindow({ from: T0, to: T0 + 12 * HOUR });
    expect(spinner.style.left).toBe(`${600 - 9}px`);
    expect(spinner.style.left).not.toBe(before);
    // Size is CSS-class-held — never written inline, so it cannot zoom.
    expect(spinner.style.width).toBe('');
    view.dispose();
    el.remove();
  });
});
