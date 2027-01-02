/**
 * Proxy security smoke test.
 *
 * Builds a temp venv from python/requirements.txt (cached in the OS tmpdir so
 * only the first run pays pip -- and so the pin in that file is exactly what
 * gets installed), boots the real Flask proxy on a non-default port, and
 * asserts the proxy contract end to end:
 *
 *  - /health answers 200 without a token and without gateway_id
 *  - protected routes reject missing and wrong tokens (401 naming the token),
 *    including the /shutdown route whose with-token test must not be the only
 *    thing guarding it
 *  - a correct token without /auth falls through to require_client, proving
 *    the decorator order
 *  - the proxy refuses to boot without FRANKLIN_PROXY_TOKEN
 *  - the proxy refuses a non-loopback FRANKLIN_PROXY_HOST
 *  - /shutdown replies 200 and the process exits with code 0 (no os._exit)
 *
 * Accepting a correct token is asserted on /shutdown (200) and on the
 * decorator-order case (token gate passes, next layer answers). A data route
 * completing with a correct token needs a Franklin session cookie and lives in
 * tests/live/franklin-live.test.ts behind RUN_LIVE_TESTS=1.
 *
 * No FranklinWH credentials are used: /auth is never called. Skips when
 * python3 is unavailable; the first run on a new machine needs network for pip.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROXY_SCRIPT = path.join(PROJECT_ROOT, 'python/franklin_proxy.py');
const VENV_DIR = path.join(os.tmpdir(), 'ecc-proxy-smoke-venv');
const VENV_PYTHON = path.join(VENV_DIR, 'bin/python');
const PROXY_PORT = 3401; // non-default: a live session on 3001 must be untouched
const TOKEN = 'smoke-test-token';
const BASE = `http://127.0.0.1:${PROXY_PORT}`;

function pythonAvailable(): boolean {
  return spawnSync('python3', ['--version'], { stdio: 'ignore' }).status === 0;
}

/** Create the cached venv from requirements.txt; only the first run downloads. */
function ensureVenv(): void {
  if (!existsSync(VENV_PYTHON)) {
    const created = spawnSync('python3', ['-m', 'venv', VENV_DIR], { encoding: 'utf8' });
    if (created.status !== 0) {
      throw new Error(`python3 -m venv failed:\n${created.stderr ?? ''}`);
    }
  }
  // The first run downloads every wheel, and a transient network failure is
  // not worth failing the suite over -- one retry, with pip's output captured
  // (stdio inherit would vanish into vitest's report and leave only this
  // message to debug from).
  let installed = pipInstall();
  if (installed.status !== 0) installed = pipInstall();
  if (installed.status !== 0) {
    throw new Error(
      `pip install -r python/requirements.txt failed:\n${installed.stdout ?? ''}${installed.stderr ?? ''}`
    );
  }
}

function pipInstall() {
  return spawnSync(
    VENV_PYTHON,
    ['-m', 'pip', 'install', '-q', '-r', path.join(PROJECT_ROOT, 'python/requirements.txt')],
    { encoding: 'utf8', timeout: 300_000 }
  );
}

interface SpawnedProxy {
  child: ChildProcess;
  stderr: () => string;
}

