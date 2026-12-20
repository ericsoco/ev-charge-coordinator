/**
 * Read-API HTTP surface: bearer auth on every /api route, dev-origin CORS,
 * /api/now + /api/series + /api/sessions + /api/messages shapes, the Web
 * Push subscription routes, JSON 404s (no control endpoints),
 * static/placeholder serving, and lifecycle. Offline: temp store, ephemeral
 * port (0), injected token + clock.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { DatabaseSync } from 'node:sqlite';
import { openStore } from '../../src/store/database.js';
import * as notificationStore from '../../src/store/NotificationStore.js';
import * as pushSubs from '../../src/store/PushSubscriptionStore.js';
import * as homeBattery from '../../src/store/HomeBatteryStore.js';
import * as evStore from '../../src/store/EvStore.js';
import * as sessionStore from '../../src/store/SessionStore.js';
import * as weatherHistory from '../../src/store/WeatherHistoryStore.js';
import {
  DEFAULT_API_PORT,
  DEV_ORIGIN,
  createApiApp,
  resolveApiPort,
  resolveApiToken,
  startApiServer,
  type ApiAppOptions,
  type ApiServerHandle,
} from '../../src/api/server.js';
import type { TestMessagesRequest } from '../../src/api/types.js';

const VIN = 'VIN-TEST';
const GW = 'GW-TEST';
const TOKEN = 'test-token-123';
const NOW = Date.UTC(2026, 10, 10, 12, 0, 0);

let db: DatabaseSync;
let dir: string;
let handle: ApiServerHandle;
let port: number;

interface GetOpts {
  token?: string | null; // null = no Authorization header
  headers?: Record<string, string>;
  method?: string;
}

function get(pathname: string, opts: GetOpts = {}): Promise<Response> {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.token !== null) headers.Authorization = `Bearer ${opts.token ?? TOKEN}`;
  return fetch(`http://127.0.0.1:${port}${pathname}`, {
    method: opts.method ?? 'GET',
    headers,
  });
}

/** Body.json() is Promise<unknown> under these types; tests assert shapes loosely. */
async function json(res: Response): Promise<any> {
  return res.json();
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecc-api-'));
  db = openStore(path.join(dir, 'data.sqlite'));

  for (const [tsMs, soc] of [
    [NOW - 600_000, 70],
    [NOW - 300_000, 71],
    [NOW - 50_000, 72],
  ] as const) {
    homeBattery.insertSample(db, {
      homeBatteryId: GW,
      tsMs,
      socPercent: soc,
      powerW: 100,
      homeLoadW: 500,
      solarW: 200,
      gridW: -50,
    });
  }
  for (const [tsMs, soc, chargingState, chargeEnergyAddedKwh] of [
    [NOW - 600_000, 50, 'Charging', 1.5],
    [NOW - 300_000, 55, 'Charging', 4.0],
    [NOW - 50_000, 60, 'Stopped', 6.5],
  ] as const) {
    evStore.insertSample(db, {
      vehicleId: VIN,
      tsMs,
      state: 'online',
      chargingState,
      socPercent: soc,
      chargeLimitSoc: 80,
      chargeEnergyAddedKwh,
    });
  }
  // Baseline inside the open session's in-progress charging episode (the
  // NOW-50s sample above stays the latest sample; soc matches it so the
  // open session's evSocStartPercent assertion is unchanged).
  evStore.insertSample(db, {
    vehicleId: VIN,
    tsMs: NOW - 80_000,
    state: 'online',
    chargingState: 'Charging',
    socPercent: 60,
    chargeLimitSoc: 80,
    chargeEnergyAddedKwh: 6.0,
  });

  // Closed session with tooltip data, then a still-open one (newest first).
  const closedId = sessionStore.openSession(db, {
    vehicleId: VIN,
    homeBatteryId: GW,
    plugTsMs: NOW - 650_000,
  });
  sessionStore.closeOpenSession(db, VIN, NOW - 250_000);
  sessionStore.setSessionTarget(db, closedId, 55);
  sessionStore.setSessionTarget(db, closedId, 60, 'raised 55 → 60 (solar surplus)');
  sessionStore.setSessionStopReason(db, closedId, 'target_reached');
  sessionStore.appendSessionOwner(db, closedId, 'evcc', NOW - 640_000);
  sessionStore.appendSessionOwner(db, closedId, 'scheduled', NOW - 300_000);
  const openId = sessionStore.openSession(db, {
    vehicleId: VIN, homeBatteryId: GW, plugTsMs: NOW - 100_000,
  });
  sessionStore.appendSessionOwner(db, openId, 'manual', NOW - 90_000);

  // Charging episodes: the closed session charged mid-window; the
  // open one is charging since before its baseline sample (no stop yet —
  // clamps to the server's injected now).
  sessionStore.insertEvent(db, { vehicleId: VIN, tsMs: NOW - 600_000, kind: 'charging_start' });
  sessionStore.insertEvent(db, { vehicleId: VIN, tsMs: NOW - 300_000, kind: 'charging_stop' });
  sessionStore.insertEvent(db, { vehicleId: VIN, tsMs: NOW - 80_000, kind: 'charging_start' });

  handle = await startApiServer({
    db,
    vehicleId: VIN,
    token: TOKEN,
    port: 0,
    webDistDir: path.join(dir, 'no-web-dist'),
    nowMs: () => NOW,
  });
  port = handle.port;
});

