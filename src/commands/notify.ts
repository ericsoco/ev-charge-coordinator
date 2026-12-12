/**
 * `evcc notify set|clear|test` — notifier secret management + delivery test
 * (design.md §3.7: secrets live in the credential store, never config.json).
 * All I/O sits behind NotifyDeps so tests dispatch through a fake store.
 */
import { Command } from 'commander';
import type { NotificationEvent, NotifierConfigEntry } from '../notifiers/types.js';
import { buildNotifiers, type NotifierSecrets } from '../notifiers/build.js';
import { createNotifierFanout } from '../notifiers/fanout.js';
import {
  TEST_CHANNELS,
  type TestChannel,
  type TestMessagesRequest,
  type TestMessagesResponse,
} from '../api/types.js';

export interface NotifyDeps {
  /** Resolved daemon config's notifiers; null = the config file is invalid. */
  getNotifierEntries: () => NotifierConfigEntry[] | null;
  getSecrets: () => Promise<NotifierSecrets | undefined>;
  setNtfyTopic: (topic: string) => Promise<void>;
  setSlackWebhookUrl: (url: string) => Promise<void>;
  clearNotifierSecrets: () => Promise<void>;
  /** Masked prompt used when the flag is omitted. */
  promptSecret: (question: string) => Promise<string>;
  log: (message: string) => void;
  nowMs: () => number;
  /** Injectable for tests; forwarded to the HTTP clients. */
  fetchImpl?: typeof fetch;
  /**
   * Daemon-first dispatch (POST /api/messages/test — rows land in the
   * tab's session buffer, never the store or daemon.log). Absent (tests)
   * or throwing (daemon down) → direct fanout fallback.
   */
  postTestMessage?: (request: TestMessagesRequest) => Promise<TestMessagesResponse>;
}

type SetKind = 'ntfy' | 'slack';

/** Store a secret (flag value or prompted) and remind about the config entry. */
export async function runNotifySet(
  kind: SetKind,
  value: string | undefined,
  deps: NotifyDeps
): Promise<void> {
  // SetKind is type-level only — a caller can coerce `any` past it. The
  // boundary checks for real, before any prompt or store write. (PR #47 ⑬)
  if (kind !== 'ntfy' && kind !== 'slack') {
    throw new Error(`unknown notifier kind '${kind}' (expected ntfy or slack)`);
  }
  const secret = value ?? (await deps.promptSecret(`${kind} ${kind === 'ntfy' ? 'topic' : 'webhook URL'}: `));
  if (kind === 'ntfy') {
    await deps.setNtfyTopic(secret);
  } else {
    await deps.setSlackWebhookUrl(secret);
  }
  deps.log(`✓ ${kind} secret stored in the credential store`);

  const entries = deps.getNotifierEntries();
  if (entries !== null && !entries.some((entry) => entry.type === kind)) {
    deps.log(
      `  note: ${kind} is not in \`notifiers\` — add {"type": "${kind}"} to daemon-config.json to enable it`
    );
  }
}

/** Drop both notifier secrets (config entries are left alone). */
export async function runNotifyClear(deps: NotifyDeps): Promise<void> {
  await deps.clearNotifierSecrets();
  deps.log('✓ notifier secrets cleared');
}

/** Validated `notify test` flags (commander + REPL funnel through resolveTestOptions). */
export interface TestNotifyOptions {
  count: number;
  note: string | null;
  /** null = every channel (the default selection). */
  channels: TestChannel[] | null;
}

/** Parse `--only`'s comma list; unknown/empty → throw with a fix-it message. */
export function parseTestChannels(raw: string): TestChannel[] {
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  if (parts.length === 0) {
    throw new Error(`--only needs at least one channel (${TEST_CHANNELS.join(', ')})`);
  }
  const channels = new Set<TestChannel>();
  for (const part of parts) {
    if (!TEST_CHANNELS.includes(part as TestChannel)) {
      throw new Error(`unknown channel '${part}' (valid: ${TEST_CHANNELS.join(', ')})`);
    }
    channels.add(part as TestChannel);
  }
  return [...channels];
}

