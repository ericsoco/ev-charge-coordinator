/**
 * System-monitor spec: symmetric bipolar domain over shown
 * series' visible points, gap breaks, visibility, adaptive kWh labels, shared x ticks,
 * and the readout helpers. Pure — no DOM.
 */
import { describe, expect, it } from 'vitest';
import type { SeriesResult, WeatherHour } from '../../src/api/types';
import {
  formatXTick,
  isSignificantXTick,
  spanOf,
  xTickStepMs,
  xTicksMs,
  type TimeWindow,
} from '../src/pages/bsocChart';
import {
  BATTERY_COLOR,
  buildSysSpec,
  formatKwh,
  formatKwhReadout,
  GRID_COLOR,
  HOME_LOAD_COLOR,
  newestSysTs,
  SOLAR_COLOR,
  SYS_SERIES_KEYS,
  sysReadoutAt,
  weatherHoursInWindow,
  WEATHER_MAX_SPAN_MS,
  ZERO_LINE_COLOR,
  type SysData,
} from '../src/pages/sysChart';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const T0 = Date.UTC(2026, 10, 10, 0, 0, 0);
const BOUNDS: TimeWindow = { from: T0, to: T0 + 24 * HOUR };
const WIDTH = 600;

function series(points: Array<[number, number]>, bucketMs = 5 * MINUTE): SeriesResult {
  return {
    metric: 'solar',
    unit: 'kwh',
    aggregation: 'integrate',
    from: T0,
    to: T0 + 24 * HOUR,
    bucketMs,
    points,
  };
}

function data(overrides: Partial<SysData> = {}): SysData {
  return {
    solar: series([[T0 + HOUR, 3]]),
    gridImport: series([[T0 + HOUR, 1.2]]),
    batteryCharge: series([[T0 + HOUR, 0.8]]),
    batteryDischarge: series([[T0 + HOUR, 1.6]]),
    gridExport: series([[T0 + HOUR, 0.5]]),
    homeLoad: series([[T0 + HOUR, 2.4]]),
    bounds: BOUNDS,
    ...overrides,
  };
}

describe('formatKwh', () => {
  it('one decimal max below 10 — 0.5, 1.0, 1.2; whole above (zero is `0`, ASCII minus)', () => {
    expect(formatKwh(0)).toBe('0');
    expect(formatKwh(0.05)).toBe('0.1');
    expect(formatKwh(0.5)).toBe('0.5');
    expect(formatKwh(-0.75)).toBe('-0.8');
    expect(formatKwh(1.01)).toBe('1.0');
    expect(formatKwh(1.2)).toBe('1.2');
    expect(formatKwh(12)).toBe('12');
    expect(formatKwh(-42)).toBe('-42');
  });
});

describe('formatKwhReadout', () => {
  it('truncates to hundredths and drops trailing zeroes', () => {
    expect(formatKwhReadout(0.004)).toBe('0');
    expect(formatKwhReadout(0.019)).toBe('0.01');
    expect(formatKwhReadout(0.1)).toBe('0.1');
    expect(formatKwhReadout(12.345)).toBe('12.34');
    expect(formatKwhReadout(12)).toBe('12');
  });

  it('keeps exact hundredths through float noise; truncates toward zero below it', () => {
    // 0.29 × 100 lands at 28.999… in binary — must not eat the real hundredth.
    expect(formatKwhReadout(0.29)).toBe('0.29');
    expect(formatKwhReadout(2.35)).toBe('2.35');
    // Negatives truncate toward zero (magnitude truncated, sign kept);
    // sub-hundredths collapse to plain `0` (never `-0` or `-0.01`).
    expect(formatKwhReadout(-0.019)).toBe('-0.01');
    expect(formatKwhReadout(-1.2)).toBe('-1.2');
    expect(formatKwhReadout(-0.004)).toBe('0');
    expect(formatKwhReadout(0)).toBe('0');
  });
});

