/**
 * Store reads for the read API: /api/now, /api/sessions, /api/weather,
 * /api/messages.
 *
 * SQL lives here (precedent: commands/system.ts status queries) — the API
 * reads through the daemon's in-process handle; it never opens its own
 * connection and never spawns a poller. Freshness is computed against the
 * caller's clock so tests can pin it.
 */
import type { DatabaseSync } from 'node:sqlite';
import { HOME_SITE, type EventKind, type SessionStopReason, type SiteId } from '../store/types.js';
import * as evStore from '../store/EvStore.js';
import * as homeBattery from '../store/HomeBatteryStore.js';
import * as historyStore from '../store/WeatherHistoryStore.js';
import * as notificationStore from '../store/NotificationStore.js';
import * as sessionStore from '../store/SessionStore.js';
import { formatLocalTimestamp } from '../utils/time.js';
import { ApiError } from './ApiError.js';
import { deriveChargingSpans, intervalEnergyKwh } from './charging.js';
import { intParam, intParamOr } from './params.js';
import { TEST_CHANNELS, type TestChannel } from './types.js';
import type {
  ApiMessage,
  MessagesResponse,
  NowResponse,
  SessionSummary,
  SessionsResponse,
  TestMessagesRequest,
  WeatherResponse,
} from './types.js';

export type {
  ApiMessage,
  MessagesResponse,
  SessionSummary,
  SessionsResponse,
  WeatherResponse,
} from './types.js';

export interface NowDeps {
  db: DatabaseSync;
  /** VIN; undefined (no Tesla service) skips EV/session-by-vehicle reads. */
  vehicleId?: string;
  nowMs: () => number;
  siteId?: SiteId;
}

/** Latest rows only — no live probes (the daemon's samplers own freshness). */
export function readNow(deps: NowDeps): NowResponse {
  const siteId = deps.siteId ?? HOME_SITE;
  const nowMs = deps.nowMs();

  const batteryRow = homeBattery.latestSample(deps.db, siteId);
  const evRow = deps.vehicleId ? evStore.latestSample(deps.db, deps.vehicleId, siteId) : null;
  // With a known vehicle: its open session. Without one: the newest open
  // session (single-vehicle site; openSessions is newest-first).
  const sessionRow = deps.vehicleId
    ? sessionStore.openSessionFor(deps.db, deps.vehicleId, siteId)
    : (sessionStore.openSessions(deps.db, siteId)[0] ?? null);

  return {
    nowMs,
    vehicle:
      evRow === null
        ? null
        : {
            vehicleId: evRow.vehicleId,
            socPercent: evRow.socPercent,
            chargingState: evRow.chargingState,
            chargeLimitSoc: evRow.chargeLimitSoc,
            sampleTsMs: evRow.tsMs,
            ageMs: nowMs - evRow.tsMs,
          },
    battery:
      batteryRow === null
        ? null
        : {
            socPercent: batteryRow.socPercent,
            powerW: batteryRow.powerW,
            homeLoadW: batteryRow.homeLoadW,
            solarW: batteryRow.solarW,
            gridW: batteryRow.gridW,
            sampleTsMs: batteryRow.tsMs,
            ageMs: nowMs - batteryRow.tsMs,
          },
    session:
      sessionRow === null
        ? null
        : {
            id: sessionRow.id,
            plugTsMs: sessionRow.plugTsMs,
            targetPercent: sessionRow.targetPercent,
            stopReason: sessionRow.stopReason,
          },
  };
}

export const SESSIONS_DEFAULT_LIMIT = 50;
export const SESSIONS_MAX_LIMIT = 200;

interface SessionPageRow {
  id: number;
  vehicleId: string;
  plugTsMs: number;
  unplugTsMs: number | null;
  energyKwh: number | null;
  energyPercent: number | null;
  efficiency: number | null;
  targetPercent: number | null;
  initialTargetPercent: number | null;
  targetChangeReason: string | null;
  stopReason: SessionStopReason | null;
}

/** First/last non-null SoC in the window; null when the window holds none. */
function socEdge(
  db: DatabaseSync,
  table: 'ev_samples' | 'home_battery_samples',
  fromMs: number,
  toMs: number | null,
  vehicleId: string | null,
  order: 'first' | 'last',
  siteId: SiteId
): number | null {
  const dir = order === 'first' ? 'ASC' : 'DESC';
  const upper = toMs === null ? '' : ' AND ts_ms <= ?';
  const byVehicle = vehicleId === null ? '' : ' AND vehicle_id = ?';
  const params: Array<string | number> = [siteId, fromMs];
  if (toMs !== null) params.push(toMs);
  if (vehicleId !== null) params.push(vehicleId);
  // Table/order/vehicle fragments are literals or this file's own values —
  // never request input.
  const row = db
    .prepare(
      `SELECT soc_percent AS v FROM ${table}
        WHERE site_id = ? AND ts_ms >= ?${upper}${byVehicle}
          AND soc_percent IS NOT NULL
        ORDER BY ts_ms ${dir}, id ${dir} LIMIT 1`
    )
    .get(...params) as { v: number } | undefined;
  return row ? Number(row.v) : null;
}

