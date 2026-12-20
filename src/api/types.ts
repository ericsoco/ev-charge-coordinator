/**
 * Response contracts for the read API — the single source of truth for the
 * shapes documented in docs/api.md. Deliberately pure (no imports) so both
 * toolchains consume the same file: the server under NodeNext (`./types.js`)
 * and the web app under bundler resolution (`../../../src/api/types`).
 * Server code defines nothing here — it implements against these and
 * re-exports what it returns (`reads.ts`, `series.ts`).
 */

/** Mirror of GET /api/now's vehicle block. */
export interface NowVehicle {
  vehicleId: string;
  socPercent: number | null;
  chargingState: string | null;
  chargeLimitSoc: number | null;
  sampleTsMs: number;
  ageMs: number;
}

/** Mirror of GET /api/now's battery block. */
export interface NowBattery {
  socPercent: number | null;
  powerW: number | null;
  homeLoadW: number | null;
  solarW: number | null;
  gridW: number | null;
  sampleTsMs: number;
  ageMs: number;
}

export interface NowSession {
  id: number;
  plugTsMs: number;
  targetPercent: number | null;
  stopReason: 'target_reached' | 'battery_buffer' | null;
}

/** Mirror of GET /api/now. */
export interface NowResponse {
  nowMs: number;
  vehicle: NowVehicle | null;
  battery: NowBattery | null;
  session: NowSession | null;
}

/**
 * Metrics accepted by GET /api/series — must stay key-identical to the
 * server's SERIES_METRICS registry (enforced by its `satisfies` clause).
 */
export type SeriesMetricName =
  | 'ev_soc'
  | 'battery_soc'
  | 'grid_import'
  | 'grid_export'
  | 'battery_charge'
  | 'battery_discharge'
  | 'solar'
  | 'home_load';

export type SeriesUnit = 'percent' | 'kwh';
export type SeriesAggregation = 'avg' | 'integrate';

/** Mirror of GET /api/series. */
export interface SeriesResult {
  metric: SeriesMetricName;
  unit: SeriesUnit;
  aggregation: SeriesAggregation;
  from: number;
  to: number;
  bucketMs: number;
  /** [epochMs, value] pairs, oldest bucket first. */
  points: Array<[number, number]>;
}

/*
 * GET /api/series auto-bucketing — shared contract. The server picks the
 * bucket when `bucket` is omitted; the web client pins the same ladder for
 * its preload fetches so the visible window resolves exactly as a
 * visible-only request would (see web/src/pages/Then.svelte).
 */

/** Auto-bucket ladder (ms): 1m, 2m, 5m, 10m, 15m, 30m, 1h, 2h, 3h, 6h, 12h, 1d, 2d, 7d, 14d, 30d, 90d. */
const BUCKET_LADDER_MS = [
  60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000, 3_600_000, 7_200_000,
  10_800_000, 21_600_000, 43_200_000, 86_400_000, 172_800_000, 604_800_000,
  1_209_600_000, 2_592_000_000, 7_776_000_000,
];

/** Auto-bucket target: at most this many points when `bucket` is omitted. */
export const AUTO_MAX_POINTS = 400;

/** Smallest ladder bucket keeping the span within AUTO_MAX_POINTS. */
export function autoBucketMs(spanMs: number): number {
  for (const bucket of BUCKET_LADDER_MS) {
    if (spanMs / bucket <= AUTO_MAX_POINTS) return bucket;
  }
  return BUCKET_LADDER_MS[BUCKET_LADDER_MS.length - 1];
}

/** A charging episode inside a session's band, from charging_start/stop events. */
export interface ChargingSpan {
  /** First charging_start of the episode (>= the session's plugTsMs). */
  startTsMs: number;
  /** charging_stop, or the session edge while unclosed (unplug, or read time for an open session). */
  endTsMs: number;
  /**
   * charge_energy_added_kwh delta across the episode's samples — same
   * monotonic-delta method as the session-level energyKwh. null once
   * samples age out of retention (events never do).
   */
  energyKwh: number | null;
}

