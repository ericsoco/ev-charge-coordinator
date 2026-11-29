/**
 * Daemon tunables: `<config-dir>/daemon-config.json`.
 *
 * The file is the single source of truth for effective config: the daemon
 * creates it with the documented defaults on first start (migrating a legacy
 * `daemon.json` if present) and reconciles missing keys into an existing file
 * on start (defaults merged under operator edits — values are never changed);
 * readers that run before that first start see the same defaults in code. No
 * CLI setters — hand-edit afterwards; an *invalid* value is reported as a
 * problem and blocks the daemon — never clamped or guessed at. Secrets (home
 * location, notifier topics/webhook URLs) never live here.
 */
import * as fs from 'fs';
import * as path from 'path';
import { getConfigDir } from './credentials.js';
import { cloneNotifiers, DEFAULT_NOTIFIERS, migrateLegacyNotifierKnobs, validateNotifierEntries } from '../notifiers/config.js';
import type { NotifierConfigEntry } from '../notifiers/types.js';

/** A filter the decision chain runs at every vehicle plug-in event. */
export type DecisionFilterType = 'always' | 'geofence';

export interface DecisionFilterConfig {
  type: DecisionFilterType;
  /** geofence only: distance-to-home within which acting is allowed, meters. */
  radiusM?: number;
}

export interface AutoStartConfig {
  /**
   * Master actuation switch. Default false: decisions are evaluated and
   * recorded, but nothing charges until the operator flips this on.
   */
  enabled: boolean;
  /** Ordered filter chain evaluated at every plug-in. */
  filters: DecisionFilterConfig[];
}

/**
 * "Prioritize scheduled charging" policy (2026-11-14 ownership work): when
 * an OEM charging schedule wants to charge, EVCC yields instead of managing.
 * - `prioritize` (default on): plug-in decisions decline inside schedule
 *   windows (+ lead) and a managed session hands over when a window opens.
 * - `leadMinutes`: the plug-in decline fires when a start-at window begins
 *   within this many minutes ("don't start a session about to be superseded").
 * - `handOverAt` ("HH:MM", local; null = off): daily auto-release fallback
 *   for OEMs whose schedules EVCC cannot introspect.
 */
export interface ScheduledChargingConfig {
  prioritize: boolean;
  leadMinutes: number;
  handOverAt: string | null;
}

/**
 * Default plug-in decline lead, in minutes ("a start-at schedule window
 * begins within this many minutes" — don't start a session about to be
 * superseded). One source for the config default and every no-config
 * fallback in the daemon.
 */
export const DEFAULT_SCHEDULED_LEAD_MINUTES = 15;

export interface DaemonConfig {
  /** Home-battery sample cadence, seconds. */
  batterySampleSec: number;
  /** Cheap vehicle status probe (online/asleep), seconds. */
  evStatusPollSec: number;
  /**
   * `vehicle_data` cadence while the vehicle is plugged in
   * (charging_state !== 'Disconnected' — Stopped/Charging/Complete/NoPower),
   * seconds. Not "while charging": the plug-in event usually arrives as
   * Disconnected→Stopped, and that pre-charge window is when decisions run.
   */
  evSamplePluggedSec: number;
  /** `vehicle_data` cadence while awake and NOT plugged, seconds. */
  evSampleIdleSec: number;
  /** Weather forecast fetch cadence, seconds. */
  weatherFetchSec: number;
  /**
   * Extra house-battery reserve (percent) added to the charge-limit buffer
   * when the next-24h daylight integral falls below the threshold (design
   * §3.6.2, P1c step 3). 0 = off — the shipped default, so upgrades never
   * change behavior; opt in by hand-editing (no CLI setter).
   */
  weatherBufferAdjPercent: number;
  /** Next-24h daylight integral (Wh/m²) below which the outlook counts as low. */
  weatherSolarThresholdWhM2: number;
  /** Raw-sample retention window in days (the daemon prunes daily). */
  retentionDays: number;
  /** Auto-start decision settings (nested block, validated field-by-field). */
  autoStart: AutoStartConfig;
  /** Scheduled-charging coexistence policy (nested block, validated separately). */
  scheduledCharging: ScheduledChargingConfig;
  /**
   * Notification clients invoked for every typed event; all are called and
   * failures are isolated. `[]` disables notifications entirely.
   */
  notifiers: NotifierConfigEntry[];
}

