/**
 * ntfy client (design.md §3.7): POST the formatted line to `<server>/<topic>`
 * with a human title + the event's own Priority header. A non-2xx response
 * rejects — the fanout logs it; this client never swallows its own failures.
 * ntfy's config knobs are parsed here too — the daemon keeps no ntfy knowledge.
 */
import { formatNotificationEvent, notificationTitle } from './format.js';
import { eventPriority } from './priority.js';
import type { NotificationEvent, Notifier, NotifierConfigEntry } from './types.js';

export const NTFY_DEFAULT_SERVER = 'https://ntfy.sh';

export interface NtfyOptions {
  /** Topic path segment; treated as a secret path, URL-encoded. */
  topic: string;
  /** Self-hosted ntfy server. Default https://ntfy.sh. */
  server?: string;
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

/** Validate one ntfy entry's knobs; `entry: null` when a problem was found. */
export function parseNtfyEntry(
  record: Record<string, unknown>,
  where: string
): { entry: NotifierConfigEntry | null; problems: string[] } {
  const entry: NotifierConfigEntry = { type: 'ntfy' };

  const server = record.server;
  if (server !== undefined && server !== null) {
    if (typeof server !== 'string' || !/^https?:\/\/\S+$/.test(server)) {
      return {
        entry: null,
        problems: [`${where}.server = ${JSON.stringify(server)} (must be an http(s) URL)`],
      };
    }
    entry.server = server;
  }

  return { entry, problems: [] };
}

export function createNtfyNotifier(options: NtfyOptions): Notifier {
  const server = (options.server ?? NTFY_DEFAULT_SERVER).replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;
  return {
    notify: async (event: NotificationEvent): Promise<void> => {
      const response = await fetchImpl(`${server}/${encodeURIComponent(options.topic)}`, {
        method: 'POST',
        headers: {
          Title: notificationTitle(event),
          Priority: eventPriority(event),
        },
        body: formatNotificationEvent(event),
      });
      if (!response.ok) throw new Error(`ntfy responded ${response.status}`);
    },
  };
}
