/**
 * HistoryBackfill task: seam consumption (never a vendor), six long-format
 * daily rows per day, idempotent upserts, the local-date range shape, and
 * the one-time skip notices (no service / no seam / unauthenticated).
 * Offline against a temp store; fixed clock.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { DatabaseSync } from 'node:sqlite';
import { openStore } from '../../src/store/database.js';
import * as rollups from '../../src/store/SeriesRollupStore.js';
import {
  BACKFILL_DAYS,
  createHistoryBackfillTask,
  toBackfillRows,
} from '../../src/daemon/HistoryBackfill.js';
import type { BatteryService, DailyEnergyRow } from '../../src/types/battery.js';

const DAY = 86_400_000;
/** Fixed local-noon clock so local-date strings are stable in any TZ. */
const NOW = new Date(2026, 11, 10, 12, 0, 0).getTime();

let db: DatabaseSync;
let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecc-backfill-'));
  db = openStore(path.join(dir, 'data.sqlite'));
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function day(offsetDays: number, solar = 5): DailyEnergyRow {
  const date = new Date(NOW - offsetDays * DAY);
  const midnight = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  return {
    dayStartTsMs: midnight,
    solar,
    gridImport: 1,
    gridExport: 2,
    batteryCharge: 3,
    batteryDischarge: 4,
    homeLoad: 6,
  };
}

interface FakeOptions {
  days?: DailyEnergyRow[];
  seam?: boolean;
  authenticated?: boolean;
}

function fakeBattery(options: FakeOptions = {}): {
  battery: BatteryService;
  requests: Array<[string, string]>;
} {
  const requests: Array<[string, string]> = [];
  const battery: BatteryService = {
    initialize: async () => {},
    getStateOfCharge: async () => 0,
    getStats: async () => ({ current: {} as never, totals: {} as never }),
    isAuthenticated: () => options.authenticated ?? true,
    getName: () => 'FranklinWH aPower',
    disconnect: async () => {},
    ...(options.seam === false
      ? {}
      : {
          getDailyEnergyHistory: async (fromDate: string, toDate: string) => {
            requests.push([fromDate, toDate]);
            return options.days ?? [];
          },
        }),
  };
  return { battery, requests };
}

describe('toBackfillRows', () => {
  it('expands each day into six provenance-tagged daily rollup rows', () => {
    const rows = toBackfillRows([day(3)], 'FranklinWH aPower');
    expect(rows).toHaveLength(6);
    expect(rows.every((row) => row.source === 'backfill')).toBe(true);
    expect(rows.every((row) => row.provider === 'FranklinWH aPower')).toBe(true);
    expect(rows.every((row) => row.bucketMs === DAY)).toBe(true);
    expect(rows.every((row) => row.bucketStartMs === day(3).dayStartTsMs)).toBe(true);
    expect(rows.map((row) => row.metric).sort()).toEqual([
      'battery_charge',
      'battery_discharge',
      'grid_export',
      'grid_import',
      'home_load',
      'solar',
    ]);
    expect(rows.find((row) => row.metric === 'solar')?.value).toBe(5);
    expect(rows.find((row) => row.metric === 'home_load')?.value).toBe(6);
  });
});

describe('createHistoryBackfillTask', () => {
  it('requests [now-400d, now-1d] as local dates and upserts idempotently', async () => {
    const { battery, requests } = fakeBattery({ days: [day(2), day(400)] });
    const logs: string[] = [];
    const task = createHistoryBackfillTask({
      db,
      battery,
      log: (message) => logs.push(message),
      nowMs: () => NOW,
    });
    const localIso = (ts: number): string => {
      const d = new Date(ts);
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    };

    await task.run();
    expect(requests).toEqual([
      [localIso(NOW - BACKFILL_DAYS * DAY), localIso(NOW - DAY)],
    ]);
    expect(rollups.readRollups(db, 'solar', 0, Number.MAX_SAFE_INTEGER)).toHaveLength(2);
    expect(logs.join('\n')).toMatch(/history-backfill upserted 12 daily rows/);

    // Idempotent: the second run overwrites the same unique keys.
    await task.run();
    const rows = rollups.readRollups(db, 'solar', 0, Number.MAX_SAFE_INTEGER);
    expect(rows).toHaveLength(2);
    expect(rollups.readRollups(db, 'grid_import', 0, Number.MAX_SAFE_INTEGER)).toHaveLength(2);
  });

  it('skips with a one-time notice: no service, no seam, unauthenticated', async () => {
    const logs: string[] = [];
    const log = (message: string): void => {
      logs.push(message);
    };

    const noService = createHistoryBackfillTask({ db, battery: null, log, nowMs: () => NOW });
    await noService.run();
    await noService.run();
    expect(logs.filter((line) => line.includes('service unavailable'))).toHaveLength(1);

    const noSeam = createHistoryBackfillTask({
      db,
      battery: fakeBattery({ seam: false }).battery,
      log,
      nowMs: () => NOW,
    });
    await noSeam.run();
    await noSeam.run();
    expect(logs.filter((line) => line.includes('no daily energy history'))).toHaveLength(1);

    const unauthenticated = createHistoryBackfillTask({
      db,
      battery: fakeBattery({ authenticated: false }).battery,
      log,
      nowMs: () => NOW,
    });
    await unauthenticated.run();
    await unauthenticated.run();
    expect(logs.filter((line) => line.includes('not authenticated'))).toHaveLength(1);

    expect(rollups.readRollups(db, 'solar', 0, Number.MAX_SAFE_INTEGER)).toEqual([]);
  });

  it('logs loudly and stores nothing when the seam reports no days', async () => {
    const { battery } = fakeBattery({ days: [] });
    const logs: string[] = [];
    const task = createHistoryBackfillTask({
      db,
      battery,
      log: (message) => logs.push(message),
      nowMs: () => NOW,
    });
    await task.run();
    expect(rollups.readRollups(db, 'solar', 0, Number.MAX_SAFE_INTEGER)).toEqual([]);
    // An empty 400-day fetch is a symptom (it hid the wrong-wire-name bug),
    // so it must leave a trace instead of returning silently.
    expect(logs.join('\n')).toMatch(/no days returned for .* — check Franklin history/);
  });
});