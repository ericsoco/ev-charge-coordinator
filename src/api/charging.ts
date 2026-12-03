/**
 * Pure derivation for step 5b: charging spans inside a session's band.
 *
 * Inputs are store rows already filtered to the session window (oldest
 * first); the caller supplies the clamp edge (unplug, or now for an open
 * session — the same edge the band itself uses). No db, no clock.
 */
import { monotonicDelta } from '../daemon/sessionAggregates.js';
import type { EventKind } from '../store/types.js';
import type { ChargingSpan } from './types.js';

/**
 * Pair charging_start/charging_stop events into spans. An unclosed start
 * clamps to `clampEndMs` (session edge); an orphan stop is ignored; a
 * duplicate start keeps the first; zero-length spans are dropped.
 */
export function deriveChargingSpans(
  events: ReadonlyArray<{ kind: EventKind; tsMs: number }>,
  clampEndMs: number
): ChargingSpan[] {
  const spans: ChargingSpan[] = [];
  let start: number | null = null;
  for (const event of events) {
    if (event.kind === 'charging_start') {
      if (start === null) start = event.tsMs;
    } else if (start !== null) {
      spans.push({ startTsMs: start, endTsMs: event.tsMs, energyKwh: null });
      start = null;
    }
  }
  if (start !== null) {
    spans.push({ startTsMs: start, endTsMs: clampEndMs, energyKwh: null });
  }
  return spans.filter((span) => span.endTsMs > span.startTsMs);
}

/**
 * Energy added within [from, to] — inclusive on both ends so adjacent
 * spans sum to the session total (a boundary sample is the next span's
 * base, not a counted step). Empty window → null (nothing observed);
 * one sample → 0. Same monotonicDelta over charge_energy_added_kwh as
 * the session-level energyKwh.
 */
export function intervalEnergyKwh(
  samples: ReadonlyArray<{ tsMs: number; kwh: number | null }>,
  from: number,
  to: number
): number | null {
  const values = samples
    .filter((sample) => sample.tsMs >= from && sample.tsMs <= to)
    .map((sample) => sample.kwh)
    .filter((kwh): kwh is number => kwh !== null);
  return monotonicDelta(values);
}