describe('buildSysSpec', () => {
  it('orders the series: into-system group first, then out-of-system', () => {
    // Drives both the chart's draw order and the legend's row order.
    expect(SYS_SERIES_KEYS).toEqual([
      'solar',
      'gridImport',
      'batteryCharge',
      'batteryDischarge',
      'gridExport',
      'homeLoad',
    ]);
  });

  it('carries kWh as a second-line unit on the outermost y ticks only', () => {
    const spec = buildSysSpec(data(), BOUNDS, BOUNDS, WIDTH);
    const ticks = spec.yTicks;
    expect(ticks.length).toBeGreaterThan(2);
    expect(ticks[0]?.unit).toBe('kWh');
    expect(ticks[ticks.length - 1]?.unit).toBe('kWh');
    expect(ticks.slice(1, -1).every((tick) => tick.unit === undefined)).toBe(true);
    // The value line stays unit-free — the view stacks the unit beneath it.
    expect(ticks.every((tick) => !tick.label.includes('kWh'))).toBe(true);
  });

  it('builds a symmetric domain around zero from the shown series', () => {
    const spec = buildSysSpec(data(), BOUNDS, BOUNDS, WIDTH);
    // Max |value| across series = 3 (solar); nice([-3, 3]) stays [-3, 3].
    expect(spec.yDomain).toEqual({ min: -3, max: 3 });
    expect(spec.yDomain.min).toBe(-Math.abs(spec.yDomain.max));
    expect(spec.yTicks.some((t) => t.value === 0 && t.label === '0')).toBe(true);
    expect(spec.yTicks.every((t) => t.label !== '')).toBe(true);
  });

  it('derives the domain from the visible window, not stale cached peaks', () => {
    // The session cache mixes bucket resolutions: a zoom-in refetches finer
    // buckets (smaller per-bucket kWh) while coarse peaks from an earlier
    // wide fetch stay loaded outside the fresh window. Only what the clip
    // can render may set the scale, or the axis pins to the stale peak and
    // the drawn data collapses into a slim band around the zero line.
    const visible: TimeWindow = { from: T0, to: T0 + 4 * HOUR };
    const mixed = data({
      solar: series([
        [T0 + HOUR, 3], // in view
        [T0 + 20 * HOUR, 50], // stale coarse peak, outside the view
      ]),
    });
    // Loaded bounds still see the peak — the domain is a visible-window property.
    expect(buildSysSpec(mixed, BOUNDS, BOUNDS, WIDTH).yDomain.max).toBeGreaterThanOrEqual(50);
    const spec = buildSysSpec(mixed, visible, BOUNDS, WIDTH);
    expect(spec.yDomain).toEqual({ min: -3, max: 3 });
    // Nothing in the window → the small symmetric fallback (same as empty data).
    const panned: TimeWindow = { from: T0 + 12 * HOUR, to: T0 + 16 * HOUR };
    expect(buildSysSpec(mixed, panned, BOUNDS, WIDTH).yDomain).toEqual({ min: -1, max: 1 });
  });

  it('renders into-system series above the zero line and out-of-system below', () => {
    const spec = buildSysSpec(data(), BOUNDS, BOUNDS, WIDTH);
    const at = (key: keyof typeof spec.series): number | null | undefined =>
      spec.series[key][0]?.[1];
    // Into the system: magnitudes keep their sign.
    expect(at('solar')).toBe(3);
    expect(at('gridImport')).toBe(1.2);
    expect(at('batteryCharge')).toBe(0.8);
    // Out of the system: the scene flips the magnitude negative.
    expect(at('batteryDischarge')).toBe(-1.6);
    expect(at('gridExport')).toBe(-0.5);
    expect(at('homeLoad')).toBe(-2.4);
  });

  it('excludes hidden groups from points AND the domain', () => {
    const bigSolar = data({ solar: series([[T0 + HOUR, 50]]) });
    const shownSpec = buildSysSpec(bigSolar, BOUNDS, BOUNDS, WIDTH);
    expect(shownSpec.yDomain.max).toBeGreaterThanOrEqual(50);
    const spec = buildSysSpec(bigSolar, BOUNDS, BOUNDS, WIDTH, {
      solar: false,
      grid: false,
      battery: true,
      homeLoad: true,
    });
    expect(spec.series.solar).toEqual([]);
    expect(spec.shown.solar).toBe(false);
    // A hidden group drops BOTH of its series — import/export together.
    expect(spec.series.gridImport).toEqual([]);
    expect(spec.series.gridExport).toEqual([]);
    expect(spec.series.batteryCharge).toHaveLength(1);
    // Remaining max |value| = 2.4 → domain far below solar's 50.
    expect(spec.yDomain.max).toBeLessThan(10);
  });

  it('breaks a series with nulls at gaps beyond 2.5 × bucket', () => {
    const gapped = data({
      solar: series(
        [
          [T0 + HOUR, 1],
          [T0 + HOUR + 20 * MINUTE, 2], // 20 min > 2.5 × 5 min
        ],
        5 * MINUTE
      ),
    });
    const spec = buildSysSpec(gapped, BOUNDS, BOUNDS, WIDTH);
    expect(spec.series.solar).toEqual([[T0 + HOUR, 1], null, [T0 + HOUR + 20 * MINUTE, 2]]);
    // A within-threshold gap stays connected.
    const tight = data({
      solar: series(
        [
          [T0 + HOUR, 1],
          [T0 + HOUR + 10 * MINUTE, 2], // 10 min < 12.5 min
        ],
        5 * MINUTE
      ),
    });
    expect(buildSysSpec(tight, BOUNDS, BOUNDS, WIDTH).series.solar).toHaveLength(2);
  });

  it('shares the BSoC calendar x ticks and the module colors', () => {
    const spec = buildSysSpec(data(), BOUNDS, BOUNDS, WIDTH);
    // Positions bake over the loaded bounds at the visible span's step — the
    // shared pipeline (its own rules are pinned in bsoc.test).
    const step = xTickStepMs(spanOf(BOUNDS), WIDTH);
    expect(spec.xTicks).toEqual(
      xTicksMs(BOUNDS, step).map((ts) => ({
        ts,
        label: formatXTick(ts),
        bold: isSignificantXTick(ts, step),
      }))
    );
    expect(spec.colors.solar).toBe(SOLAR_COLOR);
    // One color per group: import/export pair up, charge/discharge pair up.
    expect(spec.colors.gridImport).toBe(GRID_COLOR);
    expect(spec.colors.gridExport).toBe(GRID_COLOR);
    expect(spec.colors.batteryCharge).toBe(BATTERY_COLOR);
    expect(spec.colors.batteryDischarge).toBe(BATTERY_COLOR);
    expect(spec.colors.homeLoad).toBe(HOME_LOAD_COLOR);
    expect(spec.colors.zeroLine).toBe(ZERO_LINE_COLOR);
    expect(spec.window).toEqual({ visible: BOUNDS, domain: BOUNDS });
  });

  it('flags significant period-boundary x ticks for bolding (as the BSoC chart)', () => {
    const at = (y: number, mo: number, d: number, h = 0): number =>
      new Date(y, mo, d, h).getTime();
    // Sub-day grid (1.5 d at 800 px → the 4 h step): the window's midnights
    // bold, round-time labels never do (rule pinned in bsoc.test).
    // (Months are 0-based: 9 = October.)
    const visible = { from: at(2026, 9, 12, 0), to: at(2026, 9, 13, 12) };
    const spec = buildSysSpec({ ...data(), bounds: visible }, visible, visible, 800);
    expect(spec.xTicks.filter((t) => t.bold).map((t) => t.label)).toEqual([
      'Oct-12',
      'Oct-13',
    ]);
    expect(spec.xTicks.filter((t) => !t.bold).every((t) => /am|pm/.test(t.label))).toBe(true);
  });

  it('falls back to a small symmetric domain when every series is empty', () => {
    const spec = buildSysSpec(
      {
        solar: series([]),
        gridImport: series([]),
        batteryCharge: series([]),
        batteryDischarge: series([]),
        gridExport: series([]),
        homeLoad: series([]),
        bounds: BOUNDS,
      },
      BOUNDS,
      BOUNDS,
      WIDTH
    );
    expect(spec.yDomain).toEqual({ min: -1, max: 1 });
    expect(spec.xTicks.length).toBeGreaterThan(0);
  });

  it('gates the weather bar at a one-month span and passes the fetched hours through', () => {
    expect(WEATHER_MAX_SPAN_MS).toBe(30 * 24 * 60 * 60 * 1000);
    const hours = [
      { tsMs: T0 - HOUR, weatherCode: 1, isDay: 1, irradianceWm2: 10 }, // straddles the left edge
      { tsMs: T0 + HOUR, weatherCode: 0, isDay: 1, irradianceWm2: 100 },
      { tsMs: T0 + 12 * HOUR, weatherCode: 61, isDay: 0, irradianceWm2: null },
      { tsMs: T0 + 24 * HOUR, weatherCode: 2, isDay: 1, irradianceWm2: 200 }, // boundary stays in
      { tsMs: T0 + 24.5 * HOUR, weatherCode: 3, isDay: 1, irradianceWm2: 50 }, // straddles the right edge
      { tsMs: T0 + 40 * HOUR, weatherCode: 3, isDay: 1, irradianceWm2: 50 }, // beyond the window
    ];
    const visible = buildSysSpec(data(), BOUNDS, BOUNDS, WIDTH, undefined, {
      hours,
      visible: true,
    });
    expect(visible.weather?.visible).toBe(true);
    // The full fetched set is the render buffer (the view filters to the
    // live window at draw time) — same as the series' loaded points.
    expect(visible.weather?.hours.map((h) => h.tsMs)).toEqual(hours.map((h) => h.tsMs));

    const hidden = buildSysSpec(data(), BOUNDS, BOUNDS, WIDTH, undefined, {
      hours,
      visible: false,
    });
    expect(hidden.weather?.visible).toBe(false);
    expect(hidden.weather?.hours).toHaveLength(6);

    // No weather argument → nothing fetched yet.
    expect(buildSysSpec(data(), BOUNDS, BOUNDS, WIDTH).weather).toBeNull();
  });

  it('weatherHoursInWindow keeps the hour straddling each edge (+1 h margin)', () => {
    const hours = [
      { tsMs: T0 - HOUR, weatherCode: 1, isDay: 1, irradianceWm2: 10 }, // straddles the left edge
      { tsMs: T0 + HOUR, weatherCode: 0, isDay: 1, irradianceWm2: 100 },
      { tsMs: T0 + 12 * HOUR, weatherCode: 61, isDay: 0, irradianceWm2: null },
      { tsMs: T0 + 24 * HOUR, weatherCode: 2, isDay: 1, irradianceWm2: 200 }, // boundary stays in
      { tsMs: T0 + 24.5 * HOUR, weatherCode: 3, isDay: 1, irradianceWm2: 50 }, // straddles the right edge
      { tsMs: T0 + 40 * HOUR, weatherCode: 3, isDay: 1, irradianceWm2: 50 }, // beyond the margin
    ];
    expect(weatherHoursInWindow(hours, BOUNDS).map((h) => h.tsMs)).toEqual([
      T0 - HOUR,
      T0 + HOUR,
      T0 + 12 * HOUR,
      T0 + 24 * HOUR,
      T0 + 24.5 * HOUR,
    ]);
  });
});

