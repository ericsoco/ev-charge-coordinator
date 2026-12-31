/**
 * Row contracts for the store — hand-maintained mirrors of the DDL in
 * migrations/001-initial-schema.ts (snake_case columns ↔ camelCase fields).
 * No ORM/codegen: any schema change updates the migration, these interfaces,
 * and the tests/store round-trips in the same commit.
 *
 * Nullable columns are `| null` because node:sqlite surfaces SQL NULL as
 * `null`. Insert inputs use optional fields (`?`) that map to NULL when
 * absent — never undefined-in, NULL-out ambiguity.
 */
// Pure type-only import (api/types.ts deliberately has no imports) — the
// rollup table is keyed by the API's metric registry.
import type { SeriesMetricName } from '../api/types.js';

/**
 * The site enum. Storage enforces the same set via CHECK (site_id = 'home');
 * a future migration widens both together.
 */
export type SiteId = 'home';

/** The only site today; the default in every repository signature. */
export const HOME_SITE: SiteId = 'home';

/** Detected EV/session transitions; mirrored by the events.kind CHECK. */
export type EventKind =
  | 'plug_in'
  | 'unplug'
  | 'charging_start'
  | 'charging_stop'
  | 'daemon_start'
  | 'daemon_stop';

export interface HomeBatterySampleRow {
  id: number;
  siteId: SiteId;
  homeBatteryId: string;
  tsMs: number;
  socPercent: number | null;
  socKwh: number | null;
  powerW: number | null;
  homeLoadW: number | null;
  solarW: number | null;
  gridW: number | null;
}

export interface NewHomeBatterySample {
  homeBatteryId: string;
  tsMs: number;
  socPercent?: number | null;
  socKwh?: number | null;
  powerW?: number | null;
  homeLoadW?: number | null;
  solarW?: number | null;
  gridW?: number | null;
}

export interface HomeEnergyCountersRow {
  id: number;
  siteId: SiteId;
  homeBatteryId: string;
  tsMs: number;
  batteryChargeKwh: number | null;
  batteryDischargeKwh: number | null;
  gridImportKwh: number | null;
  gridExportKwh: number | null;
  solarKwh: number | null;
  homeUseKwh: number | null;
}

export interface NewHomeEnergyCounters {
  homeBatteryId: string;
  tsMs: number;
  batteryChargeKwh?: number | null;
  batteryDischargeKwh?: number | null;
  gridImportKwh?: number | null;
  gridExportKwh?: number | null;
  solarKwh?: number | null;
  homeUseKwh?: number | null;
}

export interface EvSampleRow {
  id: number;
  siteId: SiteId;
  vehicleId: string;
  tsMs: number;
  state: string | null;
  chargingState: string | null;
  socPercent: number | null;
  chargeLimitSoc: number | null;
  chargeRateKw: number | null;
  minutesToFull: number | null;
  chargeEnergyAddedKwh: number | null;
  /** 1/0/NULL; NULL until the geofence evaluates it. Raw GPS is never stored. */
  atHome: number | null;
}

export interface NewEvSample {
  vehicleId: string;
  tsMs: number;
  state?: string | null;
  chargingState?: string | null;
  socPercent?: number | null;
  chargeLimitSoc?: number | null;
  chargeRateKw?: number | null;
  minutesToFull?: number | null;
  chargeEnergyAddedKwh?: number | null;
  atHome?: number | null;
}

export interface EventRow {
  id: number;
  siteId: SiteId;
  vehicleId: string;
  tsMs: number;
  kind: EventKind;
  fromState: string | null;
  toState: string | null;
}

export interface NewEvent {
  vehicleId: string;
  tsMs: number;
  kind: EventKind;
  fromState?: string | null;
  toState?: string | null;
}

/**
 * Why the session monitor stopped charging mid-session — mirrored by the
 * sessions.stop_reason CHECK (004). NULL on a session = never monitor-stopped.
 */
