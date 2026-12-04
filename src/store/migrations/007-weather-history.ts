/**
 * Weather history — hourly display-side rows (weather_code, is_day,
 * irradiance) for the chart's weather bar. Unlike `weather_forecasts`
 * (daily vintages for the decision engine), past hours are final: one row
 * per hour, upserted in place by the daily backfill task.
 */
import type { DatabaseSync } from 'node:sqlite';

export const version = 7;

export function up(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE weather_history (
      id INTEGER PRIMARY KEY,
      site_id TEXT NOT NULL CHECK (site_id = 'home'),
      hour_ts_ms INTEGER NOT NULL,
      weather_code INTEGER,
      is_day INTEGER,
      irradiance_wm2 REAL,
      fetched_ts_ms INTEGER NOT NULL,
      UNIQUE (site_id, hour_ts_ms)
    );
  `);
}
