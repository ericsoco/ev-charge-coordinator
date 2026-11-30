/**
 * Daemon process lifecycle behind `evcc daemon stop|restart|install|uninstall`,
 * the `--bkgd` background launcher, and the `logs` viewer.
 *
 * The bash scripts stay the single source of truth for install/uninstall
 * (spawned, not re-implemented); stop/restart are the two operations the
 * scripts do not expose separately — a pure bootout, and a pure reload of the
 * already-installed plist (upgrades remain `daemon install`). The label comes
 * from the template plist, the same single source the scripts derive it from.
 * The background launcher is the non-launchd path: same daemon, detached from
 * the terminal, reachable through the same daemon lock (lockfile.ts).
 */
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'node:url';
import {
  CorruptLockError,
  DaemonAlreadyRunningError,
  isPidAlive,
  lockPath,
  readLock,
  type LockInfo,
} from '../daemon/lockfile.js';
import { terminateProcess } from '../services/ProcessManager.js';
import { getConfigDir } from '../utils/credentials.js';

export interface ExecResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export type ExecFn = (command: string[], options?: { inherit?: boolean }) => ExecResult;

export interface LifecycleResult {
  ok: boolean;
  message: string;
}

export interface LifecycleDeps {
  exec?: ExecFn;
  /** Defaults to the repo's template plist; tests pass fixtures. */
  templatePath?: string;
  /** Defaults to ~/Library/LaunchAgents; tests pass temp dirs. */
  launchAgentsDir?: string;
  /** Defaults to the repo's scripts/ dir; tests pass temp dirs. */
  scriptDir?: string;
  /** Defaults to a blocking /bin/sleep; tests pass a recorder. */
  sleep?: (ms: number) => void;
}

const SCRIPTS_DIR = fileURLToPath(new URL('../../scripts/', import.meta.url));

/** Log file names shared by the --bkgd spawn, showLogs, and the foreground tee. */
const DAEMON_LOG_FILE = 'daemon.log';
const DAEMON_ERR_LOG_FILE = 'daemon.err.log';

const defaultExec: ExecFn = (command, options) => {
  const result = spawnSync(command[0], command.slice(1), {
    encoding: 'utf8',
    stdio: options?.inherit ? 'inherit' : 'pipe',
  });
  return {
    status: result.status,
    stdout: result.stdout?.toString() ?? '',
    stderr: result.stderr?.toString() ?? '',
  };
};

/** The lifecycle API is synchronous; sleep through the same spawn style. */
const defaultSleep = (ms: number): void => {
  spawnSync('/bin/sleep', [String(ms / 1_000)], { stdio: 'ignore' });
};

/** The template's first `com.*` string — the Label the scripts also derive. */
export function deriveLabel(plistTemplate: string): string {
  const match = plistTemplate.match(/<string>(com\.[^<]*)<\/string>/);
  if (!match) {
    throw new Error('could not derive the launchd Label from the plist template');
  }
  return match[1];
}

function guiDomain(): string {
  const uid = process.getuid?.();
  if (uid === undefined) {
    throw new Error('launchd lifecycle requires a POSIX user (no uid on this platform)');
  }
  return `gui/${uid}`;
}

function readLabel(templatePath: string): string {
  return deriveLabel(fs.readFileSync(templatePath, 'utf8'));
}

function failure(prefix: string, result: ExecResult): LifecycleResult {
  const detail = (result.stderr || result.stdout).trim();
  return { ok: false, message: `${prefix}: ${detail || `exit ${result.status}`}` };
}

/** Boot the LaunchAgent out of the gui domain; stopping twice is fine. */
export function stopDaemon(deps: LifecycleDeps = {}): LifecycleResult {
  const exec = deps.exec ?? defaultExec;
  const label = readLabel(deps.templatePath ?? path.join(SCRIPTS_DIR, 'evcc-daemon.plist'));
  const target = `${guiDomain()}/${label}`;
  if (exec(['/bin/launchctl', 'print', target]).status !== 0) {
    return { ok: true, message: `daemon not loaded (${target}) — nothing to stop.` };
  }
  const bootout = exec(['/bin/launchctl', 'bootout', target]);
  if (bootout.status !== 0) return failure(`bootout of ${target} failed`, bootout);
  return { ok: true, message: `daemon stopped (${target}).` };
}

const BOOTSTRAP_ATTEMPTS = 5;
const BOOTSTRAP_RETRY_MS = 1_000;

/**
 * `launchctl bootstrap` immediately after `bootout` races launchd's async
 * teardown of the old job (EALREADY — surfaced to the client as `Bootstrap
 * failed: 5: Input/output error`) and can leave the service unloaded. Same
 * policy as scripts/install-daemon.sh: first attempt immediate, then retry
 * until the previous job is fully gone.
 */