describe('newestSysTs / sysReadoutAt', () => {
  it('newestSysTs is the max last-sample across the six series', () => {
    expect(newestSysTs(data())).toBe(T0 + HOUR);
    expect(
      newestSysTs({
        solar: series([]),
        gridImport: series([]),
        batteryCharge: series([]),
        batteryDischarge: series([]),
        gridExport: series([]),
        homeLoad: series([[T0 + 2 * HOUR, -1]]),
        bounds: BOUNDS,
      })
    ).toBe(T0 + 2 * HOUR);
    expect(
      newestSysTs({
        solar: series([]),
        gridImport: series([]),
        batteryCharge: series([]),
        batteryDischarge: series([]),
        gridExport: series([]),
        homeLoad: series([]),
        bounds: BOUNDS,
      })
    ).toBeNull();
  });

  it('renders values at the cursor with kWh units, — when absent', () => {
    const d = data();
    const at = sysReadoutAt(d, T0 + HOUR);
    // Readout magnitudes stay unsigned — direction lives in the scene only.
    expect(at.solarLabel).toBe('3 kWh');
    expect(at.gridImportLabel).toBe('1.2 kWh');
    expect(at.batteryChargeLabel).toBe('0.8 kWh');
    expect(at.batteryDischargeLabel).toBe('1.6 kWh');
    expect(at.tsLabel).not.toBe('—');
    // Before the first sample: values — but the ts still formats.
    const before = sysReadoutAt(d, T0);
    expect(before.solarLabel).toBe('—');
    expect(before.tsLabel).not.toBe('—');
    // Null cursor: everything —.
    const none = sysReadoutAt(d, null);
    expect(none.tsLabel).toBe('—');
    expect(none.homeLoadLabel).toBe('—');
    expect(none.irradianceLabel).toBe('—');
  });
});

