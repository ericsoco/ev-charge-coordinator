/**
 * validateNotifierEntries — notifier-owned config parsing (PR #47: the
 * daemon delegates here). The daemon-level behavior (reconcile, template,
 * file paths) is pinned in tests/utils/daemon-config.test.ts.
 */
import { describe, expect, it } from 'vitest';
import {
  cloneNotifiers,
  DEFAULT_NOTIFIERS,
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

  it('keeps push entries bare (routing is code-curated) and parses the ntfy server', () => {
    expect(
      validateNotifierEntries(
        [
          { type: 'ntfy', server: 'https://ntfy.example.com' },
          { type: 'log' },
          { type: 'slack' },
          { type: 'ntfy' },
        ],
        FILE
      )
    ).toEqual({
      value: [
        { type: 'ntfy', server: 'https://ntfy.example.com' },
        { type: 'log' },
        { type: 'slack' },
        { type: 'ntfy' },
      ],
      problems: [],
    });
  });

  const invalids: [string, unknown, RegExp][] = [
    ['a non-array', { type: 'log' }, /must be an array/],
    ['an unknown type', [{ type: 'pigeon' }], /unknown notifier type.*"log".*"ntfy".*"slack"/],
    ['a non-object entry', ['ntfy'], /must be an object with a type/],
    [
      'the removed minPriority knob',
      [{ type: 'ntfy', minPriority: 'high' }],
      /knob removed — delete it; push selection is curated in code/,
    ],
    [
      'the removed priority knob (even beside minPriority)',
      [{ type: 'ntfy', minPriority: 'high', priority: 'high' }],
      /knob removed — delete it; push selection is curated in code/,
    ],
    [
      'the removed priority knob alone',
      [{ type: 'ntfy', priority: 'high' }],
      /knob removed — delete it; push selection is curated in code/,
    ],
    [
      'the removed minPriority knob on slack',
      [{ type: 'slack', minPriority: 'default' }],
      /knob removed — delete it; push selection is curated in code/,
    ],
    [
      'an unknown (typo\u2019d) knob',
      [{ type: 'ntfy', minPrioriy: 'high' }],
      /unknown knob; expected "type" or "server"/,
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
  it('accepts bare and server-only knob sets (other knobs parse in config.ts)', () => {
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
