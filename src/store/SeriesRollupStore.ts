/**
 * Series rollups — long-format pre-aggregated buckets behind deep
 * (≥ 1 h bucket) /api/series reads: one row per metric × provenance ×
 * provider × bucket. Upserts are idempotent (the rollup builder re-runs
 * the boundary hour safely); reads are bucket-overlap range scans keyed on
 * metric only — `source` never enters vendor logic.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { SeriesMetricName } from '../api/types.js';
import {
  HOME_SITE,
  type NewSeriesRollup,
  type SeriesRollupRow,
  type SiteId,
} from './types.js';

/**
 * Aliased to camelCase so the driver output *is* the SeriesRollupRow shape —
 * no Raw* mirror interface, no per-row mapper. The schema-pin test pins this
 * alias list to the DDL and the interface.
 */
const COLUMNS = [
  'id',
  'site_id AS siteId',
  'metric',
  'source',
  'provider',
  'bucket_start_ms AS bucketStartMs',
  'bucket_ms AS bucketMs',
  'value',
  'sample_count AS sampleCount',
].join(', ');

/**
 * Insert or refresh a batch of rollup rows atomically (opens its own
 * transaction only when the connection isn't already inside one, so the
 * rollup builder can commit its whole pass at once). Empty input is a
 * no-op. Returns rows touched.
 */
export function upsertRollups(
  db: DatabaseSync,
  rows: readonly NewSeriesRollup[],
  siteId: SiteId = HOME_SITE
): number {
  if (rows.length === 0) return 0;
  const statement = db.prepare(
    `INSERT INTO series_rollups
       (site_id, metric, source, provider, bucket_start_ms, bucket_ms, value, sample_count)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (site_id, metric, source, provider, bucket_start_ms) DO UPDATE SET
       bucket_ms = excluded.bucket_ms,
       value = excluded.value,
       sample_count = excluded.sample_count`
  );
  const ownsTransaction = !db.isTransaction;
  if (ownsTransaction) db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of rows) {
      statement.run(
        siteId,
        row.metric,
        row.source,
        row.provider,
        row.bucketStartMs,
        row.bucketMs,
        row.value,
        row.sampleCount
      );
    }
    if (ownsTransaction) db.exec('COMMIT');
  } catch (error) {
    if (ownsTransaction) db.exec('ROLLBACK');
    throw error;
  }
  return rows.length;
}

/**
 * Rows whose bucket [bucketStartMs, bucketStartMs + bucketMs) overlaps
 * [fromMs, toMs), ordered by bucket start — the shape the read path
 * re-buckets into the requested (≥ 1 h) target bucket.
 */
export function readRollups(
  db: DatabaseSync,
  metric: SeriesMetricName,
  fromMs: number,
  toMs: number,
  siteId: SiteId = HOME_SITE
): SeriesRollupRow[] {
  const rows = db
    .prepare(
      `SELECT ${COLUMNS} FROM series_rollups
        WHERE site_id = ? AND metric = ?
          AND bucket_start_ms < ? AND bucket_start_ms + bucket_ms > ?
        ORDER BY bucket_start_ms`
    )
    .all(siteId, metric, toMs, fromMs) as unknown as SeriesRollupRow[];
  return rows;
}

/**
 * Newest hour rolled up from our own samples (MAX bucket start over
 * `source = 'sample'` rows, optionally scoped to one metric), or null when
 * nothing has been rolled yet.
 *
 * Two consumers: the read path starts its raw tail just after this hour
 * (everything at/before it is served from rollups), and the prune path caps
 * its cutoff here so raw samples are never deleted before they are rolled.
 */
export function lastRolledHourMs(
  db: DatabaseSync,
  siteId: SiteId = HOME_SITE,
  metric?: SeriesMetricName
): number | null {
  const row =
    metric === undefined
      ? (db
          .prepare(
            `SELECT MAX(bucket_start_ms) AS m FROM series_rollups
              WHERE site_id = ? AND source = 'sample'`
          )
          .get(siteId) as { m: number | bigint | null })
      : (db
          .prepare(
            `SELECT MAX(bucket_start_ms) AS m FROM series_rollups
              WHERE site_id = ? AND source = 'sample' AND metric = ?`
          )
          .get(siteId, metric) as { m: number | bigint | null });
  return row.m === null ? null : Number(row.m);
}