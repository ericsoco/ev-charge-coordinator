/**
 * Sent-notification history (notifications) — one row per event dispatched
 * by the notifier fanout; read by GET /api/messages for the Messages tab.
 * Title/body arrive pre-rendered (notifiers/format.ts) so the list matches
 * what ntfy/Slack show. Rows are never pruned (decision 2026-12-11).
 */
import type { DatabaseSync } from 'node:sqlite';
import {
  HOME_SITE,
  type NewNotification,
  type NotificationRow,
  type SiteId,
} from './types.js';

/** Aliased to camelCase — the schema-pin test pins this list. */
const COLUMNS = 'id, site_id AS siteId, ts_ms AS tsMs, type, title, body';

/** Record one dispatched event; returns the row id. */
export function insertNotification(
  db: DatabaseSync,
  notification: NewNotification,
  siteId: SiteId = HOME_SITE
): number {
  const result = db
    .prepare(
      `INSERT INTO notifications (site_id, ts_ms, type, title, body)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(
      siteId,
      notification.tsMs,
      notification.type,
      notification.title,
      notification.body
    );
  return Number(result.lastInsertRowid);
}

export interface NotificationPage {
  rows: NotificationRow[];
  /** A further page exists in this direction (probe row already dropped). */
  hasMore: boolean;
}

/**
 * One cursor page, newest first. `before` walks older (id < cursor),
 * `after` walks newer (id > cursor); no cursor = the newest page. Each
 * direction fetches limit + 1 rows so `hasMore` reflects an actual next
 * row — and the probe row is always the one FARTHEST from the cursor, so
 * the caller's next cursor (max id for `after`, min id for `before`) never
 * skips a row. `after` walks ascending for that reason, then flips its
 * page to newest-first output.
 */
export function recentNotifications(
  db: DatabaseSync,
  options: { limit: number; before?: number | null; after?: number | null },
  siteId: SiteId = HOME_SITE
): NotificationPage {
  const { limit, before = null, after = null } = options;
  if (before !== null && after !== null) {
    throw new Error('before/after are mutually exclusive');
  }
  if (after !== null) {
    const rows = db
      .prepare(
        `SELECT ${COLUMNS} FROM notifications
          WHERE site_id = ? AND id > ?
          ORDER BY id LIMIT ?`
      )
      .all(siteId, after, limit + 1) as unknown as NotificationRow[];
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    rows.reverse();
    return { rows, hasMore };
  }
  const rows =
    before === null
      ? (db
          .prepare(
            `SELECT ${COLUMNS} FROM notifications
              WHERE site_id = ?
              ORDER BY id DESC LIMIT ?`
          )
          .all(siteId, limit + 1) as unknown as NotificationRow[])
      : (db
          .prepare(
            `SELECT ${COLUMNS} FROM notifications
              WHERE site_id = ? AND id < ?
              ORDER BY id DESC LIMIT ?`
          )
          .all(siteId, before, limit + 1) as unknown as NotificationRow[]);
  const hasMore = rows.length > limit;
  if (hasMore) rows.pop();
  return { rows, hasMore };
}