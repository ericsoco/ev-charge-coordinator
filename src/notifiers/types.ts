/**
 * The notifier surface (design.md §3.7): one interface per event type, the
 * union as their sum, and the client interface + naming for failure logs.
 * Config-file shapes live in utils/daemonConfig — this package stays
 * config-free.
 */
import type { DecisionReasonCode, SessionStopReason } from '../store/types.js';

export interface PlugInDetectedEvent {
  type: 'plug-in-detected';
  tsMs: number;
  sessionId: number;
  vehicleId: string;
  evSocPercent: number | null;
}

export interface DecisionMadeEvent {
  type: 'decision-made';
  tsMs: number;
  sessionId: number | null;
  vehicleId: string;
  accepted: boolean;
  dryRun: boolean;
  reasonCode: DecisionReasonCode;
  reasonDetail: string | null;
  targetPercent: number | null;
  evSocPercent: number | null;
}

export interface ChargingStartedEvent {
  type: 'charging-started';
  tsMs: number;
  sessionId: number | null;
  vehicleId: string;
  evSocPercent: number | null;
}

export interface ChargingStoppedEvent {
  type: 'charging-stopped';
  tsMs: number;
  sessionId: number | null;
  vehicleId: string;
  evSocPercent: number | null;
  /** Why the session monitor stopped it; null = not monitor-stopped (manual/car). */
  reason: SessionStopReason | null;
  /** Session target armed at plug-in (write-once) — feeds the completion summary. */
  initialTargetPercent: number | null;
  /** Session target at stop — rendered as `target initial → current this session` when they differ. */
  targetPercent: number | null;
}

export interface SessionRetargetedEvent {
  type: 'session-retargeted';
  tsMs: number;
  sessionId: number;
  vehicleId: string;
  direction: 'raise' | 'lower';
  /** The initial → new reason string; identical to target_change_reason. */
  detail: string;
}

/**
 * EVCC released control of a plug-in (explicit `release-charging`, or a
 * scheduled-charging hand-over). The car is left charging as configured.
 */
export interface SessionReleasedEvent {
  type: 'session-released';
  tsMs: number;
  sessionId: number | null;
  vehicleId: string;
  /** Why control moved (hand-over reason or the user's release wording). */
  detail: string;
}

export interface FailureEvent {
  type: 'failure';
  tsMs: number;
  component: string;
  message: string;
}

/** `evcc notify test` — never produced by the daemon. */
export interface TestEvent {
  type: 'test';
  tsMs: number;
}

export type NotificationEvent =
  | PlugInDetectedEvent
  | DecisionMadeEvent
  | ChargingStartedEvent
  | ChargingStoppedEvent
  | SessionRetargetedEvent
  | SessionReleasedEvent
  | FailureEvent
  | TestEvent;

/**
 * Runtime list — the single source `NotifierType` is derived from, so error
 * messages, validation, and types can never drift apart.
 */
export const NOTIFIER_TYPES = ['log', 'ntfy', 'slack'] as const;
export type NotifierType = (typeof NOTIFIER_TYPES)[number];

/**
 * Runtime list — the single source `NotificationPriority` is derived from.
 * Every event carries one (see priority.ts for the mapping): the log client
 * records all of them, push clients gate on `minPriority`.
 */
export const NOTIFICATION_PRIORITIES = ['low', 'default', 'high'] as const;
export type NotificationPriority = (typeof NOTIFICATION_PRIORITIES)[number];

/**
 * A configured notification client (design.md §3.7). Non-secret knobs only —
 * ntfy topics and Slack webhook URLs live in the credential store.
 */
export interface NotifierConfigEntry {
  type: NotifierType;
  /**
   * Push channels only (ntfy, Slack): the lowest event priority sent,
   * default 'high'. The log client ignores this — it records every event.
   */
  minPriority?: NotificationPriority;
  /** ntfy only: self-hosted server URL. Default https://ntfy.sh. */
  server?: string;
}

/**
 * Design.md §3.7 — the pluggable surface. A client may reject; isolation is
 * the fanout's job, never the caller's.
 */
export interface Notifier {
  notify(event: NotificationEvent): Promise<void>;
}

/** A configured client: `name` identifies it in failure logs. */
export interface NamedNotifier {
  name: string;
  notifier: Notifier;
}
