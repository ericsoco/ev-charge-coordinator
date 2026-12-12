/**
 * Notifications + push subscriptions — the Messages tab's history and the
 * web-push device registry (both introduced together so the live store's
 * leftovers land in one stamped version).
 *
 * Rebuild, don't trust: the live store may already carry a `notifications`
 * table stamped by an abandoned branch whose type CHECK predates
 * `session-released`. SQLite cannot ALTER a CHECK, so a stale table is
 * dropped and recreated (rows are cleared either way — recording begins
 * with this migration). `push_subscriptions` only ever needs the fresh
 * path (its shape never drifted).
 */
import type { DatabaseSync } from 'node:sqlite';

export const version = 8;

export function up(db: DatabaseSync): void {
  const existing = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notifications'`)
    .get() as { sql: string } | undefined;
  if (existing !== undefined && !existing.sql.includes("'session-released'")) {
    db.exec('DROP TABLE notifications'); // stale CHECK; rows are cleared below regardless
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY,
      site_id TEXT NOT NULL CHECK (site_id = 'home'),
      ts_ms INTEGER NOT NULL,
      type TEXT NOT NULL CHECK (type IN (
        'plug-in-detected', 'decision-made', 'charging-started',
        'charging-stopped', 'session-retargeted', 'session-released',
        'failure', 'test'
      )),
      title TEXT NOT NULL,
      body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_notifications_site_ts
      ON notifications (site_id, ts_ms);
    DELETE FROM notifications;
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id INTEGER PRIMARY KEY,
      site_id TEXT NOT NULL CHECK (site_id = 'home'),
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_ts_ms INTEGER NOT NULL
    );
  `);
}