/** Paginated session list, newest first, with SoC edges for chart tooltips. */
export function readSessions(
  db: DatabaseSync,
  query: Record<string, unknown>,
  siteId: SiteId = HOME_SITE,
  nowMs: () => number = Date.now
): SessionsResponse {
  const limit = intParamOr(query, 'limit', SESSIONS_DEFAULT_LIMIT);
  if (limit < 1 || limit > SESSIONS_MAX_LIMIT) {
    throw new ApiError(400, `limit must be between 1 and ${SESSIONS_MAX_LIMIT}`);
  }
  const offset = intParamOr(query, 'offset', 0);
  if (offset < 0) throw new ApiError(400, 'offset must be >= 0');

  const totalRow = db
    .prepare('SELECT COUNT(*) AS n FROM sessions WHERE site_id = ?')
    .get(siteId) as { n: number | bigint };
  const rows = db
    .prepare(
      `SELECT id, vehicle_id AS vehicleId, plug_ts_ms AS plugTsMs,
              unplug_ts_ms AS unplugTsMs, energy_kwh AS energyKwh,
              energy_percent AS energyPercent, efficiency,
              target_percent AS targetPercent,
              initial_target_percent AS initialTargetPercent,
              target_change_reason AS targetChangeReason,
              stop_reason AS stopReason
         FROM sessions
        WHERE site_id = ?
        ORDER BY plug_ts_ms DESC, id DESC
        LIMIT ? OFFSET ?`
    )
    .all(siteId, limit, offset) as unknown as SessionPageRow[];

  const sessions: SessionSummary[] = rows.map((row) => {
    const open = row.unplugTsMs === null;
    // Charging spans inside the band, derived from raw events
    // (never pruned, so always derivable). Samples are queried only when a
    // span exists — their energy ages out with retention, spans do not.
    const clampEndMs = row.unplugTsMs ?? nowMs();
    const chargingEvents = db
      .prepare(
        `SELECT kind, ts_ms AS tsMs FROM events
          WHERE site_id = ? AND vehicle_id = ? AND ts_ms >= ? AND ts_ms <= ?
            AND kind IN ('charging_start', 'charging_stop')
          ORDER BY ts_ms, id`
      )
      .all(siteId, row.vehicleId, row.plugTsMs, clampEndMs) as unknown as Array<{
      kind: EventKind;
      tsMs: number;
    }>;
    let charging = deriveChargingSpans(chargingEvents, clampEndMs);
    if (charging.length > 0) {
      const samples = db
        .prepare(
          `SELECT ts_ms AS tsMs, charge_energy_added_kwh AS kwh FROM ev_samples
            WHERE site_id = ? AND vehicle_id = ? AND ts_ms >= ? AND ts_ms <= ?
              AND charge_energy_added_kwh IS NOT NULL
            ORDER BY ts_ms`
        )
        .all(siteId, row.vehicleId, row.plugTsMs, clampEndMs) as unknown as Array<{
        tsMs: number;
        kwh: number | null;
      }>;
      charging = charging.map((span) => ({
        ...span,
        energyKwh: intervalEnergyKwh(samples, span.startTsMs, span.endTsMs),
      }));
    }
    return {
      id: row.id,
      // Seconds dropped: the selector labels with date+time, not clock precision.
      label: formatLocalTimestamp(row.plugTsMs).slice(0, 16),
      plugTsMs: row.plugTsMs,
      unplugTsMs: row.unplugTsMs,
      open,
      targetPercent: row.targetPercent,
      initialTargetPercent: row.initialTargetPercent,
      targetChangeReason: row.targetChangeReason,
      stopReason: row.stopReason,
      energyKwh: row.energyKwh,
      charging,
      energyPercent: row.energyPercent,
      efficiency: row.efficiency,
      evSocStartPercent: socEdge(db, 'ev_samples', row.plugTsMs, row.unplugTsMs, row.vehicleId, 'first', siteId),
      evSocEndPercent: open
        ? null
        : socEdge(db, 'ev_samples', row.plugTsMs, row.unplugTsMs, row.vehicleId, 'last', siteId),
      batterySocStartPercent: socEdge(db, 'home_battery_samples', row.plugTsMs, row.unplugTsMs, null, 'first', siteId),
      batterySocEndPercent: open
        ? null
        : socEdge(db, 'home_battery_samples', row.plugTsMs, row.unplugTsMs, null, 'last', siteId),
      owners: db
        .prepare(
          `SELECT owner, from_ts_ms AS "from" FROM session_owners
            WHERE site_id = ? AND session_id = ?
            ORDER BY from_ts_ms, id`
        )
        .all(siteId, row.id) as unknown as SessionSummary['owners'],
    };
  });

  return { total: Number(totalRow.n), limit, offset, sessions };
}

