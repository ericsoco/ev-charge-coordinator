/**
 * Web Push fanout target: payload shape (title/body = the Messages row),
 * per-subscription fan-out, dead-endpoint dropping (404/410), and the
 * no-subscription no-op that never touches the VAPID keychain — plus the
 * push gate's curation (only shouldPush events reach a send).
 */
import { describe, expect, it, vi } from 'vitest';
import {
  createWebPushNotifier,
  VAPID_SUBJECT,
  type WebPushOptions,
  type WebPushSubscription,
} from '../../src/notifiers/webPush.js';
import { createPushGate } from '../../src/notifiers/build.js';
import type { PushSubscriptionRow } from '../../src/store/types.js';
import type { NotificationEvent } from '../../src/notifiers/types.js';

const SUB: PushSubscriptionRow = {
  id: 1,
  siteId: 'home',
  endpoint: 'https://push.example/a',
  p256dh: 'k',
  auth: 'a',
  createdTsMs: 1,
};

const EVENT = {
  type: 'charging-started',
  tsMs: 5,
  sessionId: 9,
  vehicleId: 'VIN',
  evSocPercent: 54,
} as const;

function makeNotifier(overrides: Partial<WebPushOptions> = {}): {
  options: WebPushOptions;
  notifier: ReturnType<typeof createWebPushNotifier>;
} {
  const options: WebPushOptions = {
    getVapid: vi.fn(async () => ({ publicKey: 'pub', privateKey: 'priv' })),
    listSubscriptions: () => [SUB],
    removeSubscription: vi.fn(),
    sendImpl: vi.fn(async () => undefined),
    log: vi.fn(),
    ...overrides,
  };
  return { options, notifier: createWebPushNotifier(options) };
}

describe('createWebPushNotifier', () => {
  it('sends the Messages title/body payload to every subscription with VAPID details', async () => {
    const second: PushSubscriptionRow = { ...SUB, id: 2, endpoint: 'https://push.example/b' };
    const { options, notifier } = makeNotifier({ listSubscriptions: () => [SUB, second] });

    await notifier.notify(EVENT);

    const send = vi.mocked(options.sendImpl!);
    expect(send).toHaveBeenCalledTimes(2);
    const [firstSub, payload, sendOptions] = send.mock.calls[0] as [
      WebPushSubscription,
      string,
      { vapidDetails: { subject: string; publicKey: string; privateKey: string }; TTL: number },
    ];
    expect(firstSub.endpoint).toBe(SUB.endpoint);
    expect(firstSub.keys).toEqual({ p256dh: 'k', auth: 'a' });
    expect(JSON.parse(payload)).toEqual({
      title: '[evcc] charging started',
      body: '⚡️ charging started (SoC 54%)',
      type: 'charging-started',
      tsMs: 5,
      url: '/',
    });
    expect(sendOptions.vapidDetails).toEqual({
      subject: VAPID_SUBJECT,
      publicKey: 'pub',
      privateKey: 'priv',
    });
    expect(sendOptions.TTL).toBe(3600);
    expect(send.mock.calls[1][0].endpoint).toBe(second.endpoint);
  });

  it('never reads VAPID keys when nobody subscribed (the common case)', async () => {
    const { options, notifier } = makeNotifier({ listSubscriptions: () => [] });

    await notifier.notify(EVENT);

    expect(options.getVapid).not.toHaveBeenCalled();
    expect(options.sendImpl).not.toHaveBeenCalled();
  });

  it('drops a subscription the push service reports gone (404/410), then surfaces it', async () => {
    const gone = Object.assign(new Error('Gone'), { statusCode: 410 });
    const { options, notifier } = makeNotifier({
      sendImpl: vi.fn(async () => {
        throw gone;
      }),
    });

    await expect(notifier.notify(EVENT)).rejects.toThrow('Gone (410)');

    expect(options.removeSubscription).toHaveBeenCalledWith(SUB.endpoint);
    expect(options.log).toHaveBeenCalledWith('[notify] webpush dropped expired subscription (410)');
  });

  it('rethrows send failures enriched with code and push-service body', async () => {
    const { options, notifier } = makeNotifier({
      sendImpl: vi.fn(async () => {
        throw Object.assign(new Error('Received unexpected response code'), {
          statusCode: 403,
          body: '{"reason":"BadJwtToken"}',
        });
      }),
    });

    await expect(notifier.notify(EVENT)).rejects.toThrow(
      'Received unexpected response code (403): {"reason":"BadJwtToken"}'
    );

    expect(options.removeSubscription).not.toHaveBeenCalled();
    // The log line is the fanout's job now — it logs the rejection.
    expect(options.log).not.toHaveBeenCalled();
  });

  it('attempts every subscription before throwing the first failure', async () => {
    const second: PushSubscriptionRow = { ...SUB, id: 2, endpoint: 'https://push.example/b' };
    const attempted: string[] = [];
    const { notifier } = makeNotifier({
      listSubscriptions: () => [SUB, second],
      sendImpl: vi.fn(async (subscription) => {
        attempted.push(subscription.endpoint);
        if (subscription.endpoint === SUB.endpoint) throw new Error('first blew up');
      }),
    });

    await expect(notifier.notify(EVENT)).rejects.toThrow('first blew up');
    expect(attempted).toEqual([SUB.endpoint, second.endpoint]);
  });

  it('the VAPID subject is never localhost (APNs answers 403 BadJwtToken)', () => {
    expect(VAPID_SUBJECT.startsWith('https://')).toBe(true);
    expect(VAPID_SUBJECT.toLowerCase()).not.toContain('localhost');
  });

  it('propagates a VAPID-keychain failure for the fanout to isolate', async () => {
    const { notifier } = makeNotifier({
      getVapid: vi.fn(async () => {
        throw new Error('keychain locked');
      }),
    });

    await expect(notifier.notify(EVENT)).rejects.toThrow('keychain locked');
  });
});

describe('createPushGate over the webpush target', () => {
  it('passes the curated stream (test, decisions, completion) and blocks log-only events', async () => {
    const { options, notifier } = makeNotifier();
    const gated = createPushGate(notifier);
    const send = vi.mocked(options.sendImpl!);

    // charging-started is log-only — the decision push carries the story.
    await gated.notify(EVENT);
    expect(send).not.toHaveBeenCalled();

    const curated: NotificationEvent[] = [
      { type: 'test', tsMs: 1 },
      { type: 'charging-stopped', tsMs: 1, sessionId: 1, vehicleId: 'VIN', evSocPercent: 80, reason: 'target_reached', initialTargetPercent: 60, targetPercent: 80 },
      {
        type: 'decision-made',
        tsMs: 1,
        sessionId: 1,
        vehicleId: 'VIN',
        evSocPercent: 45,
        reasonCode: 'started',
        accepted: true,
        targetPercent: 80,
        reasonDetail: null,
        dryRun: false,
      },
    ];
    for (const event of curated) await gated.notify(event);
    expect(send).toHaveBeenCalledTimes(curated.length);
  });
});