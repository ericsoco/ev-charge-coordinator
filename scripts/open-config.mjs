#!/usr/bin/env node
/**
 * Open a hand-editable config file in the default editor — the `npm run
 * config:open` / `npm run daemon-config:open` convenience.
 *
 *   node scripts/open-config.mjs config         <config dir>/config.json
 *   node scripts/open-config.mjs daemon-config  <config dir>/daemon-config.json
 *
 * Opens $VISUAL / $EDITOR (shell-interpreted, like git), falling back to the
 * platform's default text editor. Never creates or edits the file itself: an
 * absent file is reported with a hint, then opened as an empty buffer.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

// Mirrors getConfigDir() in src/utils/credentials.ts, resolved here so this
// convenience needs no `npm run build` first. ECC_CONFIG_DIR is honored for
// the same reason it exists there (redirecting away from the real config dir).
const configDir = process.env.ECC_CONFIG_DIR
  ? path.resolve(process.env.ECC_CONFIG_DIR)
  : path.join(os.homedir(), '.ev-charge-coordinator');

const FILES = {
  config: {
    name: 'config.json',
    missingHint:
      'first run of `charge-from-battery` (or `evcc config --set-*`) creates it; saving valid JSON here works too',
  },
  'daemon-config': {
    name: 'daemon-config.json',
    missingHint:
      'the daemon creates it with defaults on first start (`evcc daemon`); saving valid JSON here works too',
  },
};

const which = process.argv[2];
const entry = FILES[which];
if (!entry) {
  console.error('Usage: node scripts/open-config.mjs <config | daemon-config>');
  process.exit(2);
}

const file = path.join(configDir, entry.name);
if (!fs.existsSync(file)) {
  console.error(`${entry.name} does not exist yet (${file}) — ${entry.missingHint}.`);
}

const result = open(file);
if (result.error) {
  console.error(`Could not run an editor: ${result.error.message}`);
  console.error('Set $EDITOR (or $VISUAL) to your preferred editor.');
  process.exit(1);
}
process.exit(result.status ?? 1);

function open(target) {
  const editor = process.env.VISUAL || process.env.EDITOR;
  if (editor) {
    // Shell-interpreted so `EDITOR='code -w'` works (git's convention); the
    // path is single-quoted so spaces and quotes in it survive.
    return spawnSync(`${editor} ${shellQuote(target)}`, { shell: true, stdio: 'inherit' });
  }
  if (process.platform === 'darwin') return spawnSync('open', ['-t', target], { stdio: 'inherit' });
  if (process.platform === 'win32') {
    return spawnSync('cmd', ['/c', 'start', '', target], { stdio: 'inherit' });
  }
  return spawnSync('xdg-open', [target], { stdio: 'inherit' });
}

function shellQuote(value) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}