/**
 * Web Push client: a fanout target that fans an event out to every stored
 * browser subscription with the same title/body the Messages tab shows.
 * Dead endpoints (404/410 from the push service) are dropped. Any failed
 * send rethrows after every subscription was attempted, so the fanout
 * logs it (daemon events) and the test dispatcher reports the leg as
 * failed ('notify test' must never claim a push it did not deliver).
 */
import * as webpush from 'web-push';
import type { PushSubscriptionRow } from '../store/types.js';
import { formatNotificationEvent, notificationTitle } from './format.js';
import type { NotificationEvent, Notifier } from './types.js';

/**
 * VAPID subject — an https: URL or mailto: per RFC 8292. MUST NOT be a
 * localhost value: Apple's push service rejects such JWTs with
 * 403 {"reason":"BadJwtToken"} — and web-push's own localhost warning
 * never fires for mailto subjects (WHATWG URL parses no hostname out of
 * a mailto: URI): the failure stays silent until a send hits APNs.
 * Subject changes do not invalidate subscriptions (those bind to the
 * keypair), so re-editing this never needs a device re-subscribe.
 */
export const VAPID_SUBJECT = 'https://app.transmote.com';

/** Delivery lifetime; stale events are worthless once the tab is opened. */
const TTL_SECONDS = 3600;

/** Payload the service worker renders (web/public/sw.js). */
export interface WebPushPayload {
  title: string;
  body: string;
  type: string;
  tsMs: number;
  /** App path to open on notification click. */
  url: string;
}

/** The subset of PushSubscriptionJSON this app stores/serializes. */
export interface WebPushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface WebPushOptions {
  /** Mint-on-first-use keypair; only called when a subscription exists. */
  getVapid: () => Promise<{ publicKey: string; privateKey: string }>;
  listSubscriptions: () => PushSubscriptionRow[];
  removeSubscription: (endpoint: string) => void;
  /** Injectable for tests; defaults to web-push's sendNotification. */
  sendImpl?: (
    subscription: WebPushSubscription,
    payload: string,
    options: {
      vapidDetails: { subject: string; publicKey: string; privateKey: string };
      TTL: number;
    }
  ) => Promise<unknown>;
  log?: (message: string) => void;
}

export function createWebPushNotifier(options: WebPushOptions): Notifier {
  const send =
    options.sendImpl ??
    ((subscription, payload, sendOptions): Promise<unknown> =>
      webpush.sendNotification(subscription, payload, sendOptions));
  return {
    notify: async (event: NotificationEvent): Promise<void> => {
      const subscriptions = options.listSubscriptions();
      // Nobody opted in → no keychain read, no send (the common case).
      if (subscriptions.length === 0) return;
      const vapid = await options.getVapid();
      const payload: WebPushPayload = {
        title: notificationTitle(event),
        body: formatNotificationEvent(event),
        type: event.type,
        tsMs: event.tsMs,
        url: '/',
      };
      const json = JSON.stringify(payload);
      let firstFailure: string | null = null;
      let failed = 0;
      for (const subscription of subscriptions) {
        try {
          await send(
            {
              endpoint: subscription.endpoint,
              keys: { p256dh: subscription.p256dh, auth: subscription.auth },
            },
            json,
            {
              vapidDetails: {
                subject: VAPID_SUBJECT,
                publicKey: vapid.publicKey,
                privateKey: vapid.privateKey,
              },
              TTL: TTL_SECONDS,
            }
          );
        } catch (error) {
          failed += 1;
          firstFailure ??= describeSendFailure(error);
          const status = (error as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) {
            options.removeSubscription(subscription.endpoint);
            options.log?.(`[notify] webpush dropped expired subscription (${status})`);
          }
        }
      }
      // Surface failures instead of swallowing them: the fanout isolates
      // and logs the rejection for daemon events, and the test dispatcher
      // turns it into a failed `push` leg in the CLI response.
      if (firstFailure !== null) {
        throw new Error(
          failed > 1
            ? `${firstFailure} (${failed}/${subscriptions.length} subscriptions failed)`
            : firstFailure
        );
      }
    },
  };
}

/**
 * web-push keeps the status code off `error.message` ("Received unexpected
 * response code") — carry code + push-service body along so both the log
 * line and the `notify test` leg say WHY (e.g. APNs 403 BadJwtToken).
 */
function describeSendFailure(error: unknown): string {
  const base = error instanceof Error ? error.message : String(error);
  const statusCode = (error as { statusCode?: number }).statusCode;
  if (typeof statusCode !== 'number') return base;
  const body = (error as { body?: unknown }).body;
  const detail = typeof body === 'string' && body.length > 0 ? `: ${body}` : '';
  return `${base} (${statusCode})${detail}`;
}