/**
 * Step 5b charging-span derivation: event pairing edge cases (unclosed,
 * orphan, duplicate, zero-length) and interval energy slicing (inclusive
 * boundaries, sample-count floors, meter resets). Pure — no db, no clock.
 */
import { describe, expect, it } from 'vitest';
import { deriveChargingSpans, intervalEnergyKwh } from '../../src/api/charging.js';

const T0 = Date.UTC(2026, 10, 10, 0, 0, 0);
const MIN = 60_000;

function events(...pairs: Array<['charging_start' | 'charging_stop', number]>) {
  return pairs.map(([kind, atMin]) => ({ kind, tsMs: T0 + atMin * MIN }));
}

describe('deriveChargingSpans', () => {
  it('pairs two episodes in ts order', () => {
    const spans = deriveChargingSpans(
      events(['charging_start', 10], ['charging_stop', 25], ['charging_start', 40], ['charging_stop', 55]),
      T0 + 60 * MIN
    );
    expect(spans).toEqual([
      { startTsMs: T0 + 10 * MIN, endTsMs: T0 + 25 * MIN, energyKwh: null },
      { startTsMs: T0 + 40 * MIN, endTsMs: T0 + 55 * MIN, energyKwh: null },
    ]);
  });

  it('clamps an unclosed start to the session edge (unplug or now)', () => {
    const spans = deriveChargingSpans(events(['charging_start', 10]), T0 + 60 * MIN);
    expect(spans).toEqual([{ startTsMs: T0 + 10 * MIN, endTsMs: T0 + 60 * MIN, energyKwh: null }]);
  });

  it('ignores an orphan stop and a duplicate start (first start wins)', () => {
    const spans = deriveChargingSpans(
      events(['charging_stop', 5], ['charging_start', 10], ['charging_start', 15], ['charging_stop', 25]),
      T0 + 60 * MIN
    );
    expect(spans).toEqual([{ startTsMs: T0 + 10 * MIN, endTsMs: T0 + 25 * MIN, energyKwh: null }]);
  });

  it('drops zero-length spans and returns [] with no events', () => {
    expect(deriveChargingSpans(events(['charging_start', 10], ['charging_stop', 10]), T0 + 60 * MIN)).toEqual([]);
    expect(deriveChargingSpans([], T0 + 60 * MIN)).toEqual([]);
  });
});

describe('intervalEnergyKwh', () => {
  const samples = [
    { tsMs: T0, kwh: 0 },
    { tsMs: T0 + 10 * MIN, kwh: 2 },
    { tsMs: T0 + 20 * MIN, kwh: 5 },
    { tsMs: T0 + 30 * MIN, kwh: 6 },
  ];

  it('sums over inclusive boundaries so adjacent spans avoid double-counting', () => {
    expect(intervalEnergyKwh(samples, T0, T0 + 20 * MIN)).toBe(5);
    expect(intervalEnergyKwh(samples, T0 + 20 * MIN, T0 + 30 * MIN)).toBe(1);
    expect(intervalEnergyKwh(samples, T0, T0 + 30 * MIN)).toBe(6);
  });

  it('returns null with an empty window and 0 with a single sample', () => {
    expect(intervalEnergyKwh(samples, T0 + 25 * MIN, T0 + 35 * MIN)).toBe(0); // one sample: observed, no change
    expect(intervalEnergyKwh(samples, T0 + 31 * MIN, T0 + 35 * MIN)).toBeNull();
    expect(intervalEnergyKwh([], T0, T0 + 30 * MIN)).toBeNull();
  });

  it('drops a meter reset instead of counting it as negative energy', () => {
    const reset = [
      { tsMs: T0, kwh: 1 },
      { tsMs: T0 + 10 * MIN, kwh: 4 },
      { tsMs: T0 + 20 * MIN, kwh: 1 }, // reset → contributes 0
      { tsMs: T0 + 30 * MIN, kwh: 3 },
    ];
    expect(intervalEnergyKwh(reset, T0, T0 + 30 * MIN)).toBe(5);
  });
});