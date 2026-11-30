/**
 * daemon stop/restart/install/uninstall: label derivation from the template,
 * launchctl sequences through the injectable exec seam, script spawning with
 * --dry-run passthrough; plus the `--bkgd` background daemon (spawn seam and
 * lock-tracked stop) and the foreground log tee. Nothing here touches the
 * real launchd domain or process table.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Command } from 'commander';
import {
  backgroundDaemonProblem,
  deriveLabel,
  fdReachesFile,
  restartDaemon,
  runDaemonScript,
  showLogs,
  spawnBackgroundDaemon,
  stopBackgroundDaemon,
  stopDaemon,
  strayParentFlagProblem,
  teeForegroundToLogs,
  type ExecFn,
  type SpawnFn,
} from '../../src/commands/daemonLifecycle.js';
import { COMMAND_SOURCE } from '../helpers/commandSources.js';

const TEMPLATE = `<?xml version="1.0"?>
<plist><dict>
  <key>Label</key>
  <string>com.transmote.ev-charge-coordinator.daemon</string>
</dict></plist>`;

const TARGET = `gui/${process.getuid?.()}/com.transmote.ev-charge-coordinator.daemon`;

const dirs: string[] = [];
let templatePath: string;
let launchAgentsDir: string;
let scriptDir: string;

beforeEach(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecc-daemon-lifecycle-'));
  dirs.push(dir);
  templatePath = path.join(dir, 'evcc-daemon.plist');
  fs.writeFileSync(templatePath, TEMPLATE);
  launchAgentsDir = path.join(dir, 'LaunchAgents');
  fs.mkdirSync(launchAgentsDir);
  scriptDir = path.join(dir, 'scripts');
  fs.mkdirSync(scriptDir);
});

afterEach(() => {
  while (dirs.length > 0) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

/** Exec seam: records every command; handler decides the exit status. */
function recorder(handler: (command: string[]) => number | null = () => 0) {
  const calls: { command: string[]; inherit: boolean | undefined }[] = [];
  const exec: ExecFn = (command, options) => {
    calls.push({ command, inherit: options?.inherit });
    const status = handler(command);
    return { status, stdout: '', stderr: status === 0 ? '' : 'boom' };
  };
  return { calls, exec };
}

/** A pid that provably belonged to a process which has already exited. */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
  const pid = child.pid ?? 0;
  await once(child, 'exit');
  expect(pid).toBeGreaterThan(0);
  return pid;
}

/** Lock + logs paths inside the per-test temp dir (background-daemon suites). */
const lockFile = (): string => path.join(dirs[dirs.length - 1], 'daemon.lock');
const writeLock = (pid: number): void => {
  fs.writeFileSync(lockFile(), JSON.stringify({ pid, takenAt: 1 }));
};
const bgLogsDir = (): string => path.join(dirs[dirs.length - 1], 'logs');

describe('deriveLabel', () => {
  it('takes the first com.* string (the Label) from the template', () => {
    expect(deriveLabel(TEMPLATE)).toBe('com.transmote.ev-charge-coordinator.daemon');
  });

  it('fails loudly when the template carries no label', () => {
    expect(() => deriveLabel('<plist><dict></dict></plist>')).toThrow(/could not derive/);
  });

  it('the repo template still yields the label the scripts derive', () => {
    const repoTemplate = fs.readFileSync(
      new URL('../../scripts/evcc-daemon.plist', import.meta.url),
      'utf8'
    );
    expect(deriveLabel(repoTemplate)).toBe('com.transmote.ev-charge-coordinator.daemon');
  });
});

describe('stopDaemon', () => {
  it('probes first and boots out a loaded agent', () => {
    const { calls, exec } = recorder();
    const result = stopDaemon({ exec, templatePath });
    expect(result.ok).toBe(true);
    expect(result.message).toContain('stopped');
    expect(calls.map((call) => call.command)).toEqual([
      ['/bin/launchctl', 'print', TARGET],
      ['/bin/launchctl', 'bootout', TARGET],
    ]);
  });

  it('a not-loaded agent is a friendly success without bootout', () => {
    const { calls, exec } = recorder(() => 1);
    const result = stopDaemon({ exec, templatePath });
    expect(result.ok).toBe(true);
    expect(result.message).toContain('not loaded');
    expect(calls).toHaveLength(1);
  });

  it('reports a failing bootout', () => {
    const { exec } = recorder((command) => (command[1] === 'bootout' ? 1 : 0));
    const result = stopDaemon({ exec, templatePath });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('bootout');
  });
});

