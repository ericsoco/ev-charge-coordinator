/**
 * Daemon lifecycle: lock → store → tasks → scheduler → cleanup.
 *
 * Two entry points: runDaemonOnce (one pass of every task — `--once` and
 * tests) and startDaemon (continuous; returns a handle so the CLI wires
 * SIGINT/SIGTERM to handle.stop() and the lifecycle stays testable without
 * process signals). runDaemon OWNS the handed-in services' lifecycle: it
 * disconnects them (stopping any proxies they spawned) on teardown.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { FranklinWHService } from '../services/FranklinWHService.js';
import type { TeslaService } from '../services/TeslaService.js';
import type { DaemonConfig } from '../utils/daemonConfig.js';
import { credentialStore, type HomeLocation } from '../utils/credentials.js';
import { openStore, storePath } from '../store/database.js';
import * as homeBattery from '../store/HomeBatteryStore.js';
import * as evStore from '../store/EvStore.js';
import * as sessionStore from '../store/SessionStore.js';
import { acquireLock, lockPath, type LockHandle } from './lockfile.js';
import { createScheduler, type ScheduledTask } from './scheduler.js';
import { createBatterySampler } from './BatterySampler.js';
import { createEvPoller } from './EvPoller.js';
import { createDecisionConsumer } from './decisionConsumer.js';
import { createSessionMonitor } from './sessionMonitor.js';
import { createReTargeter, type ReTargeter } from './reTarget.js';
import { createHandoverStage } from './handover.js';
import { createTestMessagesDispatcher } from './testMessages.js';
import { formatLocalTimestamp } from '../utils/time.js';
import {
  buildNotifiers,
  createPushGate,
  notifierRequiresSecret,
  type NotifierSecrets,
} from '../notifiers/build.js';
import { createNotifierFanout } from '../notifiers/fanout.js';
import { createNotificationRecorder } from '../notifiers/record.js';
import { createWebPushNotifier } from '../notifiers/webPush.js';
import { createFailureThrottle } from '../notifiers/throttle.js';
import type { NamedNotifier, Notifier } from '../notifiers/types.js';
import * as pushStore from '../store/PushSubscriptionStore.js';
import { createWeatherSampler, type FetchForecast } from './WeatherSampler.js';
import { createWeatherHistoryTask } from './WeatherHistory.js';
import { createSeriesRollupTask } from './SeriesRollups.js';
import { createHistoryBackfillTask } from './HistoryBackfill.js';
import { DEFAULT_WEATHER_POLICY } from '../utils/weather.js';
import { clearRuntimeState, readRuntimeState, writeRuntimeState } from '../services/ProcessManager.js';
import {
  resolveApiToken,
  startApiServer,
  type ActuatorPort,
  type ApiServerHandle,
} from '../api/server.js';

export interface RunDaemonOptions {
  services: { franklin: FranklinWHService | null; tesla: TeslaService | null };
  /** Franklin gateway id — row attribution for battery and session rows. */
  homeBatteryId?: string;
  /** VIN — row attribution for EV rows. */
  vehicleId?: string;
  config: DaemonConfig;
  /** `daemon --dry-run`: evaluate and record decisions, never actuate. */
  dryRun?: boolean;
  dbPath?: string;
  lockFile?: string;
  getHomeLocation?: () => Promise<HomeLocation | undefined>;
  fetchForecast?: FetchForecast;
  log?: (message: string) => void;
  errorLog?: (message: string) => void;
  nowMs?: () => number;
  /**
   * runtime.json seam — defaults to the real ProcessManager file so one-shot
   * commands can attach to the daemon's proxy; tests inject fakes so the real
   * config dir stays untouched.
   */
  runtimeState?: {
    write: (state: { pid: number; port: number; startedAt: number; token?: string }) => void;
    read: () => { pid: number } | null;
    clear: () => void;
  };
  /**
   * Pre-built notification sink. Unset (the CLI's case) = one fanout built
   * from config.notifiers + credential-store secrets.
   */
  notifier?: Notifier;
  /**
   * Display-only read API (design §7 seam). Omitted = no server
   * (`--once`, tests); the CLI passes {} for defaults — port ECC_API_PORT ??
   * 3002, token from the credential store, static web/dist when built.
   * Continuous mode only; a bind failure fails the daemon start loudly.
   */
  api?: { port?: number; token?: string; webDistDir?: string };
}

export interface DaemonOutcome {
  /** True when every task completed without error (once) or a clean stop. */
  ok: boolean;
  /** Task name → error (null = success); populated by runDaemonOnce. */
  taskResults: Record<string, unknown>;
}

