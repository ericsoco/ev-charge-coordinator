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

/**
 * `minPriority` for the push channels (ntfy, Slack): the lowest event
 * priority sent (the client's default is 'high' when unset).
 */
function parseMinPriority(
  record: Record<string, unknown>,
  where: string
): { minPriority: NotificationPriority | null; problems: string[] } {
  const value = record.minPriority;
  if (value === undefined || value === null) return { minPriority: null, problems: [] };
  if (typeof value !== 'string' || !NOTIFICATION_PRIORITIES.includes(value as NotificationPriority)) {
    return {
      minPriority: null,
      problems: [`${where}.minPriority = ${show(value)} (expected ${priorityList()})`],
    };
  }
  return { minPriority: value as NotificationPriority, problems: [] };
}

/** Every knob an entry type accepts — anything else fails loudly (typos included). */
const ENTRY_KEYS: Record<NotifierType, readonly string[]> = {
  log: ['type'],
  ntfy: ['type', 'minPriority', 'server'],
  slack: ['type', 'minPriority'],
};

/** First unknown/removed knob on the entry, or null when every knob is known. */
function unknownKnobProblem(
  record: Record<string, unknown>,
  type: NotifierType,
  where: string
): string | null {
  for (const key of Object.keys(record)) {
    if (ENTRY_KEYS[type].includes(key)) continue;
    if (key === 'priority') {
      return `${where}.priority = ${show(record[key])} (knob removed — use "minPriority")`;
    }
    return (
      `${where}.${key} = ${show(record[key])} (unknown knob; expected ` +
      `${ENTRY_KEYS[type].map((value) => `"${value}"`).join(' or ')})`
    );
  }
  return null;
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
    const knobProblem = unknownKnobProblem(record, type as NotifierType, where);
    if (knobProblem !== null) {
      problems.push(knobProblem);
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
