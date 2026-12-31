# ev-charge-coordinator read API

Display-only HTTP API hosted **inside the daemon** (design §7 HTTP seam).
It serves the web app's data and, when `web/dist` has been
built, the app itself. There are **no control endpoints** —
the actuator stays wrapped for the start/stop fast-follow.

## Base URL, port, binding

| | |
|---|---|
| Base URL | `http://127.0.0.1:3002` |
| Port override | env `ECC_API_PORT` (integer `0`–`65535`; `0` = ephemeral, for tests) |
| Bind address | loopback only (`127.0.0.1`) — never reachable off-machine without the tunnel |
| Started by | `ev-charge-coordinator daemon` (continuous mode; `daemon --once` never starts it) |
| Stopped by | daemon shutdown — the server closes before the store, in-process |

The Vite dev proxy targets `/api → http://127.0.0.1:3002`; the
default port is fixed to match.

## Authentication

Every `/api` route requires:

```
Authorization: Bearer <token>
```

Missing/wrong token → `401` with `WWW-Authenticate: Bearer` and body
`{"error":"unauthorized"}`. Comparison is constant-time (SHA-256 first).

The response shapes are mirrored as TypeScript in
[`src/api/types.ts`](../src/api/types.ts) — the single definition shared by
the server handlers and the web app.

The token is a **shared secret** (32 random bytes, hex = 64 chars):

- **Stored** in the credential store (`api.token`, alongside the notifier
  secrets — macOS keychain with encrypted-file fallback; never
  `config.json`).
- **Minted** on first use (`CredentialStore.ensureApiToken()`).
- **Surfaced** two ways:
  1. The daemon's boot log line —
     `[api] read API on http://127.0.0.1:3002 — bearer token: <token>`
     (readable via `ev-charge-coordinator daemon logs`);
  2. `ev-charge-coordinator api-token` — prints the token alone on stdout
     (mints on first use; pipeable, e.g. `| pbcopy`).

The token is stable across daemon restarts; the web app stores it per
device (P2 decision: "shared bearer token, stored per device").

## CORS

