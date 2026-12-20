/**
 * Typed transport for the daemon's read API (docs/api.md). Same-origin in
 * both environments: the Vite dev proxy folds /api to the daemon in
 * development, the daemon serves the built app in production. The bearer
 * token is stored per device — localStorage under evcc.apiToken.
 *
 * Response shapes are NOT declared here: they live in src/api/types.ts, the
 * single definition shared with the server, and are re-exported below so web
 * code keeps one import site.
 */
import type {
  ApiMessage,
  MessagesResponse,
  NowBattery,
  NowResponse,
  NowSession,
  NowVehicle,
  PushOkResponse,
  PushPublicKeyResponse,
  PushSubscribeRequest,
  SeriesMetricName,
  SeriesResult,
  SessionSummary,
  SessionsResponse,
  WeatherHour,
  WeatherResponse,
} from '../../../src/api/types';

export type {
  ApiMessage,
  MessagesResponse,
  NowBattery,
  NowResponse,
  NowSession,
  NowVehicle,
  PushOkResponse,
  PushPublicKeyResponse,
  PushSubscribeRequest,
  SeriesMetricName,
  SeriesResult,
  SessionSummary,
  SessionsResponse,
  WeatherHour,
  WeatherResponse,
};

const TOKEN_KEY = 'evcc.apiToken';

/** The stored bearer token, or null when the device has none yet. */
export function getApiToken(): string | null {
  const token = window.localStorage.getItem(TOKEN_KEY);
  return token !== null && token.length > 0 ? token : null;
}

export function setApiToken(token: string): void {
  window.localStorage.setItem(TOKEN_KEY, token);
}

export function clearApiToken(): void {
  window.localStorage.removeItem(TOKEN_KEY);
}

/** The API rejected our token (or none is stored) — render the token panel. */
export class AuthError extends Error {}

/** GET a read-API route with the stored bearer token. Throws AuthError on 401. */
async function apiGet<T>(path: string): Promise<T> {
  const token = getApiToken();
  const response = await fetch(path, {
    // Never cache: a cached body (or a conditional 304, which !ok would
    // throw on) masks fresh rows — every call goes to the network.
    cache: 'no-store',
    headers: token === null ? {} : { Authorization: `Bearer ${token}` },
  });
  if (response.status === 401) throw new AuthError('API token missing or invalid');
  if (!response.ok) throw new Error(await failureMessage(response));
  return (await response.json()) as T;
}

/** Status line plus the server's {error} text when the body carries one. */
async function failureMessage(response: Response): Promise<string> {
  const base = `read API responded ${response.status}`;
  try {
    const body = (await response.json()) as { error?: unknown };
    return typeof body.error === 'string' ? `${base}: ${body.error}` : base;
  } catch {
    return base;
  }
}

/** POST JSON to a read-API route with the stored bearer token. Throws AuthError on 401. */
async function apiPost<T>(path: string, body: unknown): Promise<T> {
  const token = getApiToken();
  const response = await fetch(path, {
    method: 'POST',
    cache: 'no-store',
    headers: {
      ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (response.status === 401) throw new AuthError('API token missing or invalid');
  if (!response.ok) throw new Error(await failureMessage(response));
  return (await response.json()) as T;
}

/** GET /api/now. */
export async function fetchNow(): Promise<NowResponse> {
  return apiGet<NowResponse>('/api/now');
}

/**
 * GET /api/series for one metric over [fromMs, toMs]. The server auto-buckets
 * to ≤400 points unless `bucketMs` pins the granularity — the Then chart's
 * preload path pins it to the visible window so a wider fetch never coarsens
 * what's on screen.
 */
export async function fetchSeries(
  metric: SeriesMetricName,
  fromMs: number,
  toMs: number,
  bucketMs?: number
): Promise<SeriesResult> {
  // Wheel-zoom windows are fractional (scale invert); the API takes integer
  // epoch ms and 400s on anything else.
  const query = new URLSearchParams({
    metric,
    from: String(Math.round(fromMs)),
    to: String(Math.round(toMs)),
  });
  if (bucketMs !== undefined) query.set('bucket', String(Math.round(bucketMs)));
  return apiGet<SeriesResult>(`/api/series?${query}`);
}

/** GET /api/sessions page (newest first). */
export async function fetchSessions(limit: number, offset: number): Promise<SessionsResponse> {
  const query = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  return apiGet<SessionsResponse>(`/api/sessions?${query}`);
}

/** GET /api/weather hourly history for [fromMs, toMs] (epoch ms). */
export async function fetchWeather(fromMs: number, toMs: number): Promise<WeatherResponse> {
  const query = new URLSearchParams({
    from: String(Math.round(fromMs)),
    to: String(Math.round(toMs)),
  });
  return apiGet<WeatherResponse>(`/api/weather?${query}`);
}

/**
 * GET /api/messages — one cursor page, newest first. `before` pages toward
 * older rows, `after` toward newer (mutually exclusive); omit both for the
 * newest page. `limit` defaults server-side (100, cap 500).
 */
export async function fetchMessages(
  limit?: number,
  before?: number | null,
  after?: number | null
): Promise<MessagesResponse> {
  const query = new URLSearchParams();
  if (limit !== undefined) query.set('limit', String(limit));
  if (before !== null && before !== undefined) query.set('before', String(before));
  if (after !== null && after !== undefined) query.set('after', String(after));
  const qs = query.toString();
  return apiGet<MessagesResponse>(qs === '' ? '/api/messages' : `/api/messages?${qs}`);
}

/** GET /api/push/public-key — the VAPID application server key. */
export async function fetchPushPublicKey(): Promise<PushPublicKeyResponse> {
  return apiGet<PushPublicKeyResponse>('/api/push/public-key');
}

/** POST /api/push/subscribe — endpoint-keyed upsert of this device's keys. */
export async function postPushSubscribe(
  subscription: PushSubscribeRequest
): Promise<PushOkResponse> {
  return apiPost<PushOkResponse>('/api/push/subscribe', subscription);
}

/** POST /api/push/unsubscribe — idempotent drop of this device's row. */
export async function postPushUnsubscribe(endpoint: string): Promise<PushOkResponse> {
  return apiPost<PushOkResponse>('/api/push/unsubscribe', { endpoint });
}
