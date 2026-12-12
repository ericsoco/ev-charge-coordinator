import { describe, expect, it } from 'vitest';
import type { ApiMessage } from '../src/lib/api';
import {
  countNew,
  mergeDurable,
  mergeRows,
  newestId,
  oldestId,
} from '../src/pages/messagesList';

const row = (id: number, tsMs = id * 1000): ApiMessage => ({
  id,
  tsMs,
  type: 'test',
  title: `t${id}`,
  body: `b${id}`,
});

describe('mergeDurable', () => {
  it('appends older pages after the current rows, newest first', () => {
    const merged = mergeDurable([row(3), row(2)], [row(1)]);
    expect(merged.map((r) => r.id)).toEqual([3, 2, 1]);
  });

  it('merges newer pages, deduped by id with incoming winning', () => {
    const merged = mergeDurable([row(3), row(2)], [row(5), row(4), { ...row(2), body: 'fresh' }]);
    expect(merged.map((r) => r.id)).toEqual([5, 4, 3, 2]);
    expect(merged.find((r) => r.id === 2)!.body).toBe('fresh');
  });

  it('tolerates empty inputs', () => {
    expect(mergeDurable([], [])).toEqual([]);
    expect(mergeDurable([], [row(1)])).toEqual([row(1)]);
  });
});

describe('mergeRows', () => {
  it('interleaves session test rows by timestamp', () => {
    const durable = [row(3, 3000), row(1, 1000)];
    const test = [row(-2, 2500), row(-3, 500)];
    expect(mergeRows(durable, test).map((r) => r.id)).toEqual([3, -2, 1, -3]);
  });

  it('keeps source order for equal timestamps (stable sort)', () => {
    const durable = [row(2, 1000), row(1, 1000)];
    expect(mergeRows(durable, [row(-1, 1000)]).map((r) => r.id)).toEqual([2, 1, -1]);
  });
});

describe('cursors + countNew', () => {
  it('derives the before/after cursors', () => {
    expect(oldestId([])).toBeNull();
    expect(newestId([])).toBeNull();
    const rows = [row(5), row(3), row(1)];
    expect(newestId(rows)).toBe(5);
    expect(oldestId(rows)).toBe(1);
  });

  it('counts only rows not present before — the pill count', () => {
    const before = [row(2), row(1)];
    const after = [row(4), row(3), row(2), row(1)];
    expect(countNew(before, after)).toBe(2);
    expect(countNew(after, after)).toBe(0);
    expect(countNew(before, [])).toBe(0);
  });
});