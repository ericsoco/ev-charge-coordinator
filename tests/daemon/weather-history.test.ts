/**
 * Weather-history backfill: URL params, chunking properties, source
 * ordering, in-place upserts, the skip notice, and the tail-failure
 * degradation — driven through a scripted client (adapter-seam pattern)
 * on a real tmp store; run() is called directly (no timers).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { InternalAxiosRequestConfig } from 'axios';
import type { DatabaseSync } from 'node:sqlite';
import { openStore } from '../../src/store/database.js';
import * as historyStore from '../../src/store/WeatherHistoryStore.js';
import {
  ARCHIVE_INTERVAL_MS,
  ARCHIVE_LAG_DAYS,
  CHUNK_DAYS,
  createWeatherHistoryTask,
  fetchArchiveHours,
  HISTORY_DAYS,
  RECENT_INTERVAL_MS,
} from '../../src/daemon/WeatherHistory.js';
import { createOpenMeteoClient } from '../../src/daemon/WeatherSampler.js';

const DAY_MS = 86_400_000;
/** Fixed clock: 2026-11-01T12:00Z. */
const NOW = Date.UTC(2026, 10, 1, 12, 0, 0);
const LOCATION = { latitude: 37.77, longitude: -122.42 };

let dir: string;
let db: DatabaseSync;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecc-whist-'));
  db = openStore(path.join(dir, 'data.sqlite'));
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const dateISO = (ts: number): string => new Date(ts).toISOString().slice(0, 10);

/** Hourly payload for the given naive-ISO-UTC times. */
function payload(times: string[]): unknown {
  return {
    hourly: {
      time: times,
      weather_code: times.map(() => 1),
      is_day: times.map(() => 1),
      shortwave_radiation: times.map(() => 100),
    },
  };
}

/** Scripted client: serves payloadFor(url) per request, recording urls. */
function recordingClient(payloadFor: (url: string) => unknown) {
  const client = createOpenMeteoClient({ retries: 0, timeoutMs: 1_000 });
  const urls: string[] = [];
  client.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    const url = config.url ?? '';
    urls.push(url);
    return { status: 200, data: payloadFor(url), statusText: 'OK', headers: {}, config };
  };
  return { client, urls };
}

function makeTask(
  payloadFor: (url: string) => unknown,
  options: { log?: (message: string) => void; now?: () => number } = {}
) {
  const { client, urls } = recordingClient(payloadFor);
  const task = createWeatherHistoryTask({
    db,
    getHomeLocation: async () => LOCATION,
    nowMs: options.now ?? (() => NOW),
    client,
    log: options.log,
  });
  return { task, urls };
}