export const DEFAULT_DAEMON_CONFIG: Readonly<DaemonConfig> = Object.freeze<DaemonConfig>({
  batterySampleSec: 120,
  evStatusPollSec: 60,
  evSamplePluggedSec: 60,
  evSampleIdleSec: 300,
  weatherFetchSec: 86_400,
  weatherBufferAdjPercent: 0,
  weatherSolarThresholdWhM2: 2_000,
  retentionDays: 90,
  autoStart: {
    enabled: false,
    filters: [{ type: 'always' }],
  },
  scheduledCharging: {
    prioritize: true,
    leadMinutes: DEFAULT_SCHEDULED_LEAD_MINUTES,
    handOverAt: null,
  },
  notifiers: cloneNotifiers(DEFAULT_NOTIFIERS),
});

/** Derived from the defaults so template and defaults cannot drift. */
export const DAEMON_CONFIG_TEMPLATE: string =
  JSON.stringify(DEFAULT_DAEMON_CONFIG, null, 2) + '\n';

export function daemonConfigPath(): string {
  return path.join(getConfigDir(), 'daemon-config.json');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Defaults merged UNDER the operator's file content: file values win (arrays
 * wholesale, never element-merged), missing keys fill in, unknown keys stay.
 */
function deepMergeDefaults(
  fallback: Record<string, unknown>,
  fileValue: Record<string, unknown>
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...fallback };
  for (const [key, value] of Object.entries(fileValue)) {
    const base = merged[key];
    merged[key] =
      isPlainObject(base) && isPlainObject(value) ? deepMergeDefaults(base, value) : value;
  }
  return merged;
}

/**
 * Add missing documented keys so the file stays self-documenting — only when
 * it validates and only when the bytes would change; an invalid file is left
 * byte-untouched so the operator can see the edit to fix. Atomic write
 * (temp + rename, private mode). Returns true when the file was rewritten.
 */
function reconcileDaemonConfigFile(targetPath: string): boolean {
  if (resolveDaemonConfig(targetPath).config === null) return false;
  let raw: string;
  try {
    raw = fs.readFileSync(targetPath, 'utf8');
  } catch {
    return false;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return false; // resolveDaemonConfig just accepted it; defensive only
  }
  if (!isPlainObject(parsed)) return false;
  // Deprecated knob renames ride the reconcile pass (e.g. notifiers'
  // `priority` → `minPriority`) — the parser accepts both, the file should not.
  const migrated = migrateLegacyNotifierKnobs(parsed);
  const merged = JSON.stringify(deepMergeDefaults({ ...DEFAULT_DAEMON_CONFIG }, migrated), null, 2) + '\n';
  if (merged === raw) return false;
  const temp = `${targetPath}.tmp`;
  fs.writeFileSync(temp, merged, { mode: 0o600 });
  fs.renameSync(temp, targetPath);
  return true;
}

/**
 * Ensure the config file exists and knows every documented knob — DAEMON START
 * ONLY (`status` must never call this: it reads only, starts nothing). Creates
 * it with the documented defaults, migrates a legacy `daemon.json`, reconciles
 * missing keys into an existing file (defaults merged under the operator's
 * edits — values never changed; an invalid file stays byte-untouched). When
 * several apply the status precedence is migrated → updated → created → exists.
 */
export function ensureDaemonConfigFile(
  targetPath: string = daemonConfigPath()
): 'created' | 'migrated' | 'updated' | 'exists' {
  let status: 'created' | 'migrated' | 'exists';
  if (fs.existsSync(targetPath)) {
    status = 'exists';
  } else {
    const dir = path.dirname(targetPath);
    const legacy = path.join(dir, 'daemon.json');
    if (fs.existsSync(legacy)) {
      fs.renameSync(legacy, targetPath);
      status = 'migrated';
    } else {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(targetPath, DAEMON_CONFIG_TEMPLATE, { mode: 0o600 });
      status = 'created';
    }
  }
  if (status === 'created') return status; // template == defaults: nothing to reconcile
  const reconciled = reconcileDaemonConfigFile(targetPath);
  if (!reconciled || status === 'migrated') return status;
  return 'updated';
}