/** Flag record → validated options; junk → throw (callers map to a Commander error). */
export function resolveTestOptions(
  raw: Record<string, string | boolean | undefined>
): TestNotifyOptions {
  let count = 1;
  if (raw.count !== undefined) {
    if (raw.count === true || !/^\d{1,2}$/.test(String(raw.count))) {
      throw new Error('count must be an integer between 1 and 20');
    }
    count = Number(raw.count);
    if (count < 1 || count > 20) {
      throw new Error('count must be an integer between 1 and 20');
    }
  }
  let note: string | null = null;
  if (raw.note !== undefined) {
    if (raw.note === true || String(raw.note).length > 500) {
      throw new Error('note must be a string of at most 500 characters');
    }
    if (String(raw.note).length > 0) note = String(raw.note);
  }
  let channels: TestChannel[] | null = null;
  if (raw.only !== undefined) {
    if (raw.only === true) throw new Error("option '--only <channels>' argument missing");
    channels = parseTestChannels(String(raw.only));
  }
  return { count, note, channels };
}

/** `✓ test notification sent [×N] to: <targets> [(note: …)]`. */
function testSummary(count: number, note: string | null, targets: string): string {
  return `✓ test notification sent${count > 1 ? ` ×${count}` : ''} to: ${targets}${
    note !== null && note !== '' ? ` (note: ${note})` : ''
  }`;
}

/**
 * Send labeled test events through the app's channels. Daemon-first
 * (POST /api/messages/test — rows land in the tab's session buffer, never
 * the store or daemon.log); unreachable daemon (or no HTTP client wired)
 * → direct fanout over the configured notifiers. Returns true only when
 * every selected, attempted leg succeeded: unconfigured channels are
 * omitted from a default run; an explicitly `--only`-requested channel
 * that cannot deliver is a failure, never a silent no-op.
 */
export async function runNotifyTest(
  deps: NotifyDeps,
  options: TestNotifyOptions = { count: 1, note: null, channels: null }
): Promise<boolean> {
  const { count, note, channels } = options;
  const selected: TestChannel[] = channels ?? [...TEST_CHANNELS];
  const explicit = channels !== null;
  /** Legs that only the running daemon can satisfy. */
  const daemonLegs: ReadonlySet<TestChannel> = new Set(['app', 'push']);

  if (deps.postTestMessage !== undefined) {
    try {
      const response = await deps.postTestMessage({ count, note, channels: selected });
      let ok = response.ok;
      for (const leg of response.legs) {
        deps.log(
          leg.ok ? `✓ ${leg.channel}` : `✗ ${leg.channel}: ${leg.error ?? 'failed'}`
        );
      }
      // The dispatcher omits unconfigured channels — an EXPLICIT request
      // that produced no leg is a failure, not a silent no-op.
      if (explicit) {
        for (const channel of selected) {
          if (!response.legs.some((leg) => leg.channel === channel)) {
            deps.log(
              `✗ ${channel}: not delivered (not configured${
                channel === 'push' ? ' or web push not wired yet' : ''
              })`
            );
            ok = false;
          }
        }
      }
      if (response.buffered > 0) {
        deps.log(`✓ buffered ${response.buffered} message(s) in the app session`);
      }
      if (ok) {
        deps.log(
          testSummary(
            count,
            note,
            response.legs
              .filter((leg) => leg.ok)
              .map((leg) => leg.channel)
              .join(', ')
          )
        );
      }
      return ok;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (explicit && selected.every((channel) => daemonLegs.has(channel))) {
        deps.log(
          `daemon unreachable — ${selected.join('/')} needs the running daemon (${reason})`
        );
        return false;
      }
      deps.log(
        `daemon unreachable (${reason}) — falling back to direct dispatch${
          explicit ? '' : ' (app/push legs skipped)'
        }`
      );
    }
  }

  const entries = deps.getNotifierEntries();
  if (entries === null) {
    deps.log('daemon-config.json is invalid — fix it before testing notifications');
    return false;
  }
  if (entries.length === 0) {
    deps.log('notifications are disabled (notifiers: []) — nothing to test');
    return false;
  }

  const secrets = await deps.getSecrets();
  let targets = buildNotifiers({
    entries,
    secrets,
    log: deps.log,
    fetchImpl: deps.fetchImpl,
  });
  if (explicit) {
    for (const channel of selected) {
      if (daemonLegs.has(channel)) continue;
      if (!entries.some((entry) => entry.type === channel)) {
        deps.log(
          `${channel} is not configured — add {"type":"${channel}"} to daemon-config.json or drop it from --only`
        );
        return false;
      }
    }
    targets = targets.filter((target) => selected.includes(target.name as TestChannel));
  }
  if (targets.length === 0) {
    deps.log('no notifier has its secret configured — nothing to test');
    return false;
  }

  // One event per count; the note tag rides the rendered body (ntfy/Slack
  // show it too — only managed history stays untouched).
  const failures: string[] = [];
  const fanout = createNotifierFanout(targets, (message) => failures.push(message));
  for (let i = 0; i < count; i += 1) {
    const event: NotificationEvent = {
      type: 'test',
      tsMs: deps.nowMs(),
      ...(note !== null ? { note } : {}),
    };
    await fanout.notify(event);
  }
  for (const failure of failures) deps.log(failure);

  const skipped = explicit ? selected.filter((channel) => daemonLegs.has(channel)) : [];
  for (const channel of skipped) {
    deps.log(`✗ ${channel}: skipped — needs the running daemon`);
  }

  const ok = failures.length === 0 && skipped.length === 0;
  if (ok) {
    deps.log(testSummary(count, note, targets.map((target) => target.name).join(', ')));
  }
  return ok;
}