describe('restartDaemon', () => {
  const PLIST_NAME = 'com.transmote.ev-charge-coordinator.daemon.plist';

  it('refuses with guidance when the agent was never installed', () => {
    const { calls, exec } = recorder();
    const result = restartDaemon({ exec, templatePath, launchAgentsDir });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('daemon install');
    expect(calls).toEqual([]);
  });

  it('loaded agent: print, bootout, bootstrap', () => {
    const plist = path.join(launchAgentsDir, PLIST_NAME);
    fs.writeFileSync(plist, TEMPLATE);
    const { calls, exec } = recorder(() => 0);
    const result = restartDaemon({ exec, templatePath, launchAgentsDir });
    expect(result.ok).toBe(true);
    expect(calls.map((call) => call.command[1])).toEqual(['print', 'bootout', 'bootstrap']);
    expect(calls[2].command[3]).toBe(plist);
  });

  it('not loaded: print, bootstrap (no bootout)', () => {
    const plist = path.join(launchAgentsDir, PLIST_NAME);
    fs.writeFileSync(plist, TEMPLATE);
    const { calls, exec } = recorder((command) => (command[1] === 'print' ? 1 : 0));
    const result = restartDaemon({ exec, templatePath, launchAgentsDir });
    expect(result.ok).toBe(true);
    expect(calls.map((call) => call.command[1])).toEqual(['print', 'bootstrap']);
  });

  it('retries bootstrap while launchd finishes tearing down the old job', () => {
    const plist = path.join(launchAgentsDir, PLIST_NAME);
    fs.writeFileSync(plist, TEMPLATE);
    let bootstraps = 0;
    const { calls, exec } = recorder((command) => {
      if (command[1] !== 'bootstrap') return 0;
      bootstraps += 1;
      return bootstraps === 1 ? 1 : 0; // first attempt loses the race, second wins
    });
    const sleeps: number[] = [];
    const result = restartDaemon({
      exec,
      templatePath,
      launchAgentsDir,
      sleep: (ms) => sleeps.push(ms),
    });
    expect(result.ok).toBe(true);
    expect(calls.map((call) => call.command[1])).toEqual([
      'print',
      'bootout',
      'bootstrap',
      'bootstrap',
    ]);
    expect(sleeps).toEqual([1_000]);
  });

  it('gives up after 5 bootstrap attempts with the last error', () => {
    const plist = path.join(launchAgentsDir, PLIST_NAME);
    fs.writeFileSync(plist, TEMPLATE);
    const { calls, exec } = recorder((command) => (command[1] === 'bootstrap' ? 1 : 0));
    const sleeps: number[] = [];
    const result = restartDaemon({
      exec,
      templatePath,
      launchAgentsDir,
      sleep: (ms) => sleeps.push(ms),
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('failed after 5 attempts');
    expect(result.message).toContain('boom');
    expect(calls.map((call) => call.command[1])).toEqual([
      'print',
      'bootout',
      'bootstrap',
      'bootstrap',
      'bootstrap',
      'bootstrap',
      'bootstrap',
    ]);
    expect(sleeps).toHaveLength(4);
  });
});

describe('runDaemonScript', () => {
  it('runs the script through bash with --dry-run passthrough (inherited stdio)', () => {
    const scriptPath = path.join(scriptDir, 'install-daemon.sh');
    fs.writeFileSync(scriptPath, '#!/bin/bash\n');
    const { calls, exec } = recorder();

    const result = runDaemonScript('install', true, { exec, scriptDir });
    expect(result.ok).toBe(true);
    expect(result.message).toBe('');
    expect(calls).toEqual([
      { command: ['/bin/bash', scriptPath, '--dry-run'], inherit: true },
    ]);
  });

  it('omits --dry-run for a real install', () => {
    const scriptPath = path.join(scriptDir, 'uninstall-daemon.sh');
    fs.writeFileSync(scriptPath, '#!/bin/bash\n');
    const { calls, exec } = recorder();

    runDaemonScript('uninstall', false, { exec, scriptDir });
    expect(calls[0].command).toEqual(['/bin/bash', scriptPath]);
  });

  it('a missing script is a loud failure (running outside the repo?)', () => {
    const { exec } = recorder();
    const result = runDaemonScript('install', false, { exec, scriptDir });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('not found');
  });

  it('a non-zero child exit fails the command', () => {
    const scriptPath = path.join(scriptDir, 'install-daemon.sh');
    fs.writeFileSync(scriptPath, '#!/bin/bash\n');
    const { exec } = recorder(() => 1);
    const result = runDaemonScript('install', false, { exec, scriptDir });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('exited with status 1');
  });
});


describe('strayParentFlagProblem (flag before a lifecycle subcommand)', () => {
  it('is silent when no parent flag is set', () => {
    expect(strayParentFlagProblem({})).toBeNull();
    expect(strayParentFlagProblem({ dryRun: false })).toBeNull();
  });

  it('names the flag and shows where it belongs', () => {
    const message = strayParentFlagProblem({ dryRun: true })!;
    expect(message).toContain('--dry-run');
    expect(message).toContain('daemon install --dry-run');
    expect(strayParentFlagProblem({ once: true, debug: true })).toContain('--once, --debug');
    expect(strayParentFlagProblem({ bkgd: true })).toContain('--bkgd');
  });
});

describe('subcommand flag routing (Commander positional-mode guard)', () => {
  // index.ts keeps enablePositionalOptions; the daemon command itself moved to
  // src/commands/daemon.ts — scan both via the concatenation.
  const INDEX_SOURCE = COMMAND_SOURCE;

  it('index pins the wiring this quirk requires', () => {
    expect(INDEX_SOURCE).toContain('program.enablePositionalOptions()');
    const start = INDEX_SOURCE.indexOf(`new Command('daemon')`);
    expect(start).toBeGreaterThan(-1);
    const block = INDEX_SOURCE.slice(start, INDEX_SOURCE.indexOf('.action(', start));
    expect(block).toContain('.passThroughOptions()');
    expect(INDEX_SOURCE).toContain("daemonCommand.hook('preAction'");
  });

  /** The same tree shape as index.ts: parent --dry-run/--once + dup sub flag. */
  function mirror() {
    const tree = new Command();
    tree.enablePositionalOptions();
    const daemon = tree
      .command('daemon')
      .passThroughOptions()
      .option('--dry-run', 'parent')
      .option('--once', 'parent')
      .action(() => {
        // Foreground path — present so Commander does not demand a subcommand.
      });
    let subOpts: Record<string, unknown> = {};
    daemon.command('uninstall').option('--dry-run', 'sub').action((options) => {
      subOpts = options as Record<string, unknown>;
    });
    return { tree, daemon, subOpts: () => subOpts };
  }

  it('canonical form: the subcommand receives its --dry-run', () => {
    const { tree, subOpts } = mirror();
    tree.parse(['node', 'test', 'daemon', 'uninstall', '--dry-run'], { from: 'node' });
    expect(subOpts()).toEqual({ dryRun: true });
  });

  it('stray form: the flag lands on the parent — the guard\'s exact input', () => {
    const { tree, daemon, subOpts } = mirror();
    tree.parse(['node', 'test', 'daemon', '--dry-run', 'uninstall'], { from: 'node' });
    expect(subOpts()).toEqual({});
    expect(daemon.opts()).toEqual({ dryRun: true });
    expect(strayParentFlagProblem(daemon.opts() as { dryRun?: boolean })).toContain('--dry-run');
  });

  it('parent flags without a subcommand still reach the foreground action', () => {
    const { tree, daemon } = mirror();
    tree.parse(['node', 'test', 'daemon', '--once'], { from: 'node' });
    expect(daemon.opts()).toEqual({ once: true });
    // The stray guard only runs when a subcommand is executing (the hook's
    // check); with none, the foreground action receives the flag untouched.
  });
});

describe('showLogs (evcc daemon logs)', () => {
  let logsDir: string;
  let logFile: string;
  let errFile: string;

  beforeEach(() => {
    logsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecc-daemon-logs-'));
    dirs.push(logsDir);
    logFile = path.join(logsDir, 'daemon.log');
    errFile = path.join(logsDir, 'daemon.err.log');
    fs.writeFileSync(logFile, 'line\n');
    fs.writeFileSync(errFile, 'err\n');
  });

  it('by default prints recent daemon.log lines and returns (no -F, no err)', () => {
    const { calls, exec } = recorder();

    const result = showLogs({ exec, logsDir });

    expect(result).toEqual({ ok: true, message: '' });
    expect(calls).toEqual([
      { command: ['/usr/bin/tail', '-n', '50', logFile], inherit: true },
    ]);
  });

  it('--err adds daemon.err.log (still print-and-exit)', () => {
    const { calls, exec } = recorder();

    showLogs({ exec, logsDir, err: true });

    expect(calls[0].command).toEqual(['/usr/bin/tail', '-n', '50', logFile, errFile]);
  });

  it('--follow streams instead (tail -F), daemon.log only', () => {
    const { calls, exec } = recorder();

    showLogs({ exec, logsDir, follow: true });

    expect(calls[0].command).toEqual(['/usr/bin/tail', '-F', '-n', '50', logFile]);
  });

  it('--follow --err streams both files', () => {
    const { calls, exec } = recorder();

    showLogs({ exec, logsDir, follow: true, err: true });

    expect(calls[0].command).toEqual(['/usr/bin/tail', '-F', '-n', '50', logFile, errFile]);
  });

  it('passes --lines through', () => {
    const { calls, exec } = recorder();

    showLogs({ exec, logsDir, lines: 5 });

    expect(calls[0].command).toEqual(['/usr/bin/tail', '-n', '5', logFile]);
  });

  it('refuses when the logs directory does not exist — install first', () => {
    const { calls, exec } = recorder();

    const result = showLogs({ exec, logsDir: path.join(logsDir, 'nope') });

    expect(result.ok).toBe(false);
    expect(result.message).toContain('run `evcc daemon install` first');
    expect(calls).toEqual([]);
  });

  it('refuses when the directory exists but no log file does yet', () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'ecc-daemon-logs-empty-'));
    dirs.push(empty);
    const { calls, exec } = recorder();

    const result = showLogs({ exec, logsDir: empty });

    expect(result.ok).toBe(false);
    expect(result.message).toContain('the daemon has not started');
    expect(calls).toEqual([]);
  });

  it('skips a missing file when another exists (--err)', () => {
    fs.rmSync(errFile);
    const { calls, exec } = recorder();

    showLogs({ exec, logsDir, err: true });

    expect(calls[0].command).toEqual(['/usr/bin/tail', '-n', '50', logFile]);
  });

  it('propagates a non-zero tail exit as a failure', () => {
    const { exec } = recorder(() => 2);

    const result = showLogs({ exec, logsDir });

    expect(result).toEqual({ ok: false, message: 'showing logs failed: tail exited 2' });
  });

  it('treats a signal exit (--follow under Ctrl-C) as a clean stop', () => {
    const { exec } = recorder(() => null);

    const result = showLogs({ exec, logsDir, follow: true });

    expect(result).toEqual({ ok: true, message: '' });
  });
});