function bootstrapWithRetry(
  exec: ExecFn,
  sleep: (ms: number) => void,
  domain: string,
  plist: string
): ExecResult {
  let result = exec(['/bin/launchctl', 'bootstrap', domain, plist]);
  for (let attempt = 2; attempt <= BOOTSTRAP_ATTEMPTS && result.status !== 0; attempt += 1) {
    sleep(BOOTSTRAP_RETRY_MS);
    result = exec(['/bin/launchctl', 'bootstrap', domain, plist]);
  }
  return result;
}

/** Reload the already-installed plist: stop if loaded, then bootstrap. */
export function restartDaemon(deps: LifecycleDeps = {}): LifecycleResult {
  const exec = deps.exec ?? defaultExec;
  const sleep = deps.sleep ?? defaultSleep;
  const label = readLabel(deps.templatePath ?? path.join(SCRIPTS_DIR, 'evcc-daemon.plist'));
  const launchAgents = deps.launchAgentsDir ?? path.join(os.homedir(), 'Library', 'LaunchAgents');
  const plist = path.join(launchAgents, `${label}.plist`);
  if (!fs.existsSync(plist)) {
    return { ok: false, message: `${plist} not found — run \`evcc daemon install\` first.` };
  }
  const target = `${guiDomain()}/${label}`;
  if (exec(['/bin/launchctl', 'print', target]).status === 0) {
    const bootout = exec(['/bin/launchctl', 'bootout', target]);
    if (bootout.status !== 0) return failure(`bootout of ${target} failed`, bootout);
  }
  const bootstrap = bootstrapWithRetry(exec, sleep, guiDomain(), plist);
  if (bootstrap.status !== 0) {
    return failure(`bootstrap of ${plist} failed after ${BOOTSTRAP_ATTEMPTS} attempts`, bootstrap);
  }
  return { ok: true, message: `daemon restarted (${target}).` };
}

/**
 * Background daemon (`daemon --bkgd`): a detached run of the same daemon the
 * foreground command runs, with stdio redirected to the log files the launchd
 * plist writes — so `daemon logs` observes all three run modes identically.
 * The child takes the daemon lock like any other daemon, and
 * `stopBackgroundDaemon` stops whatever holds that lock, which is also how
 * `daemon stop` reaches a background daemon.
 */
export interface BackgroundDeps {
  /** Node binary and entry script to re-run; defaults to this process's. */
  execPath?: string;
  entry?: string;
  /** Log directory; defaults to <config-dir>/logs (the plist's paths). */
  logsDir?: string;
  /** Daemon lock; defaults to the real one. */
  lockFile?: string;
  env?: NodeJS.ProcessEnv;
  /** Child factory; defaults to node's spawn. Tests pass a recorder. */
  spawn?: SpawnFn;
}

/** The spawn seam's child surface: pid (absent on a failed spawn) + unref. */
export interface BackgroundChild {
  pid?: number;
  unref(): void;
}

export type SpawnFn = (
  file: string,
  args: string[],
  options: { detached: boolean; stdio: ['ignore', number, number]; env: NodeJS.ProcessEnv }
) => BackgroundChild;

const defaultSpawn: SpawnFn = (file, args, options) => spawn(file, args, options);

/**
 * Refusal reasons for `--bkgd`, or null when the spawn may proceed. The child
 * re-checks the lock atomically (acquireLock); this check exists so the user
 * sees the failure now instead of finding it in daemon.err.log later.
 */
export function backgroundDaemonProblem(deps: BackgroundDeps = {}): string | null {
  const entry = deps.entry ?? process.argv[1];
  if (entry.endsWith('.ts')) {
    return (
      `--bkgd starts the daemon from the compiled build; ${entry} is TypeScript, ` +
      'which node cannot run directly. Run `npm run build` first.'
    );
  }
  const file = deps.lockFile ?? lockPath();
  try {
    const lock = readLock(file);
    if (lock !== null && isPidAlive(lock.pid)) {
      return new DaemonAlreadyRunningError(lock, file).message;
    }
  } catch (error) {
    return error instanceof CorruptLockError ? error.message : String(error);
  }
  return null;
}

/**
 * Spawn the daemon detached, logging to daemon.log / daemon.err.log. Returns
 * the child pid. The lock is the child's to take; callers run
 * `backgroundDaemonProblem` first only for immediate feedback.
 */
