/**
 * NotificationStore + migration 008: round-trip fidelity, cursor pages in
 * both directions (no skips across page boundaries), and the stale-table
 * rebuild the live store needs — its pre-`session-released` CHECK cannot be
 * ALTERed, so the migration drops and recreates the table, clearing
 * pre-feature rows (recording starts at the migration).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { DatabaseSync } from 'node:sqlite';
import { openStore } from '../../src/store/database.js';
import * as notifications from '../../src/store/NotificationStore.js';
import { up as up008 } from '../../src/store/migrations/008-notifications.js';

let dir: string;
let db: DatabaseSync;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecc-notify-'));
  db = openStore(path.join(dir, 'data.sqlite'));
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The abandoned branch's table shape: CHECK predates session-released. */
const STALE_DDL = `CREATE TABLE notifications (
  id INTEGER PRIMARY KEY,
  site_id TEXT NOT NULL CHECK (site_id = 'home'),
  ts_ms INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type IN (
    'plug-in-detected', 'decision-made', 'charging-started',
    'charging-stopped', 'session-retargeted', 'failure', 'test'
  )),
  title TEXT NOT NULL,
  body TEXT NOT NULL
)`;

function notificationsSql(): string {
  return (
    db
      .prepare(
        `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notifications'`
      )
      .get() as { sql: string }
  ).sql;
}

describe('insertNotification / recentNotifications', () => {
  it('round-trips a row through the aliased shape', () => {
    const id = notifications.insertNotification(db, {
      tsMs: 1_000,
      type: 'charging-started',
      title: '[evcc] charging started',
      body: '⚡️ charging started (SoC 46%)',
    });
    expect(id).toBeGreaterThan(0);
    const page = notifications.recentNotifications(db, { limit: 10 });
    expect(page.hasMore).toBe(false);
    expect(page.rows).toEqual([
      {
        id,
        siteId: 'home',
        tsMs: 1_000,
        type: 'charging-started',
        title: '[evcc] charging started',
        body: '⚡️ charging started (SoC 46%)',
      },
    ]);
  });

  it('returns the newest page first and reports hasMore', () => {
    for (let i = 1; i <= 5; i++) {
      notifications.insertNotification(db, {
        tsMs: i, type: 'test', title: `t${i}`, body: `b${i}`,
      });
    }
    const first = notifications.recentNotifications(db, { limit: 3 });
    expect(first.rows.map((row) => row.id)).toEqual([5, 4, 3]);
    expect(first.hasMore).toBe(true);
    const rest = notifications.recentNotifications(db, { limit: 10 });
    expect(rest.rows.map((row) => row.id)).toEqual([5, 4, 3, 2, 1]);
    expect(rest.hasMore).toBe(false);
  });

  it('walks older with before — pages never skip a row', () => {
    for (let i = 1; i <= 5; i++) {
      notifications.insertNotification(db, { tsMs: i, type: 'test', title: `t${i}`, body: 'b' });
    }
    const seen: number[] = [];
    let before: number | null = null;
    for (;;) {
      const page = notifications.recentNotifications(
        db,
        before === null ? { limit: 2 } : { limit: 2, before }
      );
      seen.push(...page.rows.map((row) => row.id));
      if (!page.hasMore) break;
      before = Math.min(...page.rows.map((row) => row.id));
    }
    expect(seen).toEqual([5, 4, 3, 2, 1]);
  });

  it('walks newer with after — closest-first pages, newest-first output', () => {
    for (let i = 1; i <= 5; i++) {
      notifications.insertNotification(db, { tsMs: i, type: 'test', title: `t${i}`, body: 'b' });
    }
    const first = notifications.recentNotifications(db, { limit: 2, after: 2 });
    // Probe row (id 5, farthest from the cursor) is dropped, not skipped.
    expect(first.rows.map((row) => row.id)).toEqual([4, 3]);
    expect(first.hasMore).toBe(true);
    const second = notifications.recentNotifications(db, {
      limit: 2,
      after: Math.max(...first.rows.map((row) => row.id)),
    });
    expect(second.rows.map((row) => row.id)).toEqual([5]);
    expect(second.hasMore).toBe(false);
  });

  it('rejects before and after together', () => {
    expect(() =>
      notifications.recentNotifications(db, { limit: 5, before: 3, after: 1 })
    ).toThrow(/mutually exclusive/);
  });
});

describe('migration 008', () => {
  it('rebuilds a stale CHECK, accepts session-released, and clears old rows', () => {
    db.exec('DROP TABLE notifications');
    db.exec(STALE_DDL);
    db.exec(
      `INSERT INTO notifications (site_id, ts_ms, type, title, body)
       VALUES ('home', 1, 'test', 'stale', 'stale')`
    );

    up008(db);

    expect(notificationsSql()).toContain("'session-released'");
    expect(() =>
      notifications.insertNotification(db, {
        tsMs: 2, type: 'session-released', title: 'x', body: 'y',
      })
    ).not.toThrow();
    // Pre-feature debris is cleared by the migration run itself.
    const rows = notifications.recentNotifications(db, { limit: 10 }).rows;
    expect(rows.map((row) => row.type)).toEqual(['session-released']);
    const index = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_notifications_site_ts'`
      )
      .get();
    expect(index).toBeDefined();
  });

  it('re-running over an up-to-date store is a no-op schema-wise', () => {
    notifications.insertNotification(db, {
      tsMs: 1, type: 'failure', title: 'x', body: 'y',
    });
    expect(() => up008(db)).not.toThrow();
    expect(notificationsSql()).toContain("'session-released'");
    expect(() =>
      db
        .prepare(
          `INSERT INTO push_subscriptions
             (site_id, endpoint, p256dh, auth, created_ts_ms)
           VALUES ('home', 'https://push', 'k', 'a', 1)`
        )
        .run()
    ).not.toThrow();
  });
});