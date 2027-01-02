/**
 * FranklinWH Battery Service
 * 
 * Communicates with the FranklinWH API through the Python proxy server.
 */

import axios, { AxiosInstance } from 'axios';
import { spawn, ChildProcess } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import * as paint from '../utils/color.js';
import { readRuntimeState } from './ProcessManager.js';
import type {
  BatteryService,
  BatteryCredentials,
  BatteryFullStats,
  BatteryCurrentStats,
  BatteryTotals,
  DailyEnergyRow,
} from '../types/battery.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const VENV_FIX = 'python3 -m venv .venv && .venv/bin/pip install -r python/requirements.txt';

/**
 * Where forwarded proxy stderr lines ([proxy] ...) are written.
 *
 * The REPL installs a sink that rewrites its prompt afterwards, so a log line
 * arriving while the user is at the prompt does not land inside the prompt text.
 * Everything else keeps the default: straight to the console.
 */
let proxyLogSink: ((text: string) => void) | null = null;

/** Install (or with null, remove) the sink for forwarded proxy output. */
export function setProxyLogSink(sink: ((text: string) => void) | null): void {
  proxyLogSink = sink;
}

/**
 * Locate a Python interpreter that can run the proxy.
 *
 * Order is deliberate: the project-local .venv first, because that is where
 * `python3 -m venv .venv && .venv/bin/pip install -r python/requirements.txt`
 * puts the dependencies, while a globally installed franklinwh may be missing or
 * a different version. $ECC_PYTHON lets an operator point at an interpreter
 * elsewhere. Plain `python3` is the last resort, and it is also the option that
 * produces the most common failure, which is why hardcoding it was not enough.
 */
function resolvePythonInterpreter(): { command: string; source: string } {
  const venvPython = path.join(__dirname, '../../.venv/bin/python');
  if (fs.existsSync(venvPython)) {
    return { command: venvPython, source: 'the project .venv' };
  }
  const override = process.env.ECC_PYTHON;
  if (override) {
    return { command: override, source: 'ECC_PYTHON' };
  }
  return { command: 'python3', source: 'the system python3' };
}

/**
 * Turn a proxy exit into something the user can act on.
 *
 * The old code reported only `Proxy exited with code 1`, which is useless: the two
 * failures that actually happen -- the port already being taken, and the
 * `franklinwh` package missing -- look identical from the outside. Both are
 * detected from the traceback Flask wrote to stderr, and each carries the exact
 * command that fixes it.
 */
