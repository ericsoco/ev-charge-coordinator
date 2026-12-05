/**
 * Weather-history backfill: keeps the display-side hourly rows topped up
 * from two Open-Meteo sources — the forecast API's past-days window (fresh
 * recent hours the archive still lags on) and the archive API in monthly
 * date chunks (bounded payloads; rows stay hourly regardless of chunking).
 * Past hours are final, so writes are idempotent upserts into
 * weather_history; future hours the forecast payload includes are dropped.
 *
 * Cadence split: the recent tail runs every tick (hourly — the chart's
 * bar must keep up with the clock), while the archive sweep is throttled
 * to once a day (it's the 365-day chunked backfill).
 */
import type { AxiosInstance } from 'axios';
import type { DatabaseSync } from 'node:sqlite';
import type { HomeLocation } from '../utils/credentials.js';
import type { NewWeatherHistory } from '../store/types.js';
import * as history from '../store/WeatherHistoryStore.js';
import { createOpenMeteoClient } from './WeatherSampler.js';
import type { ScheduledTask } from './scheduler.js';

const DAY_MS = 86_400_000;
/** Recent window owned by the forecast API's past_days. */
export const RECENT_DAYS = 14;
/** How far back the history goes — the chart's one-year domain. */
export const HISTORY_DAYS = 365;
/** Archive chunks stop this far back so fresher tail hours win the overlap. */
export const ARCHIVE_LAG_DAYS = 10;
/** Archive requests span at most this many days per HTTP call — payload bound only. */
export const CHUNK_DAYS = 30;
/** Recent-tail cadence: the bar's newest hours must keep up with the clock. */
export const RECENT_INTERVAL_MS = 60 * 60 * 1000;
/** The archive sweep runs at most this often (the tail runs every tick). */
export const ARCHIVE_INTERVAL_MS = 24 * 60 * 60 * 1000;

const HOURLY = 'hourly=weather_code,is_day,shortwave_radiation&timezone=UTC';

/** Map one Open-Meteo hourly payload to store rows; a shape mismatch throws. */
function mapHourly(hourly: unknown): NewWeatherHistory[] {
  const h = hourly as
    | { time?: unknown; weather_code?: unknown; is_day?: unknown; shortwave_radiation?: unknown }
    | undefined;
  const times = Array.isArray(h?.time) ? (h.time as string[]) : null;
  const codes = Array.isArray(h?.weather_code) ? (h.weather_code as (number | null)[]) : null;
  const isDay = Array.isArray(h?.is_day) ? (h.is_day as (number | null)[]) : null;
  const radiation = Array.isArray(h?.shortwave_radiation)
    ? (h.shortwave_radiation as (number | null)[])
    : null;
  if (
    !times ||
    !codes ||
    !isDay ||
    !radiation ||
    times.length !== codes.length ||
    times.length !== isDay.length ||
    times.length !== radiation.length
  ) {
    throw new Error('Open-Meteo response missing matching hourly arrays');
  }
  return times.map((time, index) => ({
    hourTsMs: Date.parse(`${time}:00Z`),
    weatherCode: codes[index],
    isDay: isDay[index],
    irradianceWm2: radiation[index],
  }));
}

/** Recent (past-days) hours from the forecast API. */
export async function fetchRecentHours(
  client: AxiosInstance,
  latitude: number,
  longitude: number
): Promise<NewWeatherHistory[]> {
  const url =
    '/v1/forecast' +
    `?latitude=${latitude}&longitude=${longitude}&${HOURLY}` +
    `&past_days=${RECENT_DAYS}&forecast_days=1`;
  const response = await client.get(url);
  return mapHourly((response.data as { hourly?: unknown }).hourly);
}

/** Archive hours for [startDate, endDate] (YYYY-MM-DD, inclusive). */
export async function fetchArchiveHours(
  client: AxiosInstance,
  latitude: number,
  longitude: number,
  startDate: string,
  endDate: string
): Promise<NewWeatherHistory[]> {
  const url =
    'https://archive-api.open-meteo.com/v1/archive' +
    `?latitude=${latitude}&longitude=${longitude}&${HOURLY}` +
    `&start_date=${startDate}&end_date=${endDate}`;
  const response = await client.get(url);
  return mapHourly((response.data as { hourly?: unknown }).hourly);
}

export interface WeatherHistoryDeps {
  db: DatabaseSync;
  /** Credential-store read; tests stub it. */
  getHomeLocation: () => Promise<HomeLocation | undefined>;
  /** Skip/failure notices; default no-op. */
  log?: (message: string) => void;
  nowMs?: () => number;
  /** Defaults to the shared retry-aware Open-Meteo client. */
  client?: AxiosInstance;
}

/**
 * Backfill task: recent tail first on every tick (its fresher hours win
 * the overlap), archive chunks back to the history horizon at most once a
 * day. A failed tail degrades to archive-only coverage out to `now`
 * instead of aborting the run. Runs at boot + hourly (the scheduler runs
 * all jobs immediately).
 */
export function createWeatherHistoryTask(deps: WeatherHistoryDeps): ScheduledTask {
  const nowMs = deps.nowMs ?? Date.now;
  const log = deps.log ?? (() => {});
  const client = deps.client ?? createOpenMeteoClient();
  let skipLogged = false;
  /** When the archive sweep last ran — the tail is unthrottled. */
  let lastArchiveMs = 0;
  const dateISO = (ts: number): string => new Date(ts).toISOString().slice(0, 10);

  return {
    name: 'weather-history',
    everyMs: RECENT_INTERVAL_MS,
    run: async () => {
      const location = await deps.getHomeLocation();
      if (!location) {
        if (!skipLogged) {
          skipLogged = true;
          log('weather-history: skipped — home location secret not set (use set-home-location)');
        }
        return;
      }
      const now = nowMs();

      let recent: NewWeatherHistory[] = [];
      let tailOk = false;
      try {
        recent = (await fetchRecentHours(client, location.latitude, location.longitude)).filter(
          (row) => row.hourTsMs <= now
        );
        tailOk = true;
      } catch (cause) {
        log(
          `weather-history: recent tail failed (${cause instanceof Error ? cause.message : String(cause)}) — archive covers to now`
        );
      }
      if (recent.length > 0) history.upsertHours(deps.db, recent, now);

      // The archive sweep is the expensive half — at most once a day; the
      // recent tail alone keeps the bar's newest hours current.
      if (now - lastArchiveMs < ARCHIVE_INTERVAL_MS) return;

      const archiveEnd = tailOk ? now - ARCHIVE_LAG_DAYS * DAY_MS : now;
      const endDate = dateISO(archiveEnd);
      let cursor = now - HISTORY_DAYS * DAY_MS;
      while (dateISO(cursor) <= endDate) {
        const chunkEnd = Math.min(cursor + (CHUNK_DAYS - 1) * DAY_MS, archiveEnd);
        const rows = (
          await fetchArchiveHours(
            client,
            location.latitude,
            location.longitude,
            dateISO(cursor),
            dateISO(chunkEnd)
          )
        ).filter((row) => row.hourTsMs <= now);
        if (rows.length > 0) history.upsertHours(deps.db, rows, now);
        cursor = chunkEnd + DAY_MS; // continue on the day after the chunk's last date
      }
      lastArchiveMs = now;
    },
  };
}