/** Top-level `notify` command with set/clear/test subcommands. */
export function createNotifyCommand(deps: NotifyDeps): Command {
  // Named `notifyCommand` (not `notify`) so the drift guard in
  // repl-commands.test.ts can pin each subcommand under its parent.
  const notifyCommand = new Command('notify')
    .description('Manage notification secrets (ntfy, Slack) and test delivery')
    // addCommand does not inherit the program's setting, so stray positionals
    // (`notify clear extra`) must be rejected here to match the REPL parser.
    .allowExcessArguments(false)
    .showHelpAfterError();

  notifyCommand
    .command('set')
    .description('Store an ntfy topic or Slack webhook URL in the credential store')
    .argument('<kind>', 'ntfy | slack')
    .option('--topic <topic>', 'ntfy topic (masked prompt when omitted)')
    .option('--webhook-url <url>', 'Slack incoming-webhook URL (masked prompt when omitted)')
    .action(async (kind: string, options: { topic?: string; webhookUrl?: string }) => {
      if (kind !== 'ntfy' && kind !== 'slack') {
        notifyCommand.error(`error: unknown notifier kind '${kind}' (expected ntfy or slack)`);
        return;
      }
      try {
        await runNotifySet(kind, kind === 'ntfy' ? options.topic : options.webhookUrl, deps);
      } catch (error) {
        deps.log(`error: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });

  notifyCommand
    .command('clear')
    .description('Remove the stored ntfy topic and Slack webhook URL')
    .action(async () => {
      try {
        await runNotifyClear(deps);
      } catch (error) {
        deps.log(`error: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });

  notifyCommand
    .command('test')
    .description('Send a test event through the app channels (tab, ntfy, Slack)')
    .option('--count <n>', 'number of test messages to send (1-20, default 1)')
    .option('--note <text>', 'append a tag to the rendered message body')
    .option('--only <channels>', 'comma-separated: app,ntfy,slack,push (default all)')
    .action(async (options: Record<string, string | undefined>) => {
      try {
        const testOptions = resolveTestOptions(options);
        if (!(await runNotifyTest(deps, testOptions))) process.exitCode = 1;
      } catch (error) {
        notifyCommand.error(
          `error: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    });

  return notifyCommand;
}
