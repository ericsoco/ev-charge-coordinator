/**
 * Notifier-owned config parsing: the default list, cloning, and entry
 * validation (PR #47: notifier concerns live in the notifier package —
 * daemonConfig delegates here and keeps only the field plumbing).
 */
import { parseNtfyEntry } from './ntfy.js';
import {
  NOTIFICATION_PRIORITIES,
  NOTIFIER_TYPES,
  type NotifierConfigEntry,
  type NotificationPriority,
  type NotifierType,
} from './types.js';

/** The shipped default: visible-but-harmless local log lines. */
export const DEFAULT_NOTIFIERS: readonly NotifierConfigEntry[] = Object.freeze([
  { type: 'log' },
] as const);

export function cloneNotifiers(
  source: readonly NotifierConfigEntry[]
): NotifierConfigEntry[] {
  return source.map((entry) => ({ ...entry }));
}

function show(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (value !== null && typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function typeList(): string {
  return NOTIFIER_TYPES.map((type) => `"${type}"`).join(' or ');
}

function priorityList(): string {
  return NOTIFICATION_PRIORITIES.map((value) => `"${value}"`).join(' or ');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * `minPriority` for the push channels (ntfy, Slack): the lowest event
 * priority sent. The deprecated ntfy `priority` knob is accepted as an alias
 * so pre-existing files keep working — the reconcile pass rewrites it
 * (`migrateLegacyNotifierKnobs`).
 */
function parseMinPriority(
  record: Record<string, unknown>,
  where: string
): { minPriority: NotificationPriority | null; problems: string[] } {
  const legacy = record.priority;
  if (record.minPriority !== undefined && legacy !== undefined) {
    return {
      minPriority: null,
      problems: [`${where}: both "minPriority" and deprecated "priority" are set (use "minPriority")`],
    };
  }
  const fromMin = record.minPriority !== undefined;
  const value = fromMin ? record.minPriority : legacy;
  if (value === undefined || value === null) return { minPriority: null, problems: [] };
  const key = fromMin ? 'minPriority' : 'priority';
  if (typeof value !== 'string' || !NOTIFICATION_PRIORITIES.includes(value as NotificationPriority)) {
    return {
      minPriority: null,
      problems: [`${where}.${key} = ${show(value)} (expected ${priorityList()})`],
    };
  }
  return { minPriority: value as NotificationPriority, problems: [] };
}

/**
 * Rename the deprecated per-entry `priority` knob to `minPriority` so an old
 * daemon-config.json is rewritten once by the reconcile pass (key position
 * preserved). The parser accepts both; this keeps the file self-documenting.
 */
export function migrateLegacyNotifierKnobs(
  parsed: Record<string, unknown>
): Record<string, unknown> {
  const raw = parsed.notifiers;
  if (!Array.isArray(raw)) return parsed;
  let changed = false;
  const notifiers = raw.map((entry) => {
    if (!isPlainObject(entry) || entry.priority === undefined || entry.minPriority !== undefined) {
      return entry;
    }
    const migrated: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(entry)) {
      migrated[key === 'priority' ? 'minPriority' : key] = value;
    }
    changed = true;
    return migrated;
  });
  return changed ? { ...parsed, notifiers } : parsed;
}

/**
 * Validate the `notifiers` array: one entry per configured client, arrays
 * replaced wholesale, ntfy knobs delegated to ntfy.ts. Absent → the log-only
 * default. Any problem returns a null value — the whole config refuses
 * rather than running half-understood.
 */
export function validateNotifierEntries(
  raw: unknown,
  file: string
): { value: NotifierConfigEntry[] | null; problems: string[] } {
  const value = cloneNotifiers(DEFAULT_NOTIFIERS);
  if (raw === undefined || raw === null) return { value, problems: [] };
  if (!Array.isArray(raw)) {
    return { value: null, problems: [`${file}: notifiers = ${show(raw)} (must be an array)`] };
  }

  const problems: string[] = [];
  const entries: NotifierConfigEntry[] = [];
  for (const [index, entry] of raw.entries()) {
    const where = `${file}: notifiers[${index}]`;
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      problems.push(`${where} = ${show(entry)} (must be an object with a type)`);
      continue;
    }
    const record = entry as Record<string, unknown>;
    const type = record.type;
    if (typeof type !== 'string' || !NOTIFIER_TYPES.includes(type as NotifierType)) {
      problems.push(
        `${where}.type = ${show(type)} (unknown notifier type; expected ${typeList()})`
      );
      continue;
    }
    let configEntry: NotifierConfigEntry;
    if (type === 'ntfy') {
      const parsed = parseNtfyEntry(record, where);
      problems.push(...parsed.problems);
      if (parsed.entry === null) continue;
      configEntry = parsed.entry;
    } else {
      configEntry = { type: type as NotifierType };
    }
    if (type === 'ntfy' || type === 'slack') {
      const parsed = parseMinPriority(record, where);
      problems.push(...parsed.problems);
      if (parsed.problems.length > 0) continue;
      if (parsed.minPriority !== null) configEntry.minPriority = parsed.minPriority;
    }
    entries.push(configEntry);
  }

  if (problems.length > 0) return { value: null, problems };
  return { value: entries, problems: [] };
}
