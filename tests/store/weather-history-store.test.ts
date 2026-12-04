/**
 * WeatherHistoryStore: hourly rows upserted in place — a refresh updates
 * the values + stamp without growing the table; range reads are bounded.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { DatabaseSync } from 'node:sqlite';
import { openStore } from '../../src/store/database.js';
import * as history from '../../src/store/WeatherHistoryStore.js';

let dir: string;
let db: DatabaseSync;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecc-whx-'));
  db = openStore(path.join(dir, 'data.sqlite'));
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('upsertHours / readRange', () => {
  it('round-trips a batch, ordered by hour', () => {
    const inserted = history.upsertHours(
      db,
      [
        { hourTsMs: 3_000, weatherCode: 1, isDay: 1, irradianceWm2: 120.5 },
        { hourTsMs: 1_000, weatherCode: 45, isDay: 0 },
        { hourTsMs: 2_000, weatherCode: 61, isDay: 1, irradianceWm2: 0 },
      ],
      9_000
    );
    expect(inserted).toBe(3);

    const rows = history.readRange(db, 0, 10_000);
    expect(rows.map((row) => row.hourTsMs)).toEqual([1_000, 2_000, 3_000]);
    expect(rows[0]).toMatchObject({
      siteId: 'home',
      weatherCode: 45,
      isDay: 0,
      irradianceWm2: null,
      fetchedTsMs: 9_000,
    });
  });

  it('upserts the same hour in place: one row, values + stamp refreshed', () => {
    history.upsertHours(db, [{ hourTsMs: 1_000, weatherCode: 2, isDay: 1, irradianceWm2: 10 }], 1);
    history.upsertHours(db, [{ hourTsMs: 1_000, weatherCode: 61, isDay: 0, irradianceWm2: 40 }], 2);

    const rows = history.readRange(db, 0, 10_000);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ weatherCode: 61, isDay: 0, irradianceWm2: 40, fetchedTsMs: 2 });
  });

  it('keeps nulls, bounds the range, and no-ops on empty input', () => {
    history.upsertHours(db, [], 1); // no-op
    history.upsertHours(db, [{ hourTsMs: 1_000, weatherCode: null, isDay: null }], 5);
    history.upsertHours(db, [{ hourTsMs: 9_000, weatherCode: 0, isDay: 1 }], 5);

    expect(history.readRange(db, 0, 2_000)).toHaveLength(1);
    expect(history.readRange(db, 3_000, 8_000)).toHaveLength(0); // 9_000 is outside the window
    const rows = history.readRange(db, 0, 10_000);
    expect(rows[0]).toMatchObject({ weatherCode: null, isDay: null, irradianceWm2: null });
  });
});