function checkRange(min: number, max: number): (value: number) => string | null {
  return (value) => {
    if (!Number.isInteger(value)) return 'must be an integer';
    if (value < min || value > max) return `must be between ${min} and ${max}`;
    return null;
  };
}

/** Numeric tunables only — the nested blocks validate separately. */
type NumericDaemonField = Exclude<keyof DaemonConfig, 'autoStart' | 'scheduledCharging' | 'notifiers'>;

const FIELD_CHECKS: { [K in NumericDaemonField]: (value: number) => string | null } = {
  batterySampleSec: checkRange(10, 86_400),
  evStatusPollSec: checkRange(10, 86_400),
  evSamplePluggedSec: checkRange(10, 86_400),
  evSampleIdleSec: checkRange(10, 86_400),
  weatherFetchSec: checkRange(60, 604_800),
  weatherBufferAdjPercent: checkRange(0, 30),
  weatherSolarThresholdWhM2: checkRange(1, 100_000),
  retentionDays: checkRange(1, 3_650),
};

const FIELD_NAMES = Object.keys(DEFAULT_DAEMON_CONFIG).filter(
  (name) => name !== 'autoStart' && name !== 'scheduledCharging' && name !== 'notifiers'
) as NumericDaemonField[];

function show(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (value !== null && typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function cloneAutoStart(source: AutoStartConfig): AutoStartConfig {
  return { ...source, filters: source.filters.map((filter) => ({ ...filter })) };
}

/** Fresh working copy — resolved configs never share references with defaults. */
function defaultConfig(): DaemonConfig {
  return {
    ...DEFAULT_DAEMON_CONFIG,
    autoStart: cloneAutoStart(DEFAULT_DAEMON_CONFIG.autoStart),
    scheduledCharging: { ...DEFAULT_DAEMON_CONFIG.scheduledCharging },
    notifiers: cloneNotifiers(DEFAULT_DAEMON_CONFIG.notifiers),
  };
}

const FILTER_TYPES: readonly DecisionFilterType[] = ['always', 'geofence'];

/**
 * Validate the nested `autoStart` block field-by-field (absent fields keep
 * their defaults, mirroring the numeric loop). Any problem returns a null
 * value — the whole config refuses rather than running half-understood.
 */
function resolveAutoStart(
  raw: unknown,
  file: string
): { value: AutoStartConfig | null; problems: string[] } {
  const value = cloneAutoStart(DEFAULT_DAEMON_CONFIG.autoStart);
  if (raw === undefined || raw === null) return { value, problems: [] };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { value: null, problems: [`${file}: autoStart = ${show(raw)} (must be an object)`] };
  }

  const problems: string[] = [];
  const record = raw as Record<string, unknown>;
  const enabled = record.enabled;
  if (enabled !== undefined && enabled !== null) {
    if (typeof enabled !== 'boolean') {
      problems.push(`${file}: autoStart.enabled = ${show(enabled)} (must be a boolean)`);
    } else {
      value.enabled = enabled;
    }
  }

  const filters = record.filters;
  if (filters !== undefined && filters !== null) {
    if (!Array.isArray(filters)) {
      problems.push(`${file}: autoStart.filters = ${show(filters)} (must be an array)`);
    } else {
      value.filters = [];
      for (const [index, entry] of filters.entries()) {
        const where = `${file}: autoStart.filters[${index}]`;
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
          problems.push(`${where} = ${show(entry)} (must be an object with a type)`);
          continue;
        }
        const filter = entry as Record<string, unknown>;
        const type = filter.type;
        if (typeof type !== 'string' || !FILTER_TYPES.includes(type as DecisionFilterType)) {
          problems.push(
            `${where}.type = ${show(type)} (unknown filter type; expected "always" or "geofence")`
          );
          continue;
        }
        if (type === 'always') {
          value.filters.push({ type: 'always' });
          continue;
        }
        const radius = filter.radiusM;
        if (radius === undefined || radius === null) {
          problems.push(`${where} (geofence requires radiusM — meters)`);
          continue;
        }
        if (typeof radius !== 'number' || !Number.isFinite(radius) || radius <= 0) {
          problems.push(`${where}.radiusM = ${show(radius)} (must be a positive number of meters)`);
          continue;
        }
        value.filters.push({ type: 'geofence', radiusM: radius });
      }
    }
  }

  if (problems.length > 0) return { value: null, problems };
  return { value, problems: [] };
}

