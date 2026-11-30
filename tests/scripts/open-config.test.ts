/**
 * scripts/open-config.mjs — the `npm run config:open` / `daemon-config:open`
 * launcher. Spawned for real (the store-report.test.ts pattern) against
 * recorder "editors" that capture the file they were asked to open, so the
 * suite pins path resolution (ECC_CONFIG_DIR honored, the same path the app
 * uses), the editor-selection chain, and the never-create behavior without
 * opening a real app.
 */
import { spawnSync } from 'child_process';
import { afterAll, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'node:url';
import { getConfigDir } from '../../src/utils/credentials.js';

const SCRIPT = fileURLToPath(new URL('../../scripts/open-config.mjs', import.meta.url));

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecc-open-cfg-'));
  dirs.push(dir);
  return dir;
}

interface RunResult {
  status: number | null;
  output: string;
  /** Args the $VISUAL recorder received. */
  openedA: string[];
  /** Args the $EDITOR recorder received. */
  openedB: string[];
}

interface Rig {
  dir: string;
  editorA: string;
  editorB: string;
  run(args: string[], envEdits?: Record<string, string | null>): RunResult;
}

/** A script run with two recorder editors; null in envEdits deletes a var. */
function makeRig(): Rig {
  const dir = tmpDir();
  const recA = path.join(dir, 'editor-a.mjs');
  const recB = path.join(dir, 'editor-b.mjs');
  const outA = path.join(dir, 'opened-a.txt');
  const outB = path.join(dir, 'opened-b.txt');
  fs.writeFileSync(recA, recorderSource(outA));
  fs.writeFileSync(recB, recorderSource(outB));
  const editorA = `node '${recA}'`;
  const editorB = `node '${recB}'`;
  return {
    dir,
    editorA,
    editorB,
    run(args, envEdits = {}) {
      // Each run records only its own invocation.
      fs.rmSync(outA, { force: true });
      fs.rmSync(outB, { force: true });
      const env: Record<string, string | undefined> = { ...process.env };
      delete env.VISUAL;
      env.EDITOR = editorA;
      for (const [key, value] of Object.entries(envEdits)) {
        if (value === null) delete env[key];
        else env[key] = value;
      }
      const result = spawnSync(process.execPath, [SCRIPT, ...args], {
        encoding: 'utf8',
        env,
      });
      return {
        status: result.status,
        output: (result.stdout ?? '') + (result.stderr ?? ''),
        openedA: readLines(path.join(dir, 'opened-a.txt')),
        openedB: readLines(path.join(dir, 'opened-b.txt')),
      };
    },
  };
}

function recorderSource(outFile: string): string {
  return (
    `import * as fs from 'node:fs';\n` +
    `fs.appendFileSync(${JSON.stringify(outFile)}, process.argv.slice(2).join('\\n') + '\\n');\n`
  );
}

function readLines(file: string): string[] {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.length > 0);
}

describe('scripts/open-config.mjs', () => {
  it('opens config.json under ECC_CONFIG_DIR, without creating it', () => {
    const rig = makeRig();
    const cfg = tmpDir();
    const r = rig.run(['config'], { ECC_CONFIG_DIR: cfg });

    expect(r.status).toBe(0);
    expect(r.openedA).toEqual([path.join(cfg, 'config.json')]);
    expect(r.output).toContain('config.json does not exist yet');
    expect(fs.existsSync(path.join(cfg, 'config.json'))).toBe(false);
  });

  it('opens daemon-config.json; missing note points at first daemon start', () => {
    const rig = makeRig();
    const cfg = tmpDir();
    const r = rig.run(['daemon-config'], { ECC_CONFIG_DIR: cfg });

    expect(r.status).toBe(0);
    expect(r.openedA).toEqual([path.join(cfg, 'daemon-config.json')]);
    expect(r.output).toContain('daemon-config.json does not exist yet');
    expect(r.output).toContain('`evcc daemon`');
  });

  it('resolves the same paths the app uses (drift pin vs getConfigDir)', () => {
    const rig = makeRig();
    // Inherited vitest env: ECC_CONFIG_DIR is set for every suite, so
    // getConfigDir() and the script must agree exactly.
    expect(rig.run(['config']).openedA).toEqual([path.join(getConfigDir(), 'config.json')]);
    expect(rig.run(['daemon-config']).openedA).toEqual([
      path.join(getConfigDir(), 'daemon-config.json'),
    ]);
  });

  it('an existing file opens without the missing note', () => {
    const rig = makeRig();
    const cfg = tmpDir();
    fs.writeFileSync(path.join(cfg, 'config.json'), '{}\n');
    const r = rig.run(['config'], { ECC_CONFIG_DIR: cfg });

    expect(r.status).toBe(0);
    expect(r.openedA).toEqual([path.join(cfg, 'config.json')]);
    expect(r.output).not.toContain('does not exist yet');
  });

  it('defaults to ~/.ev-charge-coordinator when ECC_CONFIG_DIR is unset', () => {
    const rig = makeRig();
    const r = rig.run(['config'], { ECC_CONFIG_DIR: null });

    expect(r.openedA).toEqual([
      path.join(os.homedir(), '.ev-charge-coordinator', 'config.json'),
    ]);
  });

  it('$VISUAL wins over $EDITOR', () => {
    const rig = makeRig();
    const cfg = tmpDir();
    const r = rig.run(['config'], { ECC_CONFIG_DIR: cfg, VISUAL: rig.editorB });

    expect(r.openedB).toEqual([path.join(cfg, 'config.json')]);
    expect(r.openedA).toEqual([]);
  });

  it('paths with spaces survive the editor shell-quoting', () => {
    const rig = makeRig();
    const cfg = path.join(rig.dir, 'cfg dir with spaces');
    fs.mkdirSync(cfg);
    const r = rig.run(['config'], { ECC_CONFIG_DIR: cfg });

    expect(r.status).toBe(0);
    expect(r.openedA).toEqual([path.join(cfg, 'config.json')]);
  });

  it('rejects a missing or unknown target with usage + exit 2', () => {
    const rig = makeRig();
    for (const args of [[], ['nope']]) {
      const r = rig.run(args);
      expect(r.status).toBe(2);
      expect(r.output).toContain('Usage: node scripts/open-config.mjs <config | daemon-config>');
      expect(r.openedA).toEqual([]);
      expect(r.openedB).toEqual([]);
    }
  });
});