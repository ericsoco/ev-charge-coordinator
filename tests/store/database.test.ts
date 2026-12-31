/**
 * openStore / openStoreReadOnly / migrate — schema v1 and its guards.
 *
 * Isolation: explicit tmp-dir paths (openStore takes dbPath), so nothing here
 * touches a real store; storePath() is asserted against the ECC_CONFIG_DIR
 * that vitest.config.ts sets for every suite.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DatabaseSync } from 'node:sqlite';
import {
  openStore,
  openStoreReadOnly,
  openStoreWritable,
  storePath,
  withTransaction,
} from '../../src/store/database.js';
import { CURRENT_SCHEMA_VERSION } from '../../src/store/migrations/index.js';
import { makeLegacyStoreAt } from './legacy-store.js';
import * as homeBattery from '../../src/store/HomeBatteryStore.js';

let dir: string;
let dbPath: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecc-store-'));
  dbPath = path.join(dir, 'data.sqlite');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function pragma(db: DatabaseSync, name: string): unknown {
  const row = db.prepare(`PRAGMA ${name}`).get() as Record<string, unknown>;
  return row[name];
}

describe('storePath', () => {
  it('lives in the configured config dir', () => {
    expect(storePath()).toBe(
      path.join(process.env.ECC_CONFIG_DIR ?? '', 'data.sqlite')
    );
  });
});

describe('openStore', () => {
  it('creates the file with WAL and every v1 table', () => {
    const db = openStore(dbPath);
    try {
      expect(fs.existsSync(dbPath)).toBe(true);
      expect(pragma(db, 'journal_mode')).toBe('wal');
      expect(pragma(db, 'user_version')).toBe(CURRENT_SCHEMA_VERSION);

      const tables = (
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
          )
          .all() as unknown as { name: string }[]
      )
        .map((row) => row.name)
        .sort();
      expect(tables).toEqual(
        [
          'decisions',
          'events',
          'ev_samples',
          'home_battery_samples',
          'home_energy_counters',
          'notifications',
          'push_subscriptions',
          'session_owners',
          'sessions',
          'series_rollups',
          'weather_forecasts',
          'weather_history',
        ].sort()
      );
    } finally {
      db.close();
    }
  });

  it('creates a missing containing directory owner-only', () => {
    const nested = path.join(dir, 'deeper', 'data.sqlite');
    const db = openStore(nested);
    db.close();
    expect(fs.existsSync(nested)).toBe(true);
    expect(fs.statSync(path.dirname(nested)).mode & 0o777).toBe(0o700);
  });

  it('re-opening is idempotent and keeps data', () => {
    let db = openStore(dbPath);
    db.prepare(
      "INSERT INTO events (site_id, vehicle_id, ts_ms, kind) VALUES ('home', 'VIN', 1, 'plug_in')"
    ).run();
    db.close();

    db = openStore(dbPath);
    try {
      expect(pragma(db, 'user_version')).toBe(CURRENT_SCHEMA_VERSION);
      expect(db.prepare('SELECT COUNT(*) AS n FROM events').get()).toEqual({
        n: 1,
      });
    } finally {
      db.close();
    }
  });

  it('refuses a store written by a newer build instead of guessing', () => {
    const newer = new DatabaseSync(dbPath);
    newer.exec('PRAGMA user_version = 999');
    newer.close();

    expect(() => openStore(dbPath)).toThrow(/newer than this build/);
    // The refused open must not have rewritten the version.
    const check = new DatabaseSync(dbPath, { readOnly: true });
    expect(pragma(check, 'user_version')).toBe(999);
    check.close();
  });

  it('enforces the site_id CHECK enum at the storage layer', () => {
    const db = openStore(dbPath);
    try {
      expect(() =>
        db
          .prepare(
            "INSERT INTO home_battery_samples (site_id, home_battery_id, ts_ms) VALUES ('cabin', 'GW', 1)"
          )
          .run()
      ).toThrow(/CHECK constraint failed/);
    } finally {
      db.close();
    }
  });
});

describe('legacy stores (stale-schema recovery)', () => {
  it('openStore migrates a stale store forward to the current schema', () => {
    makeLegacyStoreAt(dbPath, 3);

    const db = openStore(dbPath);
    try {
      expect(pragma(db, 'user_version')).toBe(CURRENT_SCHEMA_VERSION);
      const names = (db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[]).map(
        (column) => column.name
      );
      expect(names).toContain('target_percent');
      expect(names).toContain('initial_target_percent');
      expect(names).toContain('target_change_reason');
    } finally {
      db.close();
    }
  });

  it('migration 005 backfills initial_target_percent from an armed target', () => {
    // v4: the newer session columns exist, the initial-target pair does not
    // yet — the deliberately-old store this backfill was written for but
    // never tested on.
    makeLegacyStoreAt(dbPath, 4);
    const legacy = new DatabaseSync(dbPath);
    legacy
      .prepare(
        `INSERT INTO sessions (site_id, vehicle_id, home_battery_id, plug_ts_ms, target_percent)
         VALUES ('home', 'VIN-TEST', 'GW-TEST', 1000, 55)`
      )
      .run();
    legacy.close();

    const db = openStore(dbPath);
    try {
      const row = db
        .prepare(
          'SELECT target_percent AS target, initial_target_percent AS initial, ' +
            'target_change_reason AS reason FROM sessions'
        )
        .get();
      expect(row).toEqual({ target: 55, initial: 55, reason: null });
    } finally {
      db.close();
    }
  });
});

describe('schema guard (the version stamp can lie)', () => {
  /**
   * The stamp-lie: another build stamped the store "current" via its own
   * same-numbered migration, so the schema is behind the stamp and migrate()
   * will never catch it up. Reproduces the 2026-11-16 incident shape (a v5
   * schema stamped 6).
   */
  function stampVersion(version: number): void {
    const stamper = new DatabaseSync(dbPath);
    stamper.exec(`PRAGMA user_version = ${version}`);
    stamper.close();
  }

  it('openStore refuses a stamped-current store with an older schema', () => {
    makeLegacyStoreAt(dbPath, 5);
    stampVersion(CURRENT_SCHEMA_VERSION);

    expect(() => openStore(dbPath)).toThrow(/stamp does not match/);
  });

  it('the refusal names the missing artifacts and the repair', () => {
    makeLegacyStoreAt(dbPath, 5);
    stampVersion(CURRENT_SCHEMA_VERSION);

    let message = '';
    try {
      openStore(dbPath);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('table session_owners');
    expect(message).toContain('column sessions.user_charge_limit_percent');
    expect(message).toContain('column sessions.released_ts_ms');
    expect(message).toContain('PRAGMA user_version');
  });

  it('read-only and writable opens refuse the same store', () => {
    makeLegacyStoreAt(dbPath, 5);
    stampVersion(CURRENT_SCHEMA_VERSION);

    expect(() => openStoreReadOnly(dbPath)).toThrow(/stamp does not match/);
    expect(() => openStoreWritable(dbPath)).toThrow(/stamp does not match/);
  });

  it('the refusal leaves the store untouched (the stamp still lies)', () => {
    makeLegacyStoreAt(dbPath, 5);
    stampVersion(CURRENT_SCHEMA_VERSION);

    expect(() => openStore(dbPath)).toThrow();
    const check = new DatabaseSync(dbPath, { readOnly: true });
    expect(pragma(check, 'user_version')).toBe(CURRENT_SCHEMA_VERSION);
    check.close();
  });

  it('an honest store at the current version passes the guard', () => {
    const db = openStore(dbPath); // fresh: migrated + verified
    db.close();
    expect(() => openStore(dbPath)).not.toThrow();
    expect(() => openStoreReadOnly(dbPath)).not.toThrow();
    expect(() => openStoreWritable(dbPath)).not.toThrow();
  });
});

