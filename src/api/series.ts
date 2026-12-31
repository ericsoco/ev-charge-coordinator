/**
 * Time-series reads for GET /api/series: metric registry, parameter
 * validation, and server-side downsampling so the charts never pull raw rows.
 *
 * Buckets are epoch-aligned multiples of bucketMs. `avg` metrics take a
 * per-bucket AVG; `integrate` metrics trapezoid-integrate the instantaneous
 * W columns into kWh server-side (kWh buckets from the sampled W
 * columns), attributing each sample pair to the LATER sample's bucket. Pairs
 * further apart than MAX_GAP_MS are skipped — a daemon outage is an
 * unobserved window, not energy.
 *
 * Reads at hour-aligned buckets ≥ 1 h are served from hourly rollups plus a
 * raw tail (queryRollupSeries); everything else reads the raw tables
 * directly (queryRawSeries — also the rollup builder's engine).
 */
import type { DatabaseSync } from 'node:sqlite';
import { HOME_SITE, type SiteId } from '../store/types.js';
import { lastRolledHourMs, readRollups } from '../store/SeriesRollupStore.js';
import { ApiError } from './ApiError.js';
import { intParam } from './params.js';
import type {
  SeriesAggregation,
  SeriesMetricName,
  SeriesResult,
  SeriesUnit,
} from './types.js';
import { autoBucketMs } from './types.js';

export type { SeriesAggregation, SeriesMetricName, SeriesResult, SeriesUnit } from './types.js';
// Shared auto-bucket contract lives in types.ts (web pins it too); re-exported
// here so server-side imports keep one entry point.
export { AUTO_MAX_POINTS, autoBucketMs } from './types.js';

export interface MetricDef {
  table: 'ev_samples' | 'home_battery_samples';
  /** Column aggregated (`avg`) or NULL-filtered (`integrate`). */
  column: string;
  unit: SeriesUnit;
  aggregation: SeriesAggregation;
  /**
   * `integrate` only: per-sample power expression in W, non-negative.
   * Whitelisted constants built from `column` — never request input.
   * Sign convention: grid_w > 0 = import, < 0 = export (gateway balance:
   * solar + grid import + battery discharge = home load).
   */
  powerExpr?: string;
}

export const SERIES_METRICS = {
  ev_soc: { table: 'ev_samples', column: 'soc_percent', unit: 'percent', aggregation: 'avg' },
  battery_soc: {
    table: 'home_battery_samples',
    column: 'soc_percent',
    unit: 'percent',
    aggregation: 'avg',
  },
  grid_import: {
    table: 'home_battery_samples',
    column: 'grid_w',
    unit: 'kwh',
    aggregation: 'integrate',
    powerExpr: 'MAX(grid_w, 0)',
  },
  grid_export: {
    table: 'home_battery_samples',
    column: 'grid_w',
    unit: 'kwh',
    aggregation: 'integrate',
    powerExpr: 'MAX(-grid_w, 0)',
  },
  // battery_use/p_fhp sign (verified against the gateway balance
  // power_w ≈ home_load − solar − grid and the day-so-far counters):
  // positive = discharging, negative = charging.
  battery_charge: {
    table: 'home_battery_samples',
    column: 'power_w',
    unit: 'kwh',
    aggregation: 'integrate',
    powerExpr: 'MAX(-power_w, 0)',
  },
  battery_discharge: {
    table: 'home_battery_samples',
    column: 'power_w',
    unit: 'kwh',
    aggregation: 'integrate',
    powerExpr: 'MAX(power_w, 0)',
  },
  solar: {
    table: 'home_battery_samples',
    column: 'solar_w',
    unit: 'kwh',
    aggregation: 'integrate',
    // Clamp: night-time sensor noise reads slightly negative (seen: -6 W).
    powerExpr: 'MAX(solar_w, 0)',
  },
  home_load: {
    table: 'home_battery_samples',
    column: 'home_load_w',
    unit: 'kwh',
    aggregation: 'integrate',
    powerExpr: 'MAX(home_load_w, 0)',
  },
} as const satisfies Record<SeriesMetricName, MetricDef>;

/** Hard cap with an explicit bucket — bounds response size. */
export const MAX_POINTS = 4_000;
/** Explicit buckets below this are rejected (finer than the 1-minute sample cadence). */
export const MIN_BUCKET_MS = 1_000;
/** Range cap: ~3 years, well past the chart's 1-year max zoom; guards from/to typos. */
export const MAX_SPAN_MS = 3 * 366 * 86_400_000;
/** Integration skips pairs further apart than this (daemon downtime = unobserved). */
export const MAX_GAP_MS = 15 * 60_000;

