/**
 * validateNotifierEntries — notifier-owned config parsing (PR #47: the
 * daemon delegates here). The daemon-level behavior (reconcile, template,
 * file paths) is pinned in tests/utils/daemon-config.test.ts.
 */
import { describe, expect, it } from 'vitest';
import {
  cloneNotifiers,
  DEFAULT_NOTIFIERS,
  migrateLegacyNotifierKnobs,
  validateNotifierEntries,
} from '../../src/notifiers/config.js';
import { NTFY_DEFAULT_SERVER, parseNtfyEntry } from '../../src/notifiers/ntfy.js';

const FILE = '/tmp/daemon-config.json';

describe('validateNotifierEntries', () => {
  it('absent → the log-only default; arrays replace wholesale', () => {
    expect(validateNotifierEntries(undefined, FILE)).toEqual({
      value: [{ type: 'log' }],
      problems: [],
    });
    expect(validateNotifierEntries([], FILE)).toEqual({ value: [], problems: [] });
    expect(validateNotifierEntries([{ type: 'slack' }], FILE)).toEqual({
      value: [{ type: 'slack' }],
      problems: [],
    });
  });

  it('parses minPriority on push entries and keeps plain entries bare', () => {
    expect(
      validateNotifierEntries(
        [
          { type: 'ntfy', minPriority: 'high', server: 'https://ntfy.example.com' },
          { type: 'log' },
          { type: 'slack', minPriority: 'default' },
          { type: 'ntfy' },
        ],
        FILE
      )
    ).toEqual({
      value: [
        { type: 'ntfy', minPriority: 'high', server: 'https://ntfy.example.com' },
        { type: 'log' },
        { type: 'slack', minPriority: 'default' },
        { type: 'ntfy' },
      ],
      problems: [],
    });
  });

  it('accepts the deprecated ntfy `priority` knob as a minPriority alias', () => {
    expect(validateNotifierEntries([{ type: 'ntfy', priority: 'high' }], FILE)).toEqual({
      value: [{ type: 'ntfy', minPriority: 'high' }],
      problems: [],
    });
  });

  const invalids: [string, unknown, RegExp][] = [
    ['a non-array', { type: 'log' }, /must be an array/],
    ['an unknown type', [{ type: 'pigeon' }], /unknown notifier type.*"log".*"ntfy".*"slack"/],
    ['a non-object entry', ['ntfy'], /must be an object with a type/],
    [
      'a bad minPriority',
      [{ type: 'ntfy', minPriority: 'urgent' }],
      /expected "low" or "default" or "high"/,
    ],
    [
      'both minPriority and its deprecated alias',
      [{ type: 'ntfy', minPriority: 'high', priority: 'high' }],
      /deprecated "priority"/,
    ],
    ['a non-URL ntfy server', [{ type: 'ntfy', server: 'ntfy.sh' }], /must be an http\(s\) URL/],
  ];
  for (const [label, raw, pattern] of invalids) {
    it(`rejects ${label} with a null value`, () => {
      const result = validateNotifierEntries(raw, FILE);
      expect(result.value).toBeNull();
      expect(result.problems).toHaveLength(1);
      expect(result.problems[0]).toMatch(pattern);
      expect(result.problems[0]).toContain(FILE);
    });
  }

  it('clones never alias the defaults', () => {
    const first = cloneNotifiers(DEFAULT_NOTIFIERS);
    first.push({ type: 'slack' });
    expect(DEFAULT_NOTIFIERS).toEqual([{ type: 'log' }]);
    expect(cloneNotifiers(DEFAULT_NOTIFIERS)).toEqual([{ type: 'log' }]);
  });
});

describe('parseNtfyEntry', () => {
  it('accepts bare and server-only knob sets (minPriority parses in config.ts)', () => {
    expect(parseNtfyEntry({}, 'w')).toEqual({ entry: { type: 'ntfy' }, problems: [] });
    expect(parseNtfyEntry({ server: NTFY_DEFAULT_SERVER }, 'w')).toEqual({
      entry: { type: 'ntfy', server: NTFY_DEFAULT_SERVER },
      problems: [],
    });
  });

  it('one problem at a time, naming the field', () => {
    const bad = parseNtfyEntry({ server: 'ftp://x' }, 'cfg: notifiers[0]');
    expect(bad.entry).toBeNull();
    expect(bad.problems).toEqual([
      'cfg: notifiers[0].server = "ftp://x" (must be an http(s) URL)',
    ]);
  });
});

describe('migrateLegacyNotifierKnobs', () => {
  it('renames a bare `priority` knob to `minPriority`, preserving key order', () => {
    expect(
      migrateLegacyNotifierKnobs({
        notifiers: [{ type: 'ntfy', priority: 'high', server: 'https://ntfy.example.com' }],
      })
    ).toEqual({
      notifiers: [{ type: 'ntfy', minPriority: 'high', server: 'https://ntfy.example.com' }],
    });
  });

  it('leaves entries alone when minPriority is already set or the knob is absent', () => {
    const parsed = {
      notifiers: [{ type: 'ntfy', minPriority: 'low', priority: 'high' }, { type: 'log' }],
    };
    expect(migrateLegacyNotifierKnobs(parsed)).toBe(parsed);
  });

  it('is a no-op without a notifiers array', () => {
    const parsed = { batterySampleSec: 300 };
    expect(migrateLegacyNotifierKnobs(parsed)).toBe(parsed);
  });
});
