/**
 * Home-side energy history backfill: pulls day-grained vendor cloud history
 * through the BatteryService seam (`getDailyEnergyHistory`) and stores it as
 * `source='backfill'` daily rollup rows — feeding the deep tail of the
 * 1-year chart where our own sampling never reached (Open item 5). The seam
 * is the whole point: a second battery vendor implements the method and this
 * task needs no change; a service without it is skipped with a one-time
 * notice (the sampler pattern).
 *
 * Idempotent upserts (daily re-runs refresh the same days). Recent days are
 * deliberately left to our own sampling — the read path's per-bucket
 * precedence gives `sample` rows the win where both exist.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { SeriesMetricName } from '../api/types.js';
import type { BatteryService, DailyEnergyRow } from '../types/battery.js';
import type { NewSeriesRollup } from '../store/types.js';
import * as rollupStore from '../store/SeriesRollupStore.js';
import type { ScheduledTask } from './scheduler.js';

/** Boot + every 24 h (fixed constant — backfill is cheap and idempotent). */
export const BACKFILL_TASK_MS = 86_400_000;
/** Horizon: the 400-day raw-retention/1-year-chart domain, rounded to days. */
export const BACKFILL_DAYS = 400;
/** Stop this many days short of now — recent days belong to our own sampling. */
export const BACKFILL_LAG_DAYS = 1;

const DAY_MS = 86_400_000;

/** The six integrate metrics the backfill feeds (energy only — never SoC). */
const METRICS: ReadonlyArray<readonly [SeriesMetricName, (row: DailyEnergyRow) => number]> = [
  ['solar', (row) => row.solar],
  ['grid_import', (row) => row.gridImport],
  ['grid_export', (row) => row.gridExport],
  ['battery_charge', (row) => row.batteryCharge],
  ['battery_discharge', (row) => row.batteryDischarge],
  ['home_load', (row) => row.homeLoad],
];

/** `YYYY-MM-DD` for the LOCAL calendar day containing ts. */
function localIsoDate(ts: number): string {
  const date = new Date(ts);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Day rows → long-format daily rollup rows (one per metric). Pure. */
export function toBackfillRows(
  days: readonly DailyEnergyRow[],
  provider: string
): NewSeriesRollup[] {
  return days.flatMap((day) =>
    METRICS.map(([metric, pick]) => ({
      metric,
      source: 'backfill' as const,
      provider,
      bucketStartMs: day.dayStartTsMs,
      bucketMs: DAY_MS,
      value: pick(day),
      sampleCount: 1,
    }))
  );
}

export interface HistoryBackfillDeps {
  db: DatabaseSync;
  /** The home-battery service (null = unavailable); consumes the seam only. */
  battery: BatteryService | null;
  /** Skip/failure notices; default no-op. */
  log?: (message: string) => void;
  nowMs?: () => number;
}

/** The daemon's history-backfill task — boot + every 24 h. */
export function createHistoryBackfillTask(deps: HistoryBackfillDeps): ScheduledTask {
  const nowMs = deps.nowMs ?? Date.now;
  const log = deps.log ?? (() => {});
  let skipLogged = false;
  const skip = (reason: string): void => {
    if (skipLogged) return;
    skipLogged = true;
    log(`history-backfill: skipped — ${reason}`);
  };

  return {
    name: 'history-backfill',
    everyMs: BACKFILL_TASK_MS,
    run: async () => {
      const battery = deps.battery;
      if (!battery) {
        skip('home battery service unavailable');
        return;
      }
      if (typeof battery.getDailyEnergyHistory !== 'function') {
        skip('the battery service exposes no daily energy history');
        return;
      }
      if (!battery.isAuthenticated()) {
        skip('not authenticated');
        return;
      }
      const now = nowMs();
      const fromDate = localIsoDate(now - BACKFILL_DAYS * DAY_MS);
      const toDate = localIsoDate(now - BACKFILL_LAG_DAYS * DAY_MS);
      const days = await battery.getDailyEnergyHistory(fromDate, toDate);
      if (days.length === 0) {
        // Suspicious, not routine: 400 days of a commissioned gateway should
        // never come back empty. A silent return here hid the wrong-wire-name
        // bug — always leave a trace.
        log(`history-backfill: no days returned for ${fromDate} → ${toDate} — check Franklin history`);
        return;
      }
      const rows = toBackfillRows(days, battery.getName());
      rollupStore.upsertRollups(deps.db, rows);
      log(
        `[daemon] history-backfill upserted ${rows.length} daily rows ` +
          `(${fromDate} → ${toDate}, provider ${battery.getName()})`
      );
    },
  };
}