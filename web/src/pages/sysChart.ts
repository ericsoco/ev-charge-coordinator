/**
 * Pure chart logic for the Then tab's system-monitor chart:
 * the bipolar kWh scene + readout helpers. No DOM here (d3-scale's `nice`
 * is pure), so the rules — symmetric domain over shown series, gap breaks,
 * visibility, adaptive kWh labels — are unit-testable. Window/gesture math
 * and x-tick derivation stay shared in bsocChart.ts.
 */
import { scaleLinear } from 'd3-scale';
import type { SeriesResult, WeatherHour } from '../../../src/api/types';
import {
  EV_GAP_RATIO,
  formatReadoutTs,
  formatXTick,
  sampleAtOrBefore,
  xTicksMs,
  type BsocPoint,
  type TimeWindow,
} from './bsocChart';

/** The four area series: two above the zero line, two below. */
export type SysSeriesKey = 'solar' | 'gridExport' | 'gridImport' | 'homeLoad';

export const SYS_SERIES_KEYS: readonly SysSeriesKey[] = [
  'solar',
  'gridExport',
  'gridImport',
  'homeLoad',
] as const;

export interface SysData {
  solar: SeriesResult;
  gridExport: SeriesResult;
  gridImport: SeriesResult;
  homeLoad: SeriesResult;
  /** The fetched (loaded) window — gates refetching. */
  bounds: TimeWindow;
}

/** Per-series visibility toggles — the sys readout row's tap targets. */
export interface SysVisibility extends Record<SysSeriesKey, boolean> {}

export const ALL_SYS_SHOWN: SysVisibility = {
  solar: true,
  gridExport: true,
  gridImport: true,
  homeLoad: true,
};

export const SOLAR_COLOR = '#f59e0b';
export const GRID_EXPORT_COLOR = '#2f9e44';
export const GRID_IMPORT_COLOR = '#e03131';
export const HOME_LOAD_COLOR = '#868e96';
export const ZERO_LINE_COLOR = '#9aa0a6';

/** The weather bar shows only at this span or narrower (one month). */
export const WEATHER_MAX_SPAN_MS = 30 * 86_400_000;

/** One hour in ms — the weather rows' native resolution. */
export const HOUR_MS = 3_600_000;

/** `[epochMs, value]` — reuses the BSoC point tuple (same /api/series shape). */
export type SysPoint = BsocPoint;

/**
 * kWh label: adaptive precision — `0.05`, `1.2`, `12` (whole numbers drop
 * the decimal; zero is `0`). ASCII minus so labels render in SVG text.
 */
export function formatKwh(value: number): string {
  const abs = Math.abs(value);
  if (abs === 0) return '0';
  if (abs < 1) return value.toFixed(2);
  if (abs < 10) return value.toFixed(1);
  return value.toFixed(0);
}

/**
 * Readout kWh: truncate to hundredths (never round up — `0.019` shows `0.01`,
 * `12.345` shows `12.34`) and drop trailing zeroes (`0.10` → `0.1`, `12` →
 * `12`, `0.004` → `0`). Quantizing to millionths first keeps binary-float
 * noise from eating a real hundredth (`0.29` stays `0.29`, not `0.28`).
 * Values smaller than a hundredth collapse to plain `0` (never `-0`). The y
 * axis keeps formatKwh's adaptive precision.
 */
export function formatKwhReadout(value: number): string {
  const hundredths = Math.trunc(Math.round(value * 1e6) / 1e4);
  return hundredths === 0 ? '0' : String(hundredths / 100);
}

/**
 * Null-broken points: a `null` sits wherever consecutive samples exceed the
 * shared gap threshold (2.5 × bucket — the EV line's ratio), so areas never
 * bridge a data hole.
 */
function brokenPoints(result: SeriesResult): Array<SysPoint | null> {
  const threshold = EV_GAP_RATIO * result.bucketMs;
  const out: Array<SysPoint | null> = [];
  for (let i = 0; i < result.points.length; i++) {
    if (i > 0 && result.points[i][0] - result.points[i - 1][0] > threshold) out.push(null);
    out.push(result.points[i]);
  }
  return out;
}

/**
 * Symmetric bipolar domain: ± the largest |value| across the shown series,
 * nice-rounded so ticks land on readable steps and the zero line sits dead
 * center. Empty input → a small fallback so ticks still render.
 */
function niceDomain(maxAbs: number): { min: number; max: number } {
  const m = maxAbs > 0 ? maxAbs : 1;
  const [min, max] = scaleLinear()
    .domain([-m, m])
    .nice(5)
    .domain() as [number, number];
  return { min, max };
}

/**
 * Renderer-neutral scene for the system monitor: shared calendar x ticks,
 * a bipolar kWh y ladder, four null-broken area series (hidden → no points
 * and no contribution to the domain), and colors. Nothing renderer-shaped —
 * the D3 view (`sysChartView.ts`) consumes it directly.
 */
export interface SysSpec {
  window: { visible: TimeWindow; domain: TimeWindow };
  xTicks: Array<{ ts: number; label: string }>;
  yTicks: Array<{ value: number; label: string }>;
  /** Bipolar domain: min < 0 < max (symmetric — the zero line's home). */
  yDomain: { min: number; max: number };
  series: Record<SysSeriesKey, Array<SysPoint | null>>;
  shown: SysVisibility;
  /**
   * Weather bar data: the full fetched hour set — the bar's render buffer,
   * same as the series' loaded points (the view filters to the live window
   * at draw time via `weatherHoursInWindow`, so a pan keeps painting from
   * loaded hours) plus the one-month visibility gate (the view fades on the
   * flag). null = nothing fetched yet.
   */
  weather: { hours: WeatherHour[]; visible: boolean } | null;
  colors: {
    solar: string;
    gridExport: string;
    gridImport: string;
    homeLoad: string;
    zeroLine: string;
  };
}

