/**
 * shouldPush — the single push-vs-log routing map (push channels gate on it,
 * the log client records everything). Pins the noise-reduction contract:
 * one decision push per plug-in, completion + hand-over + real failures push,
 * re-target churn and transient failures stay in the log.
 */
import { describe, expect, it } from 'vitest';
import { shouldPush } from '../../src/notifiers/routing.js';
import type { NotificationEvent } from '../../src/notifiers/types.js';

const base = { tsMs: 1_000, vehicleId: 'VIN' } as const;

function decision(overrides: Partial<Extract<NotificationEvent, { type: 'decision-made' }>> = {}) {
  return {
    ...base,
    type: 'decision-made' as const,
    sessionId: 7,
    accepted: false,
    dryRun: false,
    reasonCode: 'filter_declined' as const,
    reasonDetail: null,
    targetPercent: null,
    evSocPercent: 40,
    ...overrides,
  };
}

function failure(component: string): NotificationEvent {
  return { type: 'failure', tsMs: 1_000, component, message: 'boom' };
}

describe('shouldPush', () => {
  it('pushes every real decision — accepted, declined, or failed', () => {
    expect(shouldPush(decision({ accepted: true, reasonCode: 'started' }))).toBe(true);
    expect(shouldPush(decision({ reasonCode: 'below_buffer' }))).toBe(true);
    expect(shouldPush(decision({ reasonCode: 'scheduled_window' }))).toBe(true);
    expect(shouldPush(decision({ reasonCode: 'service_error' }))).toBe(true);
    expect(shouldPush(decision({ reasonCode: 'filter_declined' }))).toBe(true);
    expect(shouldPush(decision({ reasonCode: 'insufficient_energy' }))).toBe(true);
  });

  it('keeps dry-run verdicts (mode mirror) log-only', () => {
    expect(shouldPush(decision({ accepted: true, dryRun: true, reasonCode: 'dry_run' }))).toBe(
      false
    );
    expect(shouldPush(decision({ dryRun: true, reasonCode: 'below_buffer' }))).toBe(false);
  });

  it('pushes completion, hand-over, and the wiring test', () => {
    expect(
      shouldPush({ ...base, type: 'charging-stopped', sessionId: 1, evSocPercent: null, reason: null, initialTargetPercent: null, targetPercent: null })
    ).toBe(true);
    expect(
      shouldPush({ ...base, type: 'session-released', sessionId: 1, detail: 'released' })
    ).toBe(true);
    expect(shouldPush({ type: 'test', tsMs: 1 })).toBe(true);
  });

  it('pushes only failures that mean a planned session failed or is invisible', () => {
    expect(shouldPush(failure('decision'))).toBe(true);
    expect(shouldPush(failure('ev-poll'))).toBe(true);
    expect(shouldPush(failure('battery-sample'))).toBe(false);
    expect(shouldPush(failure('session-monitor'))).toBe(false);
    expect(shouldPush(failure('re-target'))).toBe(false);
    expect(shouldPush(failure('weather-sample'))).toBe(false);
    expect(shouldPush(failure('retention-prune'))).toBe(false);
  });

  it('keeps plug-in preamble, charge starts, and re-target churn log-only', () => {
    expect(
      shouldPush({ ...base, type: 'plug-in-detected', sessionId: 1, evSocPercent: 45 })
    ).toBe(false);
    expect(
      shouldPush({ ...base, type: 'charging-started', sessionId: 1, evSocPercent: 45 })
    ).toBe(false);
    expect(
      shouldPush({
        ...base,
        type: 'session-retargeted',
        sessionId: 1,
        direction: 'raise',
        detail: 're-target 45% → 63%',
      })
    ).toBe(false);
  });
});