describe('backgroundDaemonProblem (--bkgd pre-check)', () => {
  it('refuses a TypeScript entry (dev mode) with build guidance', () => {
    const problem = backgroundDaemonProblem({ entry: '/repo/src/index.ts', lockFile: lockFile() });
    expect(problem).toContain('npm run build');
  });

  it('refuses while a live daemon holds the lock', () => {
    writeLock(process.pid); // alive — this suite never signals it
    const problem = backgroundDaemonProblem({ entry: '/repo/dist/index.js', lockFile: lockFile() });
    expect(problem).toContain('already running');
    expect(problem).toContain('Stop it first');
  });

  it('allows when the recorded daemon is dead (stale lock)', async () => {
    writeLock(await deadPid());
    expect(backgroundDaemonProblem({ entry: '/repo/dist/index.js', lockFile: lockFile() })).toBeNull();
  });

  it('allows when there is no lock at all', () => {
    expect(backgroundDaemonProblem({ entry: '/repo/dist/index.js', lockFile: lockFile() })).toBeNull();
  });

  it('reports an unreadable lock instead of spawning beside it', () => {
    fs.writeFileSync(lockFile(), 'not json');
    const problem = backgroundDaemonProblem({ entry: '/repo/dist/index.js', lockFile: lockFile() });
    expect(problem).toContain('Lock file');
  });
});