export function buildSysSpec(
  data: SysData,
  visible: TimeWindow,
  domain: TimeWindow,
  widthPx: number,
  shown: SysVisibility = ALL_SYS_SHOWN,
  weather?: { hours: WeatherHour[]; visible: boolean } | null
): SysSpec {
  const series = {} as Record<SysSeriesKey, Array<SysPoint | null>>;
  let maxAbs = 0;
  for (const key of SYS_SERIES_KEYS) {
    const points = shown[key] ? brokenPoints(data[key]) : [];
    series[key] = points;
    for (const point of points) {
      if (point !== null) maxAbs = Math.max(maxAbs, Math.abs(point[1]));
    }
  }
  const yDomain = niceDomain(maxAbs);
  const yScale = scaleLinear().domain([yDomain.min, yDomain.max]);
  return {
    window: { visible, domain },
    xTicks: xTicksMs(visible, widthPx).map((ts) => ({ ts, label: formatXTick(ts) })),
    yTicks: yScale.ticks(5).map((value) => ({ value, label: formatKwh(value) })),
    yDomain,
    series,
    shown,
    weather: weather ?? null,
    colors: {
      solar: SOLAR_COLOR,
      gridExport: GRID_EXPORT_COLOR,
      gridImport: GRID_IMPORT_COLOR,
      homeLoad: HOME_LOAD_COLOR,
      zeroLine: ZERO_LINE_COLOR,
    },
  };
}

/**
 * Weather hours painting in `win`: the fetched rows overlapping the window
 * plus the hour straddling each edge (a row covers [ts, ts + 1 h); the plot
 * clip cuts the overflow). Evaluated at draw time against the live window so
 * a pan keeps painting from the already-loaded hours — the full fetched set
 * is the bar's render buffer, like the series' loaded points.
 */
export function weatherHoursInWindow(
  hours: readonly WeatherHour[],
  win: TimeWindow
): WeatherHour[] {
  return hours.filter((h) => h.tsMs >= win.from - HOUR_MS && h.tsMs <= win.to + HOUR_MS);
}

/** Newest loaded sample timestamp across the four series, if any. */
export function newestSysTs(data: SysData): number | null {
  const lastTs = (points: Array<[number, number]>): number | null =>
    points.length > 0 ? points[points.length - 1][0] : null;
  const newest = Math.max(
    ...SYS_SERIES_KEYS.map((key) => lastTs(data[key].points) ?? Number.NEGATIVE_INFINITY)
  );
  return Number.isFinite(newest) ? newest : null;
}

export interface SysReadout {
  /** Timestamp of the displayed values; null when no samples are loaded. */
  tsMs: number | null;
  tsLabel: string;
  solarLabel: string;
  gridExportLabel: string;
  gridImportLabel: string;
  homeLoadLabel: string;
  /** Irradiance at `tsMs` (whole W/m²); `—` when no weather hour covers it. */
  irradianceLabel: string;
}

/** kWh value + unit; `—` when the sample is absent (mirrors formatBsocValue). */
function kwhAtOrBefore(points: Array<[number, number]>, tsMs: number | null): string {
  if (tsMs === null) return '—';
  const value = sampleAtOrBefore(points, tsMs);
  return value === null ? '—' : `${formatKwhReadout(value)} kWh`;
}

/**
 * Irradiance of the weather hour covering `tsMs` — hour rows sampled
 * at-or-before at hour resolution (a row covers [ts, ts + 1 h)), so the
 * lookup lands on the hour the timestamp falls in. `—` when no hour covers
 * the timestamp (weather is only loaded at narrow spans — the honest
 * fallback) or the covering hour has no value.
 */
function irradianceAtOrBefore(hours: WeatherHour[] | null, tsMs: number | null): string {
  if (tsMs === null || hours == null) return '—';
  const hour = sampleAtOrBefore(
    hours.map((h): [number, WeatherHour] => [h.tsMs, h]),
    tsMs
  );
  if (hour === null || tsMs - hour.tsMs >= HOUR_MS) return '—';
  return hour.irradianceWm2 === null ? '—' : `${Math.round(hour.irradianceWm2)} W/m²`;
}

/**
 * Static sys readout row content: ts + the four series values at `tsMs` +
 * the irradiance of the weather hour covering it. `weatherHours` are the
 * loaded hour rows (omit when none fetched).
 */
export function sysReadoutAt(
  data: SysData,
  tsMs: number | null,
  weatherHours?: WeatherHour[] | null
): SysReadout {
  return {
    tsMs,
    tsLabel: tsMs === null ? '—' : formatReadoutTs(tsMs),
    solarLabel: kwhAtOrBefore(data.solar.points, tsMs),
    gridExportLabel: kwhAtOrBefore(data.gridExport.points, tsMs),
    gridImportLabel: kwhAtOrBefore(data.gridImport.points, tsMs),
    homeLoadLabel: kwhAtOrBefore(data.homeLoad.points, tsMs),
    irradianceLabel: irradianceAtOrBefore(weatherHours ?? null, tsMs),
  };
}