export type SessionStopReason = 'target_reached' | 'battery_buffer';

/**
 * Who started a charging episode — mirrored by the session_owners.owner CHECK
 * (006). 'evcc' = EVCC issued the start (decision actuation, resume, or a
 * managed CLI start); 'manual' = a human started it (app, touchscreen, dumb
 * CLI start); 'scheduled' = an OEM charging schedule started it.
 */
export type SessionOwnerKind = 'evcc' | 'manual' | 'scheduled';

/**
 * One charging episode of a session's ownership timeline. Append-only: the
 * next row's `fromTsMs` ends the previous episode (the last episode ends at
 * unplug). Initial/final owner = first/last row for the session.
 */
export interface SessionOwnerRow {
  id: number;
  siteId: SiteId;
  sessionId: number;
  owner: SessionOwnerKind;
  fromTsMs: number;
}

export interface SessionRow {
  id: number;
  siteId: SiteId;
  vehicleId: string;
  homeBatteryId: string;
  plugTsMs: number;
  unplugTsMs: number | null;
  /** Closing aggregates — all NULL while the session is open. */
  energyKwh: number | null;
  energyPercent: number | null;
  elapsedMs: number | null;
  houseEnergyKwh: number | null;
  efficiency: number | null;
  /**
   * SoC at which the monitor stops charging. Written by the decision consumer
   * at plug-in; **mutable mid-session** (last write wins — a later re-targeting
   * step raises/lowers it while charging). NULL = no computed target.
   */
  targetPercent: number | null;
  /**
   * The target as first armed (write-once; backfilled by 005 for rows armed
   * before it existed). Equals `targetPercent` until a re-target happens.
   */
  initialTargetPercent: number | null;
  /**
   * Why current ≠ initial — set by whoever re-targets, phrased from the
   * initial to the new current value. NULL = never re-targeted; reflects the
   * most recent adjustment (deliberately no per-change log, 2026-11-04).
   */
  targetChangeReason: string | null;
  /** The monitor's last stop reason; cleared on the next charging_start. */
  stopReason: SessionStopReason | null;
  /**
   * The vehicle's charge limit before EVCC's first limit write for this
   * plug-in (write-once, 006). Restoring it hands the car back its user-set
   * limit; NULL = EVCC never wrote a limit (or pre-006 row).
   */
  userChargeLimitPercent: number | null;
  /**
   * Set when EVCC releases control of the plug-in (`release-charging` or a
   * scheduled-charging hand-over, 006). After it, EVCC never manages this
   * plug-in again. NULL = still EVCC's to manage (or never managed).
   */
  releasedTsMs: number | null;
}

export interface NewOpenSession {
  vehicleId: string;
  homeBatteryId: string;
  plugTsMs: number;
}

export interface WeatherForecastRow {
  id: number;
  siteId: SiteId;
  /** The fetch this row belongs to (a vintage); consumers take the newest. */
  fetchedTsMs: number;
  hourTsMs: number;
  irradianceWm2: number | null;
  temperatureC: number | null;
  rawJson: string | null;
}

export interface NewWeatherForecast {
  hourTsMs: number;
  irradianceWm2?: number | null;
  temperatureC?: number | null;
  rawJson?: string | null;
}

export interface WeatherHistoryRow {
  id: number;
  siteId: SiteId;
  hourTsMs: number;
  /** WMO weather code; null when the source had no value for the hour. */
  weatherCode: number | null;
  /** 1 = day, 0 = night; null when the source had no value. */
  isDay: number | null;
  irradianceWm2: number | null;
  /** When the backfill last wrote this hour (upsert stamp, not an hourly fact). */
  fetchedTsMs: number;
}

export interface NewWeatherHistory {
  hourTsMs: number;
  weatherCode?: number | null;
  isDay?: number | null;
  irradianceWm2?: number | null;
}