function describeProxyExit(
  code: number | null,
  stderrOutput: string,
  port: number,
  source: string
): string {
  const head = `Proxy exited with code ${code ?? 'unknown'} (using ${source}, port ${port}).`;

  if (/Address already in use|Errno 98|EADDRINUSE/i.test(stderrOutput)) {
    return (
      `${head}\n` +
      `  Port ${port} is already in use by another process.\n` +
      `  Stop it with: lsof -ti tcp:${port} | xargs kill`
    );
  }

  if (/franklinwh/i.test(stderrOutput) && /ModuleNotFoundError|No module named/i.test(stderrOutput)) {
    return `${head}\n  The franklinwh package is missing.\n  Fix: ${VENV_FIX}`;
  }

  if (/No module named ['"]?flask/i.test(stderrOutput)) {
    return `${head}\n  Flask is missing.\n  Fix: ${VENV_FIX}`;
  }

  // Anything else: the traceback tail beats a bare exit code even when it is not
  // one of the cases above.
  const tail = stderrOutput.trim().slice(-400);
  return tail ? `${head}\n  ${tail}` : `${head}\n  The proxy produced no output.`;
}

/**
 * The local proxy could not be brought up.
 *
 * Separates "the Python process never became usable" from a failure the proxy
 * itself reported over HTTP. The CLI needs the difference: when a spawn fails --
 * a port conflict above all -- re-prompting for a password cannot help, so the
 * credential prompt must be skipped rather than asked and answered in vain.
 */
export class ProxyStartupError extends Error {}

/** Remove the ANSI colour codes the Flask dev server emits, so forwarded lines are plain text. */
function stripAnsi(text: string): string {
  return text.replaceAll(String.fromCharCode(27), '').replace(/\[[0-9;]*m/g, '');
}

/**
 * True for forwarded proxy stderr lines that report a failure rather than
 * routine traffic.
 *
 * The proxy prefixes its compact gave-up line with `ERROR:` (every
 * known-failure reason: flaky upstream, retried timeout, network); a Python
 * traceback header or "Exception ignored" is an unexpected error that kept
 * its full output; a Werkzeug request line ending in 4xx/5xx means the
 * route answered with an error status. Request 200s, read-retry attempts,
 * and the startup banner stay routine.
 */
export function isProxyErrorLine(line: string): boolean {
  const text = line.startsWith('[proxy] ') ? line.slice('[proxy] '.length) : line;
  return (
    text.startsWith('ERROR:') ||
    text.startsWith('Traceback (most recent call last)') ||
    text.startsWith('Exception ignored') ||
    // Werkzeug access log: status follows the quoted request line
    // (`"POST /auth HTTP/1.1" 500 -`); the trailing size may be `-` or a
    // byte count, so anchor on the quote, not the line end.
    /"\s[45]\d\d\s/.test(text)
  );
}

/**
 * Paint a forwarded proxy line by severity: failures red, the rest info
 * grey. Colour gates inside paint (non-TTY / NO_COLOR → plain text), so a
 * daemon.log written without a terminal keeps the bytes unchanged — the
 * `ERROR:` marker in the line itself is what carries severity into the
 * log file.
 */
export function paintProxyLine(text: string): string {
  return isProxyErrorLine(text) ? paint.error(text) : paint.info(text);
}

/** True when the failure came with an HTTP response (i.e. from the proxy). */
function hasHttpResponse(error: unknown): error is { response: { status?: number; data?: unknown } } {
  const response = (error as { response?: { status?: number } } | null)?.response;
  return typeof response?.status === 'number';
}

/**
 * Render a proxy HTTP failure as one readable line.
 *
 * The proxy answers errors as JSON -- `{"error": ..., "details": ...}` -- and
 * `details` carries the upstream reason (a franklinwh assertion, a JSON decode
 * failure, a gateway timeout). axios's own message discards all of it: the
 * user-visible symptom of FranklinWH's backend failing was
 * "Request failed with status code 500", with nothing to tell whose fault it
 * was and no --debug flag that would have helped, since --debug only enriches
 * startup failures. Non-HTTP failures (ECONNREFUSED, timeouts) never reach this
 * function; their own messages are already specific.
 */
export function describeProxyHttpError(error: unknown): string {
  if (!hasHttpResponse(error)) {
    return error instanceof Error ? error.message : String(error);
  }
  const status = error.response.status;
  const data = error.response.data;
  let detail = '';
  if (data !== null && typeof data === 'object') {
    const body = data as { error?: unknown; details?: unknown };
    detail = [body.error, body.details]
      .filter((part): part is string => typeof part === 'string' && part.length > 0)
      .join(': ');
  } else if (typeof data === 'string') {
    detail = data.trim().slice(0, 200);
  }
  const fallback = error instanceof Error ? error.message : String(error);
  return detail ? `HTTP ${status} — ${detail}` : `HTTP ${status} — ${fallback}`;
}

/**
 * Turn the proxy's token rejection into actionable guidance.
 *
 * A healthy listener that rejects our token was not started by this CLI, or
 * the recorded token is stale (the proxy was restarted behind our back).
 * Reporting that as a FranklinWH credentials failure would send the user to
 * retype a password that has nothing to do with it -- the same mistake the
 * EADDRINUSE path used to make. Anything that is not that specific 401 passes
 * through untouched.
 */
function upgradeTokenRejection(error: unknown, port: number): unknown {
  if (!axios.isAxiosError(error) || error.response?.status !== 401) return error;
  const body = error.response.data as { error?: unknown } | undefined;
  if (typeof body?.error !== 'string' || !body.error.includes('X-Proxy-Token')) return error;
  return new ProxyStartupError(
    `A proxy is listening on port ${port} but rejected this CLI's token:\n` +
      `  it was not started by this CLI, or its recorded token is stale.\n` +
      `  Stop it with: lsof -ti tcp:${port} | xargs kill`,
    { cause: error }
  );
}

interface FranklinStatsResponse {
  current: {
    solar_production: number;
    generator_production: number;
    generator_enabled: boolean;
    battery_use: number;
    grid_use: number;
    home_load: number;
    battery_soc: number;
    switch_1_load: number;
    switch_2_load: number;
    v2l_use: number;
    grid_status: string;
  };
  totals: {
    battery_charge: number;
    battery_discharge: number;
    grid_import: number;
    grid_export: number;
    solar: number;
    generator: number;
    home_use: number;
    switch_1_use: number;
    switch_2_use: number;
    v2l_export: number;
    v2l_import: number;
  };
}

/**
 * Wire shape of /history/electric's UNWRAPPED result (Franklin type=3):
 * parallel per-day arrays. Field names carry the `Array` suffix on the real
 * wire — verified live 2027-01-01 (the 2026-11-06 spike log recorded them
 * without it; that typo silently emptied the backfill until caught).
 */
interface FranklinHistoryMonth {
  deviceTimeArray?: unknown;
  kwhSuArray?: unknown;
  kwhUtiInArray?: unknown;
  kwhUtiOutArray?: unknown;
  kwhFhpChgArray?: unknown;
  kwhFhpDiArray?: unknown;
  kwhLoadArray?: unknown;
}

/**
 * Parse one deviceTimeArray entry to the day's start, epoch ms. Franklin
 * sends `YYYY-MM-DD` date strings for day buckets (type=3) — those become
 * LOCAL midnight, matching the rollup table's day-row semantics. Epoch
 * seconds/ms and full ISO strings are accepted defensively. Null when the
 * entry cannot be read.
 */
export function parseHistoryDay(entry: unknown): number | null {
  if (typeof entry === 'number' && Number.isFinite(entry)) {
    return entry > 1e11 ? entry : entry * 1000; // ms beyond 1973 / s beyond 1970
  }
  if (typeof entry !== 'string') return null;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(entry.trim());
  if (dateOnly) {
    return new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])).getTime();
  }
  const parsed = Date.parse(entry);
  return Number.isNaN(parsed) ? null : parsed;
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Map one month's payload to day rows. Days whose six metric arrays are all
 * null/absent are dropped (the vendor's empty-history signature); a day with
 * SOME values treats the missing ones as 0. Pure — unit-tested directly.
 *
 * Throws on a shape mismatch instead of degrading to zero rows: a payload
 * with days but NONE of the six metric arrays means the wire names moved
 * again, and silently returning [] hid exactly that once already.
 */
export function mapHistoryMonth(payload: FranklinHistoryMonth | null | undefined): DailyEnergyRow[] {
  if (!payload || !Array.isArray(payload.deviceTimeArray)) return [];
  const column = (values: unknown): unknown[] => (Array.isArray(values) ? values : []);
  const solar = column(payload.kwhSuArray);
  const gridImport = column(payload.kwhUtiInArray);
  const gridExport = column(payload.kwhUtiOutArray);
  const batteryCharge = column(payload.kwhFhpChgArray);
  const batteryDischarge = column(payload.kwhFhpDiArray);
  const homeLoad = column(payload.kwhLoadArray);
  if (
    payload.deviceTimeArray.length > 0 &&
    [solar, gridImport, gridExport, batteryCharge, batteryDischarge, homeLoad].every(
      (values) => values.length === 0
    )
  ) {
    throw new Error(
      'electric history payload has days but none of the six metric arrays ' +
        `(keys seen: ${Object.keys(payload).join(', ')})`
    );
  }

  const rows: DailyEnergyRow[] = [];
  payload.deviceTimeArray.forEach((entry, index) => {
    const dayStartTsMs = parseHistoryDay(entry);
    if (dayStartTsMs === null) return;
    const values = [
      solar[index],
      gridImport[index],
      gridExport[index],
      batteryCharge[index],
      batteryDischarge[index],
      homeLoad[index],
    ];
    if (values.every((value) => value === null || value === undefined)) return; // null-array day
    rows.push({
      dayStartTsMs,
      solar: finite(solar[index]) ?? 0,
      gridImport: finite(gridImport[index]) ?? 0,
      gridExport: finite(gridExport[index]) ?? 0,
      batteryCharge: finite(batteryCharge[index]) ?? 0,
      batteryDischarge: finite(batteryDischarge[index]) ?? 0,
      homeLoad: finite(homeLoad[index]) ?? 0,
    });
  });
  return rows;
}

/** `YYYY-MM-DD` for the LOCAL calendar day containing ts. */
function localIsoDate(ts: number): string {
  const date = new Date(ts);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export class FranklinWHService implements BatteryService {
  private client: AxiosInstance;
  private proxyProcess: ChildProcess | null = null;
  private authenticated = false;
  private proxyPort: number;
  /**
   * Whether *this instance* spawned the proxy.
   *
   * The distinction the old code did not make. `disconnect()` called
   * `stopProxy()` unconditionally, so a one-shot `get-battery-soc` would kill a
   * proxy that a resident `start` owned, and the next command paid a full cold
   * start.
   */
  private ownsProxyProcess = false;
  /** True when we attached to a proxy that someone else started. */
  private attachedToExistingProxy = false;
  /**
   * X-Proxy-Token of the running proxy: minted at spawn, or read from
   * runtime.json at attach. `start` records it so `exit` from another
   * terminal and later attach rounds can present it.
   */
  private proxyToken: string | null = null;
  /**
   * Franklin credentials from initialize(), kept in memory only (never
   * persisted — the keychain remains the sole at-rest store) so reconnect()
   * can re-authenticate a respawned proxy without re-prompting.
   */
  private credentials: BatteryCredentials | null = null;

  constructor(proxyPort = 3001) {
    this.proxyPort = proxyPort;
    this.client = axios.create({
      baseURL: `http://127.0.0.1:${proxyPort}`,
      // The proxy's worst case is three attempts plus retry sleeps, and a
      // queued request also waits its turn behind the proxy's loop lock.
      // At 30s axios could cut it off mid-retry with a timeout error that
      // hides the real upstream failure.
      timeout: 60000,
      headers: {
        'Content-Type': 'application/json'
      }
    });
  }

  getName(): string {
    return 'FranklinWH aPower';
  }

  isAuthenticated(): boolean {
    return this.authenticated;
  }

  /**
   * Start the Python proxy server.
   *
   * Readiness is detected from `Running on`, which Werkzeug prints only after
   * the socket is bound. The script's own "Starting FranklinWH API Proxy" line
   * used to count as well, but it is printed *before* app.run(): a bind failure
   * (EADDRINUSE) happened after it, so the child was declared started, the exit
   * handler stayed silent, and describeProxyExit -- the message that names the
   * port and the command that frees it -- never ran. The user saw a bare HTTP
   * error from whatever already squatted the port instead, and was prompted for
   * a password that was never the problem.
   */
  async startProxy(): Promise<void> {
    if (this.proxyProcess) {
      return; // Already running
    }

    const pythonScript = path.join(__dirname, '../../python/franklin_proxy.py');
    const { command, source } = resolvePythonInterpreter();

    // Mint the shared secret before spawning: the child refuses to boot
    // without it, and every request this instance sends must carry it.
    const token = crypto.randomBytes(32).toString('hex');
    this.proxyToken = token;
    this.client.defaults.headers.common['X-Proxy-Token'] = token;
    
    return new Promise((resolve, reject) => {
      this.proxyProcess = spawn(command, [pythonScript], {
        env: {
          ...process.env,
          FRANKLIN_PROXY_PORT: String(this.proxyPort),
          FRANKLIN_PROXY_TOKEN: token
        },
        stdio: ['ignore', 'pipe', 'pipe']
      });

      let started = false;
      const noteStarted = () => {
        if (started) return;
        started = true;
        // Give it a moment to fully start
        setTimeout(() => resolve(), 500);
      };

      this.proxyProcess.stdout?.on('data', (data: Buffer) => {
        if (data.toString().includes('Running on')) noteStarted();
      });

      // Two jobs, one stream:
      // 1. Keep a bounded tail so a fast failure can explain itself -- Flask
      //    writes startup output and tracebacks to stderr, and without this the
      //    only signal would be a bare exit code or the generic timeout.
      // 2. Once started, forward every line to the console as `[proxy] ...`.
      //    Post-startup stderr used to accumulate in an in-memory buffer that
      //    nothing ever read again: request logs and crash tracebacks were
      //    invisible, unbounded, and gone when the session ended. Startup-era
      //    lines are not forwarded -- the banner is noise, and a pre-bind
      //    traceback belongs to describeProxyExit below.
      const STDERR_TAIL_MAX = 4096;
      let stderrTail = '';
      let partialLine = '';
      this.proxyProcess.stderr?.on('data', (data: Buffer) => {
        const text = data.toString();
        stderrTail = (stderrTail + text).slice(-STDERR_TAIL_MAX);
        partialLine += text;
        const lines = partialLine.split('\n');
        partialLine = lines.pop() ?? '';
        for (const line of lines) {
          if (/Running on|Press CTRL\+C/.test(line)) {
            noteStarted();
            continue;
          }
          if (started && !/WARNING: This is a development server/.test(line)) {
            const clean = stripAnsi(line);
            const formatted = `[proxy] ${clean}`;
            if (proxyLogSink) proxyLogSink(formatted);
            else console.log(paintProxyLine(formatted));
          }
        }
      });

      this.proxyProcess.on('error', (err) => {
        if (!started) {
          reject(new ProxyStartupError(`Failed to start proxy using ${source}: ${err.message}`));
        }
      });

      this.proxyProcess.on('exit', (code) => {
        if (!started) {
          reject(new ProxyStartupError(describeProxyExit(code, stderrTail, this.proxyPort, source)));
        }
        this.proxyProcess = null;
      });

      // Timeout after 10 seconds
      setTimeout(() => {
        if (!started) {
          this.stopProxy();
          const tail = stderrTail.trim().slice(-300);
          reject(
            new ProxyStartupError(
              `Proxy did not start within 10s (using ${source}, port ${this.proxyPort}).\n` +
                (tail ? `  ${tail}\n` : '') +
                `  If the Python dependencies are missing: ${VENV_FIX}`
            )
          );
        }
      }, 10000);
    });
  }

  /**
   * Stop the Python proxy server.
   *
   * Only kills a process this instance spawned. A proxy that was already running
   * when we attached belongs to someone else -- typically a resident `start` --
   * and stopping it here is how a one-shot `get-battery-soc` used to tear down the
   * proxy the user had started.
   */
  async stopProxy(): Promise<void> {
    if (this.attachedToExistingProxy) {
      // Not ours to stop. Clear the local handles so a later attachOrStartProxy()
      // re-checks health rather than assuming a child that never existed.
      this.proxyProcess = null;
      this.attachedToExistingProxy = false;
      this.ownsProxyProcess = false;
      this.authenticated = false;
      return;
    }

    if (!this.proxyProcess) {
      return;
    }

    try {
      await this.client.post('/shutdown');
    } catch {
      // /shutdown replies and then exits via SIGTERM ~0.2s later; if the
      // process wins that race the response is lost and this throws.
      // Expected, not exceptional -- the SIGTERM below, plus the caller's
      // terminateProcess escalation, are what confirm the process is gone.
    }

    this.proxyProcess.kill('SIGTERM');
    this.proxyProcess = null;
    this.ownsProxyProcess = false;
    this.authenticated = false;
    // Only touch the header when this instance set one: test doubles replace
    // the axios client wholesale, and there is nothing to clear on a service
    // that never minted a token.
    if (this.proxyToken !== null) {
      this.proxyToken = null;
      delete this.client.defaults.headers.common['X-Proxy-Token'];
    }
  }

  /**
   * Ensure a proxy is listening, and record whether we are responsible for it.
   *
   * Returns 'spawned' when this instance started the proxy and 'attached' when a
   * healthy one was already running. That distinction is what makes "run
   * get-battery-soc twice and reuse a single proxy" true, and what keeps
   * `disconnect()` from stopping somebody else's process.
   */
  async attachOrStartProxy(): Promise<'spawned' | 'attached'> {
    if (this.proxyProcess) {
      return this.ownsProxyProcess ? 'spawned' : 'attached';
    }

    if (await this.isProxyHealthy()) {
      // Present the recorded token when there is one. When there is not (an
      // orphan, or an older state file), send nothing and let
      // /auth's 401 speak -- initialize() maps it to guidance. The proxy is
      // the judge; a client-side pre-check would just duplicate it.
      const state = readRuntimeState();
      if (state?.token && state.port === this.proxyPort) {
        this.proxyToken = state.token;
        this.client.defaults.headers.common['X-Proxy-Token'] = state.token;
      }
      this.attachedToExistingProxy = true;
      this.ownsProxyProcess = false;
      return 'attached';
    }

    await this.startProxy();
    this.ownsProxyProcess = true;
    this.attachedToExistingProxy = false;
    return 'spawned';
  }

  /** PID of the proxy this instance spawned, or null when it attached to one. */
  get spawnedProxyPid(): number | null {
    return this.ownsProxyProcess && this.proxyProcess?.pid ? this.proxyProcess.pid : null;
  }

  /** The port this service talks to its proxy on (runtime.json records need it). */
  get listeningPort(): number {
    return this.proxyPort;
  }

  /**
   * The running proxy's X-Proxy-Token as this instance knows it, or null.
   *
   * `start` records it in runtime.json next to the PID, which is what lets
   * `exit` from another terminal authenticate its /shutdown and later attach
   * rounds authenticate everything else.
   */
  get sharedToken(): string | null {
    return this.proxyToken;
  }

  /** True when a proxy is running that this instance did not start. */
  get isAttachedProxy(): boolean {
    return this.attachedToExistingProxy;
  }

  /**
   * Check if the proxy is running and healthy.
   */
  async isProxyHealthy(): Promise<boolean> {
    try {
      const response = await this.client.get('/health');
      return response.data.status === 'ok';
    } catch {
      return false;
    }
  }

  async initialize(credentials: BatteryCredentials): Promise<void> {
    this.credentials = credentials;
    // Ensure a proxy is running, and record whether we own it so that
    // disconnect() can leave someone else's proxy running.
    const started = await this.attachOrStartProxy();
    await this.authenticateWithProxy(credentials, started);
  }

  /**
   * Re-establish a broken proxy link: attach or respawn the proxy, then
   * re-authenticate against it.
   *
   * A respawned proxy has no Franklin session of its own — the X-Proxy-Token
   * only authenticates to the local process — so reads stay broken until /auth
   * runs again. The daemon's battery tick reaches this after a failed read (an
   * `exit` in another terminal is the canonical case).
   */
  async reconnect(): Promise<void> {
    if (!this.credentials) {
      throw new Error('Not authenticated with FranklinWH');
    }
    const started = await this.attachOrStartProxy();
    await this.authenticateWithProxy(this.credentials, started);
  }

  /** POST /auth against an already-running proxy; shared by initialize and reconnect. */
  private async authenticateWithProxy(
    credentials: BatteryCredentials,
    started: 'spawned' | 'attached'
  ): Promise<void> {
    // Authenticate with the proxy.
    //
    // The proxy is already running by this point, so a failure here -- a wrong
    // password above all -- used to leak it: the ChildProcess handle was the only
    // reference to the child, and the CLI's error path then discarded the whole
    // service. The orphan kept listening on the port with no runtime.json
    // recording it, so `exit` correctly reported nothing to stop while a stray
    // Python process survived. If *we* started it and authentication fails, the
    // child is of no use to anyone, so stop it before propagating the error.
    try {
      const response = await this.client.post('/auth', {
        username: credentials.username,
        password: credentials.password,
        gateway_id: credentials.gatewayId
      });

      if (!response.data.success) {
        throw new Error(response.data.error || 'Authentication failed');
      }
    } catch (error) {
      if (started === 'spawned') {
        await this.stopProxy();
      }
      throw upgradeTokenRejection(error, this.proxyPort);
    }

    this.authenticated = true;
  }

  /**
   * GET a proxy route, rethrowing HTTP failures as one readable line.
   *
   * The proxy's JSON body carries `details` with the upstream reason; axios's
   * default message ("Request failed with status code 500") drops it, which is
   * how a FranklinWH backend outage reached the user as a bare 500 with no way
   * to tell whose fault it was. The original error stays attached as `cause`.
   *
   * `/auth` deliberately does NOT go through here: the startup path reads the
   * raw response shape (`describeFranklinFailure`) to distinguish a credentials
   * problem from an outage, and wrapping would hide it.
   */
  private async getProxy<T>(url: string): Promise<T> {
    try {
      const response = await this.client.get<T>(url);
      return response.data;
    } catch (error) {
      if (!hasHttpResponse(error)) throw error;
      throw new Error(describeProxyHttpError(error), { cause: error });
    }
  }

  async getStateOfCharge(): Promise<number> {
    if (!this.authenticated) {
      throw new Error('Not authenticated with FranklinWH');
    }

    const data = await this.getProxy<{ battery_soc: number }>('/soc');
    return data.battery_soc;
  }

  async getStats(): Promise<BatteryFullStats> {
    if (!this.authenticated) {
      throw new Error('Not authenticated with FranklinWH');
    }

    const data = await this.getProxy<FranklinStatsResponse>('/stats');

    const current: BatteryCurrentStats = {
      solarProduction: data.current.solar_production,
      generatorProduction: data.current.generator_production,
      generatorEnabled: data.current.generator_enabled,
      batteryUse: data.current.battery_use,
      gridUse: data.current.grid_use,
      homeLoad: data.current.home_load,
      batterySoc: data.current.battery_soc,
      switch1Load: data.current.switch_1_load,
      switch2Load: data.current.switch_2_load,
      v2lUse: data.current.v2l_use,
      gridStatus: data.current.grid_status
    };

    const totals: BatteryTotals = {
      batteryCharge: data.totals.battery_charge,
      batteryDischarge: data.totals.battery_discharge,
      gridImport: data.totals.grid_import,
      gridExport: data.totals.grid_export,
      solar: data.totals.solar,
      generator: data.totals.generator,
      homeUse: data.totals.home_use,
      switch1Use: data.totals.switch_1_use,
      switch2Use: data.totals.switch_2_use,
      v2lExport: data.totals.v2l_export,
      v2lImport: data.totals.v2l_import
    };

    return { current, totals };
  }

  /**
   * Vendor-neutral seam: day-grained kWh history for [fromDate, toDate]
   * (YYYY-MM-DD, inclusive). Franklin's wire quirk lives here — type=3
   * requires `startDate` = the 1st of a month — so the range is chunked
   * internally, one proxy GET per month (~14 GETs for the 400-day horizon).
   */
  async getDailyEnergyHistory(fromDate: string, toDate: string): Promise<DailyEnergyRow[]> {
    if (!this.authenticated) {
      throw new Error('Not authenticated with FranklinWH');
    }
    const fromTs = parseHistoryDay(fromDate);
    const toTs = parseHistoryDay(toDate);
    if (fromTs === null || toTs === null) {
      throw new Error('fromDate/toDate must be YYYY-MM-DD');
    }
    if (toTs < fromTs) return [];

    const rows: DailyEnergyRow[] = [];
    const cursor = new Date(fromTs);
    cursor.setDate(1); // first month chunk starts on the 1st
    while (cursor.getTime() <= toTs) {
      const monthStart = localIsoDate(cursor.getTime());
      const payload = await this.getProxy<FranklinHistoryMonth | null>(
        `/history/electric?startDate=${monthStart}`
      );
      rows.push(
        ...mapHistoryMonth(payload).filter(
          (row) => row.dayStartTsMs >= fromTs && row.dayStartTsMs <= toTs
        )
      );
      cursor.setMonth(cursor.getMonth() + 1);
    }
    return rows;
  }

  async disconnect(): Promise<void> {
    await this.stopProxy();
    this.credentials = null;
  }
}
