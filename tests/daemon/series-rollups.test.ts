/**
 * The rollup builder: completed-hours-only boundaries, idempotent +
 * incremental passes, per-metric coverage — and stored values that carry the
 * raw query's clamps and gap cap (one integration definition). Offline
 * against a temp store; fixed epoch base.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { DatabaseSync } from 'node:sqlite';
import { openStore } from '../../src/store/database.js';
import * as homeBattery from '../../src/store/HomeBatteryStore.js';
import * as evStore from '../../src/store/EvStore.js';
import * as rollups from '../../src/store/SeriesRollupStore.js';
import { buildSeriesRollups } from '../../src/daemon/SeriesRollups.js';

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 10, 10, 0, 0, 0); // midnight UTC — hour-aligned
const VIN = 'VIN-TEST';

let db: DatabaseSync;
let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecc-rollbuild-'));
  db = openStore(path.join(dir, 'data.sqlite'));
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function readValue(metric: Parameters<typeof rollups.readRollups>[1], bucketStartMs: number) {
  return rollups.readRollups(db, metric, bucketStartMs, bucketStartMs + 1)[0];
}

describe('buildSeriesRollups', () => {
  it('rolls completed hours only — the hour containing now stays for the raw tail', () => {
    // Two samples in hour 0, two in the "current" hour (T0+5h, now = +5h30m).
    for (const offset of [0, 5 * 60_000]) {
      homeBattery.insertSample(db, {
        homeBatteryId: 'GW',
        tsMs: T0 + offset,
        socPercent: 70,
        gridW: 600,
        solarW: 1000,
        homeLoadW: 500,
        powerW: -600,
      });
      homeBattery.insertSample(db, {
        homeBatteryId: 'GW',
        tsMs: T0 + 5 * HOUR + offset,
        socPercent: 71,
        gridW: 600,
        solarW: 1000,
        homeLoadW: 500,
        powerW: -600,
      });
    }
    const rows = buildSeriesRollups(db, T0 + 5 * HOUR + 30 * 60_000);
    expect(rows).toBe(7); // battery_soc + six integrate metrics, hour 0 only
    expect(readValue('battery_soc', T0)).toBeDefined();
    expect(readValue('grid_import', T0)).toBeDefined();
    expect(rollups.readRollups(db, 'battery_soc', T0 + 5 * HOUR, T0 + 6 * HOUR)).toEqual([]);
  });

  it('stores values with the raw query clamps and gap cap (one definition)', () => {
    // Solar: 1000 W at +0/+10m (integrates), +30m is a 20-min gap (skipped),
    // +40m reads -6 W (night noise → clamped to 0 on the pair average),
    // +50m pairs normally.
    const solar = [
      [0, 1000],
      [10 * 60_000, 1000],
      [30 * 60_000, 1000],
      [40 * 60_000, -6],
      [50 * 60_000, 1000],
    ] as const;
    for (const [offset, watts] of solar) {
      homeBattery.insertSample(db, { homeBatteryId: 'GW', tsMs: T0 + offset, solarW: watts });
    }
    buildSeriesRollups(db, T0 + 2 * HOUR);
    const row = readValue('solar', T0);
    // Pairs: 0→10m integrates; 10m→30m exceeds the 15-min cap (skipped);
    // 30→40m and 40→50m average the clamped 0 W night reading with 1000 W.
    expect(row?.sampleCount).toBe(3);
    const pair = (watts: number) => (watts * 600_000) / 3_600_000_000;
    expect(row?.value).toBeCloseTo(pair(1000) + pair(500) + pair(500), 10);
  });

  it('attributes a pair straddling an hour boundary to the later hour', () => {
    homeBattery.insertSample(db, { homeBatteryId: 'GW', tsMs: T0 + 55 * 60_000, solarW: 1000 });
    homeBattery.insertSample(db, { homeBatteryId: 'GW', tsMs: T0 + HOUR + 5 * 60_000, solarW: 1000 });
    buildSeriesRollups(db, T0 + 3 * HOUR);
    const pairKwh = (1000 * 600_000) / 3_600_000_000;
    expect(readValue('solar', T0 + HOUR)?.value).toBeCloseTo(pairKwh, 10);
    // The first hour has no completed pair of its own (its last sample's
    // pair belongs to the later hour) — no row at all.
    expect(rollups.readRollups(db, 'solar', T0, T0 + 1)).toEqual([]);
  });

  it('is idempotent and incremental: reruns add nothing, later hours roll forward', () => {
    // One pair per hour for hours 0–2, with SoC tagged per hour for the
    // avg check (hour 1 = 73).
    const samples: Array<[number, number]> = [
      [0, 70],
      [5 * 60_000, 71],
      [HOUR, 72],
      [HOUR + 5 * 60_000, 74],
      [2 * HOUR, 76],
      [2 * HOUR + 5 * 60_000, 77],
    ];
    for (const [offset, soc] of samples) {
      homeBattery.insertSample(db, {
        homeBatteryId: 'GW',
        tsMs: T0 + offset,
        socPercent: soc,
        gridW: 600,
        solarW: 1000,
        homeLoadW: 500,
        powerW: -600,
      });
    }
    // now = T0+2h05m → completed hours 0–1 (7 rows each).
    expect(buildSeriesRollups(db, T0 + 2 * HOUR + 5 * 60_000)).toBe(14);
    expect(buildSeriesRollups(db, T0 + 2 * HOUR + 5 * 60_000)).toBe(0); // idempotent
    // now = T0+3h05m → hour 2 completes (7 more rows).
    expect(buildSeriesRollups(db, T0 + 3 * HOUR + 5 * 60_000)).toBe(7);
    expect(readValue('battery_soc', T0 + HOUR)?.value).toBe(73); // avg 72, 74
    expect(buildSeriesRollups(db, T0 + 3 * HOUR + 5 * 60_000)).toBe(0);
  });

  it('averages SoC per hour with the sample count behind it', () => {
    for (let i = 0; i < 10; i += 1) {
      evStore.insertSample(db, { vehicleId: VIN, tsMs: T0 + i * 60_000, socPercent: 50 + i });
    }
    buildSeriesRollups(db, T0 + HOUR + 5 * 60_000);
    const row = readValue('ev_soc', T0);
    expect(row?.value).toBe(54.5); // avg 50..59
    expect(row?.sampleCount).toBe(10);
  });

  it('does nothing when no raw samples exist yet', () => {
    expect(buildSeriesRollups(db, T0 + 5 * HOUR)).toBe(0);
    expect(rollups.lastRolledHourMs(db)).toBeNull();
  });
});