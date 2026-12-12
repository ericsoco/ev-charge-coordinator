/**
 * Messages-tab list math — pure, no DOM (the bsocChart.ts pattern):
 * durable page merging (newest-first by id, incoming wins), the display
 * merge with the session test rows (ts desc, stable within source), the
 * cursor derivations, and the "N new" arrival count.
 */
import type { ApiMessage } from '../../../src/api/types';

/**
 * Merge durable cursor pages: deduped by id, incoming wins, newest first
 * (ids are monotonic, so id desc is arrival order).
 */
export function mergeDurable(
  current: readonly ApiMessage[],
  incoming: readonly ApiMessage[]
): ApiMessage[] {
  const byId = new Map<number, ApiMessage>();
  for (const row of current) byId.set(row.id, row);
  for (const row of incoming) byId.set(row.id, row);
  return [...byId.values()].sort((a, b) => b.id - a.id);
}

/**
 * Display order for the rendered list: durable pages + session test rows
 * by tsMs desc. Array.prototype.sort is stable, so same-ts rows keep their
 * source order (durable block first).
 */
export function mergeRows(
  durable: readonly ApiMessage[],
  testRows: readonly ApiMessage[]
): ApiMessage[] {
  return [...durable, ...testRows].sort((a, b) => b.tsMs - a.tsMs);
}

/** Cursor for `before` — the oldest loaded id (null when nothing loaded). */
export function oldestId(rows: readonly ApiMessage[]): number | null {
  return rows.length === 0 ? null : rows[rows.length - 1].id;
}

/** Cursor for `after` — the newest loaded id (null when nothing loaded). */
export function newestId(rows: readonly ApiMessage[]): number | null {
  return rows.length === 0 ? null : rows[0].id;
}

/** Rows in `next` that were not in `previous` — the "N new" pill count. */
export function countNew(
  previous: readonly ApiMessage[],
  next: readonly ApiMessage[]
): number {
  const seen = new Set(previous.map((row) => row.id));
  let fresh = 0;
  for (const row of next) {
    if (!seen.has(row.id)) fresh += 1;
  }
  return fresh;
}