interface Prepared {
  lock: LockHandle;
  db: DatabaseSync;
  tasks: ScheduledTask[];
  eventVehicleId: string;
  runtime: NonNullable<RunDaemonOptions['runtimeState']>;
  /** Pid of the franklin proxy THIS run spawned, or null (attached/no franklin). */
  ownedProxyPid: number | null;
  /** Notification sink for the chain and task-failure reports. */
  notifier: Notifier;
  /** Read API server, started in startDaemon; null in `--once`. */
  api: ApiServerHandle | null;
}

/** Retention prunes daily; the interval only needs to be "roughly a day". */
const RETENTION_TASK_MS = 86_400_000;

/**
 * The app's own push channel: always-on (independent of the notifiers
 * config — no subscriptions is a silent no-op, VAPID keys mint on the
 * first real send) and curated by the push gate, exactly like ntfy/Slack.
 * Unwrapping the gate is the one-line change to push the full stream.
 */
function webPushTarget(db: DatabaseSync, log: (message: string) => void): NamedNotifier {
  return {
    name: 'webpush',
    notifier: createPushGate(
      createWebPushNotifier({
        getVapid: () => credentialStore.ensureVapidKeys(),
        listSubscriptions: () => pushStore.listSubscriptions(db),
        removeSubscription: (endpoint) => {
          pushStore.removeSubscription(db, endpoint);
        },
        log,
      })
    ),
  };
}

/**
 * The daemon's notification sink: a caller override (tests), else one fanout
 * built from config.notifiers + credential-store secrets. The secret read is
 * lazy — log-only configs never touch the credential store — and fails soft:
 * secretless clients are then skipped by the builder with a loud line.
 */