describe('withTransaction', () => {
  it('commits every write on success', () => {
    const db = openStore(dbPath);
    try {
      const ids = withTransaction(db, () => [
        homeBattery.insertSample(db, { homeBatteryId: 'GW', tsMs: 1 }),
        homeBattery.insertCounters(db, { homeBatteryId: 'GW', tsMs: 1 }),
      ]);
      expect(ids).toHaveLength(2);
      expect(homeBattery.latestSample(db)).not.toBeNull();
      expect(homeBattery.latestCounters(db)).not.toBeNull();
    } finally {
      db.close();
    }
  });

  it('rolls back every write when the body throws, and rethrows', () => {
    const db = openStore(dbPath);
    try {
      expect(() =>
        withTransaction(db, () => {
          homeBattery.insertSample(db, { homeBatteryId: 'GW', tsMs: 1 });
          throw new Error('tick failed midway');
        })
      ).toThrow('tick failed midway');
      // The sample must not have survived the rollback.
      expect(homeBattery.latestSample(db)).toBeNull();
      // The connection must be usable afterwards (transaction fully cleared).
      homeBattery.insertSample(db, { homeBatteryId: 'GW', tsMs: 2 });
      expect(homeBattery.latestSample(db)?.tsMs).toBe(2);
    } finally {
      db.close();
    }
  });

  it('returns the body’s value', () => {
    const db = openStore(dbPath);
    try {
      expect(withTransaction(db, () => 42)).toBe(42);
    } finally {
      db.close();
    }
  });
});
