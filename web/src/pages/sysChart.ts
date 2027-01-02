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
  isSignificantXTick,
  medianSpacingMs,
  sampleAtOrBefore,
  spanOf,
  xTickStepMs,
  xTicksMs,
  type BsocPoint,
  type TimeWindow,
} from './bsocChart';

/** The six area series: three above the zero line (into the system), three below (out of it). */
export type SysSeriesKey =
  | 'solar'
  | 'gridImport'
  | 'batteryCharge'
  | 'batteryDischarge'
  | 'gridExport'
  | 'homeLoad';

/** Draw + legend order: the into-system group, then the out-of-system group. */
export const SYS_SERIES_KEYS: readonly SysSeriesKey[] = [
  'solar',
  'gridImport',
  'batteryCharge',
  'batteryDischarge',
  'gridExport',
  'homeLoad',
] as const;

/**
 * Visibility groups — one toggle + one swatch per group: the battery is
 * always charging OR discharging and the grid always importing OR
 * exporting, so a pair shares a single on/off state.
 */
export type SysGroupKey = 'solar' | 'grid' | 'battery' | 'homeLoad';

export const SYS_GROUP_OF: Record<SysSeriesKey, SysGroupKey> = {
  solar: 'solar',
  gridImport: 'grid',
  gridExport: 'grid',
  batteryCharge: 'battery',
  batteryDischarge: 'battery',
  homeLoad: 'homeLoad',
};

export interface SysData {
  solar: SeriesResult;
  gridImport: SeriesResult;
  batteryCharge: SeriesResult;
  batteryDischarge: SeriesResult;
  gridExport: SeriesResult;
  homeLoad: SeriesResult;
  /** The fetched (loaded) window — gates refetching. */
  bounds: TimeWindow;
}

/** Per-group visibility toggles — the sys readout row's tap targets. */
export interface SysVisibility extends Record<SysGroupKey, boolean> {}

export const ALL_SYS_SHOWN: SysVisibility = {
  solar: true,
  grid: true,
  battery: true,
  homeLoad: true,
};

/**
 * Chart direction: +1 renders above the zero line (energy into the
 * system), −1 below (energy out). SysData carries magnitudes; only the
 * scene flips sign.
 */
export const SYS_DIRECTION: Record<SysSeriesKey, 1 | -1> = {
  solar: 1,
  gridImport: 1,
  batteryCharge: 1,
  batteryDischarge: -1,
  gridExport: -1,
  homeLoad: -1,
};

/** One color per group: import/export share the grid purple, charge/discharge the battery lime. */
export const SOLAR_COLOR = '#f96525';
export const GRID_COLOR = '#9775fa';
export const BATTERY_COLOR = '#94d82d';
export const HOME_LOAD_COLOR = '#15aabf';
export const ZERO_LINE_COLOR = '#9aa0a6';

/** The weather bar shows only at this span or narrower (one month). */
export const WEATHER_MAX_SPAN_MS = 30 * 86_400_000;

/** One hour in ms — the weather rows' native resolution. */
export const HOUR_MS = 3_600_000;

/** `[epochMs, value]` — reuses the BSoC point tuple (same /api/series shape). */
export type SysPoint = BsocPoint;

/**
 * kWh label: at most one decimal — `0.5`, `1.0`, `12` (whole numbers above
 * ten drop the decimal; zero is `0`). ASCII minus so labels render in SVG
 * text.
 */
