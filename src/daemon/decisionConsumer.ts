/**
 * The EvPoller chain's decision stage (design.md §3.3): on each VEHICLE
 * plug-in event the chain reads state, detects changes, applies filters,
 * and acts: a live accepted decision sets the charge limit, starts charging,
 * and records the outcome row. Pure policy lives in ./filters.ts and
 * ./engine.ts; this module is the I/O edge: decision-time location fetch
 * (Option B), home secret, battery SoC, energy config, vehicle commands,
 * store write. Never throws: a lost decision is logged, never able to take
 * the poll loop down.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { ChargingScheduleSnapshot, EVStatus, VehicleLocation } from '../types/ev.js';
import type { HomeLocation } from '../utils/credentials.js';
import {
  DEFAULT_SCHEDULED_LEAD_MINUTES,
  type AutoStartConfig,
  type ScheduledChargingConfig,
} from '../utils/daemonConfig.js';
import { findStartingWindow } from '../utils/schedule.js';
import type { EnergyConfig } from '../utils/energy.js';
import { resolveEnergyConfig } from '../utils/config.js';
import {
  EFFICIENCY_FETCH_LIMIT,
  applyEfficiency,
  efficiencyClause,
  estimateEfficiency,
} from '../utils/efficiency.js';
import {
  DEFAULT_WEATHER_POLICY,
  weatherAdjustment,
  type WeatherAdjustment,
  type WeatherPolicy,
} from '../utils/weather.js';
import * as decisionStore from '../store/DecisionStore.js';
import * as weatherStore from '../store/WeatherForecastStore.js';
import * as sessionStore from '../store/SessionStore.js';
import * as homeBattery from '../store/HomeBatteryStore.js';
import { evaluateDecision, type DecisionOutcome } from './engine.js';
import type { VehiclePlugInContext } from './EvPoller.js';
import type { NotificationEvent } from '../notifiers/types.js';

export interface DecisionConsumerDeps {
  db: DatabaseSync;
  /** Decision-time fix (Option B): read-only, never wakes; failure declines. */
  getVehicleLocation: () => Promise<VehicleLocation>;
  getHomeLocation: () => Promise<HomeLocation | undefined>;
  /**
   * Post-limit state read (paces the start; an auto-resume means the raise
   * already did the work). Same non-waking probe the poller uses.
   */
  getStatus: () => Promise<EVStatus>;
  vehicleId: string;
  homeBatteryId: string;
  autoStart: AutoStartConfig;
  /** Low-solar reserve knobs (P1c step 3); omitted = adjustment off. */
  weatherPolicy?: WeatherPolicy;
  /**
   * `daemon --dry-run`; the engine derives the mode (dry = !enabled || flag).
   * Dry records the verdict without actuating.
   */
  dryRun: boolean;
  /**
   * Signed commands in order: set the computed limit, then start. The
   * service resolves/respawns the tesla-http-proxy sidecar per command and
   * verifies the car actually began charging.
   */
  chargeCommands: {
    setChargeLimit: (percent: number) => Promise<void>;
    startCharging: () => Promise<void>;
  };
  /** Delay before the single complete-rejection retry; tests pass 1. */
  startRetryDelayMs?: number;
  /** OEM schedule introspection for the prioritize-scheduled decline (optional). */
  getChargingSchedule?: () => Promise<ChargingScheduleSnapshot | null>;
  /** Prioritize-scheduled-charging policy (D5); omitted = shipped defaults. */
  scheduledCharging?: Pick<ScheduledChargingConfig, 'prioritize' | 'leadMinutes'>;
  /** Injectable so tests avoid config files; default reads energy config.json. */
  getEnergyConfig?: () => EnergyConfig | null;
  log?: (message: string) => void;
  /**
   * Typed-event sink (design §3.7): one `decision-made` per recorded decision
   * (duplicates excepted). Failures are isolated inside the consumer.
   */
  notify?: (event: NotificationEvent) => Promise<void>;
}

/** Delay before retrying a start the car answered with the OLD limit's state. */
const START_RETRY_DELAY_MS = 2_500;

/** The raise→start race: the car rejects charge_start from the pre-raise state. */
function isCompleteRejection(error: unknown): boolean {
  return (
    error instanceof Error && /(?:rejected the command|execute command):\s*complete\b/.test(error.message)
  );
}