describe('sysReadoutAt irradiance', () => {
  // Hour rows with a deliberate gap — no hour covers [T0 + 1 h, T0 + 2 h).
  const hours: WeatherHour[] = [
    { tsMs: T0, weatherCode: 0, isDay: 1, irradianceWm2: 412.6 },
    { tsMs: T0 + 2 * HOUR, weatherCode: 1, isDay: 1, irradianceWm2: 250 },
    { tsMs: T0 + 3 * HOUR, weatherCode: 2, isDay: 1, irradianceWm2: null },
  ];

  it('samples the weather hour covering the timestamp, whole W/m²', () => {
    // Half an hour into the T0 hour; rounded to a whole W/m² (412.6 → 413).
    expect(sysReadoutAt(data(), T0 + 30 * MINUTE, hours).irradianceLabel).toBe('413 W/m²');
    // On the hour and at the end of the covering hour.
    expect(sysReadoutAt(data(), T0 + 2 * HOUR, hours).irradianceLabel).toBe('250 W/m²');
    expect(sysReadoutAt(data(), T0 + 2 * HOUR + 59 * MINUTE, hours).irradianceLabel).toBe('250 W/m²');
  });

  it('em-dash when no weather hour covers the timestamp', () => {
    // Inside the row gap: the T0 hour no longer covers this timestamp.
    expect(sysReadoutAt(data(), T0 + 90 * MINUTE, hours).irradianceLabel).toBe('—');
    // Before the first row / past the last row's hour.
    expect(sysReadoutAt(data(), T0 - MINUTE, hours).irradianceLabel).toBe('—');
    expect(sysReadoutAt(data(), T0 + 4 * HOUR + MINUTE, hours).irradianceLabel).toBe('—');
    // Covering hour exists but carries no irradiance value.
    expect(sysReadoutAt(data(), T0 + 3 * HOUR + MINUTE, hours).irradianceLabel).toBe('—');
    // No weather loaded (nothing fetched yet) or a null cursor.
    expect(sysReadoutAt(data(), T0 + 30 * MINUTE).irradianceLabel).toBe('—');
    expect(sysReadoutAt(data(), T0 + 30 * MINUTE, []).irradianceLabel).toBe('—');
    expect(sysReadoutAt(data(), null, hours).irradianceLabel).toBe('—');
  });
});
