/**
 * Hourly series rollups: compute every completed hour that has raw samples
 * but no rollup rows, using the same queryRawSeries the API serves at a
 * 1 h bucket — one integration definition (gap cap, clamps, sign rules)
 * feeds both stored rollups and raw reads.
 *
 * The whole pass runs in one transaction (no per-metric partial state),
 * resumes per metric from that metric's newest rolled hour (or its first
 * raw sample), and upserts idempotently — safe to re-run any number of
 * times. The daemon runs it at boot and hourly, BEFORE retention-prune so
 * raw samples are never deleted un-rolled.
 */
import type { DatabaseSync } from 'node:sqlite';
import {
  MAX_GAP_MS,
  ROLLUP_MIN_BUCKET_MS,
  SERIES_METRICS,
  queryRawSeries,
  type SeriesMetricName,
} from '../api/series.js';
import { HOME_SITE, type NewSeriesRollup, type SiteId } from '../store/types.js';
import * as rollupStore from '../store/SeriesRollupStore.js';
import type { ScheduledTask } from './scheduler.js';

/** Rollup cadence: one pass per completed hour (boot + hourly). */
export const ROLLUP_TASK_MS = 3_600_000;

/**
 * `provider` for rows computed from our own samples. Backfill rows carry
 * the vendor adapter's name instead; provenance only — the read path keys
 * on `source`.
 */
export const SAMPLE_PROVIDER = 'evcc';

/** First raw sample that can contribute to a metric's rollups, or null. */
function firstSampleTs(
  db: DatabaseSync,
  metric: SeriesMetricName,
  siteId: SiteId
): number | null {
  const def = SERIES_METRICS[metric];
  const row = db
    .prepare(
      `SELECT MIN(ts_ms) AS m FROM ${def.table}
        WHERE site_id = ? AND ${def.column} IS NOT NULL`
    )
    .get(siteId) as { m: number | bigint | null };
  return row.m === null ? null : Number(row.m);
}

/**
 * Roll every completed hour not yet covered, for every metric. Returns the
 * number of rollup rows upserted (0 = nothing to do).
 *
 * `nowMs` decides completeness: the hour containing now is still receiving
 * samples and is only rolled on a later pass (the read path serves it from
 * the raw tail meanwhile).
 */
export function buildSeriesRollups(
  db: DatabaseSync,
  nowMs: number,
  siteId: SiteId = HOME_SITE
): number {
  const lastCompletedStart =
    Math.floor(nowMs / ROLLUP_MIN_BUCKET_MS) * ROLLUP_MIN_BUCKET_MS - ROLLUP_MIN_BUCKET_MS;
  if (lastCompletedStart < 0) return 0;
  // Fast path: every metric resumes from its own newest row anyway, so a
  // global "already current" check is only a cheap short-circuit.
  const existing = rollupStore.lastRolledHourMs(db, siteId);
  if (existing !== null && existing >= lastCompletedStart) return 0;

  const metrics = Object.keys(SERIES_METRICS) as SeriesMetricName[];
  let total = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const metric of metrics) {
      const own = rollupStore.lastRolledHourMs(db, siteId, metric);
      const first = own === null ? firstSampleTs(db, metric, siteId) : own;
      if (first === null) continue; // no raw samples for this metric yet
      // Resume AFTER the newest rolled hour (already committed correctly),
      // but start the query MAX_GAP_MS earlier: LAG is window-local, so a
      // window beginning exactly at the first new hour would drop the pair
      // straddling it — an energy hole in every newly created hour. The
      // lookback covers every pair the gap cap could still admit; rows for
      // already-rolled hours are filtered out below (idempotent re-writes
      // of correct data are pointless, and partial recomputes would be
      // wrong).
      const from = own === null ? first : own + ROLLUP_MIN_BUCKET_MS;
      const windowStart = Math.max(0, from - MAX_GAP_MS);
      const rows = queryRawSeries(
        db,
        metric,
        windowStart,
        lastCompletedStart + ROLLUP_MIN_BUCKET_MS - 1,
        ROLLUP_MIN_BUCKET_MS,
        siteId
      ).filter((row) => row.bucket >= Math.floor(from / ROLLUP_MIN_BUCKET_MS) * ROLLUP_MIN_BUCKET_MS);
      if (rows.length === 0) continue;
      const batch: NewSeriesRollup[] = rows.map((row) => ({
        metric,
        source: 'sample',
        provider: SAMPLE_PROVIDER,
        bucketStartMs: row.bucket,
        bucketMs: ROLLUP_MIN_BUCKET_MS,
        value: row.value,
        sampleCount: row.sampleCount,
      }));
      total += rollupStore.upsertRollups(db, batch, siteId);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return total;
}

/** The daemon's rollup task — boot + every completed hour, before retention-prune. */
export function createSeriesRollupTask(options: {
  db: DatabaseSync;
  log: (message: string) => void;
  nowMs: () => number;
}): ScheduledTask {
  return {
    name: 'series-rollup',
    everyMs: ROLLUP_TASK_MS,
    run: () => {
      const rows = buildSeriesRollups(options.db, options.nowMs());
      if (rows > 0) {
        options.log(`[daemon] series-rollup upserted ${rows} hourly rows`);
      }
    },
  };
}