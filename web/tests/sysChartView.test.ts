/**
 * System-monitor D3 view tests: the SVG scene renders from a real
 * spec — six area fills + edges around a centered zero line (into-system
 * above, out-of-system below), gap breaks, persistent cursor rule with
 * markers, window/pointer sinks, resize and dispose. No `getBBox`
 * anywhere (jsdom-safe by construction).
 */
import { describe, expect, it, vi } from 'vitest';
import type { SeriesResult } from '../../src/api/types';
import { createSysChart, AREA_FILL_OPACITY, WEATHER_STRIP_PX } from '../src/pages/sysChartView';
import {
  BOUNCE_FALLOFF_PX,
  BOUNCE_SETTLE_MS,
  MARGIN,
  FALLBACK_HEIGHT,
  bounceStretchMs,
} from '../src/pages/chartViewCore';
import { buildSysSpec, BATTERY_COLOR, GRID_COLOR, HOME_LOAD_COLOR, SOLAR_COLOR, type SysData } from '../src/pages/sysChart';
import { iconColor, iconStride, IRRADIANCE_FILL_ALPHA } from '../src/pages/weatherIcons';
import {
  AXIS_LABEL_COLOR,
  AXIS_LABEL_MUTED_COLOR,
  AXIS_LABEL_STRONG_COLOR,
  xTicksInWindow,
  type TimeWindow,
} from '../src/pages/bsocChart';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 10, 10, 0, 0, 0);
const BOUNDS: TimeWindow = { from: T0, to: T0 + DAY };
/** jsdom has no layout — the view falls back to 600 px wide (FALLBACK_*). */
const WIDTH = 600;
/** Full-bleed x: the plot starts at the svg edge (y labels live inside). */
const PLOT_LEFT = 0;
/** Fallback height 300 → plot top 16 + 24 px weather strip, bottom 274 →
 * the symmetric zero line sits at the data region's center, 157. */
const ZERO_Y = 157;

function series(points: Array<[number, number]>): SeriesResult {
  return {
    metric: 'solar',
    unit: 'kwh',
    aggregation: 'integrate',
    from: T0,
    to: T0 + DAY,
    bucketMs: 5 * MINUTE,
    points,
  };
}

