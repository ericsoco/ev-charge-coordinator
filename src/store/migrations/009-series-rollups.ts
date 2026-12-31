/**
 * Hourly series rollups — the long-format downsample table behind deep
 * (>= 1 h bucket) GET /api/series reads. One row per metric x provenance x
 * provider x bucket; `value` is kWh for integrate metrics, percent for avg.
 *
 * `source` is a provenance class, not a vendor: 'sample' rows are computed
 * from our own sensor samples, 'backfill' rows come from vendor cloud
 * history; `provider` records the producing system purely as provenance.
 * The read path keys on `source` only, so a second vendor's backfill needs
 * no query changes.
 */
import type { DatabaseSync } from 'node:sqlite';

export const version = 9;

export function up(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS series_rollups (
      id INTEGER PRIMARY KEY,
      site_id TEXT NOT NULL CHECK (site_id = 'home'),
      metric TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('sample', 'backfill')),
      provider TEXT NOT NULL,
      bucket_start_ms INTEGER NOT NULL,
      bucket_ms INTEGER NOT NULL,
      value REAL NOT NULL,
      sample_count INTEGER NOT NULL,
      UNIQUE (site_id, metric, source, provider, bucket_start_ms)
    );
    CREATE INDEX IF NOT EXISTS idx_series_rollups_metric_range
      ON series_rollups (site_id, metric, bucket_start_ms);
  `);
}