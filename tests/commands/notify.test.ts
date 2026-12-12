/**
 * evcc notify set|clear|test: flag-vs-prompt secret input, config-aware
 * reminders, and test delivery through injected clients. One Command dispatch
 * per behavior (the commander quirk: subcommand flags are exercised through
 * parseAsync, not just the functions).
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  createNotifyCommand,
  parseTestChannels,
  resolveTestOptions,
  runNotifyClear,
  runNotifySet,
  runNotifyTest,
  type NotifyDeps,
} from '../../src/commands/notify.js';
import type { NotifierConfigEntry } from '../../src/notifiers/types.js';
import type { TestMessagesRequest } from '../../src/api/types.js';

interface FakeState {
  topic?: string;
  webhook?: string;
  cleared: number;
  prompted: string[];
  logLines: string[];
}

function fakeDeps(overrides: Partial<NotifyDeps> = {}): { deps: NotifyDeps; state: FakeState } {
  const state: FakeState = { cleared: 0, prompted: [], logLines: [] };
  const deps: NotifyDeps = {
    getNotifierEntries: (): NotifierConfigEntry[] => [{ type: 'log' }],
    getSecrets: async () => undefined,
    setNtfyTopic: async (value) => {
      state.topic = value;
    },
    setSlackWebhookUrl: async (value) => {
      state.webhook = value;
    },
    clearNotifierSecrets: async () => {
      state.cleared += 1;
    },
    promptSecret: async (question) => {
      state.prompted.push(question);
      return 'prompted-secret';
    },
    log: (message) => state.logLines.push(message),
    nowMs: () => 1_000,
    ...overrides,
  };
  return { deps, state };
}

afterEach(() => {
  process.exitCode = undefined;
});

describe('runNotifySet', () => {
  it('stores the flag value and reminds when the config lacks the entry', async () => {
    const { deps, state } = fakeDeps();
    await runNotifySet('ntfy', 'topic-1', deps);
    expect(state.topic).toBe('topic-1');
    expect(state.prompted).toEqual([]);
    expect(state.logLines.join('\n')).toContain('ntfy secret stored');
    expect(state.logLines.join('\n')).toContain('add {"type": "ntfy"} to daemon-config.json');
  });

  it('prompts (masked) when the flag is omitted', async () => {
    const { deps, state } = fakeDeps({ getNotifierEntries: () => [{ type: 'slack' }] });
    await runNotifySet('slack', undefined, deps);
    expect(state.prompted).toEqual(['slack webhook URL: ']);
    expect(state.webhook).toBe('prompted-secret');
    // Entry already configured → no reminder noise.
    expect(state.logLines.join('\n')).not.toContain('daemon-config.json');
  });

  it('surfaces store validation (bad URL) to the caller', async () => {
    const { deps, state } = fakeDeps({
      setSlackWebhookUrl: async () => {
        throw new Error('Slack webhook URL must be an http(s) URL');
      },
    });
    await expect(runNotifySet('slack', 'not-a-url', deps)).rejects.toThrow('http(s) URL');
    expect(state.logLines).toEqual([]);
  });

  it('rejects an unknown kind at runtime — before any prompt or write', async () => {
    const { deps, state } = fakeDeps();
    await expect(
      runNotifySet('pigeon' as unknown as 'ntfy', 'secret-value', deps)
    ).rejects.toThrow(/unknown notifier kind 'pigeon'/);
    expect(state.topic).toBeUndefined();
    expect(state.webhook).toBeUndefined();
    expect(state.prompted).toEqual([]);
  });
});

describe('runNotifyClear', () => {
  it('clears both secrets and reports it', async () => {
    const { deps, state } = fakeDeps();
    await runNotifyClear(deps);
    expect(state.cleared).toBe(1);
    expect(state.logLines).toEqual(['✓ notifier secrets cleared']);
  });
});

describe('runNotifyTest', () => {
  it('fails when the config file is invalid', async () => {
    const { deps, state } = fakeDeps({ getNotifierEntries: () => null });
    await expect(runNotifyTest(deps)).resolves.toBe(false);
    expect(state.logLines.join('\n')).toContain('daemon-config.json is invalid');
  });

  it('fails when notifications are disabled ([])', async () => {
    const { deps, state } = fakeDeps({ getNotifierEntries: () => [] });
    await expect(runNotifyTest(deps)).resolves.toBe(false);
    expect(state.logLines.join('\n')).toContain('notifiers: []');
  });

  it('fails when no configured client has its secret', async () => {
    const { deps, state } = fakeDeps({ getNotifierEntries: () => [{ type: 'ntfy' }] });
    await expect(runNotifyTest(deps)).resolves.toBe(false);
    expect(state.logLines.join('\n')).toContain('no notifier has its secret');
  });

  it('sends through log-only and reports the client list', async () => {
    const { deps, state } = fakeDeps();
    await expect(runNotifyTest(deps)).resolves.toBe(true);
    expect(state.logLines).toContain('[notify] 🧪 evcc test notification — notifiers are wired');
    expect(state.logLines).toContain('✓ test notification sent to: log');
  });

  it('sends through ntfy when its secret exists', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      calls.push(String(url));
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;
    const { deps, state } = fakeDeps({
      getNotifierEntries: () => [{ type: 'ntfy' }],
      getSecrets: async () => ({ ntfyTopic: 'evcc-secret' }),
      fetchImpl,
    });
    await expect(runNotifyTest(deps)).resolves.toBe(true);
    expect(calls).toEqual(['https://ntfy.sh/evcc-secret']);
    expect(state.logLines).toContain('✓ test notification sent to: ntfy');
  });
});

describe('runNotifyTest — daemon-first dispatch', () => {
  it('posts through the daemon, prints the leg breakdown, and succeeds', async () => {
    const requests: TestMessagesRequest[] = [];
    const { deps, state } = fakeDeps({
      postTestMessage: async (request) => {
        requests.push(request);
        return {
          ok: true,
          buffered: 2,
          legs: [
            { channel: 'app', ok: true },
            { channel: 'ntfy', ok: true },
          ],
        };
      },
    });
    const ok = await runNotifyTest(deps, { count: 2, note: 'pill-test', channels: null });
    expect(ok).toBe(true);
    expect(requests).toEqual([
      { count: 2, note: 'pill-test', channels: ['app', 'ntfy', 'slack', 'push'] },
    ]);
    expect(state.logLines).toContain('✓ app');
    expect(state.logLines).toContain('✓ ntfy');
    expect(state.logLines).toContain('✓ buffered 2 message(s) in the app session');
    expect(state.logLines).toContain(
      '✓ test notification sent ×2 to: app, ntfy (note: pill-test)'
    );
  });

  it('an explicitly requested channel with no leg fails loudly', async () => {
    const { deps, state } = fakeDeps({
      postTestMessage: async () => ({ ok: true, buffered: 0, legs: [] }),
    });
    const ok = await runNotifyTest(deps, { count: 1, note: null, channels: ['ntfy'] });
    expect(ok).toBe(false);
    expect(state.logLines.join('\n')).toContain('✗ ntfy: not delivered');
  });

  it('failed legs fail the run and print the error', async () => {
    const { deps, state } = fakeDeps({
      postTestMessage: async () => ({
        ok: false,
        buffered: 1,
        legs: [{ channel: 'ntfy', ok: false, error: 'boom' }],
      }),
    });
    expect(await runNotifyTest(deps)).toBe(false);
    expect(state.logLines).toContain('✗ ntfy: boom');
  });

  it('daemon-only selection never falls back when the daemon is down', async () => {
    const { deps, state } = fakeDeps({
      // The fallback path would log the invalid-config line — it must not run.
      getNotifierEntries: () => null,
      postTestMessage: async () => {
        throw new Error('connect ECONNREFUSED');
      },
    });
    const ok = await runNotifyTest(deps, { count: 1, note: null, channels: ['app'] });
    expect(ok).toBe(false);
    const text = state.logLines.join('\n');
    expect(text).toContain('needs the running daemon');
    expect(text).not.toContain('daemon-config.json is invalid');
  });

  it('falls back to direct dispatch when the daemon is unreachable', async () => {
    const { deps, state } = fakeDeps({
      postTestMessage: async () => {
        throw new Error('connect ECONNREFUSED');
      },
    });
    expect(await runNotifyTest(deps)).toBe(true);
    const text = state.logLines.join('\n');
    expect(text).toContain('falling back to direct dispatch');
    expect(text).toContain('[notify] 🧪 evcc test notification — notifiers are wired');
    expect(text).toContain('✓ test notification sent to: log');
  });

  it('an explicit unconfigured channel in fallback is an error, not a no-op', async () => {
    const { deps, state } = fakeDeps({
      getNotifierEntries: () => [{ type: 'log' }],
      postTestMessage: async () => {
        throw new Error('down');
      },
    });
    const ok = await runNotifyTest(deps, { count: 1, note: null, channels: ['ntfy'] });
    expect(ok).toBe(false);
    expect(state.logLines.join('\n')).toContain('ntfy is not configured');
  });
});

describe('resolveTestOptions / parseTestChannels', () => {
  it('defaults to one message, no note, all channels', () => {
    expect(resolveTestOptions({})).toEqual({ count: 1, note: null, channels: null });
  });

  it('parses and dedupes --only lists', () => {
    expect(parseTestChannels('app, ntfy,app')).toEqual(['app', 'ntfy']);
    expect(() => parseTestChannels('pigeon')).toThrow(/unknown channel 'pigeon'/);
    expect(() => parseTestChannels(' , ')).toThrow(/at least one channel/);
  });

  it('rejects junk count/note/only values', () => {
    expect(() => resolveTestOptions({ count: '21' })).toThrow(/1 and 20/);
    expect(() => resolveTestOptions({ count: '2.5' })).toThrow(/1 and 20/);
    expect(() => resolveTestOptions({ count: 'five' })).toThrow(/1 and 20/);
    expect(() => resolveTestOptions({ note: 'x'.repeat(501) })).toThrow(/500/);
    expect(() => resolveTestOptions({ only: 'bogus' })).toThrow(/unknown channel/);
    expect(resolveTestOptions({ count: '5', note: 'hi', only: 'app' })).toEqual({
      count: 5,
      note: 'hi',
      channels: ['app'],
    });
  });
});

describe('createNotifyCommand dispatch', () => {
  it('routes `test --count … --note … --only …` through resolveTestOptions', async () => {
    const requests: TestMessagesRequest[] = [];
    const { deps } = fakeDeps({
      postTestMessage: async (request) => {
        requests.push(request);
        return { ok: true, buffered: request.count, legs: [{ channel: 'app', ok: true }] };
      },
    });
    await createNotifyCommand(deps).parseAsync(
      ['test', '--count', '3', '--note', 'hi', '--only', 'app'],
      { from: 'user' }
    );
    expect(requests).toEqual([{ count: 3, note: 'hi', channels: ['app'] }]);
    expect(process.exitCode).toBeUndefined();
  });
  it('routes `set ntfy --topic …` through the store', async () => {
    const { deps, state } = fakeDeps({ getNotifierEntries: () => [{ type: 'ntfy' }] });
    await createNotifyCommand(deps).parseAsync(['set', 'ntfy', '--topic', 'via-flag'], {
      from: 'user',
    });
    expect(state.topic).toBe('via-flag');
  });

  it('routes `clear`', async () => {
    const { deps, state } = fakeDeps();
    await createNotifyCommand(deps).parseAsync(['clear'], { from: 'user' });
    expect(state.cleared).toBe(1);
  });

  it('rejects an unknown kind without touching the store', async () => {
    const { deps, state } = fakeDeps();
    const command = createNotifyCommand(deps);
    command.exitOverride();
    await expect(command.parseAsync(['set', 'pigeon'], { from: 'user' })).rejects.toThrow(
      /unknown notifier kind/
    );
    expect(state.topic).toBeUndefined();
    expect(state.webhook).toBeUndefined();
  });
});
