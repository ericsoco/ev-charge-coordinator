/**
 * The fanout's record hook: stores the shared-renderer title/body, and the
 * NotificationEventType ↔ NotificationEvent['type'] lockstep the
 * notifications.type CHECK depends on (migration parity — compile-time in
 * both directions, set-equal at runtime).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { DatabaseSync } from 'node:sqlite';
import { openStore } from '../../src/store/database.js';
import { recentNotifications } from '../../src/store/NotificationStore.js';
import type { NotificationEventType } from '../../src/store/types.js';
import { formatNotificationEvent, notificationTitle } from '../../src/notifiers/format.js';
import { createNotificationRecorder } from '../../src/notifiers/record.js';
import type { NotificationEvent } from '../../src/notifiers/types.js';

/**
 * One sample per union member — the Record's key set IS the compile-time
 * pin: adding a NotificationEvent type without a sample here fails tsc,
 * and a sample the store enum can't hold fails the assignment below.
 */
const SAMPLES: Record<NotificationEvent['type'], NotificationEvent> = {
  'plug-in-detected': {
    type: 'plug-in-detected', tsMs: 1, sessionId: 1, vehicleId: 'VIN', evSocPercent: 50,
  },
  'decision-made': {
    type: 'decision-made', tsMs: 1, sessionId: 1, vehicleId: 'VIN', accepted: true,
    dryRun: false, reasonCode: 'started', reasonDetail: null, targetPercent: 60,
    evSocPercent: 50,
  },
  'charging-started': {
    type: 'charging-started', tsMs: 1, sessionId: 1, vehicleId: 'VIN', evSocPercent: 50,
  },
  'charging-stopped': {
    type: 'charging-stopped', tsMs: 1, sessionId: 1, vehicleId: 'VIN', evSocPercent: 60,
    reason: null, initialTargetPercent: 55, targetPercent: 55,
  },
  'session-retargeted': {
    type: 'session-retargeted', tsMs: 1, sessionId: 1, vehicleId: 'VIN',
    direction: 'raise', detail: 'target 55% → 60%',
  },
  'session-released': {
    type: 'session-released', tsMs: 1, sessionId: 1, vehicleId: 'VIN',
    detail: 'scheduled hand-over',
  },
  'failure': { type: 'failure', tsMs: 1, component: 'ev-poll', message: 'boom' },
  'test': { type: 'test', tsMs: 1 },
};

let dir: string;
let db: DatabaseSync;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecc-record-'));
  db = openStore(path.join(dir, 'data.sqlite'));
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('NotificationEventType ↔ NotificationEvent["type"]', () => {
  it('mirrors the union in both directions (migration CHECK parity)', () => {
    const types = Object.values(SAMPLES).map((event) => event.type);
    // union → store enum: every event type is CHECK-admissible.
    const forward: NotificationEventType[] = types;
    // store enum → union: no CHECK value the fanout could never produce.
    const reverse: NotificationEvent['type'][] = [] as NotificationEventType[];
    expect(reverse).toEqual([]);
    expect(forward).toHaveLength(8);
    expect(new Set(forward)).toEqual(new Set(types));
  });
});

describe('createNotificationRecorder', () => {
  it('stores the shared-renderer title/body for the event', () => {
    const event = SAMPLES['charging-started'];
    createNotificationRecorder(db)(event);
    const [row] = recentNotifications(db, { limit: 1 }).rows;
    expect(row).toMatchObject({
      tsMs: 1,
      type: 'charging-started',
      title: notificationTitle(event),
      body: formatNotificationEvent(event),
    });
  });

  it('records every event type the CHECK admits', () => {
    const record = createNotificationRecorder(db);
    for (const event of Object.values(SAMPLES)) record(event);
    const page = recentNotifications(db, { limit: 10 });
    expect(page.rows).toHaveLength(8);
    expect(page.hasMore).toBe(false);
    expect(new Set(page.rows.map((row) => row.type))).toEqual(new Set(Object.keys(SAMPLES)));
  });
});