export interface SeriesParams {
  metric: SeriesMetricName;
  fromMs: number;
  toMs: number;
  bucketMs: number;
}
/** Validate ?metric&from&to&bucket; throws ApiError(400) with a fix-it message. */
export function parseSeriesParams(query: Record<string, unknown>): SeriesParams {
  const metric = query.metric;
  if (typeof metric !== 'string' || !(metric in SERIES_METRICS)) {
    throw new ApiError(
      400,
      `metric is required and must be one of: ${Object.keys(SERIES_METRICS).join(', ')}`
    );
  }
  const fromMs = intParam(query, 'from');
  const toMs = intParam(query, 'to');
  if (fromMs === undefined || toMs === undefined) {
    throw new ApiError(400, 'from and to are required (epoch milliseconds)');
  }
  if (fromMs < 0) throw new ApiError(400, 'from must be >= 0 (epoch milliseconds)');
  if (toMs <= fromMs) throw new ApiError(400, 'to must be greater than from');
  const spanMs = toMs - fromMs;
  if (spanMs > MAX_SPAN_MS) {
    throw new ApiError(400, `range spans more than ${Math.round(MAX_SPAN_MS / 86_400_000)} days`);
  }
  const explicit = intParam(query, 'bucket');
  let bucketMs: number;
  if (explicit === undefined) {
    bucketMs = autoBucketMs(spanMs);
  } else {
    if (explicit < MIN_BUCKET_MS) {
      throw new ApiError(400, `bucket must be >= ${MIN_BUCKET_MS} ms`);
    }
    bucketMs = explicit;
  }
  if (spanMs / bucketMs > MAX_POINTS) {
    throw new ApiError(
      400,
      `bucket ${bucketMs} ms over ${spanMs} ms would exceed ${MAX_POINTS} points — ` +
        'raise bucket or narrow the range'
    );
  }
  return { metric: metric as SeriesMetricName, fromMs, toMs, bucketMs };
}

interface BucketRow {
  bucket: number | bigint;
  v?: number | bigint | null;
  kwh?: number | bigint | null;
  /** avg: samples averaged; integrate: pairs integrated (re-bucketing weight). */
  n?: number | bigint;
}

/**
 * One aggregated bucket: epoch-aligned start, aggregated value, and the row
 * weight behind it (samples for avg, pairs for integrate).
 */
export interface SeriesBucket {
  bucket: number;
  value: number;
  sampleCount: number;
}

/** Rollups serve reads at whole-hour buckets or coarser (hour-aligned). */
export const ROLLUP_MIN_BUCKET_MS = 3_600_000;

/**
 * Run the raw-table query with server-side downsampling. Both statements are
 * fully parameterized; table/column/expression fragments come only from
 * SERIES_METRICS (never request input). W·ms ÷ 3.6e9 = kWh.
 *
 * The ONE integration definition: /api/series serves it directly for
 * sub-hour buckets and for the raw tail of deeper reads, and the rollup
 * builder stores it at a 1 h bucket (src/daemon/SeriesRollups.ts) — gap cap,
 * clamps, and sign rules cannot drift between the two.
 */
export function queryRawSeries(
  db: DatabaseSync,
  metric: SeriesMetricName,
  fromMs: number,
  toMs: number,
  bucketMs: number,
  siteId: SiteId = HOME_SITE
): SeriesBucket[] {
  const def = SERIES_METRICS[metric];
  const rows: BucketRow[] =
    def.aggregation === 'avg'
      ? (db
          .prepare(
            `SELECT CAST(ts_ms / ? AS INTEGER) * ? AS bucket, AVG(${def.column}) AS v,
                    COUNT(${def.column}) AS n
               FROM ${def.table}
              WHERE site_id = ? AND ts_ms >= ? AND ts_ms <= ? AND ${def.column} IS NOT NULL
              GROUP BY bucket
              ORDER BY bucket`
          )
          .all(bucketMs, bucketMs, siteId, fromMs, toMs) as unknown as BucketRow[])
      : (db
          .prepare(
            `WITH s AS (
               SELECT ts_ms,
                      ${def.powerExpr} AS w,
                      LAG(ts_ms) OVER (ORDER BY ts_ms, id) AS prev_ts,
                      LAG(${def.powerExpr}) OVER (ORDER BY ts_ms, id) AS prev_w
                 FROM ${def.table}
                WHERE site_id = ? AND ts_ms >= ? AND ts_ms <= ? AND ${def.column} IS NOT NULL
             )
             SELECT CAST(ts_ms / ? AS INTEGER) * ? AS bucket,
                    SUM((prev_w + w) / 2.0 * (ts_ms - prev_ts)) / 3600000000.0 AS kwh,
                    COUNT(*) AS n
               FROM s
              WHERE prev_ts IS NOT NULL AND ts_ms - prev_ts <= ?
              GROUP BY bucket
              ORDER BY bucket`
          )
          .all(siteId, fromMs, toMs, bucketMs, bucketMs, MAX_GAP_MS) as unknown as BucketRow[]);

  const valueKey = def.aggregation === 'avg' ? 'v' : 'kwh';
  return rows.map((row) => ({
    bucket: Number(row.bucket),
    value: Number(row[valueKey]),
    sampleCount: row.n === undefined ? 0 : Number(row.n),
  }));
}