export function spawnBackgroundDaemon(forwardArgs: string[], deps: BackgroundDeps = {}): number {
  const logsDir = deps.logsDir ?? path.join(getConfigDir(), 'logs');
  fs.mkdirSync(logsDir, { recursive: true, mode: 0o700 });
  const out = fs.openSync(path.join(logsDir, DAEMON_LOG_FILE), 'a');
  const errFd = fs.openSync(path.join(logsDir, DAEMON_ERR_LOG_FILE), 'a');
  const child = (deps.spawn ?? defaultSpawn)(
    deps.execPath ?? process.execPath,
    [deps.entry ?? process.argv[1], 'daemon', ...forwardArgs],
    { detached: true, stdio: ['ignore', out, errFd], env: deps.env ?? process.env }
  );
  // The child holds duplicated copies of the fds; close ours.
  fs.closeSync(out);
  fs.closeSync(errFd);
  child.unref();
  if (typeof child.pid !== 'number') throw new Error('could not spawn the background daemon');
  return child.pid;
}

export interface TeeDeps {
  /** Default: `<config-dir>/logs`; tests pass temp dirs. */
  logsDir?: string;
}

/**
 * True when `fd` already writes to `file` (same device + inode). The --bkgd
 * child and the launchd job inherit the log files as their stdio, so their
 * streams must not be teed into the same files again — every line would land
 * twice.
 */
export function fdReachesFile(fd: number, file: string): boolean {
  try {
    const source = fs.fstatSync(fd);
    const target = fs.statSync(file);
    return source.dev === target.dev && source.ino === target.ino;
  } catch {
    return false;
  }
}

/**
 * Make the foreground daemon write where every other mode already does:
 * wrap stdout/stderr so each chunk is also appended to daemon.log /
 * daemon.err.log, unless that stream already is the file (fdReachesFile).
 * Appends are synchronous (fs.writeSync), so nothing is lost on exit.
 *
 * Returns a problem message for the caller to print, or null when clean.
 * A setup failure on one stream does not stop the other; a runtime write
 * error stops that stream's tee — best-effort, the daemon never dies over logs.
 */
export function teeForegroundToLogs(deps: TeeDeps = {}): string | null {
  const logsDir = deps.logsDir ?? path.join(getConfigDir(), 'logs');
  try {
    fs.mkdirSync(logsDir, { recursive: true, mode: 0o700 });
  } catch (error) {
    return `could not create ${logsDir}: ${error instanceof Error ? error.message : String(error)}`;
  }
  const problems = [
    teeStream(process.stdout, process.stdout.fd, path.join(logsDir, DAEMON_LOG_FILE)),
    teeStream(process.stderr, process.stderr.fd, path.join(logsDir, DAEMON_ERR_LOG_FILE)),
  ].filter((problem): problem is string => problem !== null);
  return problems.length > 0 ? problems.join('; ') : null;
}

/** Wrap `stream.write` so every chunk it emits is also appended to `file`. */
function teeStream(stream: NodeJS.WriteStream, fd: number, file: string): string | null {
  if (fdReachesFile(fd, file)) return null;
  let target: number;
  try {
    target = fs.openSync(file, 'a');
  } catch (error) {
    return `could not append to ${file}: ${error instanceof Error ? error.message : String(error)}`;
  }
  const original = stream.write.bind(stream) as (...args: unknown[]) => boolean;
  let teeing = true;
  stream.write = ((chunk: unknown, encoding?: unknown, callback?: unknown): boolean => {
    if (teeing) {
      try {
        if (typeof chunk === 'string') {
          const charset = typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8';
          fs.writeSync(target, Buffer.from(chunk, charset));
        } else if (chunk instanceof Uint8Array) {
          fs.writeSync(target, chunk);
        }
      } catch {
        teeing = false; // stop teeing this stream; the daemon must not die over logs
      }
    }
    return original(chunk, encoding, callback);
  }) as typeof stream.write;
  return null;
}

export interface BackgroundStopDeps {
  lockFile?: string;
  /** Defaults to terminateProcess against the real process table. */
  terminate?: (pid: number) => Promise<'exited' | 'killed' | 'gone'>;
}

/**
 * Stop the daemon process the lock file names — a `--bkgd` daemon, a daemon in
 * another terminal, whatever is running. The message is empty when there is
 * nothing to stop (or the process is already exiting, e.g. the launchd job
 * just booted out), so `daemon stop` reports only what it actually did.
 */
