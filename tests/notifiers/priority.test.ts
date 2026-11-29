/**
 * eventPriority — the single push-vs-log mapping (push channels gate on it,
 * the log client records everything). Pins the noise-reduction contract:
 * one decision push per plug-in, completion + hand-over + real failures push,
 * re-target churn and transient failures stay in the log.
 */
import { describe, expect, it } from 'vitest';
import { eventPriority, meetsMinPriority } from '../../src/notifiers/priority.js';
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

describe('eventPriority', () => {
  it('pushes every real decision — accepted, declined, or failed — at high', () => {
    expect(eventPriority(decision({ accepted: true, reasonCode: 'started' }))).toBe('high');
    expect(eventPriority(decision({ reasonCode: 'below_buffer' }))).toBe('high');
    expect(eventPriority(decision({ reasonCode: 'scheduled_window' }))).toBe('high');
    expect(eventPriority(decision({ reasonCode: 'service_error' }))).toBe('high');
    expect(eventPriority(decision({ reasonCode: 'filter_declined' }))).toBe('high');
    expect(eventPriority(decision({ reasonCode: 'insufficient_energy' }))).toBe('high');
  });

  it('demotes dry-run verdicts (mode mirror) to default', () => {
    expect(eventPriority(decision({ accepted: true, dryRun: true, reasonCode: 'dry_run' }))).toBe(
      'default'
    );
    expect(eventPriority(decision({ dryRun: true, reasonCode: 'below_buffer' }))).toBe('default');
  });

  it('pushes completion, hand-over, and the wiring test at high', () => {
    expect(
      eventPriority({ ...base, type: 'charging-stopped', sessionId: 1, evSocPercent: null, reason: null, initialTargetPercent: null, targetPercent: null })
    ).toBe('high');
    expect(
      eventPriority({ ...base, type: 'session-released', sessionId: 1, detail: 'released' })
    ).toBe('high');
    expect(eventPriority({ type: 'test', tsMs: 1 })).toBe('high');
  });

  it('pushes only failures that mean a planned session failed or is invisible', () => {
    expect(eventPriority(failure('decision'))).toBe('high');
    expect(eventPriority(failure('ev-poll'))).toBe('high');
    expect(eventPriority(failure('battery-sample'))).toBe('low');
    expect(eventPriority(failure('session-monitor'))).toBe('low');
    expect(eventPriority(failure('re-target'))).toBe('low');
    expect(eventPriority(failure('weather-sample'))).toBe('low');
    expect(eventPriority(failure('retention-prune'))).toBe('low');
  });

  it('keeps plug-in preamble, charge starts, and re-target churn below push', () => {
    expect(
      eventPriority({ ...base, type: 'plug-in-detected', sessionId: 1, evSocPercent: 45 })
    ).toBe('default');
    expect(
      eventPriority({ ...base, type: 'charging-started', sessionId: 1, evSocPercent: 45 })
    ).toBe('default');
    expect(
      eventPriority({
        ...base,
        type: 'session-retargeted',
        sessionId: 1,
        direction: 'raise',
        detail: 're-target 45% → 63%',
      })
    ).toBe('low');
  });
});

describe('meetsMinPriority', () => {
  it('gates low/default/high against each floor', () => {
    const high = decision({ accepted: true, reasonCode: 'started' });
    const def = { ...base, type: 'charging-started' as const, sessionId: 1, evSocPercent: 45 };
    const low = failure('battery-sample');
    expect(meetsMinPriority(high, 'high')).toBe(true);
    expect(meetsMinPriority(def, 'high')).toBe(false);
    expect(meetsMinPriority(low, 'high')).toBe(false);
    expect(meetsMinPriority(def, 'default')).toBe(true);
    expect(meetsMinPriority(low, 'default')).toBe(false);
    expect(meetsMinPriority(low, 'low')).toBe(true);
    expect(meetsMinPriority(high, 'low')).toBe(true);
  });
});