function spawnProxy(env: Record<string, string | undefined>): SpawnedProxy {
  let stderr = '';
  const childEnv: Record<string, string | undefined> = { ...process.env };
  for (const [key, value] of Object.entries(env)) {
    // undefined deletes: the refusal tests must not inherit a token the
    // developer happens to have exported in their shell.
    if (value === undefined) delete childEnv[key];
    else childEnv[key] = value;
  }
  const child = spawn(VENV_PYTHON, [PROXY_SCRIPT], {
    env: childEnv as Record<string, string>,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr?.on('data', (data: Buffer) => {
    stderr += data.toString();
  });
  return { child, stderr: () => stderr };
}

async function waitForExit(child: ChildProcess, ms: number): Promise<number | null> {
  if (child.exitCode !== null) return child.exitCode;
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(child.exitCode), ms);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

async function waitUntil(check: () => boolean, ms: number, what: string): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const suite = pythonAvailable() ? describe : describe.skip;

suite('proxy security smoke', () => {
  let proxy: SpawnedProxy | null = null;

  beforeAll(async () => {
    ensureVenv();
    proxy = spawnProxy({
      FRANKLIN_PROXY_TOKEN: TOKEN,
      FRANKLIN_PROXY_PORT: String(PROXY_PORT),
    });
    await waitUntil(
      () => (proxy?.stderr() ?? '').includes('Running on'),
      30_000,
      'proxy to report Running on'
    );
  }, 240_000);

  afterAll(async () => {
    if (proxy?.child.exitCode === null) {
      proxy.child.kill('SIGKILL');
      await waitForExit(proxy.child, 5_000);
    }
  });

  it('serves /health without a token and without gateway_id', async () => {
    const res = await fetch(`${BASE}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe('ok');
    // The site id is account data no caller uses.
    expect(body).not.toHaveProperty('gateway_id');
  }, 15_000);

  it('rejects a protected route with no token, naming the token', async () => {
    const res = await fetch(`${BASE}/mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'self_consumption' }),
    });
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toContain('X-Proxy-Token');
  }, 15_000);

  it('rejects a wrong token the same way', async () => {
    const res = await fetch(`${BASE}/mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Proxy-Token': 'wrong' },
      body: JSON.stringify({ mode: 'self_consumption' }),
    });
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toContain('X-Proxy-Token');
  }, 15_000);

  // Each route carries @require_token individually, so a forgotten decorator
  // would only surface on that route. /mode already covers the write path;
  // these pin the read path and -- more importantly -- /shutdown, whose
  // with-token test below would still pass if the guard were dropped.

  it('rejects GET /soc with no token', async () => {
    const res = await fetch(`${BASE}/soc`);
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toContain('X-Proxy-Token');
  }, 15_000);

  it('rejects GET /history/electric with no token', async () => {
    const res = await fetch(`${BASE}/history/electric?startDate=2026-01-01`);
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toContain('X-Proxy-Token');
  }, 15_000);

  it('rejects POST /shutdown with no token, leaving the proxy running', async () => {
    const res = await fetch(`${BASE}/shutdown`, { method: 'POST' });
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toContain('X-Proxy-Token');
    // A leaked shutdown would kill the shared proxy and take the rest of
    // the suite (decorator order, then the real shutdown) down with it.
    expect(proxy!.child.exitCode).toBeNull();
  }, 15_000);

  it('checks the token before require_client (decorator order)', async () => {
    // With the right token but no /auth, the answer must be require_client's
    // message, not the token's -- an unauthenticated caller learns nothing and
    // an authorized one reaches the next layer.
    const res = await fetch(`${BASE}/soc`, { headers: { 'X-Proxy-Token': TOKEN } });
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toContain('Not authenticated');
  }, 15_000);

  it('suppresses retried upstream failures and network failures', () => {
    // Both live NoneType signatures (subscriptable / container) are the same
    // upstream null-data condition; httpx timeouts were retried by run_read
    // too; network failures (ConnectError/ReadError) have no local remedy.
    // Anything else keeps its traceback.
    const result = spawnSync(
      VENV_PYTHON,
      [
        '-c',
        [
          "import sys; sys.path.insert(0, 'python')",
          'import franklin_proxy as m',
          `assert m._known_flaky_upstream(TypeError("'NoneType' object is not subscriptable"))`,
          `assert m._known_flaky_upstream(TypeError("argument of type 'NoneType' object is not a container or iterable"))`,
          `assert not m._known_flaky_upstream(TypeError('some other problem'))`,
          `assert not m._known_flaky_upstream(ValueError("'NoneType' object is not subscriptable"))`,
          `assert m._is_retried_transient(m.httpx.ReadTimeout('timed out'))`,
          `assert m._is_retried_transient(m.httpx.ConnectTimeout('connect'))`,
          `assert m._is_retried_transient(m.httpx.PoolTimeout('pool'))`,
          `assert not m._is_retried_transient(ValueError('boom'))`,
          `assert not m._is_retried_transient(TypeError('some other problem'))`,
          `assert m._is_network_failure(m.httpx.ConnectError('[Errno 8] nodename nor servname provided, or not known'))`,
          `assert m._is_network_failure(m.httpx.ReadError('no message'))`,
          `assert not m._is_network_failure(m.httpx.ReadTimeout('timed out'))`,
          `assert not m._is_network_failure(ValueError('boom'))`,
          `print('ok')`,
        ].join('\n'),
      ],
      { encoding: 'utf8', cwd: PROJECT_ROOT, env: { ...process.env, FRANKLIN_PROXY_TOKEN: 'import-only' } }
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('ok');
  });

  it('prints one compact line instead of a traceback for network failures', () => {
    // Live incident: a Wi-Fi outage made every Franklin call raise
    // httpx.ConnectError, and handle_franklin_errors answered each with a
    // ~40-frame traceback forwarded into daemon.log ([proxy] ...). The
    // handler must emit the compact "gave up" line for those — prefixed
    // ERROR: so it reads as a failure in plain log files — while
    // unexpected errors keep their traceback.
    const script = [
      "import sys, io, contextlib; sys.path.insert(0, 'python')",
      'import franklin_proxy as m',
      '@m.handle_franklin_errors',
      'def net():',
      "    raise m.httpx.ConnectError('[Errno 8] nodename nor servname provided, or not known')",
      'buf = io.StringIO()',
      'with m.app.app_context():',
      '    with contextlib.redirect_stderr(buf):',
      '        out = net()',
      // Direct call skips Flask's route dispatch, which is what unwraps the
      // (response, status) tuple the handler returns.
      '        resp, status = out if isinstance(out, tuple) else (out, out.status_code)',
      'assert status == 500, status',
      "assert resp.get_json()['details'].startswith('[Errno 8]'), resp.get_json()",
      'err = buf.getvalue()',
      "assert 'ERROR: franklinwh gave up' in err, err",
      "assert 'network failure, no local action' in err, err",
      "assert 'Traceback' not in err, err",
      // ConnectTimeout (Wi-Fi outage, TCP connect never completes) is a
      // retried-transient timeout: same compact ERROR line, timeout reason.
      // Empty message mirrors how httpx raises it live ("no message").
      '@m.handle_franklin_errors',
      'def timed():',
      "    raise m.httpx.ConnectTimeout('')",
      'buf2 = io.StringIO()',
      'with m.app.app_context():',
      '    with contextlib.redirect_stderr(buf2):',
      '        out2 = timed()',
      '        resp2, status2 = out2 if isinstance(out2, tuple) else (out2, out2.status_code)',
      'assert status2 == 500, status2',
      "assert resp2.get_json()['details'] == 'ConnectTimeout', resp2.get_json()",
      'err2 = buf2.getvalue()',
      "assert 'ERROR: franklinwh gave up: ConnectTimeout: no message' in err2, err2",
      "assert 'upstream timeout, already retried' in err2, err2",
      "assert 'Traceback' not in err2, err2",
      '@m.handle_franklin_errors',
      'def bug():',
      "    raise ValueError('boom')",
      'buf3 = io.StringIO()',
      'with m.app.app_context():',
      '    with contextlib.redirect_stderr(buf3):',
      '        out3 = bug()',
      '        resp3, status3 = out3 if isinstance(out3, tuple) else (out3, out3.status_code)',
      'assert status3 == 500, status3',
      "assert 'Traceback' in buf3.getvalue(), buf3.getvalue()",
      "assert 'ERROR: franklinwh gave up' not in buf3.getvalue(), buf3.getvalue()",
      "print('ok')",
    ].join('\n');
    const result = spawnSync(
      VENV_PYTHON,
      ['-c', script],
      { encoding: 'utf8', cwd: PROJECT_ROOT, env: { ...process.env, FRANKLIN_PROXY_TOKEN: 'import-only' } }
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('ok');
  });

  it('serves /history/electric with an unwrapped envelope and validates startDate', () => {
    // In-process (Flask test client): fake the authenticated client so the
    // route's own contract is pinned — token gate, type=3 + startDate passthrough,
    // result unwrapped as-is, format 400s, and a vendor error code surfaced
    // loudly instead of as a silent empty month.
    const script = [
      "import sys; sys.path.insert(0, 'python')",
      'import franklin_proxy as m',
      'class FakeClient:',
      "    url_base = 'https://example.invalid/'",
      '    def __init__(self): self.calls = []',
      '    async def _get(self, url, params=None):',
      '        self.calls.append((url, params))',
      "        return {'code': 200, 'message': None, 'result': {",
      "            'deviceTimeArray': ['2026-01-01', '2026-01-02'],",
      "            'kwhSuArray': [1.5, None], 'kwhUtiInArray': [2.5, None],",
      "            'kwhUtiOutArray': [3.5, None], 'kwhFhpChgArray': [4.5, None],",
      "            'kwhFhpDiArray': [5.5, None], 'kwhLoadArray': [6.5, None]}}",
      'class BadClient(FakeClient):',
      "    async def _get(self, url, params=None):",
      "        return {'code': 500, 'message': 'busy'}",
      'fake = FakeClient()',
      'm._client = fake',
      'c = m.app.test_client()',
      "hdr = {'X-Proxy-Token': m._PROXY_TOKEN}",
      "r0 = c.get('/history/electric?startDate=2026-01-01')",
      'assert r0.status_code == 401, r0.status_code',
      "r1 = c.get('/history/electric?startDate=2026-01-01', headers=hdr)",
      'assert r1.status_code == 200, r1.status_code',
      'body = r1.get_json()',
      "assert body['deviceTimeArray'] == ['2026-01-01', '2026-01-02'], body",
      "assert fake.calls[-1][1] == {'type': '3', 'startDate': '2026-01-01'}, fake.calls",
      "r2 = c.get('/history/electric?startDate=01-01-2026', headers=hdr)",
      'assert r2.status_code == 400, r2.status_code',
      "r3 = c.get('/history/electric', headers=hdr)",
      'assert r3.status_code == 400, r3.status_code',
      'm._client = BadClient()',
      "r4 = c.get('/history/electric?startDate=2026-01-01', headers=hdr)",
      'assert r4.status_code == 500, r4.status_code',
      "\"assert 'electric history failed' in r4.get_json()['details'], r4.get_json()\"",
      "print('ok')",
    ].join('\n');
    const result = spawnSync(VENV_PYTHON, ['-c', script], {
      encoding: 'utf8',
      cwd: PROJECT_ROOT,
      env: { ...process.env, FRANKLIN_PROXY_TOKEN: 'import-only' },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('ok');
  });

  it('refuses to boot without FRANKLIN_PROXY_TOKEN', async () => {
    const child = spawnProxy({ FRANKLIN_PROXY_TOKEN: undefined, FRANKLIN_PROXY_PORT: '3402' });
    const code = await waitForExit(child.child, 15_000);
    expect(code).not.toBe(0);
    expect(child.stderr()).toContain('FRANKLIN_PROXY_TOKEN is not set');
  }, 20_000);

  it('refuses a non-loopback bind', async () => {
    const child = spawnProxy({
      FRANKLIN_PROXY_TOKEN: TOKEN,
      FRANKLIN_PROXY_PORT: '3402',
      FRANKLIN_PROXY_HOST: '0.0.0.0',
    });
    const code = await waitForExit(child.child, 15_000);
    expect(code).not.toBe(0);
    expect(child.stderr()).toContain('Refusing to bind');
  }, 20_000);

  it('shuts down on /shutdown with a clean exit code, not os._exit', async () => {
    // Last on purpose: it stops the proxy the suite boots.
    const res = await fetch(`${BASE}/shutdown`, {
      method: 'POST',
      headers: { 'X-Proxy-Token': TOKEN },
    });
    expect(res.status).toBe(200);
    // stopProxy() sends its own SIGTERM immediately after this response,
    // racing the route's deferred one — seen live as 202
    // "Exception ignored on threading shutdown" tracebacks in daemon.log.
    // The handler must disarm after the first signal so the repeat is a
    // no-op: exit stays 0 and stderr stays free of both markers.
    proxy!.child.kill('SIGTERM');
    const code = await waitForExit(proxy!.child, 10_000);
    expect(code).toBe(0);
    // A hard kill or crash would leave a mark in stderr.
    expect(proxy!.stderr()).not.toContain('Traceback');
    expect(proxy!.stderr()).not.toContain('Exception ignored');
  }, 20_000);
});