function data(overrides: Partial<SysData> = {}): SysData {
  return {
    solar: series([
      [T0 + HOUR, 3],
      [T0 + 2 * HOUR, 2],
    ]),
    gridImport: series([[T0 + HOUR, 1.2]]),
    batteryCharge: series([[T0 + HOUR, 0.8]]),
    batteryDischarge: series([[T0 + HOUR, 1.6]]),
    gridExport: series([[T0 + HOUR, 0.5]]),
    homeLoad: series([[T0 + HOUR, 2.4]]),
    bounds: BOUNDS,
    ...overrides,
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

/** All `y` coordinates in a path `d` (the edge paths are M/L pairs). */
function ys(d: string | null | undefined): number[] {
  return [...(d ?? '').matchAll(/[ML][\d.-]+,([\d.-]+)/g)].map((m) => Number(m[1]));
}

describe('sys chart view (SysChartHandle)', () => {
  it('renders six area fills, edges, and a centered zero line', () => {
    const el = mount();
    const view = createSysChart(el, () => {});
    view.setSpec(buildSysSpec(data(), BOUNDS, BOUNDS, WIDTH));
    const svg = el.querySelector('svg');
    expect(svg).not.toBeNull();

    const fills = [...svg!.querySelectorAll('path.area')];
    expect(fills).toHaveLength(6);
    for (const fill of fills) {
      expect((fill.getAttribute('d') ?? '').length).toBeGreaterThan(0);
      // Fills paint through their per-series alpha ramp, not a flat color.
      expect(fill.getAttribute('fill')).toMatch(/^url\(#[^)]+\)$/);
    }
    expect(svg!.querySelectorAll('path.area-edge')).toHaveLength(6);

    // Zero line: full plot width, dead center of the symmetric domain.
    const zero = svg!.querySelector('path.zero-line');
    expect(zero?.getAttribute('d')).toBe(`M${PLOT_LEFT},${ZERO_Y}L${WIDTH},${ZERO_Y}`);
    expect(zero?.getAttribute('stroke')).toBe('#9aa0a6');

    const tickTexts = [...svg!.querySelectorAll('g.tick text')];
    expect(tickTexts.length).toBeGreaterThan(0);
    view.dispose();
    el.remove();
  });

  it('ramps fill alpha from the chart extreme to the centerline, vertical', () => {
    const el = mount();
    const view = createSysChart(el, () => {});
    view.setSpec(buildSysSpec(data(), BOUNDS, BOUNDS, WIDTH));
    const svg = el.querySelector('svg')!;
    const gradientOf = (key: string): SVGLinearGradientElement =>
      svg.querySelector(`linearGradient[id$="-${key}"]`) as SVGLinearGradientElement;
    const stops = (key: string): Element[] => [...gradientOf(key).querySelectorAll('stop')];

    // Above the centerline: box from the shown peak (solar 3 → dataTop)
    // down to the zero line, dark at the peak, clear at the centerline.
    const solar = gradientOf('solar');
    expect(solar.getAttribute('gradientUnits')).toBe('userSpaceOnUse');
    expect(solar.getAttribute('x1')).toBe('0');
    expect(solar.getAttribute('x2')).toBe('0'); // vertical — never angled
    expect(Number(solar.getAttribute('y1'))).toBeCloseTo(MARGIN.top + WEATHER_STRIP_PX);
    expect(Number(solar.getAttribute('y2'))).toBeCloseTo(ZERO_Y);
    expect(stops('solar')[0]?.getAttribute('stop-opacity')).toBe(String(AREA_FILL_OPACITY));
    expect(stops('solar')[0]?.getAttribute('stop-color')).toBe(SOLAR_COLOR);
    expect(stops('solar')[1]?.getAttribute('stop-opacity')).toBe('0');
    expect(stops('solar')[1]?.getAttribute('stop-color')).toBe(SOLAR_COLOR);

    // Below the centerline the ramp reflects: clear at zero, darkest at the
    // trough (home load −2.4 → its y pixel), same box for every below series.
    const home = gradientOf('homeLoad');
    expect(Number(home.getAttribute('y1'))).toBeCloseTo(ZERO_Y);
    expect(Number(home.getAttribute('y2'))).toBeCloseTo(250.6, 5);
    expect(stops('homeLoad')[0]?.getAttribute('stop-opacity')).toBe('0');
    expect(stops('homeLoad')[1]?.getAttribute('stop-opacity')).toBe(
      String(AREA_FILL_OPACITY)
    );
    expect(stops('homeLoad')[1]?.getAttribute('stop-color')).toBe(HOME_LOAD_COLOR);

    // Group colors pair up through the ramps.
    expect(stops('gridImport')[0]?.getAttribute('stop-color')).toBe(GRID_COLOR);
    expect(stops('gridExport')[1]?.getAttribute('stop-color')).toBe(GRID_COLOR);
    expect(stops('batteryCharge')[0]?.getAttribute('stop-color')).toBe(BATTERY_COLOR);
    view.dispose();
    el.remove();
  });

  it('stacks kWh as a second, right-aligned line under the outer y ticks', () => {
    const el = mount();
    const view = createSysChart(el, () => {});
    view.setSpec(buildSysSpec(data(), BOUNDS, BOUNDS, WIDTH));
    const unitLines = [...el.querySelectorAll('g.tick text tspan')];
    // Top + bottom y ticks only; the x-axis dates never carry a unit.
    expect(unitLines).toHaveLength(2);
    expect(unitLines[0]?.textContent).toBe('kWh');
    expect(unitLines[1]?.textContent).toBe('kWh');
    // Same x as the value line above (the inside-plot y-label inset), so both
    // lines start together; dy drops it one line down.
    expect(unitLines[0]?.getAttribute('x')).toBe('5.5');
    expect(unitLines[0]?.getAttribute('dy')).toBe('1.15em');
    view.dispose();
    el.remove();
  });

  it('overlays Energy added / Energy used corner labels in scheme-aware low-contrast ink', () => {
    const el = mount();
    const view = createSysChart(el, () => {});
    view.setSpec(buildSysSpec(data(), BOUNDS, BOUNDS, WIDTH));
    const corners = [...el.querySelectorAll('text.corner-label')];
    expect(corners).toHaveLength(2);
    expect(corners[0]?.textContent).toBe('Energy added');
    expect(corners[1]?.textContent).toBe('Energy used');
    // Top sits just under the reserved weather strip; bottom just above the
    // axis. Both hug the right inset (anchored inward) so they clear the
    // inside-left y tick labels.
    expect(corners[0]?.getAttribute('x')).toBe(String(WIDTH - 6));
    expect(corners[0]?.getAttribute('text-anchor')).toBe('end');
    expect(corners[0]?.getAttribute('y')).toBe(String(MARGIN.top + WEATHER_STRIP_PX + 14));
    expect(corners[1]?.getAttribute('x')).toBe(String(WIDTH - 6));
    expect(corners[1]?.getAttribute('text-anchor')).toBe('end');
    expect(corners[1]?.getAttribute('y')).toBe(String(FALLBACK_HEIGHT - MARGIN.bottom - 6));
    // #a0a0a0 on light surfaces, the inverted value on dark — same contrast.
    expect(corners[0]?.getAttribute('style')).toBe('fill: light-dark(#a0a0a0, #5f5f5f)');
    expect(corners[1]?.getAttribute('style')).toBe('fill: light-dark(#a0a0a0, #5f5f5f)');
    expect(corners[0]?.getAttribute('font-size')).toBe('11px');
    view.dispose();
    el.remove();
  });

  it('bolds significant period-boundary x ticks: mark + label (as the BSoC chart)', () => {
    const el = mount();
    const view = createSysChart(el, () => {});
    const localAt = (y: number, mo: number, d: number, h = 0): number =>
      new Date(y, mo, d, h).getTime();
    // 8 d on 800 px → the 1-day step; the window holds Oct 1 (a month
    // start, months are 0-based: 8 = September) plus ordinary days, well
    // clear of the edge margins. Bounds cover the window so the bake spans it.
    const visible = { from: localAt(2026, 8, 24, 6), to: localAt(2026, 9, 2, 6) };
    view.setSpec(buildSysSpec({ ...data(), bounds: visible }, visible, visible, 800));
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

  it('places into-system series above the zero line and out-of-system below', () => {
    const el = mount();
    const view = createSysChart(el, () => {});
    view.setSpec(buildSysSpec(data(), BOUNDS, BOUNDS, WIDTH));
    const svg = el.querySelector('svg');
    const edgeYs = (key: string): number[] =>
      ys(svg!.querySelector(`path.area-edge-${key}`)?.getAttribute('d'));
    for (const key of ['solar', 'gridImport', 'batteryCharge']) {
      const points = edgeYs(key);
      expect(points.length).toBeGreaterThan(0);
      expect(points.every((y) => y < ZERO_Y)).toBe(true);
    }
    for (const key of ['batteryDischarge', 'gridExport', 'homeLoad']) {
      const points = edgeYs(key);
      expect(points.length).toBeGreaterThan(0);
      expect(points.every((y) => y > ZERO_Y)).toBe(true);
    }
    view.dispose();
    el.remove();
  });

  it('splits a gapped series into subpaths (null break)', () => {
    const el = mount();
    const view = createSysChart(el, () => {});
    const gapped = data({
      solar: series([
        [T0 + HOUR, 1],
        [T0 + HOUR + 20 * MINUTE, 2], // 20 min > 2.5 × 5 min bucket
      ]),
    });
    view.setSpec(buildSysSpec(gapped, BOUNDS, BOUNDS, WIDTH));
    const d =
      el.querySelector('svg')!.querySelector('path.area-edge-solar')?.getAttribute('d') ?? '';
    expect((d.match(/M/g) ?? []).length).toBe(2);
    view.dispose();
    el.remove();
  });

  it('keeps the cursor rule through release and leave; a press clears or re-anchors', () => {
    const el = mount();
    const view = createSysChart(el, () => {});
    view.setSpec(buildSysSpec(data(), BOUNDS, BOUNDS, WIDTH));
    // First aria-hidden overlay = the rule (appended before the dots/spinner).
    const rule = el.querySelector<HTMLDivElement>('div[aria-hidden]');
    expect(rule).not.toBeNull();
    expect(rule!.style.display).toBe('none');
    el.dispatchEvent(
      new MouseEvent('mousedown', { clientX: 120, button: 0, buttons: 1, bubbles: true })
    );
    expect(rule!.style.display).toBe('block');
    expect(rule!.style.left).toBe('120px');
    // Release + leave keep the rule at its last anchor (only the readout
    // falls back to the newest sample on leave).
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    el.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    expect(rule!.style.display).toBe('block');
    expect(rule!.style.left).toBe('120px');
    // A press outside every chart clears it.
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(rule!.style.display).toBe('none');
    view.dispose();
    el.remove();
  });

  it('applyWindow fires the sink; pixelToTs round-trips the x scale', () => {
    const el = mount();
    const sink = vi.fn();
    const view = createSysChart(el, sink);
    view.setSpec(buildSysSpec(data(), BOUNDS, BOUNDS, WIDTH));
    const win: TimeWindow = { from: T0 + HOUR, to: T0 + 3 * HOUR };
    view.applyWindow(win);
    expect(sink).toHaveBeenCalledWith(win);
    // The spec's window rides along: the x scale now spans the new window.
    const mid = view.pixelToTs(WIDTH / 2);
    expect(mid).toBeCloseTo((win.from + win.to) / 2, -3);
    expect(view.width()).toBe(WIDTH);
    view.dispose();
    el.remove();
  });

  it('rubber-bands past the domain edge on a touch pan and springs back (as the BSoC chart)', () => {
    const el = mount();
    const sink = vi.fn();
    const view = createSysChart(el, sink);
    // Parked at the right domain edge.
    const visible: TimeWindow = { from: T0 + 12 * HOUR, to: T0 + 24 * HOUR };
    view.setSpec(buildSysSpec(data(), visible, BOUNDS, WIDTH));
    vi.useFakeTimers({
      toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'],
    });
    try {
      el.dispatchEvent(touch('touchstart', [{ clientX: 300, clientY: 100 }]));
      sink.mockClear();
      // Touch drags run grab-the-chart: drag LEFT pushes the window FORWARD,
      // past the right edge — resisted by the decaying give, never at full speed.
      el.dispatchEvent(touch('touchmove', [{ clientX: 270, clientY: 100 }]));
      el.dispatchEvent(touch('touchmove', [{ clientX: 240, clientY: 100 }]));
      const stretched = sink.mock.calls.at(-1)![0] as TimeWindow;
      const delta = 2 * (30 / WIDTH) * (12 * HOUR); // one 30 px move at TOUCH_PAN_RATE
      // Same composition as the BSoC chart: second push resumed from the first hang.
      const fallMs = ((12 * HOUR) / WIDTH) * BOUNCE_FALLOFF_PX;
      const hang = bounceStretchMs(bounceStretchMs(0, delta, fallMs), delta, fallMs);
      expect(stretched.to).toBeCloseTo(visible.to + hang, 6);
      expect(stretched.to - stretched.from).toBeCloseTo(12 * HOUR, 6);
      // Release: the stretch eases back and lands exactly on the edge.
      el.dispatchEvent(touch('touchend', []));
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

  it('resize re-renders and dispose tears the whole scene down', () => {
    const el = mount();
    const view = createSysChart(el, () => {});
    view.setSpec(buildSysSpec(data(), BOUNDS, BOUNDS, WIDTH));
    expect(el.querySelector('svg')).not.toBeNull();
    view.resize();
    expect(el.querySelector('svg')).not.toBeNull();
    view.dispose();
    expect(el.querySelector('svg')).toBeNull();
    expect(el.querySelector('div[aria-hidden]')).toBeNull(); // rule + dots + spinner
    el.remove();
  });

  it('renders the weather strip: ramp rects, thinned icons, gate class', () => {
    const el = mount();
    const view = createSysChart(el, () => {});
    const hours = Array.from({ length: 25 }, (_, i) => ({
      tsMs: BOUNDS.from + i * HOUR, // boundary hour at BOUNDS.to stays in
      weatherCode: i % 4 < 2 ? 0 : 61, // alternates across kept hours → both glyphs
      isDay: 1,
      irradianceWm2: 400,
    }));
    view.setSpec(
      buildSysSpec(data(), BOUNDS, BOUNDS, WIDTH, undefined, { hours, visible: true })
    );

    const bar = el.querySelector('.weather-bar');
    expect(bar).not.toBeNull();
    expect(bar!.getAttribute('aria-hidden')).toBe('true');
    expect(bar!.classList.contains('weather-hidden')).toBe(false);

    const rects = [...bar!.querySelectorAll('rect')];
    expect(rects).toHaveLength(25);
    expect(rects[0].getAttribute('fill')).toMatch(/^#[0-9a-f]{6}$/);
    expect(rects[0].getAttribute('fill-opacity')).toBe(String(IRRADIANCE_FILL_ALPHA));
    expect(rects[0].getAttribute('y')).toBe(String(MARGIN.top));
    expect(rects[0].getAttribute('height')).toBe(String(WEATHER_STRIP_PX));

    // Top + bottom rules frame the strip in the axis-tick color.
    const edges = [...bar!.querySelectorAll('line.weather-edge')];
    expect(edges).toHaveLength(2);
    expect(edges[0].getAttribute('y1')).toBe(String(MARGIN.top));
    expect(edges[0].getAttribute('y2')).toBe(String(MARGIN.top));
    expect(edges[1].getAttribute('y1')).toBe(String(MARGIN.top + WEATHER_STRIP_PX));
    expect(edges[1].getAttribute('y2')).toBe(String(MARGIN.top + WEATHER_STRIP_PX));
    expect(edges[0].getAttribute('x1')).toBe(String(MARGIN.left));
    expect(edges[0].getAttribute('x2')).toBe(String(WIDTH - MARGIN.right));
    expect(edges.every((edge) => edge.getAttribute('stroke') === AXIS_LABEL_COLOR)).toBe(true);

    const stride = iconStride(WIDTH / 24); // hour width on the full-bleed axis
    const kept = hours.filter((hour) => Math.floor(hour.tsMs / HOUR) % stride === 0);
    const texts = [...bar!.querySelectorAll('text')];
    expect(texts).toHaveLength(kept.length);
    expect(texts.length).toBeGreaterThan(0);
    // Text is the weather-icons font glyph char: code 0 day → wi-day-clear's
    // glyph (the font's wi-day-sunny), code 61 day → wi-day-sprinkle.
    const glyphByCode = new Map([
      [0, '\uf00d'],
      [61, '\uf00b'],
    ]);
    expect(texts.map((t) => t.textContent)).toEqual(
      kept.map((h) => glyphByCode.get(h.weatherCode))
    );
    expect(texts.every((t) => t.classList.contains('wi-glyph'))).toBe(true);
    // Each glyph carries its per-scheme contrast ink inline (400 W/m² →
    // black on the light surface, white on the dark).
    expect(texts.every((t) => t.getAttribute('style') === `fill: ${iconColor(400)}`)).toBe(true);

    // Past the gate: same geometry, faded via the hidden class.
    view.setSpec(
      buildSysSpec(data(), BOUNDS, BOUNDS, WIDTH, undefined, { hours, visible: false })
    );
    expect(el.querySelector('.weather-bar')!.classList.contains('weather-hidden')).toBe(true);
    expect(el.querySelectorAll('.weather-bar rect')).toHaveLength(25);

    view.dispose();
    expect(el.querySelector('.weather-bar')).toBeNull();
    el.remove();
  });

  it('inks glyphs per hour background; gap hours keep the theme color', () => {
    const el = mount();
    const view = createSysChart(el, () => {});
    // 12 h at the 600 px fallback width → hour ≥ 40 px → stride 1 (no thinning).
    const win: TimeWindow = { from: T0, to: T0 + 12 * HOUR };
    const hours = Array.from({ length: 12 }, (_, i) => ({
      tsMs: T0 + i * HOUR,
      weatherCode: 0,
      isDay: 1,
      irradianceWm2: i === 0 ? null : i === 1 ? 0 : i === 2 ? 300 : 800,
    }));
    view.setSpec(buildSysSpec(data(), win, win, WIDTH, undefined, { hours, visible: true }));

    const texts = [...el.querySelectorAll('.weather-bar text')];
    expect(texts).toHaveLength(hours.length);
    expect(texts.map((t) => t.getAttribute('style'))).toEqual(
      hours.map((h) => {
        const color = iconColor(h.irradianceWm2);
        return color === null ? null : `fill: ${color}`;
      })
    );
    expect(texts[0].getAttribute('style')).toBeNull(); // gap hour → theme color
    // Per-scheme ink at the shared fill alpha: light scheme → black,
    // dark scheme → white (the contrast sweep lives in weatherIcons.test).
    expect(texts[1].getAttribute('style')).toBe('fill: light-dark(#000000, #ffffff)'); // night
    expect(texts[2].getAttribute('style')).toBe('fill: light-dark(#000000, #ffffff)'); // mid
    expect(texts[3].getAttribute('style')).toBe('fill: light-dark(#000000, #ffffff)'); // full sun

    view.dispose();
    el.remove();
  });

  it('drops weather icons once a glyph no longer fits its irradiance rect', () => {
    const el = mount();
    const view = createSysChart(el, () => {});
    const hours = Array.from({ length: 49 }, (_, i) => ({
      tsMs: T0 + i * HOUR,
      weatherCode: 0,
      isDay: 1,
      irradianceWm2: 400,
    }));
    // 48 h across the 600 px fallback width → 12.5 px rects, under the
    // glyph width: the rects (and the frame) paint, no icons.
    const wide: TimeWindow = { from: T0, to: T0 + 48 * HOUR };
    view.setSpec(buildSysSpec(data(), wide, wide, WIDTH, undefined, { hours, visible: true }));
    expect(el.querySelectorAll('.weather-bar rect').length).toBeGreaterThan(0);
    expect(el.querySelectorAll('.weather-bar text')).toHaveLength(0);

    // Zoomed back to 24 h (25 px rects ≥ the glyph width): icons return.
    const narrow: TimeWindow = { from: T0, to: T0 + 24 * HOUR };
    view.setSpec(buildSysSpec(data(), narrow, narrow, WIDTH, undefined, { hours, visible: true }));
    expect(el.querySelectorAll('.weather-bar text').length).toBeGreaterThan(0);

    view.dispose();
    el.remove();
  });

  it('thins the y ladder to the min-gap floor on short plots (zero tick anchored)', () => {
    const el = mount();
    Object.defineProperty(el, 'clientHeight', { value: 200, configurable: true });
    const view = createSysChart(el, () => {});
    view.setSpec(buildSysSpec(data(), BOUNDS, BOUNDS, WIDTH));
    const yGroup = [...el.querySelectorAll('svg g')].find(
      (g) => g.getAttribute('transform') === 'translate(0,0)'
    );
    expect(yGroup).toBeTruthy();
    const yTexts = (): Element[] => [...yGroup!.querySelectorAll('.tick text')];
    // 200 px box → 134 px plot (16 top + 24 strip + 26 bottom); the seven
    // ticks of the ±3 domain would sit 22 px apart — thinned to the outer
    // pair + the zero anchor (67 px apart).
    expect(yTexts().map((t) => t.childNodes[0]?.textContent)).toEqual(['-3.0', '0', '3.0']);
    // Outer blocks shift off their tick (kept count, not the spec's), the
    // middle centers on its tick.
    expect(yTexts().map((t) => t.getAttribute('dy'))).toEqual(['-1.65em', '0.32em', '1.02em']);

    // Tall enough (360 px → 294 px plot, 49 px gaps): the full ladder renders.
    Object.defineProperty(el, 'clientHeight', { value: 360, configurable: true });
    view.setSpec(buildSysSpec(data(), BOUNDS, BOUNDS, WIDTH));
    expect(yTexts()).toHaveLength(7);

    view.dispose();
    el.remove();
  });

  it('keeps x ticks at the new window edges across pans (no spec rebuild)', () => {
    const el = mount();
    const view = createSysChart(el, () => {});
    // Loaded bounds span 3 days around the visible middle day; the baked tick
    // positions cover the bounds and the view slices them per draw.
    const bounds: TimeWindow = { from: T0, to: T0 + 3 * DAY };
    const visible: TimeWindow = { from: T0 + DAY, to: T0 + 2 * DAY };
    const spec = buildSysSpec({ ...data(), bounds }, visible, bounds, WIDTH);
    view.setSpec(spec);
    const xTexts = (): Element[] => {
      const xGroup = [...el.querySelectorAll('svg g')].find((g) =>
        (g.getAttribute('transform') ?? '').startsWith('translate(0,')
      );
      return [...(xGroup?.querySelectorAll('.tick text') ?? [])];
    };
    const panned: TimeWindow = { from: T0 + 2 * DAY, to: T0 + 3 * DAY };
    view.applyWindow(panned);
    const shown = xTicksInWindow(
      spec.xTicks.map((t) => t.ts),
      panned,
      WIDTH
    );
    expect(shown.length).toBeGreaterThan(0);
    expect(xTexts()).toHaveLength(shown.length);
    expect(shown[0]! - panned.from).toBeLessThanOrEqual(5 * HOUR);
    expect(panned.to - shown[shown.length - 1]!).toBeLessThanOrEqual(5 * HOUR);
    view.dispose();
    el.remove();
  });

  it('keeps painting loaded hours across pans (render buffer, no spec rebuild)', () => {
    const el = mount();
    const view = createSysChart(el, () => {});
    const hours = Array.from({ length: 73 }, (_, i) => ({
      tsMs: T0 + i * HOUR, // three days of loaded hours around a one-day window
      weatherCode: 0,
      isDay: 1,
      irradianceWm2: 400,
    }));
    const visible: TimeWindow = { from: T0, to: T0 + DAY };
    const domain: TimeWindow = { from: T0 - DAY, to: T0 + 3 * DAY };
    view.setSpec(buildSysSpec(data(), visible, domain, WIDTH, undefined, { hours, visible: true }));

    // Draw-time filter keeps the DOM to the visible slice (+1 h straddle):
    // T0 .. T0+25 h paints 26 rects, not all 73 loaded hours.
    expect(el.querySelectorAll('.weather-bar rect')).toHaveLength(26);

    // Pan right with no new spec — the bar keeps painting from the loaded
    // hours (the fetch-side preload alone never reaches the DOM otherwise).
    const panned: TimeWindow = { from: T0 + 2 * DAY, to: T0 + 3 * DAY };
    view.applyWindow(panned);
    expect(el.querySelectorAll('.weather-bar rect')).toHaveLength(26); // T0+47 .. T0+72 h

    // Icons thin on the same stride over the panned window.
    const stride = iconStride(WIDTH / 24); // hour width on the full-bleed axis
    const kept = hours.filter(
      (hour) =>
        hour.tsMs >= panned.from - HOUR &&
        hour.tsMs <= panned.to + HOUR &&
        Math.floor(hour.tsMs / HOUR) % stride === 0
    );
    expect(kept.length).toBeGreaterThan(0);
    expect(el.querySelectorAll('.weather-bar text')).toHaveLength(kept.length);

    view.dispose();
    el.remove();
  });
});
