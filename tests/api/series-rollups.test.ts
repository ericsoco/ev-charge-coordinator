/**
 * querySeries' rollup read path: raw-vs-rollup parity (same window, same
 * answer), re-bucketing (sum vs sample-count-weighted mean), the raw-tail
 * stitch, sub-native splitting of coarser source rows, and the hour-aligned
 * gate (everything else still reads raw). Offline; fixed epoch base.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { DatabaseSync } from 'node:sqlite';
import { openStore } from '../../src/store/database.js';
import * as homeBattery from '../../src/store/HomeBatteryStore.js';
import * as rollups from '../../src/store/SeriesRollupStore.js';
import { buildSeriesRollups } from '../../src/daemon/SeriesRollups.js';
import {
  parseSeriesParams,
  queryRawSeries,
  querySeries,
} from '../../src/api/series.js';

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 10, 10, 0, 0, 0); // midnight UTC — hour-aligned
const GAP0 = T0 + 10 * HOUR;

let db: DatabaseSync;
let dir: string;

function params(query: Record<string, unknown>) {
  return parseSeriesParams(query);
}

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecc-rollread-'));
  db = openStore(path.join(dir, 'data.sqlite'));

  // Same shape as the raw-path fixtures in series.test.ts: twelve 5-minute
  // battery samples in hour 0 (grid flips sign at i=5), plus a solar gap
  // probe at +10 h.
  for (let i = 0; i < 12; i += 1) {
    homeBattery.insertSample(db, {
      homeBatteryId: 'GW',
      tsMs: T0 + i * 300_000,
      socPercent: 70 + i,
      gridW: i < 6 ? 600 : -400,
      solarW: 1000,
      homeLoadW: 500,
      powerW: i < 6 ? -600 : 300,
    });
  }
  homeBattery.insertSample(db, { homeBatteryId: 'GW', tsMs: GAP0, solarW: 1000 });
  homeBattery.insertSample(db, { homeBatteryId: 'GW', tsMs: GAP0 + 600_000, solarW: 1000 });
  homeBattery.insertSample(db, { homeBatteryId: 'GW', tsMs: GAP0 + 1_800_000, solarW: 1000 });
  homeBattery.insertSample(db, { homeBatteryId: 'GW', tsMs: GAP0 + HOUR, socPercent: 50 });
  // Roll hours 0..14; hour 15+ stays raw-tail territory.
  expect(buildSeriesRollups(db, T0 + 15 * HOUR)).toBeGreaterThan(0);
});

afterAll(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('rollup path: raw parity', () => {
  it('a 6 h read over rolled hours agrees with the raw query', () => {
    const to = T0 + 12 * HOUR;
    for (const metric of ['solar', 'grid_import', 'battery_soc'] as const) {
      const viaRollups = querySeries(db, params({ metric, from: String(T0), to: String(to), bucket: '21600000' }));
      const viaRaw = queryRawSeries(db, metric, T0, to, 21_600_000);
      expect(viaRollups.points.map((p) => p[0]), metric).toEqual(viaRaw.map((r) => r.bucket));
      expect(viaRollups.points.map((p) => p[1]), metric).toEqual(
        viaRaw.map((r) => expect.closeTo(r.value, 10))
      );
    }
    // Sanity: the window really has interior data (hour 0 + the +10 h probe).
    expect(querySeries(db, params({ metric: 'solar', from: String(T0), to: String(T0 + 12 * HOUR), bucket: '21600000' })).points).toEqual([
      [T0, expect.closeTo(0.9166666667, 8)],
      [T0 + 6 * HOUR, expect.closeTo(0.1666666667, 8)],
    ]);
  });

  it('stitches rolled hours to a raw tail beyond the last rolled hour', () => {
    // New samples arrive in hour 15 — past every rollup (last rolled hour
    // for grid_import is hour 0, but no grid rows exist between, so the
    // tail starts right after hour 0 and serves only real samples).
    homeBattery.insertSample(db, { homeBatteryId: 'GW', tsMs: T0 + 15 * HOUR + 600_000, gridW: 600 });
    homeBattery.insertSample(db, { homeBatteryId: 'GW', tsMs: T0 + 15 * HOUR + 1_200_000, gridW: 600 });
    const points = querySeries(
      db,
      params({ metric: 'grid_import', from: String(T0), to: String(T0 + 16 * HOUR), bucket: '3600000' })
    ).points;
    expect(points).toEqual([
      [T0, expect.closeTo(0.275, 10)], // rollup-served (hour 0)
      [T0 + 15 * HOUR, expect.closeTo(0.1, 10)], // raw-tail pair (600 W, 10 min)
    ]);
    // Clean up so later tests see only the original fixture.
    db.prepare('DELETE FROM home_battery_samples WHERE ts_ms >= ?').run(T0 + 15 * HOUR);
  });

  it('re-buckets: integrate rows SUM, avg rows merge sample-count-weighted', () => {
    // Fresh store so nothing else can serve these windows.
    const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'ecc-rebucket-'));
    const dbB = openStore(path.join(dirB, 'data.sqlite'));
    try {
      const base = T0;
      rollups.upsertRollups(dbB, [
        { metric: 'solar', source: 'sample', provider: 'evcc', bucketStartMs: base, bucketMs: HOUR, value: 10, sampleCount: 4 },
        { metric: 'solar', source: 'sample', provider: 'evcc', bucketStartMs: base + HOUR, bucketMs: HOUR, value: 6, sampleCount: 4 },
      ]);
      const summed = querySeries(
        dbB,
        params({ metric: 'solar', from: String(base), to: String(base + 4 * HOUR), bucket: '7200000' })
      );
      expect(summed.points).toEqual([[base, 16]]); // SUM, not mean

      rollups.upsertRollups(dbB, [
        { metric: 'battery_soc', source: 'sample', provider: 'evcc', bucketStartMs: base, bucketMs: HOUR, value: 60, sampleCount: 10 },
        { metric: 'battery_soc', source: 'sample', provider: 'evcc', bucketStartMs: base + HOUR, bucketMs: HOUR, value: 80, sampleCount: 30 },
      ]);
      const averaged = querySeries(
        dbB,
        params({ metric: 'battery_soc', from: String(base), to: String(base + 4 * HOUR), bucket: '7200000' })
      );
      expect(averaged.points).toEqual([[base, 75]]); // (60·10 + 80·30) / 40 — not 70
    } finally {
      dbB.close();
      fs.rmSync(dirB, { recursive: true, force: true });
    }
  });

  it('spreads a coarser-than-target source row evenly across buckets', () => {
    const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'ecc-split-'));
    const dbB = openStore(path.join(dirB, 'data.sqlite'));
    try {
      // Backfill day row (24 kWh over T0's day) at a 1 h request: 1 kWh per hour.
      rollups.upsertRollups(dbB, [
        { metric: 'solar', source: 'backfill', provider: 'franklinwh', bucketStartMs: T0, bucketMs: 86_400_000, value: 24, sampleCount: 24 },
      ]);
      const points = querySeries(
        dbB,
        params({ metric: 'solar', from: String(T0), to: String(T0 + 86_400_000), bucket: String(HOUR) })
      ).points;
      expect(points).toHaveLength(24);
      expect(points[0]).toEqual([T0, 1]);
      expect(points[23]).toEqual([T0 + 23 * HOUR, 1]);
      expect(points.reduce((sum, [, value]) => sum + value, 0)).toBeCloseTo(24, 10); // energy preserved
    } finally {
      dbB.close();
      fs.rmSync(dirB, { recursive: true, force: true });
    }
  });

  it('gives sample rows precedence over backfill rows in the same bucket', () => {
    const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'ecc-precedence-'));
    const dbB = openStore(path.join(dirB, 'data.sqlite'));
    try {
      // Day D: one sampled hour (4 kWh) AND a backfill day row (24 kWh).
      rollups.upsertRollups(dbB, [
        { metric: 'solar', source: 'sample', provider: 'evcc', bucketStartMs: T0 + 5 * HOUR, bucketMs: HOUR, value: 4, sampleCount: 60 },
        { metric: 'solar', source: 'backfill', provider: 'franklinwh', bucketStartMs: T0, bucketMs: 86_400_000, value: 24, sampleCount: 24 },
        // Day D+1: backfill only — no sampling ever touched it.
        { metric: 'solar', source: 'backfill', provider: 'franklinwh', bucketStartMs: T0 + 86_400_000, bucketMs: 86_400_000, value: 12, sampleCount: 24 },
      ]);
      const daily = querySeries(
        dbB,
        params({ metric: 'solar', from: String(T0), to: String(T0 + 2 * 86_400_000), bucket: '86400000' })
      ).points;
      // Day D: sample wins (4, not 4+24). Day D+1: backfill fills the gap.
      expect(daily).toEqual([[T0, 4], [T0 + 86_400_000, 12]]);
      // Hourly: the sampled hour keeps its value; unsampled hours of day D
      // fill in from the split backfill row (per-bucket precedence).
      const hourly = querySeries(
        dbB,
        params({ metric: 'solar', from: String(T0), to: String(T0 + 86_400_000), bucket: String(HOUR) })
      ).points;
      expect(hourly[5]).toEqual([T0 + 5 * HOUR, 4]); // sample beats backfill's 1
      expect(hourly[0]).toEqual([T0, 1]); // backfill fills hour 0
      expect(hourly).toHaveLength(24);
    } finally {
      dbB.close();
      fs.rmSync(dirB, { recursive: true, force: true });
    }
  });
});

describe('the hour-aligned gate', () => {
  it('keeps sub-hour and non-hour-aligned explicit buckets on the raw path', () => {
    const to = T0 + 12 * HOUR;
    // 90-minute buckets are >= 1 h but not hour-aligned multiples — raw only.
    const odd = querySeries(db, params({ metric: 'grid_import', from: String(T0), to: String(to), bucket: '5400000' }));
    expect(odd.points).toEqual(
      queryRawSeries(db, 'grid_import', T0, to, 5_400_000).map((r) => [r.bucket, r.value])
    );
    const fine = querySeries(db, params({ metric: 'battery_soc', from: String(T0), to: String(T0 + HOUR), bucket: '300000' }));
    expect(fine.points).toEqual(
      queryRawSeries(db, 'battery_soc', T0, T0 + HOUR, 300_000).map((r) => [r.bucket, r.value])
    );
    expect(fine.points.length).toBeGreaterThan(1); // genuinely fine-grained
  });

  it('falls back to raw for >= 1 h reads before any rollups exist', () => {
    const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'ecc-fallback-'));
    const dbB = openStore(path.join(dirB, 'data.sqlite'));
    try {
      homeBattery.insertSample(dbB, { homeBatteryId: 'GW', tsMs: T0, solarW: 1000 });
      homeBattery.insertSample(dbB, { homeBatteryId: 'GW', tsMs: T0 + 600_000, solarW: 1000 });
      const points = querySeries(
        dbB,
        params({ metric: 'solar', from: String(T0), to: String(T0 + HOUR), bucket: String(HOUR) })
      ).points;
      expect(points).toEqual([[T0, expect.closeTo(0.1666666667, 8)]]);
    } finally {
      dbB.close();
      fs.rmSync(dirB, { recursive: true, force: true });
    }
  });
});