export async function stopBackgroundDaemon(deps: BackgroundStopDeps = {}): Promise<LifecycleResult> {
  const file = deps.lockFile ?? lockPath();
  let lock: LockInfo | null;
  try {
    lock = readLock(file);
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof CorruptLockError
          ? error.message
          : `could not read ${file}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (lock === null || !isPidAlive(lock.pid)) return { ok: true, message: '' };
  const outcome = await (deps.terminate ?? terminateProcess)(lock.pid);
  const verb =
    outcome === 'exited' ? 'stopped cleanly' :
    outcome === 'killed' ? 'stopped (SIGKILL required)' :
    null; // 'gone': already exiting — nothing left to report
  return verb === null
    ? { ok: true, message: '' }
    : { ok: true, message: `daemon (pid ${lock.pid}) ${verb}` };
}

export interface ShowLogsDeps {
  exec?: ExecFn;
  /** Default: `<config-dir>/logs`; tests pass temp dirs. */
  logsDir?: string;
  /** Recent lines shown (default 50). */
  lines?: number;
  /** Also show daemon.err.log (default: daemon.log only). */
  err?: boolean;
  /** Keep following after printing (tail -F; Ctrl-C ends it). */
  follow?: boolean;
}

/**
 * Show the daemon's log output in this terminal. Default: print the recent
 * lines and return — the CLI exits on its own, no ^C. `follow` opts back
 * into streaming (`tail -F`: waits for files not yet written, survives the
 * documented `: > daemon.log` truncation) until Ctrl-C. Only daemon.log by
 * default; `err` adds daemon.err.log, where launchd sends stderr ([proxy]
 * lines, [daemon] task failures).
 */
export function showLogs(deps: ShowLogsDeps = {}): LifecycleResult {
  const logsDir = deps.logsDir ?? path.join(getConfigDir(), 'logs');
  if (!fs.existsSync(logsDir)) {
    return { ok: false, message: `${logsDir} not found — run \`evcc daemon install\` first.` };
  }
  const wanted = deps.err ? [DAEMON_LOG_FILE, DAEMON_ERR_LOG_FILE] : [DAEMON_LOG_FILE];
  const files = wanted
    .map((name) => path.join(logsDir, name))
    .filter((file) => fs.existsSync(file));
  if (files.length === 0) {
    return { ok: false, message: `no log files in ${logsDir} yet — the daemon has not started.` };
  }
  const tailArgs = [...(deps.follow ? ['-F'] : []), '-n', String(deps.lines ?? 50), ...files];
  const exec = deps.exec ?? defaultExec;
  // stdio inherited: tail's output IS this process's output. Print-and-exit
  // returns here; --follow stays until Ctrl-C (the foreground group's SIGINT
  // reaches both processes).
  const result = exec(['/usr/bin/tail', ...tailArgs], { inherit: true });
  if (result.status !== 0 && result.status !== null) {
    return { ok: false, message: `showing logs failed: tail exited ${result.status}` };
  }
  return { ok: true, message: '' };
}

/**
 * A daemon-level flag placed before a lifecycle subcommand — the positional
 * parse gives it to the parent, whose action never runs when a subcommand is
 * present, so it would otherwise be silently dropped (e.g. `daemon --dry-run
 * uninstall` running a REAL uninstall). Refuse instead of guessing.
 */
export function strayParentFlagProblem(opts: {
  once?: boolean;
  dryRun?: boolean;
  debug?: boolean;
  bkgd?: boolean;
}): string | null {
  const stray = [
    ...(opts.once === true ? ['--once'] : []),
    ...(opts.dryRun === true ? ['--dry-run'] : []),
    ...(opts.debug === true ? ['--debug'] : []),
    ...(opts.bkgd === true ? ['--bkgd'] : []),
  ];
  if (stray.length === 0) return null;
  return (
    `${stray.join(', ')} belongs to the daemon command but was placed before a ` +
    'lifecycle subcommand — put options after it (e.g. `daemon install --dry-run`)'
  );
}

/** Run scripts/{install,uninstall}-daemon.sh with optional --dry-run passthrough. */
export function runDaemonScript(
  script: 'install' | 'uninstall',
  dryRun: boolean,
  deps: LifecycleDeps = {}
): LifecycleResult {
  const exec = deps.exec ?? defaultExec;
  const scriptPath = path.join(deps.scriptDir ?? SCRIPTS_DIR, `${script}-daemon.sh`);
  if (!fs.existsSync(scriptPath)) {
    return { ok: false, message: `${scriptPath} not found (running outside the repo checkout?)` };
  }
  const result = exec(['/bin/bash', scriptPath, ...(dryRun ? ['--dry-run'] : [])], {
    inherit: true,
  });
  if (result.status !== 0) {
    return { ok: false, message: `${script}-daemon.sh exited with status ${result.status}` };
  }
  // The script printed its own output; nothing left to report.
  return { ok: true, message: '' };
}
