/**
 * Session-scoped test dispatch: selected-channel composition (the log
 * client and durable recorder are never part of it), the in-memory ring
 * buffer (newest-first, negative ids, cap), and leg semantics.
 */
import { describe, expect, it } from 'vitest';
import {
  SESSION_TEST_CAP,
  createTestMessagesDispatcher,
} from '../../src/daemon/testMessages.js';
import type { NotificationEvent, NotifierConfigEntry } from '../../src/notifiers/types.js';

describe('createTestMessagesDispatcher', () => {
  it('buffers app rows newest-first with negative ids and reports the leg', async () => {
    const dispatcher = createTestMessagesDispatcher({ entries: [], nowMs: () => 5_000 });
    const response = await dispatcher.dispatch({
      count: 3,
      note: 'pill-test',
      channels: ['app'],
    });
    expect(response).toEqual({ ok: true, buffered: 3, legs: [{ channel: 'app', ok: true }] });
    expect(dispatcher.buffer.map((row) => row.id)).toEqual([-3, -2, -1]);
    expect(dispatcher.buffer[0]!.body).toContain(' · pill-test');
    expect(dispatcher.buffer.every((row) => row.type === 'test')).toBe(true);
    // Session-scoped by construction: a fresh dispatcher starts empty.
    expect(createTestMessagesDispatcher({ entries: [] }).buffer).toEqual([]);
  });

  it('caps the ring at SESSION_TEST_CAP, dropping the oldest', async () => {
    const dispatcher = createTestMessagesDispatcher({ entries: [], nowMs: () => 1 });
    for (let i = 0; i < 11; i += 1) {
      await dispatcher.dispatch({ count: 20, note: null, channels: ['app'] });
    }
    expect(dispatcher.buffer).toHaveLength(SESSION_TEST_CAP);
    expect(dispatcher.buffer[0]!.id).toBe(-220);
    expect(dispatcher.buffer.some((row) => row.id === -1)).toBe(false);
  });

  it('omits unconfigured channels from the legs (default runs stay quiet)', async () => {
    const dispatcher = createTestMessagesDispatcher({ entries: [] });
    const response = await dispatcher.dispatch({
      count: 1,
      note: null,
      channels: ['app', 'ntfy', 'slack', 'push'],
    });
    expect(response).toEqual({ ok: true, buffered: 1, legs: [{ channel: 'app', ok: true }] });
  });

  it('never includes the log client, even when configured', async () => {
    const entries: NotifierConfigEntry[] = [{ type: 'log' }];
    const dispatcher = createTestMessagesDispatcher({ entries, nowMs: () => 1 });
    const response = await dispatcher.dispatch({
      count: 1,
      note: null,
      channels: ['app', 'ntfy', 'slack', 'push'],
    });
    expect(response.legs.map((leg) => leg.channel)).toEqual(['app']);
  });

  it('delivers through a configured ntfy client (push-gated) and reports ok', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      calls.push(String(url));
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;
    const dispatcher = createTestMessagesDispatcher({
      entries: [{ type: 'ntfy' }],
      getSecrets: async () => ({ ntfyTopic: 'evcc-topic' }),
      fetchImpl,
      nowMs: () => 7_000,
    });
    const response = await dispatcher.dispatch({ count: 2, note: 'x', channels: ['ntfy'] });
    expect(calls).toEqual(['https://ntfy.sh/evcc-topic', 'https://ntfy.sh/evcc-topic']);
    expect(response).toEqual({ ok: true, buffered: 0, legs: [{ channel: 'ntfy', ok: true }] });
    expect(dispatcher.buffer).toEqual([]);
  });

  it('reports a delivery failure as a leg error, not a throw', async () => {
    const fetchImpl = (async () => {
      throw new Error('network down');
    }) as unknown as typeof fetch;
    const dispatcher = createTestMessagesDispatcher({
      entries: [{ type: 'ntfy' }],
      getSecrets: async () => ({ ntfyTopic: 't' }),
      fetchImpl,
    });
    const response = await dispatcher.dispatch({ count: 1, note: null, channels: ['ntfy'] });
    expect(response.ok).toBe(false);
    expect(response.legs[0]!.ok).toBe(false);
    expect(response.legs[0]!.error).toContain('ntfy failed');
  });

  it('a failing secret read leaves push clients unconfigured, not crashed', async () => {
    const dispatcher = createTestMessagesDispatcher({
      entries: [{ type: 'ntfy' }],
      getSecrets: async () => {
        throw new Error('keychain locked');
      },
    });
    const response = await dispatcher.dispatch({ count: 1, note: null, channels: ['ntfy'] });
    expect(response).toEqual({ ok: true, buffered: 0, legs: [] });
  });

  it('delivers the push leg through the injected webpush target when wired', async () => {
    const sent: NotificationEvent[] = [];
    const dispatcher = createTestMessagesDispatcher({
      entries: [],
      webPush: {
        notify: async (event) => {
          sent.push(event);
        },
      },
      nowMs: () => 9_000,
    });
    const response = await dispatcher.dispatch({ count: 2, note: 'push', channels: ['push'] });
    expect(response).toEqual({ ok: true, buffered: 0, legs: [{ channel: 'push', ok: true }] });
    expect(sent.map((event) => event.type)).toEqual(['test', 'test']);
    expect(dispatcher.buffer).toEqual([]);
  });

  it('reports a webpush failure as a leg error, never a throw', async () => {
    const dispatcher = createTestMessagesDispatcher({
      entries: [],
      webPush: {
        notify: async () => {
          throw new Error('push service down');
        },
      },
    });
    const response = await dispatcher.dispatch({ count: 1, note: null, channels: ['push'] });
    expect(response.ok).toBe(false);
    expect(response.legs[0]).toEqual({
      channel: 'push',
      ok: false,
      error: '[notify] webpush failed: push service down',
    });
  });
});