async function resolveNotifier(
  options: RunDaemonOptions,
  db: DatabaseSync,
  log: (message: string) => void
): Promise<Notifier> {
  if (options.notifier) return options.notifier;
  let secrets: NotifierSecrets | undefined;
  if (options.config.notifiers.some(notifierRequiresSecret)) {
    try {
      secrets = await credentialStore.getNotifierSecrets();
    } catch (error) {
      log(
        `[notify] could not read notifier secrets: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }
  // The recorder is an always-on app channel: the Messages history is
  // written even when notifiers is [] (the config gates delivery clients,
  // not the history). Attached daemon-side only — CLI test sends never
  // reach the store (session-scoped test messages ride the API instead).
  const targets = buildNotifiers({ entries: options.config.notifiers, secrets, log });
  targets.push(webPushTarget(db, log));
  return createNotifierFanout(targets, log, createNotificationRecorder(db));
}

async function prepare(options: RunDaemonOptions): Promise<Prepared> {
  const log = options.log ?? console.log;
  const nowMs = options.nowMs ?? Date.now;
  const { franklin, tesla } = options.services;

  if (!franklin && !tesla) {
    throw new Error('No services available — run `start` (or `authenticate`) first.');
  }
  if (franklin && !options.homeBatteryId) {
    throw new Error('homeBatteryId (Franklin gateway id) is required with the Franklin service');
  }
  if (tesla && !options.vehicleId) {
    throw new Error('vehicleId (VIN) is required with the Tesla service');
  }

  const lock = await acquireLock(options.lockFile ?? lockPath());
  let db: DatabaseSync;
  try {
    db = openStore(options.dbPath ?? storePath());
  } catch (error) {
    lock.release();
    throw error;
  }

  const eventVehicleId = options.vehicleId ?? 'daemon';
  const tasks: ScheduledTask[] = [];
  const notifier = await resolveNotifier(options, db, log);

  // Record the proxy WE spawned so one-shot commands (status attach,
  // charge-from-battery, exit) can find and authenticate against it. Attached
  // proxies keep whoever spawned them's record — only the spawner writes.
  const runtime = options.runtimeState ?? {
    write: writeRuntimeState,
    read: readRuntimeState,
    clear: clearRuntimeState,
  };
  let ownedProxyPid: number | null = null;
  if (franklin) {
    // `?? null` matters: fakes (and any partial double) may omit the getter
    // entirely, and `undefined !== null` would wrongly claim ownership.
    const spawnedPid = franklin.spawnedProxyPid ?? null;
    if (spawnedPid !== null) {
      ownedProxyPid = spawnedPid;
      runtime.write({
        pid: spawnedPid,
        port: franklin.listeningPort,
        startedAt: nowMs(),
        token: franklin.sharedToken ?? undefined,
      });
      log(`[daemon] recorded spawned franklin proxy (pid ${spawnedPid}) in runtime.json`);
    }
  }

  // Late-bound second trigger: the battery sampler below hosts the
  // re-targeter's battery-tick resume (a sleeping car has no EV rich reads,
  // so the poll-path chain never runs for it); it exists only when the Tesla
  // service does. Assigned when the re-target stage is created further down.
  let reTargetStage: ReTargeter | null = null;

  if (franklin && options.homeBatteryId) {
    tasks.push(
      createBatterySampler({
        db,
        franklin,
        homeBatteryId: options.homeBatteryId,
        sampleSec: options.config.batterySampleSec,
        nowMs,
        // Re-target only — never the session monitor: stop checks need a
        // fresh EV read, and a stored 'Charging' must not act from here.
        afterSample: async () => {
          await reTargetStage?.onBatteryTick();
        },
        log,
      })
    );
  } else {
    log('[daemon] battery-sample disabled: Franklin service unavailable');
  }

  if (tesla && options.vehicleId) {
    const vehicleId = options.vehicleId;
    const homeBatteryId = options.homeBatteryId ?? 'unknown';
    // Decision stage of the poller chain: records a decisions row per
    // vehicle plug-in from the first start; live actuation only when
    // autoStart.enabled holds and --dry-run is off.
    const decideOnVehiclePlugIn = createDecisionConsumer({
      db,
      getVehicleLocation: () => tesla.getVehicleLocation(),
      getHomeLocation: options.getHomeLocation ?? (() => credentialStore.getHomeLocation()),
      vehicleId,
      homeBatteryId,
      autoStart: options.config.autoStart,
      weatherPolicy: {
        ...DEFAULT_WEATHER_POLICY,
        bufferAdjPercent: options.config.weatherBufferAdjPercent,
        solarThresholdWhM2: options.config.weatherSolarThresholdWhM2,
      },
      dryRun: options.dryRun ?? false,
      getStatus: () => tesla.getStatus(),
      chargeCommands: {
        setChargeLimit: (percent) => tesla.setChargeLimit(percent),
        startCharging: () => tesla.startCharging(),
      },
      getChargingSchedule: tesla.getChargingSchedule
        ? () => tesla.getChargingSchedule!()
        : undefined,
      scheduledCharging: options.config.scheduledCharging,
      notify: (event) => notifier.notify(event),
      log,
    });
    // Session-monitor stage of the same chain: stops charging at
    // the session's computed target or the battery buffer; live actuation only
    // when autoStart.enabled holds and --dry-run is off (shadow logs would-stop).
    const monitorChargingProgress = createSessionMonitor({
      db,
      vehicleId,
      autoStart: options.config.autoStart,
      dryRun: options.dryRun ?? false,
      batterySampleMaxAgeMs: options.config.batterySampleSec * 1000 * 5,
      stopCharging: async () => {
        await tesla.stopCharging();
      },
      notify: (event) => notifier.notify(event),
      log,
    });
    // Re-target stage of the same chain: symmetric raise/lower
    // of the session target behind the hysteresis deadband + resume after a
    // monitor stop; same live gating and shadow posture as the monitor.
    const reTargetOnProgress = createReTargeter({
      db,
      vehicleId,
      autoStart: options.config.autoStart,
      dryRun: options.dryRun ?? false,
      setChargeLimit: (percent) => tesla.setChargeLimit(percent),
      startCharging: () => tesla.startCharging(),
      weatherPolicy: {
        ...DEFAULT_WEATHER_POLICY,
        bufferAdjPercent: options.config.weatherBufferAdjPercent,
        solarThresholdWhM2: options.config.weatherSolarThresholdWhM2,
      },
      batterySampleMaxAgeMs: options.config.batterySampleSec * 1000 * 5,
      notify: (event) => notifier.notify(event),
      log,
    });
    reTargetStage = reTargetOnProgress;
    // Hand-over stage (2026-11-14 ownership work): restores the user charge
    // limit on foreign episodes and releases EVCC control when a scheduled
    // window activates. Runs FIRST so a release takes effect in the same tick
    // the re-targeter/monitor below evaluate.
    const handoverStage = createHandoverStage({
      db,
      vehicleId,
      autoStart: options.config.autoStart,
      dryRun: options.dryRun ?? false,
      getChargingSchedule: tesla.getChargingSchedule
        ? () => tesla.getChargingSchedule!()
        : undefined,
      setChargeLimit: (percent) => tesla.setChargeLimit(percent),
      scheduledCharging: options.config.scheduledCharging,
      notify: (event) => notifier.notify(event),
      log,
    });
    tasks.push(
      createEvPoller({
        db,
        ev: tesla,
        vehicleId,
        homeBatteryId,
        statusPollSec: options.config.evStatusPollSec,
        samplePluggedSec: options.config.evSamplePluggedSec,
        sampleIdleSec: options.config.evSampleIdleSec,
        nowMs,
        log,
        notify: (event) => notifier.notify(event),
        onVehiclePlugIn: decideOnVehiclePlugIn,
        // Hand-over → re-target → stop check: a release lands before the
        // management verdicts of the same tick (the ownership seam).
        onChargingProgress: async (progressCtx) => {
          await handoverStage(progressCtx);
          await reTargetOnProgress(progressCtx);
          await monitorChargingProgress(progressCtx);
        },
        // Init plug-in check: live auto-start may wake a sleeping car once so
        // charge_state is readable at boot; collect-only and --dry-run never wake.
        wakeUp: () => tesla.wakeUp(),
        wakeAtInit: options.config.autoStart.enabled && !(options.dryRun ?? false),
      })
    );
  } else {
    log('[daemon] ev-poll disabled: Tesla service unavailable');
  }

  tasks.push(
    createWeatherSampler({
      db,
      getHomeLocation: options.getHomeLocation ?? (() => credentialStore.getHomeLocation()),
      fetchSec: options.config.weatherFetchSec,
      fetchForecast: options.fetchForecast,
      log,
      nowMs,
    })
  );

  tasks.push(
    createWeatherHistoryTask({
      db,
      getHomeLocation: options.getHomeLocation ?? (() => credentialStore.getHomeLocation()),
      log,
      nowMs,
    })
  );

  // Vendor cloud-history backfill (battery side): consumes the BatteryService
  // seam only; skips with a one-time notice when the seam/service/auth is absent.
  tasks.push(createHistoryBackfillTask({ db, battery: franklin, log, nowMs }));

  // Rollups BEFORE the prune: retention-prune never deletes raw samples
  // newer than the last rolled-up hour, and the rollup pass runs first so a
  // boot's backfill completes before any cutoff is considered.
  tasks.push(
    createSeriesRollupTask({
      db,
      log,
      nowMs,
    })
  );

  tasks.push({
    name: 'retention-prune',
    everyMs: RETENTION_TASK_MS,
    run: () => {
      const removed =
        homeBattery.prune(db, options.config.retentionDays, nowMs()) +
        evStore.prune(db, options.config.retentionDays, nowMs());
      if (removed > 0) {
        log(`[daemon] retention-prune removed ${removed} raw rows (>${options.config.retentionDays}d)`);
      }
    },
  });

  sessionStore.insertEvent(db, {
    vehicleId: eventVehicleId,
    tsMs: nowMs(),
    kind: 'daemon_start',
  });
  return { lock, db, tasks, eventVehicleId, runtime, ownedProxyPid, notifier, api: null };
}

async function teardown(
  prepared: Prepared,
  options: RunDaemonOptions,
  log: (message: string) => void,
  nowMs: () => number
): Promise<void> {
  // The API reads through this db handle — close it before anything below.
  if (prepared.api !== null) {
    await prepared.api.close().catch((error) => {
      log(`[api] close failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  }
  try {
    sessionStore.insertEvent(prepared.db, {
      vehicleId: prepared.eventVehicleId,
      tsMs: nowMs(),
      kind: 'daemon_stop',
    });
  } finally {
    prepared.db.close();
    prepared.lock.release();
    // The daemon owns the handed-in services: disconnect stops any proxies
    // they spawned (only theirs — disconnect respects ownership).
    await options.services.franklin?.disconnect().catch(() => undefined);
    await options.services.tesla?.disconnect().catch(() => undefined);
    // Clear OUR runtime.json record — and only ours: if anything re-recorded
    // the slot meanwhile, that record belongs to someone else now.
    if (
      prepared.ownedProxyPid !== null &&
      prepared.runtime.read()?.pid === prepared.ownedProxyPid
    ) {
      prepared.runtime.clear();
      log('[daemon] cleared our runtime.json record on shutdown');
    }
  }
}

/** One pass of every task. ok = no task errored; errors come back per task. */
export async function runDaemonOnce(options: RunDaemonOptions): Promise<DaemonOutcome> {
  const log = options.log ?? (() => {});
  const nowMs = options.nowMs ?? Date.now;
  const prepared = await prepare({ ...options, log });
  try {
    const notifyFailure = createFailureThrottle(prepared.notifier, { nowMs });
    const scheduler = createScheduler(
      prepared.tasks,
      (task, error) => {
        // runOnce collects errors itself; this guards against anything escaping
        // the collector. Kept identical to the continuous handler.
        (options.errorLog ?? console.error)(
          `[daemon] ${task.name}: ${error instanceof Error ? error.message : String(error)}`
        );
        void notifyFailure({
          type: 'failure',
          tsMs: nowMs(),
          component: task.name,
          message: error instanceof Error ? error.message : String(error),
        }).catch(() => undefined); // fanout isolates; this is belt-and-braces
      },
      {
        onLate: (task, gapMs) => {
          (options.errorLog ?? console.error)(
            `[daemon] ${task.name} ran ${Math.round(gapMs / 60_000)}m late — ` +
              'macOS suspended our timers (system sleep); events in that window were ' +
              'missed (see README: keeping the Mac awake)'
          );
        },
      }
    );
    const taskResults = await scheduler.runOnce();
    const ok = Object.values(taskResults).every((result) => result === null);
    return { ok, taskResults };
  } finally {
    await teardown(prepared, options, log, nowMs);
  }
}

export interface DaemonHandle {
  /** Stop future ticks, drain in-flight work, tear everything down. */
  stop(): Promise<DaemonOutcome>;
  /** Resolves when stopped (via stop()); never rejects. */
  stopped: Promise<DaemonOutcome>;
}

/** Continuous mode. The caller wires SIGINT/SIGTERM to handle.stop(). */
export async function startDaemon(options: RunDaemonOptions): Promise<DaemonHandle> {
  const log = options.log ?? console.log;
  const nowMs = options.nowMs ?? Date.now;
  const prepared = await prepare(options);

  if (options.api) {
    try {
      const token = await resolveApiToken(options.api.token);
      const { tesla } = options.services;
      // Design §7 seam: the wrapped actuator rides into the app; the API
      // registers no control routes on it.
      const actuator: ActuatorPort | undefined = tesla
        ? {
            setChargeLimit: (percent) => tesla.setChargeLimit(percent),
            startCharging: () => tesla.startCharging(),
            stopCharging: () => tesla.stopCharging(),
          }
        : undefined;
      // Session test messages: in-memory dispatcher + buffer served by the
      // API — cleared by a daemon restart, never the store or daemon.log.
      const testMessages = createTestMessagesDispatcher({
        entries: options.config.notifiers,
        ...(options.config.notifiers.some(notifierRequiresSecret)
          ? { getSecrets: () => credentialStore.getNotifierSecrets() }
          : {}),
        webPush: webPushTarget(prepared.db, log).notifier,
        nowMs,
      });
      prepared.api = await startApiServer({
        db: prepared.db,
        vehicleId: options.vehicleId,
        token,
        port: options.api.port,
        webDistDir: options.api.webDistDir,
        actuator,
        nowMs,
        sessionTestMessages: testMessages.buffer,
        dispatchTest: testMessages.dispatch,
      });
      log(`[api] read API on http://127.0.0.1:${prepared.api.port} — bearer token: ${token}`);
    } catch (error) {
      await teardown(prepared, options, log, nowMs);
      throw error;
    }
  }

  const notifyFailure = createFailureThrottle(prepared.notifier, { nowMs });
  const scheduler = createScheduler(prepared.tasks, (task, error) => {
    (options.errorLog ?? console.error)(
      `[daemon] ${task.name}: ${error instanceof Error ? error.message : String(error)}`
    );
    void notifyFailure({
      type: 'failure',
      tsMs: nowMs(),
      component: task.name,
      message: error instanceof Error ? error.message : String(error),
    }).catch(() => undefined); // fanout isolates; this is belt-and-braces
  });
  scheduler.start();
  log(
    `[daemon] started at ${formatLocalTimestamp(nowMs())} — tasks: ` +
      prepared.tasks.map((task) => task.name).join(', ')
  );

  let resolveStopped!: (outcome: DaemonOutcome) => void;
  const stopped = new Promise<DaemonOutcome>((resolve) => {
    resolveStopped = resolve;
  });

  let stopping = false;
  return {
    async stop(): Promise<DaemonOutcome> {
      if (stopping) return stopped;
      stopping = true;
      log('[daemon] stopping…');
      await scheduler.stop();
      await teardown(prepared, options, log, nowMs);
      log('[daemon] stopped');
      const outcome: DaemonOutcome = { ok: true, taskResults: {} };
      resolveStopped(outcome);
      return outcome;
    },
    stopped,
  };
}