/**
 * Validate the nested `scheduledCharging` block (absent fields keep their
 * defaults). Same contract as resolveAutoStart: any problem returns null.
 */
function resolveScheduledCharging(
  raw: unknown,
  file: string
): { value: ScheduledChargingConfig | null; problems: string[] } {
  const value = { ...DEFAULT_DAEMON_CONFIG.scheduledCharging };
  if (raw === undefined || raw === null) return { value, problems: [] };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      value: null,
      problems: [`${file}: scheduledCharging = ${show(raw)} (must be an object)`],
    };
  }

  const problems: string[] = [];
  const record = raw as Record<string, unknown>;
  const prioritize = record.prioritize;
  if (prioritize !== undefined && prioritize !== null) {
    if (typeof prioritize !== 'boolean') {
      problems.push(`${file}: scheduledCharging.prioritize = ${show(prioritize)} (must be a boolean)`);
    } else {
      value.prioritize = prioritize;
    }
  }

  const leadMinutes = record.leadMinutes;
  if (leadMinutes !== undefined && leadMinutes !== null) {
    const problem = checkRange(0, 720)(leadMinutes as number);
    if (typeof leadMinutes !== 'number' || problem !== null) {
      problems.push(
        `${file}: scheduledCharging.leadMinutes = ${show(leadMinutes)} (${
          typeof leadMinutes !== 'number' ? 'must be a number' : problem
        })`
      );
    } else {
      value.leadMinutes = leadMinutes;
    }
  }

  const handOverAt = record.handOverAt;
  if (handOverAt !== undefined && handOverAt !== null) {
    if (typeof handOverAt !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(handOverAt)) {
      problems.push(
        `${file}: scheduledCharging.handOverAt = ${show(handOverAt)} (must be "HH:MM" or null)`
      );
    } else {
      value.handOverAt = handOverAt;
    }
  }

  if (problems.length > 0) return { value: null, problems };
  return { value, problems: [] };
}

export interface ResolvedDaemonConfig {
  /** Complete, defaults-merged config — null when anything is invalid. */
  config: DaemonConfig | null;
  /** One message per problem, each naming the file. */
  problems: string[];
}

/**
 * Read + validate the file. Never throws. Absent file → all defaults and no
 * problems; any invalid field → config null with one problem per bad field
 * (refuse rather than run on a half-understood config).
 */
export function resolveDaemonConfig(file: string = daemonConfigPath()): ResolvedDaemonConfig {
  const config: DaemonConfig = defaultConfig();
  if (!fs.existsSync(file)) return { config, problems: [] };

  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    return { config: null, problems: [`${file}: ${String(error)}`] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { config: null, problems: [`${file} is not valid JSON: ${reason}`] };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { config: null, problems: [`${file} must contain a JSON object mapping field names to numbers`] };
  }

  const record = parsed as Record<string, unknown>;
  const problems: string[] = [];
  for (const field of FIELD_NAMES) {
    const value = record[field];
    if (value === undefined || value === null) continue; // documented default applies
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      problems.push(`${file}: ${field} = ${show(value)} (must be a number)`);
      continue;
    }
    const problem = FIELD_CHECKS[field](value);
    if (problem !== null) {
      problems.push(`${file}: ${field} = ${show(value)} (${problem})`);
      continue;
    }
    config[field] = value;
  }

  const autoStart = resolveAutoStart(record.autoStart, file);
  problems.push(...autoStart.problems);
  if (autoStart.value !== null) config.autoStart = autoStart.value;

  const scheduledCharging = resolveScheduledCharging(record.scheduledCharging, file);
  problems.push(...scheduledCharging.problems);
  if (scheduledCharging.value !== null) config.scheduledCharging = scheduledCharging.value;

  // Notifier types + validation are owned by src/notifiers (daemon delegates).
  const notifiers = validateNotifierEntries(record.notifiers, file);
  problems.push(...notifiers.problems);
  if (notifiers.value !== null) config.notifiers = notifiers.value;

  // Unknown keys are ignored (hand-edit tolerance), consistent with energy config.
  if (problems.length > 0) return { config: null, problems };
  return { config, problems: [] };
}
