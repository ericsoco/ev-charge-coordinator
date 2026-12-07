import { describe, expect, it } from 'vitest';
import type { SeriesResult, WeatherHour } from '../../src/api/types';
import {
  createDataCache,
  extentOf,
  hoursOutside,
  mergeHoursChunks,
  mergeSeriesChunks,
  seriesListOutside,
} from '../src/lib/dataCache';
import type { TimeWindow } from '../src/pages/bsocChart';

const T0 = Date.UTC(2026, 10, 10, 0, 0, 0);
const HOUR = 60 * 60 * 1000;
const FIVE_MIN = 5 * 60 * 1000;

function series(
  metric: 'ev_soc' | 'battery_soc',
  points: Array<[number, number]>,
  bucketMs: number,
  win: TimeWindow
): SeriesResult {
  return {
    metric,
    unit: 'percent',
    aggregation: 'avg',
    from: win.from,
    to: win.to,
    bucketMs,
    points,
  };
}

/** A bsoc-style payload: both metrics over the same window. */
function payload(win: TimeWindow, bucketMs: number, at: number[]): [SeriesResult, SeriesResult] {
  return [
    series('ev_soc', at.map((t) => [t, 50] as [number, number]), bucketMs, win),
    series('battery_soc', at.map((t) => [t, 70] as [number, number]), bucketMs, win),
  ];
}

describe('createDataCache (session runways)', () => {
  it('appends a disjoint fetch and unions the extent', () => {
    const cache = createDataCache<SeriesResult[]>();
    const a = { from: T0, to: T0 + 10 * HOUR };
    const b = { from: T0 + 20 * HOUR, to: T0 + 30 * HOUR };
    cache.push({ bounds: a, bucketMs: FIVE_MIN, payload: payload(a, FIVE_MIN, [T0 + HOUR]) }, seriesListOutside);
    cache.push({ bounds: b, bucketMs: FIVE_MIN, payload: payload(b, FIVE_MIN, [T0 + 21 * HOUR]) }, seriesListOutside);
    expect(cache.runs().map((r) => r.bounds)).toEqual([a, b]);
    expect(extentOf(cache.runs())).toEqual({ from: T0, to: T0 + 30 * HOUR });
  });

  it('punches an overlapping fetch through the older chunk (split + fresh wins)', () => {
    const cache = createDataCache<SeriesResult[]>();
    const first = { from: T0, to: T0 + 10 * HOUR };
    cache.push({ bounds: first, bucketMs: FIVE_MIN, payload: payload(first, FIVE_MIN, [T0 + HOUR, T0 + 5 * HOUR, T0 + 9 * HOUR]) }, seriesListOutside);
    // A finer fetch covering the middle hour supersedes those points there.
    const second = { from: T0 + 4 * HOUR, to: T0 + 6 * HOUR };
    cache.push({ bounds: second, bucketMs: 60_000, payload: payload(second, 60_000, [T0 + 5 * HOUR]) }, seriesListOutside);
    // The old chunk splits into two contiguous pieces around the fresh window.
    expect(cache.runs().map((r) => r.bounds)).toEqual([
      { from: T0, to: T0 + 4 * HOUR },
      { from: T0 + 4 * HOUR, to: T0 + 6 * HOUR },
      { from: T0 + 6 * HOUR, to: T0 + 10 * HOUR },
    ]);
    expect(cache.runs().map((r) => r.bucketMs)).toEqual([FIVE_MIN, 60_000, FIVE_MIN]);
    const merged = mergeSeriesChunks(cache.runs());
    expect(merged[0]!.points.map(([ts]) => ts)).toEqual([T0 + HOUR, T0 + 5 * HOUR, T0 + 9 * HOUR]);
    // The snapshot reports the coverage extent and the coarsest run
    // (the safe gap-threshold fallback).
    expect(merged[0]!.from).toBe(T0);
    expect(merged[0]!.to).toBe(T0 + 10 * HOUR);
    expect(merged[0]!.bucketMs).toBe(FIVE_MIN);
  });

  it('keeps a punched chunk coverage claim even when no points survive', () => {
    const cache = createDataCache<SeriesResult[]>();
    const first = { from: T0, to: T0 + 10 * HOUR };
    cache.push({ bounds: first, bucketMs: FIVE_MIN, payload: payload(first, FIVE_MIN, [T0 + 5 * HOUR]) }, seriesListOutside);
    const second = { from: T0, to: T0 + 10 * HOUR }; // same window, new rung
    cache.push({ bounds: second, bucketMs: 60_000, payload: payload(second, 60_000, []) }, seriesListOutside);
    // Fully superseded old chunk drops; the fresh (empty) one holds coverage.
    expect(cache.runs().map((r) => r.bounds)).toEqual([second]);
    expect(extentOf(cache.runs())).toEqual(second);
    expect(mergeSeriesChunks(cache.runs())[0]!.points).toEqual([]);
  });

  it('extentOf is null on an empty cache', () => {
    expect(extentOf(createDataCache<unknown>().runs())).toBeNull();
  });
});

describe('mergeSeriesChunks', () => {
  it('returns [] for an empty cache', () => {
    expect(mergeSeriesChunks([])).toEqual([]);
  });

  it('keeps metric order from the first chunk across runs', () => {
    const cache = createDataCache<SeriesResult[]>();
    const a = { from: T0, to: T0 + HOUR };
    const b = { from: T0 + 2 * HOUR, to: T0 + 3 * HOUR };
    cache.push({ bounds: a, bucketMs: FIVE_MIN, payload: payload(a, FIVE_MIN, [T0 + 30 * 60 * 1000]) }, seriesListOutside);
    cache.push({ bounds: b, bucketMs: FIVE_MIN, payload: payload(b, FIVE_MIN, [T0 + 2 * HOUR + 30 * 60 * 1000]) }, seriesListOutside);
    const merged = mergeSeriesChunks(cache.runs());
    expect(merged.map((s) => s.metric)).toEqual(['ev_soc', 'battery_soc']);
    expect(merged[0]!.points.map(([ts]) => ts)).toEqual([
      T0 + 30 * 60 * 1000,
      T0 + 2 * HOUR + 30 * 60 * 1000,
    ]);
  });
});

describe('weather cache helpers', () => {
  const hour = (tsMs: number): WeatherHour => ({
    tsMs,
    weatherCode: 1,
    isDay: 1,
    irradianceWm2: 10,
  });

  it('hoursOutside keeps only the rows beyond the punched window', () => {
    const hours = [hour(T0), hour(T0 + HOUR), hour(T0 + 2 * HOUR)];
    expect(hoursOutside(hours, { from: T0 + HOUR, to: T0 + 2 * HOUR }).map((h) => h.tsMs)).toEqual([
      T0,
    ]);
  });

  it('mergeHoursChunks concats disjoint chunks in time order', () => {
    const cache = createDataCache<WeatherHour[]>();
    const a = { from: T0, to: T0 + 3 * HOUR };
    const b = { from: T0 + 3 * HOUR, to: T0 + 5 * HOUR };
    cache.push({ bounds: a, bucketMs: 0, payload: [hour(T0), hour(T0 + HOUR)] }, hoursOutside);
    cache.push({ bounds: b, bucketMs: 0, payload: [hour(T0 + 3 * HOUR), hour(T0 + 4 * HOUR)] }, hoursOutside);
    expect(mergeHoursChunks(cache.runs()).map((h) => h.tsMs)).toEqual([
      T0,
      T0 + HOUR,
      T0 + 3 * HOUR,
      T0 + 4 * HOUR,
    ]);
  });
});