The Vite dev origin `http://localhost:5173` is allowed (preflight
answered without auth; `Authorization` permitted). All other origins get
no CORS headers — production is same-origin behind the Cloudflare Tunnel
and needs none.

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/now` | Current vehicle + home-battery state, active session, sample freshness |
| GET | `/api/series` | Downsampled time series for the charts |
| GET | `/api/sessions` | Paginated charging-session list with tooltip data |
| GET | `/api/weather` | Hourly weather history for the weather bar |
| GET | `/api/messages` | Cursor-paginated notification history + session test rows |
| POST | `/api/messages/test` | Dispatch session-scoped test messages (`count`/`note`/`channels`) |
| GET | `/api/push/public-key` | VAPID public key for `PushManager.subscribe()` |
| POST | `/api/push/subscribe` | Store this device's push subscription (endpoint-keyed upsert) |
| POST | `/api/push/unsubscribe` | Drop this device's push subscription (idempotent) |
| GET | `/` | The built web app (`web/dist`) or a placeholder page |

Anything else under `/api` — unknown paths **and** unregistered verbs
(the registered POSTs are `/api/messages/test` and the two push
subscription routes) — is a JSON `404`
(`{"error":"no such endpoint: <METHOD> <path>"}`): the API has no
control endpoints.

### Errors

All error bodies are `{"error": "<message>"}` with status `400`
(validation), `401` (auth), `404` (unknown route/verb), `500` (unexpected),
`503` (`POST /api/messages/test` before the daemon wires its dispatcher).

---

## GET /api/now

Latest store rows only — no live probes (the daemon's samplers own
freshness). `ageMs = nowMs − sampleTsMs` feeds the Now tab's stale-data
indicator.

```json
{
  "nowMs": 1794356800000,
  "vehicle": {
    "vehicleId": "5YJ…",
    "socPercent": 60,
    "chargingState": "Stopped",
    "chargeLimitSoc": 80,
    "sampleTsMs": 1794356750000,
    "ageMs": 50000
  },
  "battery": {
    "socPercent": 72,
    "powerW": 100,
    "homeLoadW": 500,
    "solarW": 200,
    "gridW": -50,
    "sampleTsMs": 1794356750000,
    "ageMs": 50000
  },
  "session": { "id": 42, "plugTsMs": 1794356150000, "targetPercent": 60, "stopReason": null }
}
```

- `vehicle: null` — no EV sample rows yet, or the daemon has no vehicle id.
- `battery: null` — no home-battery samples yet.
- `session: null` — no open session. Fields: session id, plug-in time,
  current target SoC (`null` = no computed target), and the monitor's
  `stopReason` (`"target_reached"` | `"battery_buffer"` | `null`).
- `gridW > 0` = importing, `< 0` = exporting (gateway sign convention).

## GET /api/series

Server-side downsampling — the charts never pull raw sample rows.
Hour-aligned buckets ≥ 1 h are served from stored hourly rollups plus a raw
tail for hours not yet rolled; finer buckets aggregate raw samples on the
fly.

| Param | Required | Meaning |
|---|---|---|
| `metric` | yes | one of the metrics below |
| `from`, `to` | yes | epoch **milliseconds**; `from < to`, span ≤ ~3 years |
| `bucket` | no | bucket width in **ms**, epoch-aligned multiples; ≥ 1000, and `span/bucket ≤ 4000` |

When `bucket` is omitted it is auto-chosen from a ladder
(1m, 2m, 5m, 10m, 15m, 30m, 1h, 2h, 3h, 6h, 12h, 1d, 2d, 7d, 14d, 30d, 90d)
— the finest bucket keeping the range within **400 points**. This matches
the chart zooms (2 h → ~120 pts, 1 y → ~365 pts).

| metric | Source | Unit | Aggregation |
|---|---|---|---|
| `ev_soc` | `ev_samples.soc_percent` | percent | average per bucket |
| `battery_soc` | `home_battery_samples.soc_percent` | percent | average per bucket |
| `grid_import` | `grid_w` positive part | kWh per bucket | trapezoid integration |
| `grid_export` | `grid_w` negative part (flipped) | kWh per bucket | trapezoid integration |
| `battery_charge` | `power_w` negative part (flipped) | kWh per bucket | trapezoid integration |
| `battery_discharge` | `power_w` positive part | kWh per bucket | trapezoid integration |
| `solar` | `solar_w` clamped ≥ 0 | kWh per bucket | trapezoid integration |
| `home_load` | `home_load_w` clamped ≥ 0 | kWh per bucket | trapezoid integration |

Battery power (`power_w`, the gateway's `battery_use`) is positive while
discharging and negative while charging.

Energy metrics integrate the sampled W columns **on the server**
("kWh buckets integrated server-side"): each consecutive sample
pair contributes `avg(W) × Δt`, attributed to the **later** sample's
bucket. Pairs further apart than **15 minutes** are skipped (a daemon
outage is an unobserved window, not energy), and the first sample inside
`from` starts the integration. Null power columns are excluded.

```json
{
  "metric": "battery_soc",
  "unit": "percent",
  "aggregation": "avg",
  "from": 1794353200000,
  "to": 1794356800000,
  "bucketMs": 300000,
  "points": [[1794353200000, 71.5], [1794353500000, 72]]
}
```

`points` are `[epochMs, value]` pairs, oldest bucket first; a range with
no samples returns `[]`. Values are raw (client formats); energy values
are kWh per bucket.

## GET /api/sessions

| Param | Default | Meaning |
|---|---|---|
| `limit` | 50 | page size, 1–200 |
| `offset` | 0 | rows to skip (newest-first ordering) |

```json
{
  "total": 57,
  "limit": 50,
  "offset": 0,
  "sessions": [
    {
      "id": 57,
      "label": "2026-11-08 14:03",
      "plugTsMs": 1794181380000,
      "unplugTsMs": null,
      "open": true,
      "targetPercent": 62,
      "initialTargetPercent": 60,
      "targetChangeReason": "raised 60 → 62 (solar surplus, …)",
      "stopReason": null,
      "energyKwh": null,
      "charging": [
        { "startTsMs": 1794181440000, "endTsMs": 1794190000000, "energyKwh": 2.1 }
      ],
      "energyPercent": null,
      "efficiency": null,
      "evSocStartPercent": 54,
      "evSocEndPercent": null,
      "batterySocStartPercent": 71.5,
      "batterySocEndPercent": null,
      "owners": [{ "owner": "evcc", "from": 1794181385000 }]
    }
  ]
}
```

- `label` = session start date+time, local `YYYY-MM-DD HH:MM` — the
  sessions-selector label (requirements 2b).
- Tooltip fields: `targetPercent` / `initialTargetPercent` / `stopReason`
  and the `*SocStart/EndPercent` pairs (vehicle + home battery, %).
- SoC **end** values are `null` while a session is open — an open session
  has no final value yet; the chart can show "start → now" from the series
  endpoints. Start/end are also `null` when the window holds no samples.
- `owners` = the charging-ownership timeline (who started each charging
  episode: `evcc` | `manual` | `scheduled`, `from` = episode start, oldest
  first). Initial owner = first entry; final owner = last entry.
- `energyKwh` / `energyPercent` / `efficiency` are closing aggregates
  (null until the session closes; `efficiency` = EV kWh ÷ house kWh).
- `charging` = charging episodes inside the plug→unplug band, derived
  from the raw `charging_start` / `charging_stop` events (never pruned,
  so always derivable): `startTsMs` → `endTsMs` — an unclosed episode
  ends at `unplugTsMs`, or at this response's read time while the
  session is open — plus `energyKwh`, the `charge_energy_added_kwh`
  delta over the episode's samples (`null` once samples age out of
  `retentionDays`). An empty array = no charging observed (a
  zero-charge plug-in).

## GET /api/weather

| Param | Default | Meaning |
|---|---|---|
| `from` | — | range start, epoch ms (required) |
| `to` | — | range end, epoch ms (required, `> from`, span ≤ 400 days) |

```json
{
  "hours": [
    { "tsMs": 1794181380000, "weatherCode": 2, "isDay": 1, "irradianceWm2": 412.5 },
    { "tsMs": 1794184980000, "weatherCode": 61, "isDay": 0, "irradianceWm2": 0 }
  ]
}
```

- Native **hourly** rows, ordered by hour — no bucketing (the weather
  bar thins icons client-side, never denser than one per hour).
- Served from the local `weather_history` table, kept topped up by the
  daemon's daily backfill: the forecast API's `past_days` window for the
  recent hours the archive still lags on, plus the archive API in ≤ 30-day
  date chunks back one year (hourly rows either way — chunking only bounds
  each HTTP payload). Never pruned (~9 000 rows/year).
- `weatherCode` = WMO code, `isDay` = 1/0, `irradianceWm2` = shortwave;
  any is `null` when the source had no value for the hour.

## GET /api/messages

Cursor-paginated notification history, newest first:

```json
{ "messages": [], "hasMore": false, "testMessages": [] }
```

- Query: `limit` (integer 1–500, default 100) plus **either**
  `before=<id>` (page toward older rows) **or** `after=<id>` (page toward
  newer rows) — both together is a `400`. Fetch pages until `hasMore` is
  `false`; the next cursor is the page's min id (`before`) or max id
  (`after`).
- A message object:

```json
{
  "id": 42,
  "tsMs": 1794356800000,
  "type": "charging-started",
  "title": "[evcc] charging started",
  "body": "⚡️ charging started (SoC 54%)"
}
```

- `type` is a `NotificationEvent.type` value (`plug-in-detected`,
  `decision-made`, `charging-started`, `charging-stopped`,
  `session-retargeted`, `session-released`, `failure`, `test`).
- `title`/`body` are the human headline/detail — exactly what ntfy/Slack
  show (rendered by `notifiers/format.ts`).
- `testMessages`: session-scoped mock rows from `POST /api/messages/test`
  below, newest first (synthetic negative ids). Never persisted — a
  daemon restart clears them. `messages`/`hasMore` are purely
  store-backed.

## POST /api/messages/test

Dispatch test messages through the app's channels **without polluting
managed history** — nothing is written to the store or `daemon.log`; the
app-side rows live in memory for the daemon session only.

```json
{ "count": 5, "note": "pill-test", "channels": ["app", "ntfy"] }
```

- `count`: integer 1–20 (default 1) — one dispatched event per count.
- `note`: optional string ≤ 500 chars, appended to the rendered body.
- `channels`: non-empty subset of `["app", "ntfy", "slack", "push"]`
  (default: all four). `app` = the Messages tab's session buffer;
  `ntfy`/`slack` = the configured push clients (still curated by the
  push gate); `push` = stored web-push subscriptions.

```json
{ "ok": true, "buffered": 5, "legs": [{ "channel": "app", "ok": true }] }
```

- `ok` is true iff **every requested leg** succeeded; `buffered` counts
  rows added to the session buffer (the `app` leg); `legs` carries one
  `{ channel, ok, error? }` per requested channel — delivery failures
  report here, never in `daemon.log`.
- Auth: the same bearer token as every other `/api` route.

## Web Push

Flow between this API, the web app, and the daemon's `webpush` fanout
target:

1. `GET /api/push/public-key` → `{ "publicKey": "…" }` — the VAPID keypair
   is minted on first use into the credential store (`ensureVapidKeys()`),
   same pattern as the bearer token.
2. The app registers `/sw.js`, `Notification.requestPermission()` runs from
   a direct user tap, then `PushManager.subscribe({ userVisibleOnly:
   true, applicationServerKey })`.
3. `POST /api/push/subscribe` with `{ endpoint, keys: { p256dh, auth } }`
   → `{ "ok": true }` — an **upsert**: re-subscribing rotates the keys for
   that endpoint, never duplicates it. Malformed bodies answer `400`.
4. Every dispatched (gate-passing) event is pushed to all stored
   subscriptions with the same `title`/`body` as `/api/messages`, TTL 1 h,
   tagged per event type (a newer event of the same type supersedes the
   displayed one); a `404`/`410` answer from the push service drops that
   subscription from the store.
5. `POST /api/push/unsubscribe` with `{ endpoint }` → `{ "ok": true }` —
   idempotent (unknown endpoint still succeeds).

Auth: the same bearer token as every other `/api` route.

**iOS/iPadOS caveat:** Web Push on iOS/iPadOS requires **16.4+** and works
only for the app **added to the Home Screen** (standalone PWA), with the
permission prompt tied to a direct user gesture. The Messages tab detects
that context and shows Add-to-Home-Screen guidance instead of the enable
button — parity with desktop/Android is deliberately not promised for
plain Safari tabs.

## Static serving

- If `<repo>/web/dist/index.html` exists, it is served at `/` with an
  SPA fallback (any non-`/api` GET returns the app shell for
  client-side routing). `/api` routes keep their JSON contract.
- If not (web/dist not built yet), `GET /` returns a plain placeholder
  page saying the UI is not built. The API never depends on `web/`.

## Actuator seam (design §7) — no control endpoints yet

The daemon wires the wrapped Tesla actuator
(`setChargeLimit` / `startCharging` / `stopCharging`) into the express app
(`app.locals.actuator`) so the start/stop fast-follow can register routes
on it without touching the daemon. In this step no route reads it:
control-style requests fall through to the JSON 404 above.

## Example

```bash
TOKEN=$(ev-charge-coordinator api-token)
curl -s -H "Authorization: Bearer $TOKEN" \
  'http://127.0.0.1:3002/api/series?metric=grid_import&from=1794268800000&to=1794355200000'
```