describe('spawnBackgroundDaemon', () => {
  function spawnRecorder(child: { pid?: number } = { pid: 4242 }) {
    const calls: { file: string; args: string[]; options: Parameters<SpawnFn>[2] }[] = [];
    let unrefed = 0;
    const spawnFn: SpawnFn = (file, args, options) => {
      calls.push({ file, args, options });
      return {
        ...child,
        unref: () => {
          unrefed += 1;
        },
      };
    };
    return { calls, spawnFn, unrefed: () => unrefed };
  }

  it('spawns the daemon detached into the daemon log files and unrefs the child', () => {
    const { calls, spawnFn, unrefed } = spawnRecorder();

    const pid = spawnBackgroundDaemon([], {
      execPath: '/usr/bin/node',
      entry: '/repo/dist/index.js',
      logsDir: bgLogsDir(),
      spawn: spawnFn,
      env: { FOO: '1' },
    });

    expect(pid).toBe(4242);
    expect(unrefed()).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].file).toBe('/usr/bin/node');
    expect(calls[0].args).toEqual(['/repo/dist/index.js', 'daemon']);
    expect(calls[0].options.detached).toBe(true);
    expect(calls[0].options.env).toEqual({ FOO: '1' });
    // stdin ignored; both outputs on fds opened on the launchd log paths.
    expect(calls[0].options.stdio[0]).toBe('ignore');
    expect(typeof calls[0].options.stdio[1]).toBe('number');
    expect(typeof calls[0].options.stdio[2]).toBe('number');
    expect(fs.existsSync(path.join(bgLogsDir(), 'daemon.log'))).toBe(true);
    expect(fs.existsSync(path.join(bgLogsDir(), 'daemon.err.log'))).toBe(true);
  });

  it('forwards only daemon-behavior flags after the fixed daemon arg', () => {
    const { calls, spawnFn } = spawnRecorder();
    spawnBackgroundDaemon(['--dry-run', '--debug'], {
      execPath: '/usr/bin/node',
      entry: '/repo/dist/index.js',
      logsDir: bgLogsDir(),
      spawn: spawnFn,
    });
    expect(calls[0].args).toEqual(['/repo/dist/index.js', 'daemon', '--dry-run', '--debug']);
  });

  it('throws rather than reports a pid when the child carries none', () => {
    const { spawnFn } = spawnRecorder({});
    expect(() =>
      spawnBackgroundDaemon([], {
        execPath: '/usr/bin/node',
        entry: '/repo/dist/index.js',
        logsDir: bgLogsDir(),
        spawn: spawnFn,
      })
    ).toThrow(/could not spawn/);
  });
});