/** Never lets a notification failure reach the caller (design §3.4). */
async function emitNotify(deps: DecisionConsumerDeps, event: NotificationEvent): Promise<void> {
  if (!deps.notify) return;
  try {
    await deps.notify(event);
  } catch (error) {
    deps.log?.(
      `[decision] notify failed: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

/**
 * Bookkeeping (target arming, user-limit snapshot, ownership claim) is
 * load-bearing: an un-armed session has no monitor stop and an un-claimed
 * episode is not EVCC's to manage. A write failure therefore aborts the
 * start loudly — log + one failure push + a service_error decision row —
 * never actuating on a half-recorded state.
 */
async function abortOnBookkeepingFailure(
  deps: DecisionConsumerDeps,
  ctx: VehiclePlugInContext,
  outcome: DecisionOutcome,
  error: unknown
): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  const detail = `auto-start aborted: store bookkeeping failed: ${message}`;
  deps.log?.(`[decision] session ${ctx.sessionId}: ${detail}`);
  await emitNotify(deps, {
    type: 'failure',
    tsMs: ctx.tsMs,
    component: 'decision',
    message: detail,
  });
  try {
    decisionStore.insertDecision(deps.db, {
      vehicleId: deps.vehicleId,
      homeBatteryId: deps.homeBatteryId,
      tsMs: ctx.tsMs,
      sessionId: ctx.sessionId,
      accepted: false,
      dryRun: outcome.dryRun,
      reasonCode: 'service_error',
      reasonDetail: detail,
      filterResultsJson: JSON.stringify(outcome.filterResults),
      limitedBy: outcome.limitedBy,
    });
  } catch (rowError) {
    deps.log?.(
      `[decision] could not record the aborted decision: ${
        rowError instanceof Error ? rowError.message : String(rowError)
      }`
    );
  }
}

/**
 * The chain's vehicle plug-in hook: evaluate the decision and record it.
 * Owns every I/O step and swallows its own failures (log-only).
 */
export function createDecisionConsumer(
  deps: DecisionConsumerDeps
): (ctx: VehiclePlugInContext) => Promise<void> {
  return async (ctx: VehiclePlugInContext): Promise<void> => {
    try {
      const sessionAlreadyDecided =
        decisionStore.decisionForSession(deps.db, ctx.sessionId) !== null;

      let vehicleLocation: VehicleLocation | null = null;
      try {
        vehicleLocation = await deps.getVehicleLocation();
      } catch (error) {
        deps.log?.(
          `[decision] vehicle location read failed: ${
            error instanceof Error ? error.message : String(error)
          } — the geofence will decline`
        );
      }

      let home: HomeLocation | null = null;
      try {
        home = (await deps.getHomeLocation()) ?? null;
      } catch (error) {
        deps.log?.(
          `[decision] home location read failed: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }

      const getEnergyConfig = deps.getEnergyConfig ?? (() => resolveEnergyConfig().config);
      // Measured efficiency (P1c step 2): overlay the rolling estimate onto the
      // config before the math runs; below the gate the config stands. The
      // clause appended to reasonDetail audits which value shaped the target.
      const cfg = getEnergyConfig();
      const observed =
        cfg === null
          ? null
          : applyEfficiency(
              cfg,
              estimateEfficiency(
                sessionStore.recentEfficiencySamples(deps.db, EFFICIENCY_FETCH_LIMIT)
              )
            );
      // Weather-adjusted reserve (P1c step 3): newest vintage → pure policy;
      // the clock lives at this edge, the engine only applies the verdict.
      const weather: WeatherAdjustment | null = weatherAdjustment(
        weatherStore.latestVintage(deps.db),
        Date.now(),
        deps.weatherPolicy ?? DEFAULT_WEATHER_POLICY
      );

      // Prioritize scheduled charging (D5): fail OPEN on a schedule read
      // failure — a broken read must not block EVCC entirely (the scheduled
      // charge self-heals later; a stolen window does not).
      let scheduleWindowStartingSoon = false;
      const schedulePolicy = deps.scheduledCharging ?? {
        prioritize: true,
        leadMinutes: DEFAULT_SCHEDULED_LEAD_MINUTES,
      };
      if (schedulePolicy.prioritize && deps.getChargingSchedule) {
        try {
          const snapshot = await deps.getChargingSchedule();
          scheduleWindowStartingSoon =
            snapshot !== null &&
            findStartingWindow(snapshot, ctx.tsMs, schedulePolicy.leadMinutes * 60_000) !== null;
        } catch (error) {
          deps.log?.(
            `[decision] schedule read failed (${
              error instanceof Error ? error.message : String(error)
            }) — failing open (EVCC may manage)`
          );
        }
      }

      let outcome = evaluateDecision({
        sessionAlreadyDecided,
        event: ctx.event,
        plugged: true, // this hook fires on a vehicle plug-in event by definition
        chargingState: ctx.chargingState,
        evSocPercent: ctx.evSocPercent,
        homeBatterySocPercent: homeBattery.latestSample(deps.db)?.socPercent ?? null,
        energyConfig: observed?.config ?? null,
        weather,
        autoStart: deps.autoStart,
        dryRun: deps.dryRun,
        home,
        vehicleLocation,
        scheduleWindowStartingSoon,
      });
      if (observed !== null && outcome.limitedBy !== null && outcome.reasonDetail !== null) {
        outcome = {
          ...outcome,
          reasonDetail: `${outcome.reasonDetail} — ${efficiencyClause(observed)}`,
        };
      }

      // Arm the session monitor before actuating: even a failed start leaves
      // the computed stop target on the session. Mutable — a later
      // re-targeting step rewrites it mid-session (last write wins).
      if (outcome.stopTargetPercent !== null) {
        try {
          sessionStore.setSessionTarget(deps.db, ctx.sessionId, outcome.stopTargetPercent);
          // Snapshot the user's charge limit before EVCC writes its own: it is
          // what a release/foreign-episode restore hands back to the car.
          if (ctx.chargeLimitPercent != null) {
            sessionStore.recordSessionUserLimit(deps.db, ctx.sessionId, ctx.chargeLimitPercent);
          }
        } catch (error) {
          await abortOnBookkeepingFailure(deps, ctx, outcome, error);
          return;
        }
      }

      // Live and every gate passed: set the limit first, then start (the
      // service verifies the car is actually charging). A command failure
      // downgrades the outcome — the row must say what happened, with the
      // computed target kept as context.
      let recorded = outcome;
      if (outcome.accepted && outcome.targetPercent !== null) {
        const target = outcome.targetPercent;
        // Claim the charging episode before the commands fly: the daemon's
        // attribution sees this row and leaves the episode to EVCC (a claim
        // whose start never materialized lapses after EVCC_CLAIM_WINDOW_MS).
        try {
          sessionStore.appendSessionOwner(deps.db, ctx.sessionId, 'evcc', ctx.tsMs);
        } catch (error) {
          await abortOnBookkeepingFailure(deps, ctx, outcome, error);
          return;
        }
        try {
          await deps.chargeCommands.setChargeLimit(target);
          // The car needs a beat to apply a raised limit: one status read
          // paces the start, and an auto-resume means the work is done.
          const status = await deps.getStatus();
          if (status.battery.isCharging) {
            recorded = {
              ...outcome,
              reasonDetail: `${outcome.reasonDetail ?? 'decision accepted'} — auto-resumed after the limit raise (no start command needed)`,
            };
          } else {
            try {
              await deps.chargeCommands.startCharging();
            } catch (error) {
              if (!isCompleteRejection(error)) throw error;
              // The controller still answered from the OLD limit (state
              // Complete). One retry after a beat; a second failure is honest.
              await new Promise((resolve) =>
                setTimeout(resolve, deps.startRetryDelayMs ?? START_RETRY_DELAY_MS)
              );
              await deps.chargeCommands.startCharging();
            }
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          recorded = {
            ...outcome,
            accepted: false,
            reasonCode: 'service_error',
            reasonDetail: `${outcome.reasonDetail ?? 'decision accepted'} — actuation failed: ${message}`,
          };
        }
      }

      decisionStore.insertDecision(deps.db, {
        vehicleId: deps.vehicleId,
        homeBatteryId: deps.homeBatteryId,
        tsMs: ctx.tsMs,
        sessionId: ctx.sessionId,
        accepted: recorded.accepted,
        dryRun: recorded.dryRun,
        reasonCode: recorded.reasonCode,
        reasonDetail: recorded.reasonDetail,
        filterResultsJson: JSON.stringify(recorded.filterResults),
        limitedBy: recorded.limitedBy,
      });
      deps.log?.(
        `[decision] session ${ctx.sessionId}: ${recorded.reasonCode}${
          recorded.reasonDetail ? ` — ${recorded.reasonDetail}` : ''
        }`
      );

      // Duplicate replug triggers are audit rows, not decisions — no push.
      if (recorded.reasonCode !== 'duplicate_session') {
        await emitNotify(deps, {
          type: 'decision-made',
          tsMs: ctx.tsMs,
          sessionId: ctx.sessionId,
          vehicleId: deps.vehicleId,
          accepted: recorded.accepted,
          dryRun: recorded.dryRun,
          reasonCode: recorded.reasonCode,
          reasonDetail: recorded.reasonDetail,
          targetPercent: recorded.targetPercent ?? null,
          evSocPercent: ctx.evSocPercent,
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deps.log?.(`[decision] failed: ${message}`);
      // A crashed auto-start is a planned session that failed — push (once).
      await emitNotify(deps, {
        type: 'failure',
        tsMs: ctx.tsMs,
        component: 'decision',
        message: `auto-start failed unexpectedly: ${message}`,
      });
    }
  };
}