/**
 * Rollup-backed read for hour-aligned buckets ≥ 1 h: stored rollup rows
 * overlapping the window, re-bucketed to the requested size (integrate rows
 * SUM, avg rows merge sample-count-weighted), plus a raw tail for samples
 * newer than the last completed rolled-up hour.
 *
 * Precedence (decision): per output bucket, `sample` rows win over
 * `backfill` rows when both land in it (the boundary-day overlap); within a
 * provenance class, rows sum/weight normally. Precedence keys on the class,
 * never a vendor name, so a second vendor's backfill needs no query change.
 *
 * Re-bucketing notes:
 * - a source row coarser than the target bucket (backfill day rows) spreads
 *   evenly across the target buckets it covers, preserving energy totals;
 * - seam: the raw tail's window starts at the tail hour, so the one pair
 *   straddling that boundary drops (LAG is window-local) — the documented
 *   ±1-pair raw-vs-rollup boundary drift, below any bucket's materiality;
 * - rows overlap the window, so a row straddling `fromMs` contributes
 *   wholly (the sub-day backfill case); sampled hour rows can only start at
 *   or after the hour containing `fromMs`, matching the raw path's first
 *   bucket for every hour-aligned bucket size.
 */
function queryRollupSeries(
  db: DatabaseSync,
  params: SeriesParams,
  siteId: SiteId
): SeriesBucket[] {
  const { metric, fromMs, toMs, bucketMs } = params;
  const def = SERIES_METRICS[metric];
  const sampleMerged = new Map<number, { value: number; weight: number }>();
  const backfillMerged = new Map<number, { value: number; weight: number }>();

  const add = (
    map: Map<number, { value: number; weight: number }>,
    bucket: number,
    value: number,
    weight: number
  ): void => {
    const existing = map.get(bucket);
    if (existing === undefined) {
      map.set(bucket, { value, weight });
      return;
    }
    if (def.aggregation === 'avg') {
      const total = existing.weight + weight;
      existing.value =
        total === 0 ? value : (existing.value * existing.weight + value * weight) / total;
      existing.weight = total;
    } else {
      existing.value += value;
      existing.weight += weight;
    }
  };

  for (const row of readRollups(db, metric, fromMs, toMs, siteId)) {
    const target = Math.floor(row.bucketStartMs / bucketMs) * bucketMs;
    const lastTarget =
      Math.floor((row.bucketStartMs + row.bucketMs - 1) / bucketMs) * bucketMs;
    const covers = (lastTarget - target) / bucketMs + 1;
    const map = row.source === 'backfill' ? backfillMerged : sampleMerged;
    if (covers === 1) {
      add(map, target, row.value, row.sampleCount);
      continue;
    }
    // Coarser-than-target source row (backfill day rows at a sub-day bucket).
    const weight = row.sampleCount / covers;
    const share = def.aggregation === 'avg' ? row.value : row.value / covers;
    for (let i = 0; i < covers; i += 1) {
      add(map, target + i * bucketMs, share, weight);
    }
  }

  // Raw tail: samples newer than the last completed rolled-up hour, computed
  // on the fly at the requested bucket. No rollups yet → the whole window.
  const lastRolled = lastRolledHourMs(db, siteId, metric);
  const tailFrom =
    lastRolled === null ? fromMs : Math.max(fromMs, lastRolled + ROLLUP_MIN_BUCKET_MS);
  if (tailFrom <= toMs) {
    for (const bucket of queryRawSeries(db, metric, tailFrom, toMs, bucketMs, siteId)) {
      add(sampleMerged, bucket.bucket, bucket.value, bucket.sampleCount);
    }
  }

  // sample wins per output bucket; backfill fills only the buckets sampling
  // never touched (the pre-sampling era, and gaps inside a sampled day).
  const merged = new Map(sampleMerged);
  for (const [bucket, entry] of backfillMerged) {
    if (!merged.has(bucket)) merged.set(bucket, entry);
  }

  return [...merged.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([bucket, { value, weight }]) => ({ bucket, value, sampleCount: weight }));
}

/**
 * Run the validated query with server-side downsampling. Sub-hour buckets
 * read the raw tables directly; hour-aligned buckets ≥ 1 h read hourly
 * rollups plus a raw tail (see queryRollupSeries). Empty buckets are omitted
 * in both paths.
 */
export function querySeries(
  db: DatabaseSync,
  params: SeriesParams,
  siteId: SiteId = HOME_SITE
): SeriesResult {
  const def = SERIES_METRICS[params.metric];
  const { metric, fromMs, toMs, bucketMs } = params;
  const buckets =
    bucketMs >= ROLLUP_MIN_BUCKET_MS && bucketMs % ROLLUP_MIN_BUCKET_MS === 0
      ? queryRollupSeries(db, params, siteId)
      : queryRawSeries(db, metric, fromMs, toMs, bucketMs, siteId);
  return {
    metric,
    unit: def.unit,
    aggregation: def.aggregation,
    from: fromMs,
    to: toMs,
    bucketMs,
    points: buckets.map((bucket) => [bucket.bucket, bucket.value]),
  };
}