/**
 * Top-level decision outcome; mirrored by the decisions.reason_code CHECK
 * (002 added filter_declined/config_error). Per-filter reasons live in
 * filter_results_json.
 */
export type DecisionReasonCode =
  | 'started'
  | 'dry_run'
  | 'below_buffer'
  | 'already_charging'
  | 'not_plugged_in'
  | 'duplicate_session'
  | 'compute_error'
  | 'service_error'
  | 'filter_declined'
  | 'config_error'
  | 'insufficient_energy'
  | 'scheduled_window';

export interface DecisionRow {
  id: number;
  siteId: SiteId;
  vehicleId: string;
  homeBatteryId: string | null;
  tsMs: number;
  sessionId: number | null;
  /** 1/0 — node:sqlite returns INTEGER, not boolean. */
  accepted: number;
  dryRun: number;
  reasonCode: DecisionReasonCode;
  reasonDetail: string | null;
  filterResultsJson: string | null;
  /** EnergyLimitedBy value (free text: the DDL carries no CHECK here). */
  limitedBy: string | null;
}

export interface NewDecision {
  vehicleId: string;
  homeBatteryId?: string | null;
  tsMs: number;
  sessionId?: number | null;
  /** Booleans at the intent level; the insert maps them to 1/0. */
  accepted: boolean;
  dryRun: boolean;
  reasonCode: DecisionReasonCode;
  reasonDetail?: string | null;
  filterResultsJson?: string | null;
  limitedBy?: string | null;
}

/**
 * Notification event types — mirrored by the notifications.type CHECK
 * (migration 008). Kept in lockstep with the notifiers' event union; the
 * fanout-recorder test pins this list to `NotificationEvent['type']`.
 */
export type NotificationEventType =
  | 'plug-in-detected'
  | 'decision-made'
  | 'charging-started'
  | 'charging-stopped'
  | 'session-retargeted'
  | 'session-released'
  | 'failure'
  | 'test';

/** One dispatched notification — the Messages tab's history. Never pruned. */
export interface NotificationRow {
  id: number;
  siteId: SiteId;
  tsMs: number;
  type: NotificationEventType;
  /** Human headline (notifiers/format.ts notificationTitle). */
  title: string;
  /** Rendered detail — the exact line ntfy/Slack ship. */
  body: string;
}

export interface NewNotification {
  tsMs: number;
  type: NotificationEventType;
  title: string;
  body: string;
}

/** A browser Web Push subscription; UNIQUE(endpoint) upserts rotated keys. */
export interface PushSubscriptionRow {
  id: number;
  siteId: SiteId;
  endpoint: string;
  p256dh: string;
  auth: string;
  createdTsMs: number;
}

export interface NewPushSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
  createdTsMs: number;
}

/**
 * Provenance class for a rollup row — mirrored by the series_rollups.source
 * CHECK (migration 009). 'sample' = computed from our own sensor samples;
 * 'backfill' = vendor cloud history. Query logic keys on this class only,
 * never on the `provider` vendor tag.
 */
export type SeriesRollupSource = 'sample' | 'backfill';

/**
 * One pre-aggregated bucket of a series metric (hourly for sampled rollups,
 * daily for backfill day rows). `value` is kWh for integrate metrics and
 * percent for avg; `sampleCount` is the row weight for re-bucketing (samples
 * behind an avg, pairs behind an integrate).
 */
export interface SeriesRollupRow {
  id: number;
  siteId: SiteId;
  metric: SeriesMetricName;
  source: SeriesRollupSource;
  /** Producing system ('evcc' for sampled rows, the vendor adapter for backfill). */
  provider: string;
  bucketStartMs: number;
  bucketMs: number;
  value: number;
  sampleCount: number;
}

export interface NewSeriesRollup {
  metric: SeriesMetricName;
  source: SeriesRollupSource;
  provider: string;
  bucketStartMs: number;
  bucketMs: number;
  value: number;
  sampleCount: number;
}