afterAll(async () => {
  await handle.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('bearer auth (every /api route)', () => {
  it('401s without a header, with a wrong token, or with a non-Bearer scheme', async () => {
    for (const opts of [{ token: null }, { token: 'wrong' }, { token: null, headers: { Authorization: 'Basic dXNlcjpwdw==' } }]) {
      const res = await get('/api/now', opts);
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toBe('Bearer');
      expect(await json(res)).toEqual({ error: 'unauthorized' });
    }
  });

  it('200s with the exact bearer token', async () => {
    const res = await get('/api/now');
    expect(res.status).toBe(200);
  });

  it('applies to every endpoint, not just /api/now', async () => {
    for (const p of [
      '/api/series?metric=ev_soc&from=1&to=2',
      '/api/sessions',
      '/api/weather?from=1&to=2',
      '/api/messages',
      '/api/push/public-key',
    ]) {
      expect((await get(p, { token: null })).status, p).toBe(401);
    }
  });

  it('marks every /api response no-store (express ETags otherwise invite 304s)', async () => {
    const allowed = await get('/api/now');
    expect(allowed.headers.get('cache-control')).toBe('no-store');
    const denied = await get('/api/now', { token: null });
    expect(denied.headers.get('cache-control')).toBe('no-store');
  });
});

describe('CORS (Vite dev origin only)', () => {
  it('answers preflight for the dev origin without needing the token', async () => {
    const res = await get('/api/now', {
      token: null,
      method: 'OPTIONS',
      headers: { Origin: DEV_ORIGIN, 'Access-Control-Request-Method': 'GET' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(DEV_ORIGIN);
    expect(res.headers.get('access-control-allow-headers')).toContain('Authorization');
  });

  it('echoes the dev origin on real requests, and nothing for other origins', async () => {
    const dev = await get('/api/now', { headers: { Origin: DEV_ORIGIN } });
    expect(dev.status).toBe(200);
    expect(dev.headers.get('access-control-allow-origin')).toBe(DEV_ORIGIN);

    const other = await get('/api/now', { headers: { Origin: 'http://evil.example' } });
    expect(other.status).toBe(200);
    expect(other.headers.get('access-control-allow-origin')).toBeNull();

    const none = await get('/api/now');
    expect(none.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('GET /api/now', () => {
  it('returns latest SoC, charging state, session summary, and freshness', async () => {
    const body = await json(await get('/api/now'));
    expect(body.nowMs).toBe(NOW);
    expect(body.vehicle).toEqual({
      vehicleId: VIN,
      socPercent: 60,
      chargingState: 'Stopped',
      chargeLimitSoc: 80,
      sampleTsMs: NOW - 50_000,
      ageMs: 50_000,
    });
    expect(body.battery).toMatchObject({ socPercent: 72, solarW: 200, ageMs: 50_000 });
    expect(body.session).toEqual({
      id: expect.any(Number),
      plugTsMs: NOW - 100_000,
      targetPercent: null,
      stopReason: null,
    });
    expect(body.session.id).not.toBe(0);
  });

  it('nulls vehicle/session for an unknown vehicle (battery still served)', async () => {
    const other = await startApiServer({
      db,
      vehicleId: 'VIN-OTHER',
      token: TOKEN,
      port: 0,
      webDistDir: path.join(dir, 'no-web-dist'),
      nowMs: () => NOW,
    });
    try {
      const res = await fetch(`http://127.0.0.1:${other.port}/api/now`, {
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      const body = await json(res);
      expect(body.vehicle).toBeNull();
      expect(body.session).toBeNull();
      expect(body.battery).not.toBeNull();
    } finally {
      await other.close();
    }
  });
});

describe('GET /api/series', () => {
  it('downsamples battery SoC into epoch-aligned buckets', async () => {
    const query = `metric=battery_soc&from=${NOW - 600_000}&to=${NOW + 600_000}&bucket=300000`;
    const body = await json(await get(`/api/series?${query}`));
    expect(body).toMatchObject({
      metric: 'battery_soc',
      unit: 'percent',
      aggregation: 'avg',
      bucketMs: 300_000,
      from: NOW - 600_000,
      to: NOW + 600_000,
    });
    // Absolute epoch boundaries: [NOW-600s, NOW-300s) holds only the 70
    // sample; [NOW-300s, NOW) holds 71 and the NOW-50s sample → 71.5.
    expect(body.points).toEqual([
      [NOW - 600_000, 70],
      [NOW - 300_000, 71.5],
    ]);
  });

  it('400s on unknown metrics and missing/invalid params', async () => {
    const bad = [
      'metric=nope&from=1&to=2',
      'metric=ev_soc',
      `metric=ev_soc&from=abc&to=${NOW}`,
      `metric=ev_soc&from=${NOW}&to=${NOW - 1}`,
    ];
    for (const query of bad) {
      const res = await get(`/api/series?${query}`);
      expect(res.status, query).toBe(400);
      expect((await json(res)).error).toEqual(expect.any(String));
    }
  });
});

describe('GET /api/sessions', () => {
  it('paginates newest-first with date+time labels', async () => {
    const all = await json(await get('/api/sessions'));
    expect(all.total).toBe(2);
    expect(all.limit).toBe(50);
    expect(all.offset).toBe(0);
    expect(all.sessions).toHaveLength(2);
    expect(all.sessions[0].open).toBe(true);
    expect(all.sessions[1].open).toBe(false);
    for (const session of all.sessions) {
      expect(session.label).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    }

    const page = await json(await get('/api/sessions?limit=1&offset=1'));
    expect(page.total).toBe(2);
    expect(page.sessions).toHaveLength(1);
    expect(page.sessions[0].id).toBe(all.sessions[1].id);
  });

  it('includes target, stop_reason, and SoC start/end for tooltips', async () => {
    const body = await json(await get('/api/sessions'));
    const open = body.sessions[0];
    const closed = body.sessions[1];

    // Open: start known, end deliberately null until the session closes.
    expect(open).toMatchObject({
      evSocStartPercent: 60,
      evSocEndPercent: null,
      batterySocStartPercent: 72,
      batterySocEndPercent: null,
      targetPercent: null,
      stopReason: null,
    });

    expect(closed).toMatchObject({
      targetPercent: 60,
      initialTargetPercent: 55,
      targetChangeReason: 'raised 55 → 60 (solar surplus)',
      stopReason: 'target_reached',
      evSocStartPercent: 50,
      evSocEndPercent: 55,
      batterySocStartPercent: 70,
      batterySocEndPercent: 71,
      open: false,
    });
    expect(closed.unplugTsMs).toBe(NOW - 250_000);

    // Ownership timeline (who started each charging episode), oldest first.
    expect(open.owners).toEqual([{ owner: 'manual', from: NOW - 90_000 }]);
    expect(closed.owners).toEqual([
      { owner: 'evcc', from: NOW - 640_000 },
      { owner: 'scheduled', from: NOW - 300_000 },
    ]);
  });

  it('derives charging spans from events with interval energy from samples', async () => {
    const body = await json(await get('/api/sessions'));
    const open = body.sessions[0];
    const closed = body.sessions[1];

    // Closed: [start, stop] inside the band; energy = monotonic delta
    // across the span's samples (1.5 → 4.0).
    expect(closed.charging).toEqual([
      { startTsMs: NOW - 600_000, endTsMs: NOW - 300_000, energyKwh: 2.5 },
    ]);

    // Open: an unclosed start clamps to the injected now; baseline + latest
    // sample inside the span (6.0 → 6.5).
    expect(open.charging).toEqual([
      { startTsMs: NOW - 80_000, endTsMs: NOW, energyKwh: 0.5 },
    ]);
  });

  it('rejects bad pagination with 400', async () => {
    for (const query of ['limit=0', 'limit=201', 'limit=abc', 'offset=-1']) {
      const res = await get(`/api/sessions?${query}`);
      expect(res.status, query).toBe(400);
    }
  });
});

describe('GET /api/weather', () => {
  it('returns hourly rows in range, ordered, with nulls preserved', async () => {
    weatherHistory.upsertHours(
      db,
      [
        { hourTsMs: 3_000, weatherCode: 61, isDay: 0 },
        { hourTsMs: 1_000, weatherCode: 2, isDay: 1, irradianceWm2: 400 },
      ],
      9_999
    );
    const body = await json(await get('/api/weather?from=0&to=4000'));
    expect(body).toEqual({
      hours: [
        { tsMs: 1_000, weatherCode: 2, isDay: 1, irradianceWm2: 400 },
        { tsMs: 3_000, weatherCode: 61, isDay: 0, irradianceWm2: null },
      ],
    });
  });

  it('400s on missing, junk, inverted, or oversized ranges', async () => {
    for (const query of [
      '',
      '?from=abc&to=2',
      '?from=0',
      '?from=100&to=100',
      '?from=0&to=34560000001', // > 400 days
    ]) {
      const res = await get(`/api/weather${query}`);
      expect(res.status, query).toBe(400);
      expect((await json(res)).error).toEqual(expect.any(String));
    }
  });
});

describe('GET /api/messages and /api 404s', () => {
  it('returns the cursor envelope (empty until events are dispatched)', async () => {
    const body = await json(await get('/api/messages'));
    expect(body).toEqual({ messages: [], hasMore: false, testMessages: [] });
  });

  it('pages durable history with cursors; junk → 400', async () => {
    const ids = [1, 2, 3].map((n) =>
      notificationStore.insertNotification(db, {
        tsMs: NOW + n,
        type: 'test',
        title: `t${n}`,
        body: `b${n}`,
      })
    );
    try {
      const first = await json(await get('/api/messages?limit=2'));
      expect(first.messages.map((m: { id: number }) => m.id)).toEqual([ids[2], ids[1]]);
      expect(first.hasMore).toBe(true);
      expect(first.testMessages).toEqual([]);

      // Next page: continue below the received page's smallest id.
      const firstMin = Math.min(...first.messages.map((m: { id: number }) => m.id));
      const older = await json(await get(`/api/messages?limit=2&before=${firstMin}`));
      expect(older.messages.map((m: { id: number }) => m.id)).toEqual([ids[0]]);
      expect(older.hasMore).toBe(false);

      const newer = await json(await get(`/api/messages?after=${ids[0]}`));
      expect(newer.messages.map((m: { id: number }) => m.id)).toEqual([ids[2], ids[1]]);
      expect(newer.hasMore).toBe(false);

      for (const query of [
        '?limit=0',
        '?limit=501',
        '?before=1&after=1',
        '?before=abc',
        '?before=0',
      ]) {
        const res = await get(`/api/messages${query}`);
        expect(res.status, query).toBe(400);
        expect((await json(res)).error).toEqual(expect.any(String));
      }
    } finally {
      for (const id of ids) {
        db.prepare('DELETE FROM notifications WHERE id = ?').run(id);
      }
    }
  });

  it('serves the session mock rows beside the durable pages', async () => {
    const mockServer = await startApiServer({
      db,
      token: TOKEN,
      port: 0,
      webDistDir: path.join(dir, 'no-web-dist'),
      nowMs: () => NOW,
      sessionTestMessages: [
        { id: -1, tsMs: NOW, type: 'test', title: '[evcc] test', body: '🧪 mock' },
      ],
    });
    try {
      const res = await fetch(`http://127.0.0.1:${mockServer.port}/api/messages`, {
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      expect((await json(res)).testMessages).toEqual([
        { id: -1, tsMs: NOW, type: 'test', title: '[evcc] test', body: '🧪 mock' },
      ]);
    } finally {
      await mockServer.close();
    }
  });

  it('404s unknown paths and non-GET verbs as JSON — no control endpoints exist', async () => {
    const unknown = await get('/api/nope');
    expect(unknown.status).toBe(404);
    expect(await json(unknown)).toEqual({ error: 'no such endpoint: GET /api/nope' });

    const post = await get('/api/now', { method: 'POST' });
    expect(post.status).toBe(404);
    expect((await json(post)).error).toContain('POST /api/now');
  });
});

describe('POST /api/messages/test', () => {
  async function startTestServer(
    dispatchTest?: NonNullable<ApiAppOptions['dispatchTest']>
  ): Promise<{ base: string; server: ApiServerHandle }> {
    const server = await startApiServer({
      db,
      token: TOKEN,
      port: 0,
      webDistDir: path.join(dir, 'no-web-dist'),
      nowMs: () => NOW,
      ...(dispatchTest === undefined ? {} : { dispatchTest }),
    });
    return { base: `http://127.0.0.1:${server.port}`, server };
  }

  function post(
    base: string,
    body: unknown,
    opts: { token?: string | null; raw?: string } = {}
  ): Promise<Response> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (opts.token !== null) headers.Authorization = `Bearer ${opts.token ?? TOKEN}`;
    return fetch(`${base}/api/messages/test`, {
      method: 'POST',
      headers,
      body: opts.raw ?? JSON.stringify(body),
    });
  }

  it('guards the route with bearer auth like every other /api route', async () => {
    const { base, server } = await startTestServer(async () => ({
      ok: true,
      buffered: 0,
      legs: [],
    }));
    try {
      expect((await post(base, {}, { token: null })).status).toBe(401);
    } finally {
      await server.close();
    }
  });

  it('resolves defaults, forwards to the dispatcher, and echoes the legs', async () => {
    const calls: TestMessagesRequest[] = [];
    const { base, server } = await startTestServer(async (request) => {
      calls.push(request);
      return { ok: true, buffered: request.count, legs: [{ channel: 'app', ok: true }] };
    });
    try {
      const bare = await post(base, {});
      expect(bare.status).toBe(200);
      expect(await json(bare)).toEqual({
        ok: true,
        buffered: 1,
        legs: [{ channel: 'app', ok: true }],
      });
      expect(calls[0]).toEqual({
        count: 1,
        note: null,
        channels: ['app', 'ntfy', 'slack', 'push'],
      });

      const targeted = await post(base, { count: 5, note: 'pill-test', channels: ['app'] });
      expect(await json(targeted)).toEqual({
        ok: true,
        buffered: 5,
        legs: [{ channel: 'app', ok: true }],
      });
      expect(calls[1]).toEqual({ count: 5, note: 'pill-test', channels: ['app'] });
    } finally {
      await server.close();
    }
  });

  it('400s junk bodies with fix-it messages', async () => {
    const { base, server } = await startTestServer(async () => ({
      ok: true,
      buffered: 0,
      legs: [],
    }));
    try {
      const cases = [
        ['count 0', { count: 0 }],
        ['count 21', { count: 21 }],
        ['fractional count', { count: 2.5 }],
        ['bogus channel', { channels: ['bogus'] }],
        ['empty channels', { channels: [] }],
        ['long note', { note: 'x'.repeat(501) }],
        ['string count', { count: 'five' }],
      ] as const;
      for (const [label, body] of cases) {
        const res = await post(base, body);
        expect(res.status, label).toBe(400);
        expect((await json(res)).error).toEqual(expect.any(String));
      }
      const malformed = await post(base, undefined, { raw: '{"count":' });
      expect(malformed.status).toBe(400);
      expect((await json(malformed)).error).toContain('valid JSON');
    } finally {
      await server.close();
    }
  });

  it('503s when the daemon has not wired a dispatcher', async () => {
    const { base, server } = await startTestServer();
    try {
      const res = await post(base, {});
      expect(res.status).toBe(503);
      expect((await json(res)).error).toContain('dispatcher');
    } finally {
      await server.close();
    }
  });
});

describe('Web Push subscription routes', () => {
  /** Dedicated server: the VAPID provider is injected so no test ever
   *  mints keys into the real credential store. */
  async function startPushServer(): Promise<{ base: string; server: ApiServerHandle }> {
    const server = await startApiServer({
      db,
      token: TOKEN,
      port: 0,
      webDistDir: path.join(dir, 'no-web-dist'),
      nowMs: () => NOW,
      vapidKeys: async () => ({ publicKey: 'test-public-key', privateKey: 'test-private-key' }),
    });
    return { base: `http://127.0.0.1:${server.port}`, server };
  }

  function post(
    base: string,
    pathname: string,
    body: unknown,
    opts: { token?: string | null; raw?: string } = {}
  ): Promise<Response> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (opts.token !== null) headers.Authorization = `Bearer ${opts.token ?? TOKEN}`;
    return fetch(`${base}${pathname}`, {
      method: 'POST',
      headers,
      body: opts.raw ?? JSON.stringify(body),
    });
  }

  it('serves the injected VAPID public key', async () => {
    const { base, server } = await startPushServer();
    try {
      const res = await fetch(`${base}/api/push/public-key`, {
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      expect(res.status).toBe(200);
      expect(await json(res)).toEqual({ publicKey: 'test-public-key' });
    } finally {
      await server.close();
    }
  });

  it('subscribes, upserts keys, and unsubscribes idempotently', async () => {
    const { base, server } = await startPushServer();
    try {
      const first = await post(base, '/api/push/subscribe', {
        endpoint: 'https://push.test/sub-1',
        keys: { p256dh: 'k1', auth: 'a1' },
      });
      expect(first.status).toBe(200);
      expect(await json(first)).toEqual({ ok: true });

      // Re-subscribe: keys rotate for the same endpoint, row count stays 1,
      // created_ts_ms keeps its first write (injected clock is constant here,
      // so assert shape rather than rotation of the timestamp).
      await post(base, '/api/push/subscribe', {
        endpoint: 'https://push.test/sub-1',
        keys: { p256dh: 'k2', auth: 'a2' },
      });
      const rows = pushSubs.listSubscriptions(db);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ endpoint: 'https://push.test/sub-1', p256dh: 'k2', auth: 'a2' });

      const unsub = await post(base, '/api/push/unsubscribe', { endpoint: 'https://push.test/sub-1' });
      expect(unsub.status).toBe(200);
      expect(await json(unsub)).toEqual({ ok: true });
      expect(pushSubs.listSubscriptions(db)).toHaveLength(0);

      const again = await post(base, '/api/push/unsubscribe', { endpoint: 'https://push.test/sub-1' });
      expect(again.status).toBe(200);
      expect(await json(again)).toEqual({ ok: true });
    } finally {
      pushSubs.removeSubscription(db, 'https://push.test/sub-1');
      await server.close();
    }
  });

  it('rejects malformed subscribe/unsubscribe bodies with 400', async () => {
    const { base, server } = await startPushServer();
    try {
      expect((await post(base, '/api/push/subscribe', { endpoint: 'x' })).status).toBe(400);
      expect((await post(base, '/api/push/subscribe', {})).status).toBe(400);
      expect(
        (
          await post(base, '/api/push/subscribe', {
            endpoint: 'x',
            keys: { p256dh: '', auth: 'a' },
          })
        ).status
      ).toBe(400);
      expect((await post(base, '/api/push/unsubscribe', {})).status).toBe(400);
      expect(pushSubs.listSubscriptions(db)).toHaveLength(0);
    } finally {
      await server.close();
    }
  });

  it('answers a malformed JSON body as JSON, not HTML', async () => {
    const { base, server } = await startPushServer();
    try {
      const res = await post(base, '/api/push/subscribe', undefined, { raw: '{"endpoint":' });
      expect(res.status).toBe(400);
      expect((await json(res)).error).toContain('valid JSON');
      expect(res.headers.get('content-type')).toContain('application/json');
    } finally {
      await server.close();
    }
  });
});

describe('static serving (graceful without web/dist)', () => {
  it('serves a plain placeholder when web/dist is missing', async () => {
    const res = await get('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(await res.text()).toContain('web/dist');
  });

  it('serves the built app + SPA fallback when web/dist exists', async () => {
    const distDir = path.join(dir, 'web-dist');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, 'index.html'), '<div id="app">seed</div>');
    fs.writeFileSync(path.join(distDir, 'app.js'), 'console.log(1)');
    const staticServer = await startApiServer({
      db,
      vehicleId: VIN,
      token: TOKEN,
      port: 0,
      webDistDir: distDir,
      nowMs: () => NOW,
    });
    try {
      const base = `http://127.0.0.1:${staticServer.port}`;
      const auth = { Authorization: `Bearer ${TOKEN}` };
      const index = await (await fetch(`${base}/`)).text();
      expect(index).toContain('<div id="app">seed</div>');
      const asset = await (await fetch(`${base}/app.js`)).text();
      expect(asset).toContain('console.log(1)');
      // Client-side route → app shell.
      const spa = await (await fetch(`${base}/then/deep`)).text();
      expect(spa).toContain('<div id="app">seed</div>');
      // /api keeps its JSON contract behind static.
      const api = await fetch(`${base}/api/now`, { headers: auth });
      expect(api.status).toBe(200);
      expect((await json(api)).nowMs).toBe(NOW);
    } finally {
      await staticServer.close();
    }
  });
});

describe('actuator seam (design §7, no control routes)', () => {
  it('parks the wrapped actuator on app.locals for the fast-follow', () => {
    const actuator = {
      setChargeLimit: async () => {},
      startCharging: async () => {},
      stopCharging: async () => {},
    };
    const withActuator = createApiApp({ db, token: TOKEN, actuator });
    expect(withActuator.locals.actuator).toBe(actuator);
    expect(createApiApp({ db, token: TOKEN }).locals.actuator).toBeNull();
  });
});

describe('port + token + lifecycle', () => {
  it('defaults to 3002, honors ECC_API_PORT, and rejects junk', () => {
    expect(resolveApiPort({})).toBe(DEFAULT_API_PORT);
    expect(resolveApiPort({ ECC_API_PORT: '' })).toBe(DEFAULT_API_PORT);
    expect(resolveApiPort({ ECC_API_PORT: '4001' })).toBe(4001);
    expect(resolveApiPort({ ECC_API_PORT: '0' })).toBe(0);
    expect(() => resolveApiPort({ ECC_API_PORT: 'abc' })).toThrow(/ECC_API_PORT/);
    expect(() => resolveApiPort({ ECC_API_PORT: '70000' })).toThrow(/ECC_API_PORT/);
  });

  it('prefers an explicit token override over the credential store', async () => {
    await expect(resolveApiToken('given-token')).resolves.toBe('given-token');
  });

  it('close() stops serving', async () => {
    const shortLived = await startApiServer({
      db,
      vehicleId: VIN,
      token: TOKEN,
      port: 0,
      webDistDir: path.join(dir, 'no-web-dist'),
      nowMs: () => NOW,
    });
    const url = `http://127.0.0.1:${shortLived.port}/api/messages`;
    const auth = { Authorization: `Bearer ${TOKEN}` };
    expect((await fetch(url, { headers: auth })).status).toBe(200);
    await shortLived.close();
    await expect(fetch(url, { headers: auth })).rejects.toThrow();
  });
});


