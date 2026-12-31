/**
 * SeriesRollupStore: upsert idempotence, overlap range reads, last-rolled
 * bookkeeping, the source CHECK — and the prune/rollup ordering safety that
 * both raw stores inherit (prune never deletes past the last rolled hour).
 * Offline against a temp store; fixed epoch base.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { DatabaseSync } from 'node:sqlite';
import { openStore } from '../../src/store/database.js';
import * as rollups from '../../src/store/SeriesRollupStore.js';
import * as homeBattery from '../../src/store/HomeBatteryStore.js';
import * as evStore from '../../src/store/EvStore.js';

const HOUR = 3_600_000;
const H0 = Date.UTC(2026, 10, 10, 0, 0, 0); // midnight UTC — hour-aligned

let db: DatabaseSync;
let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecc-rollup-'));
  db = openStore(path.join(dir, 'data.sqlite'));
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

type NewRow = Parameters<typeof rollups.upsertRollups>[1][number];

function sampleRow(overrides: Partial<NewRow> = {}): NewRow {
  return {
    metric: 'solar',
    source: 'sample',
    provider: 'evcc',
    bucketStartMs: H0,
    bucketMs: HOUR,
    value: 1,
    sampleCount: 4,
    ...overrides,
  };
}

describe('upsertRollups', () => {
  it('round-trips a row through the aliased read shape', () => {
    rollups.upsertRollups(db, [sampleRow()]);
    const [row] = rollups.readRollups(db, 'solar', H0, H0 + HOUR);
    expect(row).toMatchObject({
      siteId: 'home',
      metric: 'solar',
      source: 'sample',
      provider: 'evcc',
      bucketStartMs: H0,
      bucketMs: HOUR,
      value: 1,
      sampleCount: 4,
    });
    expect(typeof row!.id).toBe('number');
  });

  it('is idempotent: the same key updates in place, never duplicates', () => {
    rollups.upsertRollups(db, [sampleRow({ value: 1 })]);
    rollups.upsertRollups(db, [sampleRow({ value: 2.5, sampleCount: 9 })]);
    const rows = rollups.readRollups(db, 'solar', H0, H0 + HOUR);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ value: 2.5, sampleCount: 9 });
  });

  it('keeps provenance classes apart in the unique key', () => {
    rollups.upsertRollups(db, [
      sampleRow({ value: 1 }),
      sampleRow({ source: 'backfill', provider: 'franklinwh', value: 2 }),
    ]);
    expect(rollups.readRollups(db, 'solar', H0, H0 + HOUR)).toHaveLength(2);
  });

  it('rejects a source outside the provenance class CHECK', () => {
    expect(() =>
      rollups.upsertRollups(db, [sampleRow({ source: 'log' as never })])
    ).toThrow(/CHECK constraint failed/);
  });
});

describe('readRollups', () => {
  it('returns rows whose bucket overlaps the range, ordered by bucket start', () => {
    rollups.upsertRollups(db, [
      sampleRow(),
      sampleRow({ bucketStartMs: H0 + 2 * HOUR, value: 3 }),
    ]);
    // First row ends at H0+1h — outside a range starting after it.
    expect(
      rollups.readRollups(db, 'solar', H0 + HOUR + 1, H0 + 3 * HOUR).map((r) => r.bucketStartMs)
    ).toEqual([H0 + 2 * HOUR]);
    expect(rollups.readRollups(db, 'solar', H0 + 30_000, H0 + 2 * HOUR + 1)).toHaveLength(2);
  });

  it('scopes reads to the requested metric', () => {
    rollups.upsertRollups(db, [sampleRow()]);
    expect(rollups.readRollups(db, 'battery_soc', H0, H0 + HOUR)).toEqual([]);
  });
});

describe('lastRolledHourMs', () => {
  it('is null on an empty store and tracks the newest sampled hour', () => {
    expect(rollups.lastRolledHourMs(db)).toBeNull();
    rollups.upsertRollups(db, [
      sampleRow({ bucketStartMs: H0 }),
      sampleRow({ bucketStartMs: H0 + 3 * HOUR, value: 2 }),
    ]);
    expect(rollups.lastRolledHourMs(db)).toBe(H0 + 3 * HOUR);
  });

  it('ignores backfill rows and scopes to a metric when asked', () => {
    rollups.upsertRollups(db, [
      sampleRow({ metric: 'solar', bucketStartMs: H0 + HOUR }),
      sampleRow({ metric: 'battery_soc', bucketStartMs: H0 + 2 * HOUR, value: 70 }),
      sampleRow({
        metric: 'solar',
        source: 'backfill',
        provider: 'franklinwh',
        bucketStartMs: H0 + 5 * HOUR,
      }),
    ]);
    expect(rollups.lastRolledHourMs(db)).toBe(H0 + 2 * HOUR);
    expect(rollups.lastRolledHourMs(db, 'home', 'solar')).toBe(H0 + HOUR);
    expect(rollups.lastRolledHourMs(db, 'home', 'ev_soc')).toBeNull();
  });
});

describe('prune never deletes raw past the last rolled-up hour', () => {
  const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);
  const day = 86_400_000;

  it('caps the retention cutoff at the last rolled hour (battery side)', () => {
    homeBattery.insertSample(db, { homeBatteryId: 'GW', tsMs: NOW - 10 * day, socPercent: 50 });
    homeBattery.insertSample(db, { homeBatteryId: 'GW', tsMs: NOW - 2 * day, socPercent: 51 });
    // Rollups cover only up to NOW-5d: the NOW-2d sample is past the last
    // rolled hour, so a 1-day retention must not touch it.
    rollups.upsertRollups(db, [sampleRow({ bucketStartMs: NOW - 5 * day })]);
    expect(homeBattery.prune(db, 1, NOW)).toBe(1); // only the NOW-10d sample
    expect(
      (db.prepare('SELECT ts_ms FROM home_battery_samples').all() as unknown as {
        ts_ms: number;
      }[]).map((r) => r.ts_ms)
    ).toEqual([NOW - 2 * day]);
  });

  it('caps the retention cutoff at the last rolled hour (EV side)', () => {
    evStore.insertSample(db, { vehicleId: 'VIN', tsMs: NOW - 10 * day, socPercent: 40 });
    evStore.insertSample(db, { vehicleId: 'VIN', tsMs: NOW - 2 * day, socPercent: 41 });
    rollups.upsertRollups(db, [
      sampleRow({ metric: 'ev_soc', bucketStartMs: NOW - 5 * day }),
    ]);
    expect(evStore.prune(db, 1, NOW)).toBe(1);
    expect(
      (db.prepare('SELECT ts_ms FROM ev_samples').all() as unknown as { ts_ms: number }[]).map(
        (r) => r.ts_ms
      )
    ).toEqual([NOW - 2 * day]);
  });

  it('keeps plain retention behavior when no rollups exist yet', () => {
    homeBattery.insertSample(db, { homeBatteryId: 'GW', tsMs: NOW - 10 * day, socPercent: 50 });
    homeBattery.insertSample(db, { homeBatteryId: 'GW', tsMs: NOW - 2 * day, socPercent: 51 });
    // No rollups → the plain retention cutoff (NOW-3d) applies, un-capped.
    expect(homeBattery.prune(db, 3, NOW)).toBe(1);
    expect(
      (
        db.prepare('SELECT ts_ms FROM home_battery_samples').all() as unknown as {
          ts_ms: number;
        }[]
      ).map((r) => r.ts_ms)
    ).toEqual([NOW - 2 * day]);
  });
});