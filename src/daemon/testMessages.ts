/**
 * Session-scoped test-message dispatch (`POST /api/messages/test`):
 * count × TestEvent fanned out to the SELECTED channels only. The log
 * client and the durable recorder are never part of this composition —
 * managed history (store rows + daemon.log lines) stays clean; app rows
 * live in this in-memory ring buffer for the daemon session only (a
 * restart clears them by construction). Per-leg errors land in the
 * response, never a log.
 */
import { buildNotifiers, type NotifierSecrets } from '../notifiers/build.js';
import { createNotifierFanout } from '../notifiers/fanout.js';
import { formatNotificationEvent, notificationTitle } from '../notifiers/format.js';
import type { NotificationEvent, Notifier, NotifierConfigEntry } from '../notifiers/types.js';
import type {
  ApiMessage,
  TestLegResult,
  TestMessagesRequest,
  TestMessagesResponse,
} from '../api/types.js';

/** Ring cap for the session buffer — oldest rows drop first. */
export const SESSION_TEST_CAP = 200;

export interface TestMessagesDeps {
  entries: readonly NotifierConfigEntry[];
  /** Lazy secret read (ntfy/Slack), resolved once on first dispatch. */
  getSecrets?: () => Promise<NotifierSecrets | undefined>;
  /**
   * The daemon's gate-wrapped webpush target. Absent → the `push` leg is
   * omitted (same semantics as an unconfigured channel); present → it is
   * always available, independent of the notifiers config.
   */
  webPush?: Notifier;
  /** Injectable for tests; forwarded to the HTTP clients. */
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
}

export interface TestMessagesDispatcher {
  /** Newest-first session buffer; GET /api/messages serves it verbatim. */
  readonly buffer: ApiMessage[];
  dispatch(request: TestMessagesRequest): Promise<TestMessagesResponse>;
}

export function createTestMessagesDispatcher(
  deps: TestMessagesDeps
): TestMessagesDispatcher {
  const nowMs = deps.nowMs ?? Date.now;
  const buffer: ApiMessage[] = [];
  let nextId = -1;
  let secrets: NotifierSecrets | undefined;
  let secretsLoaded = false;

  return {
    buffer,
    async dispatch(request: TestMessagesRequest): Promise<TestMessagesResponse> {
      if (!secretsLoaded && deps.getSecrets !== undefined) {
        secretsLoaded = true;
        try {
          secrets = await deps.getSecrets();
        } catch {
          // A secret-read failure just leaves push clients "not configured"
          // for this dispatch — reported through legs, never logged.
        }
      }
      const events: NotificationEvent[] = [];
      for (let i = 0; i < request.count; i += 1) {
        events.push({
          type: 'test',
          tsMs: nowMs(),
          ...(request.note !== null && request.note !== undefined
            ? { note: request.note }
            : {}),
        });
      }
      // Configured push clients only: buildNotifiers already wraps ntfy/Slack
      // in the push gate, and the log client is filtered out by design here.
      const targets = new Map(
        buildNotifiers({
          entries: [...deps.entries],
          secrets,
          fetchImpl: deps.fetchImpl,
        })
          .filter((target) => target.name !== 'log')
          .map((target) => [target.name, target])
      );
      // The daemon's webpush target (already gate-wrapped) — one channel,
      // always available, independent of the notifiers config.
      if (deps.webPush !== undefined) targets.set('push', { name: 'webpush', notifier: deps.webPush });
      const legs: TestLegResult[] = [];
      let buffered = 0;
      for (const channel of request.channels) {
        if (channel === 'app') {
          for (const event of events) {
            buffer.unshift({
              id: nextId--,
              tsMs: event.tsMs,
              type: 'test',
              title: notificationTitle(event),
              body: formatNotificationEvent(event),
            });
            buffered += 1;
          }
          while (buffer.length > SESSION_TEST_CAP) buffer.pop();
          legs.push({ channel, ok: true });
          continue;
        }
        const target = targets.get(channel);
        if (target === undefined) {
          // Unconfigured channels are omitted from the legs — the CLI turns
          // an explicitly requested missing leg into a loud failure.
          continue;
        }
        const failures: string[] = [];
        const fanout = createNotifierFanout([target], (message) =>
          failures.push(message)
        );
        for (const event of events) await fanout.notify(event);
        legs.push(
          failures.length === 0
            ? { channel, ok: true }
            : { channel, ok: false, error: failures[0] }
        );
      }
      return { ok: legs.every((leg) => leg.ok), buffered, legs };
    },
  };
}