export function formatKwh(value: number): string {
  const abs = Math.abs(value);
  if (abs === 0) return '0';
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
 * Null-broken points: a `null` sits wherever consecutive samples exceed
 * `thresholdMs` (2.5 × the typical visible spacing — the EV line's ratio;
 * median-based because the session cache can mix resolutions), so areas
 * never bridge a data hole.
 */
function brokenPoints(result: SeriesResult, thresholdMs: number): Array<SysPoint | null> {
  const out: Array<SysPoint | null> = [];
  for (let i = 0; i < result.points.length; i++) {
    if (i > 0 && result.points[i][0] - result.points[i - 1][0] > thresholdMs) out.push(null);
    out.push(result.points[i]);
  }
  return out;
}

/**
 * Symmetric bipolar domain: ± the largest |value| among the shown series'
 * points inside the visible window, nice-rounded so ticks land on readable
 * steps and the zero line sits dead center. Empty input (nothing visible) →
 * a small fallback so ticks still render.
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
 * a bipolar kWh y ladder, six null-broken area series (hidden group → no
 * points and no contribution to the domain), and colors. Nothing
 * renderer-shaped — the D3 view (`sysChartView.ts`) consumes it directly.
 */
export interface SysSpec {
  window: { visible: TimeWindow; domain: TimeWindow };
  /** X calendar ticks: positions + preformatted labels + boundary emphasis. */
  xTicks: Array<{ ts: number; label: string; bold: boolean }>;
  /** `unit` (outermost ticks only) renders as a second line under `label`. */
  yTicks: Array<{ value: number; label: string; unit?: string }>;
  /** Bipolar domain: min < 0 < max (symmetric — the zero line's home), from the visible window's points. */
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
  colors: Record<SysSeriesKey, string> & { zeroLine: string };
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
    const source = shown[SYS_GROUP_OF[key]]
      ? brokenPoints(
          data[key],
          EV_GAP_RATIO * medianSpacingMs(data[key].points, visible, data[key].bucketMs)
        )
      : [];
    // Direction: out-of-system series sink below the zero line.
    series[key] =
      SYS_DIRECTION[key] === -1
        ? source.map((point): SysPoint | null => (point === null ? null : [point[0], -point[1]]))
        : source;
    for (const point of source) {
      if (point === null) continue;
      // The domain tracks the VISIBLE window only: the cache mixes bucket
      // resolutions (zooming refetches at a finer rung, per-bucket kWh
      // shrinks with it, and coarser chunks outside the fresh fetch stay
      // loaded), so out-of-view peaks would pin the axis while the drawn
      // data is far smaller — a slim band around the zero line instead of
      // a full-height scale. Only what the clip can render may set the scale.
      if (point[0] < visible.from || point[0] > visible.to) continue;
      maxAbs = Math.max(maxAbs, Math.abs(point[1]));
    }
  }
  const yDomain = niceDomain(maxAbs);
  const yScale = scaleLinear().domain([yDomain.min, yDomain.max]);
  const tickValues = yScale.ticks(5);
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
    // kWh (energy per bucket) rides the outermost ticks only, as its own
    // line under the value — a suffix would widen the y-axis gutter.
    yTicks: tickValues.map((value, index) => ({
      value,
      label: formatKwh(value),
      unit: index === 0 || index === tickValues.length - 1 ? 'kWh' : undefined,
    })),
    yDomain,
    series,
    shown,
    weather: weather ?? null,
    colors: {
      solar: SOLAR_COLOR,
      gridImport: GRID_COLOR,
      gridExport: GRID_COLOR,
      batteryCharge: BATTERY_COLOR,
      batteryDischarge: BATTERY_COLOR,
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

/** Newest loaded sample timestamp across the six series, if any. */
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
  gridImportLabel: string;
  batteryChargeLabel: string;
  batteryDischargeLabel: string;
  gridExportLabel: string;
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
 * Static sys readout row content: ts + the six series values at `tsMs` +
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
    gridImportLabel: kwhAtOrBefore(data.gridImport.points, tsMs),
    batteryChargeLabel: kwhAtOrBefore(data.batteryCharge.points, tsMs),
    batteryDischargeLabel: kwhAtOrBefore(data.batteryDischarge.points, tsMs),
    gridExportLabel: kwhAtOrBefore(data.gridExport.points, tsMs),
    homeLoadLabel: kwhAtOrBefore(data.homeLoad.points, tsMs),
    irradianceLabel: irradianceAtOrBefore(weatherHours ?? null, tsMs),
  };
}