describe('fdReachesFile', () => {
  it('is true for an fd opened on the given file', () => {
    const file = path.join(dirs[dirs.length - 1], 'target.log');
    fs.writeFileSync(file, '');
    const fd = fs.openSync(file, 'a');
    try {
      expect(fdReachesFile(fd, file)).toBe(true);
    } finally {
      fs.closeSync(fd);
    }
  });

  it('is false for another file, a missing file, or a dead fd', () => {
    const dir = dirs[dirs.length - 1];
    const file = path.join(dir, 'other.log');
    fs.writeFileSync(file, '');
    expect(fdReachesFile(1, file)).toBe(false);
    expect(fdReachesFile(1, path.join(dir, 'missing.log'))).toBe(false);
    expect(fdReachesFile(99_999_999, file)).toBe(false);
  });
});

describe('teeForegroundToLogs (foreground → log files)', () => {
  // The pristine stream writers, captured before any test patches them.
  const pristine = { out: process.stdout.write, err: process.stderr.write };
  let teeLogsDir: string;

  beforeEach(() => {
    teeLogsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecc-daemon-tee-'));
    dirs.push(teeLogsDir);
  });

  afterEach(() => {
    process.stdout.write = pristine.out;
    process.stderr.write = pristine.err;
  });

  it('appends every stdout/stderr write to daemon.log / daemon.err.log', () => {
    const problem = teeForegroundToLogs({ logsDir: teeLogsDir });

    expect(problem).toBeNull();
    process.stdout.write('out line\n');
    process.stderr.write(Buffer.from('err line\n'));
    expect(fs.readFileSync(path.join(teeLogsDir, 'daemon.log'), 'utf8')).toContain('out line');
    expect(fs.readFileSync(path.join(teeLogsDir, 'daemon.err.log'), 'utf8')).toContain('err line');
  });

  it('creates a missing logs directory', () => {
    const nested = path.join(teeLogsDir, 'fresh', 'logs');

    expect(teeForegroundToLogs({ logsDir: nested })).toBeNull();
    expect(fs.existsSync(path.join(nested, 'daemon.log'))).toBe(true);
  });

  it('tees the other stream when one log file cannot be opened', () => {
    fs.mkdirSync(path.join(teeLogsDir, 'daemon.log')); // blocks opening it

    const problem = teeForegroundToLogs({ logsDir: teeLogsDir });

    expect(problem).toContain('daemon.log');
    expect(problem).not.toContain('daemon.err.log');
    process.stderr.write('err survived\n');
    expect(fs.readFileSync(path.join(teeLogsDir, 'daemon.err.log'), 'utf8')).toContain(
      'err survived'
    );
  });

  it('reports a problem instead of patching anything when the directory cannot be created', () => {
    const blocker = path.join(teeLogsDir, 'blocker');
    fs.writeFileSync(blocker, 'not a directory');
    const before = process.stdout.write;

    const problem = teeForegroundToLogs({ logsDir: path.join(blocker, 'logs') });

    expect(problem).toContain('could not create');
    expect(process.stdout.write).toBe(before);
  });
});