describe('weather-history backfill', () => {
  it('fetches the tail first, then contiguous archive chunks within the day cap', async () => {
    const { task, urls } = makeTask((url) =>
      url.includes('/v1/forecast')
        ? payload(['2026-11-01T10:00', '2026-11-01T11:00', '2026-11-02T00:00'])
        : payload(['2026-06-01T00:00'])
    );
    await task.run();

    // Tail: past-days params + the shared hourly list; it owns the first request.
    expect(urls[0]).toContain('/v1/forecast');
    expect(urls[0]).toContain('past_days=14');
    expect(urls[0]).toContain('forecast_days=1');
    expect(urls[0]).toContain('hourly=weather_code,is_day,shortwave_radiation');

    // Archive: full-history horizon → lag-bounded end, ≤ CHUNK_DAYS dates
    // per request, contiguous day-to-day, and always after the tail.
    const archiveUrls = urls.slice(1);
    expect(archiveUrls.length).toBeGreaterThan(0);
    expect(archiveUrls[0]).toContain(`start_date=${dateISO(NOW - HISTORY_DAYS * DAY_MS)}`);
    expect(archiveUrls[archiveUrls.length - 1]).toContain(
      `end_date=${dateISO(NOW - ARCHIVE_LAG_DAYS * DAY_MS)}`
    );
    expect(archiveUrls[0]).toContain('archive-api.open-meteo.com');
    let previousEnd: string | null = null;
    for (const url of archiveUrls) {
      const start = /start_date=(\d{4}-\d{2}-\d{2})/.exec(url)?.[1];
      const end = /end_date=(\d{4}-\d{2}-\d{2})/.exec(url)?.[1];
      expect(start, url).toBeTruthy();
      expect(end, url).toBeTruthy();
      const days = (Date.parse(end!) - Date.parse(start!)) / DAY_MS + 1;
      expect(days).toBeLessThanOrEqual(CHUNK_DAYS);
      if (previousEnd !== null) {
        expect(Date.parse(start!)).toBe(Date.parse(previousEnd) + DAY_MS);
      }
      previousEnd = end!;
    }

    // Rows: both tail past-hours (the future hour dropped) + the archive hour.
    expect(historyStore.readRange(db, 0, NOW).map((row) => row.hourTsMs)).toEqual([
      Date.parse('2026-06-01T00:00:00Z'),
      Date.parse('2026-11-01T10:00:00Z'),
      Date.parse('2026-11-01T11:00:00Z'),
    ]);
  });

  it('re-running refreshes rows in place instead of duplicating them', async () => {
    let now = NOW;
    const { task } = makeTask(
      (url) =>
        url.includes('/v1/forecast') ? payload(['2026-11-01T11:00']) : payload(['2026-06-01T00:00']),
      { now: () => now }
    );
    await task.run();
    expect(historyStore.readRange(db, 0, now).length).toBe(2);

    now += DAY_MS;
    await task.run();
    const afterSecond = historyStore.readRange(db, 0, now);
    expect(afterSecond.length).toBe(2);
    expect(afterSecond.every((row) => row.fetchedTsMs === now)).toBe(true);
  });

  it('ticks hourly: the recent tail runs every tick, the archive sweep once a day', async () => {
    let now = NOW;
    const { task, urls } = makeTask(
      (url) =>
        url.includes('/v1/forecast') ? payload(['2026-11-01T11:00']) : payload(['2026-06-01T00:00']),
      { now: () => now }
    );
    expect(task.everyMs).toBe(RECENT_INTERVAL_MS);

    await task.run(); // boot: tail + archive sweep
    expect(urls.filter((url) => url.includes('archive-api')).length).toBeGreaterThan(0);
    const afterBoot = urls.length;

    now += RECENT_INTERVAL_MS; // an hour later: tail only — the sweep is throttled
    await task.run();
    const afterHour = urls.slice(afterBoot);
    expect(afterHour).toHaveLength(1);
    expect(afterHour[0]).toContain('/v1/forecast');
    expect(afterHour.every((url) => !url.includes('archive-api'))).toBe(true);

    now += ARCHIVE_INTERVAL_MS; // a day later: the sweep runs again
    await task.run();
    expect(urls.slice(afterBoot + 1).some((url) => url.includes('archive-api'))).toBe(true);
  });

  it('skips without the home location — notice logged once, no requests', async () => {
    const logs: string[] = [];
    const { client, urls } = recordingClient(() => payload(['2026-11-01T11:00']));
    const task = createWeatherHistoryTask({
      db,
      getHomeLocation: async () => undefined,
      nowMs: () => NOW,
      client,
      log: (message) => logs.push(message),
    });
    await task.run();
    await task.run();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('skipped');
    expect(urls).toHaveLength(0);
  });

  it('a failed tail degrades to archive-only coverage out to now', async () => {
    const logs: string[] = [];
    const { task, urls } = makeTask(
      (url) =>
        url.includes('/v1/forecast')
          ? { hourly: {} } // shape mismatch → the tail's map throws
          : payload(['2026-06-01T00:00']),
      { log: (message) => logs.push(message) }
    );
    await task.run();

    expect(logs.some((line) => line.includes('recent tail failed'))).toBe(true);
    const archiveUrls = urls.filter((url) => url.includes('archive-api'));
    expect(archiveUrls.length).toBeGreaterThan(0);
    expect(archiveUrls[archiveUrls.length - 1]).toContain(`end_date=${dateISO(NOW)}`);
    expect(historyStore.readRange(db, 0, NOW)).toHaveLength(1);
  });
});

describe('fetchArchiveHours shape guard', () => {
  it('rejects a payload with missing or mismatched hourly arrays', async () => {
    const { client } = recordingClient(() => ({
      hourly: { time: ['2026-01-01T00:00'], weather_code: [1] },
    }));
    await expect(
      fetchArchiveHours(client, 1, 2, '2026-01-01', '2026-01-01')
    ).rejects.toThrow(/matching hourly arrays/);
  });
});