/**
 * A GET /api/sessions row — selector label plus the tooltip data the charts
 * show for a charging session. The stop-reason union mirrors
 * store/types.ts's SessionStopReason (inlined to keep this file import-free).
 */
export interface SessionSummary {
  id: number;
  /** Selector label: start date+time, local `YYYY-MM-DD HH:MM`. */
  label: string;
  plugTsMs: number;
  unplugTsMs: number | null;
  open: boolean;
  targetPercent: number | null;
  initialTargetPercent: number | null;
  targetChangeReason: string | null;
  stopReason: 'target_reached' | 'battery_buffer' | null;
  energyKwh: number | null;
  /** Charging episodes inside the plug→unplug band; empty = no charging observed. */
  charging: ChargingSpan[];
  energyPercent: number | null;
  efficiency: number | null;
  /** First EV sample SoC at/after plug; null when the car left no samples. */
  evSocStartPercent: number | null;
  /** Last EV sample SoC at/before unplug; null while open or unsampled. */
  evSocEndPercent: number | null;
  batterySocStartPercent: number | null;
  /** Null while open — an open session has no final value yet. */
  batterySocEndPercent: number | null;
  /**
   * Ownership timeline (who started each charging episode), oldest first —
   * the same shape the store's session_owners rows serialize to. Initial
   * owner = first entry; final owner = last entry.
   */
  owners: Array<{ owner: 'evcc' | 'manual' | 'scheduled'; from: number }>;
}

/** Mirror of GET /api/sessions. */
export interface SessionsResponse {
  total: number;
  limit: number;
  offset: number;
  sessions: SessionSummary[];
}

/** One hour of weather history (GET /api/weather). */
export interface WeatherHour {
  tsMs: number;
  /** WMO weather code; null when the source had no value for the hour. */
  weatherCode: number | null;
  /** 1 = day, 0 = night; null when unknown. */
  isDay: number | null;
  irradianceWm2: number | null;
}

/** Mirror of GET /api/weather. */
export interface WeatherResponse {
  hours: WeatherHour[];
}

/** Mirror of GET /api/messages — one notification row (durable or session mock). */
export interface ApiMessage {
  id: number;
  tsMs: number;
  /** NotificationEvent.type ('plug-in-detected', 'decision-made', …). */
  type: string;
  /** Human headline, e.g. "Charging started". */
  title: string;
  /** Rendered detail: reason, SoC, target — what ntfy/Slack would show. */
  body: string;
}

/** Mirror of GET /api/messages. */
export interface MessagesResponse {
  /** Durable store-backed rows, newest first (cursor pages). */
  messages: ApiMessage[];
  /** Another durable page exists in the queried direction. */
  hasMore: boolean;
  /**
   * Session-scoped mock rows from POST /api/messages/test, newest first.
   * Never persisted — a daemon restart clears them.
   */
  testMessages: ApiMessage[];
}

/** Channels POST /api/messages/test can target; default = all of them. */
export const TEST_CHANNELS = ['app', 'ntfy', 'slack', 'push'] as const;
export type TestChannel = (typeof TEST_CHANNELS)[number];

/** Resolved POST /api/messages/test body (parseTestRequest fills defaults). */
export interface TestMessagesRequest {
  count: number;
  note: string | null;
  channels: TestChannel[];
}

/** One channel's outcome in a test dispatch. */
export interface TestLegResult {
  channel: TestChannel;
  ok: boolean;
  error?: string;
}

/** Mirror of POST /api/messages/test. */
export interface TestMessagesResponse {
  /** Every requested leg succeeded. */
  ok: boolean;
  /** Rows added to the session buffer this call (0 unless the app leg ran). */
  buffered: number;
  legs: TestLegResult[];
}

/** Mirror of GET /api/push/public-key — the VAPID application server key. */
export interface PushPublicKeyResponse {
  publicKey: string;
}

/** POST /api/push/subscribe body (the stored PushSubscriptionJSON subset). */
export interface PushSubscribeRequest {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** POST /api/push/unsubscribe body. */
export interface PushUnsubscribeRequest {
  endpoint: string;
}

/** Mirror of POST /api/push/subscribe and /api/push/unsubscribe. */
export interface PushOkResponse {
  ok: true;
}