/** Upper bound on one /api/weather range (the chart's year + margin). */
export const MAX_WEATHER_SPAN_MS = 400 * 86_400_000;

/** Validate ?from&to (epoch ms); junk, inverted, or oversized ranges → 400. */
export function parseWeatherParams(
  query: Record<string, unknown>
): { fromMs: number; toMs: number } {
  const fromMs = intParam(query, 'from');
  const toMs = intParam(query, 'to');
  if (fromMs === undefined || toMs === undefined) {
    throw new ApiError(400, 'from and to are required (epoch milliseconds)');
  }
  if (fromMs < 0) throw new ApiError(400, 'from must be >= 0 (epoch milliseconds)');
  if (toMs <= fromMs) throw new ApiError(400, 'to must be greater than from');
  if (toMs - fromMs > MAX_WEATHER_SPAN_MS) {
    throw new ApiError(
      400,
      `range spans more than ${Math.round(MAX_WEATHER_SPAN_MS / 86_400_000)} days`
    );
  }
  return { fromMs, toMs };
}

/** Hourly weather history for [from, to]; native resolution, no bucketing. */
export function readWeather(
  db: DatabaseSync,
  query: Record<string, unknown>
): WeatherResponse {
  const { fromMs, toMs } = parseWeatherParams(query);
  const rows = historyStore.readRange(db, fromMs, toMs);
  return {
    hours: rows.map((row) => ({
      tsMs: row.hourTsMs,
      weatherCode: row.weatherCode,
      isDay: row.isDay,
      irradianceWm2: row.irradianceWm2,
    })),
  };
}

/** Cursor page size defaults for GET /api/messages. */
export const MESSAGES_DEFAULT_LIMIT = 100;
export const MESSAGES_MAX_LIMIT = 500;

/**
 * One cursor page of notification history, newest first, plus the session
 * mock rows. `before` pages toward older rows, `after` toward newer (the
 * two are mutually exclusive); junk → 400 with a fix-it message.
 */
export function readMessages(
  db: DatabaseSync,
  query: Record<string, unknown> = {},
  testMessages: ApiMessage[] = [],
  siteId: SiteId = HOME_SITE
): MessagesResponse {
  const limit = intParamOr(query, 'limit', MESSAGES_DEFAULT_LIMIT);
  if (limit < 1 || limit > MESSAGES_MAX_LIMIT) {
    throw new ApiError(400, `limit must be between 1 and ${MESSAGES_MAX_LIMIT}`);
  }
  const before = intParam(query, 'before');
  const after = intParam(query, 'after');
  if (before !== undefined && after !== undefined) {
    throw new ApiError(400, 'before and after are mutually exclusive');
  }
  if (before !== undefined && before < 1) throw new ApiError(400, 'before must be >= 1');
  if (after !== undefined && after < 0) throw new ApiError(400, 'after must be >= 0');
  const page = notificationStore.recentNotifications(
    db,
    { limit, before: before ?? null, after: after ?? null },
    siteId
  );
  return {
    messages: page.rows.map(({ id, tsMs, type, title, body }) => ({
      id,
      tsMs,
      type,
      title,
      body,
    })),
    hasMore: page.hasMore,
    testMessages,
  };
}

/**
 * Validate the POST /api/messages/test body — junk → 400 with a fix-it
 * message; absent fields take the documented defaults (count 1, no note,
 * every channel).
 */
export function parseTestRequest(body: unknown): TestMessagesRequest {
  const record: Record<string, unknown> =
    typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  let count = 1;
  if (record.count !== undefined) {
    if (
      typeof record.count !== 'number' ||
      !Number.isInteger(record.count) ||
      record.count < 1 ||
      record.count > 20
    ) {
      throw new ApiError(400, 'count must be an integer between 1 and 20');
    }
    count = record.count;
  }
  let note: string | null = null;
  if (record.note !== undefined && record.note !== null) {
    if (typeof record.note !== 'string' || record.note.length > 500) {
      throw new ApiError(400, 'note must be a string of at most 500 characters');
    }
    if (record.note.length > 0) note = record.note;
  }
  let channels: TestChannel[] = [...TEST_CHANNELS];
  if (record.channels !== undefined) {
    if (!Array.isArray(record.channels) || record.channels.length === 0) {
      throw new ApiError(
        400,
        `channels must be a non-empty subset of [${TEST_CHANNELS.join(', ')}]`
      );
    }
    const seen = new Set<TestChannel>();
    for (const channel of record.channels) {
      if (typeof channel !== 'string' || !TEST_CHANNELS.includes(channel as TestChannel)) {
        throw new ApiError(
          400,
          `unknown channel ${JSON.stringify(channel)} (valid: ${TEST_CHANNELS.join(', ')})`
        );
      }
      seen.add(channel as TestChannel);
    }
    channels = [...seen];
  }
  return { count, note, channels };
}