describe('stopBackgroundDaemon (daemon stop, lock-tracked)', () => {
  it('is silent when no lock exists', async () => {
    expect(await stopBackgroundDaemon({ lockFile: lockFile() })).toEqual({ ok: true, message: '' });
  });

  it('is silent when the recorded daemon is already gone', async () => {
    writeLock(await deadPid());
    const result = await stopBackgroundDaemon({
      lockFile: lockFile(),
      terminate: async () => 'exited',
    });
    expect(result).toEqual({ ok: true, message: '' });
  });

  it('terminates the lock-holding daemon and names it', async () => {
    writeLock(process.pid); // alive; the fake terminate never signals it
    const calls: number[] = [];
    const result = await stopBackgroundDaemon({
      lockFile: lockFile(),
      terminate: async (pid) => {
        calls.push(pid);
        return 'exited';
      },
    });
    expect(calls).toEqual([process.pid]);
    expect(result.ok).toBe(true);
    expect(result.message).toContain(`daemon (pid ${process.pid}) stopped cleanly`);
  });

  it('reports a SIGKILL escalation', async () => {
    writeLock(process.pid);
    const result = await stopBackgroundDaemon({
      lockFile: lockFile(),
      terminate: async () => 'killed',
    });
    expect(result.message).toContain('SIGKILL');
  });

  it('stays silent when the process was already exiting (launchd bootout race)', async () => {
    writeLock(process.pid);
    const result = await stopBackgroundDaemon({
      lockFile: lockFile(),
      terminate: async () => 'gone',
    });
    expect(result).toEqual({ ok: true, message: '' });
  });

  it('reports an unreadable lock instead of guessing', async () => {
    fs.writeFileSync(lockFile(), 'not json');
    const result = await stopBackgroundDaemon({ lockFile: lockFile() });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('Lock file');
  });
});

