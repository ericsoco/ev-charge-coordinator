/**
 * formatNotificationEvent pins the wording clients ship — reason codes get
 * distinct voices (interlock / dry-run / actuation-failure) so a glance at a
 * push notification is enough.
 */
import { describe, expect, it } from 'vitest';
import { formatNotificationEvent, notificationTitle } from '../../src/notifiers/format.js';
import type { NotificationEvent } from '../../src/notifiers/types.js';

describe('formatNotificationEvent', () => {
  const base = { tsMs: 1_000, vehicleId: 'VIN' } as const;

  it('formats plug-in with session + SoC', () => {
    expect(
      formatNotificationEvent({
        ...base,
        type: 'plug-in-detected',
        sessionId: 7,
        evSocPercent: 45,
      })
    ).toBe('🔌 plugged in (session 7, SoC 45%) — evaluating auto-start…');
  });

  it('formats a live start', () => {
    expect(
      formatNotificationEvent({
        ...base,
        type: 'decision-made',
        sessionId: 7,
        accepted: true,
        dryRun: false,
        reasonCode: 'started',
        reasonDetail: null,
        targetPercent: 80,
        evSocPercent: 45,
      })
    ).toBe('🔌✅ plugged in (SoC 45%) — auto-start: set limit 80% → charging');
  });

  it('appends the audit detail after · with sentence prefixes trimmed', () => {
    expect(
      formatNotificationEvent({
        ...base,
        type: 'decision-made',
        sessionId: 7,
        accepted: true,
        dryRun: false,
        reasonCode: 'started',
        reasonDetail: 'starting: charge limit 55% (none) — 8.5 kWh above 20% buffer',
        targetPercent: 55,
        evSocPercent: 45,
      })
    ).toBe(
      '🔌✅ plugged in (SoC 45%) — auto-start: set limit 55% → charging · charge limit 55% (none) — 8.5 kWh above 20% buffer'
    );
  });

  it('formats dry-run distinctly', () => {
    expect(
      formatNotificationEvent({
        ...base,
        type: 'decision-made',
        sessionId: 7,
        accepted: true,
        dryRun: true,
        reasonCode: 'dry_run',
        reasonDetail: null,
        targetPercent: 80,
        evSocPercent: 45,
      })
    ).toBe('🔌🧪 plugged in (SoC 45%) — dry-run: would set limit 80% and start charging');
  });

  it('formats the battery-buffer interlock distinctly', () => {
    expect(
      formatNotificationEvent({
        ...base,
        type: 'decision-made',
        sessionId: 7,
        accepted: false,
        dryRun: false,
        reasonCode: 'below_buffer',
        reasonDetail: 'battery 45% < buffer 50%',
        targetPercent: null,
        evSocPercent: 45,
      })
    ).toBe('🔌⛔ plugged in (SoC 45%) — not starting: home battery below the buffer · battery 45% < buffer 50%');
  });

  it('formats an actuation failure distinctly', () => {
    expect(
      formatNotificationEvent({
        ...base,
        type: 'decision-made',
        sessionId: 7,
        accepted: false,
        dryRun: false,
        reasonCode: 'service_error',
        reasonDetail: 'decision accepted — actuation failed: proxy down',
        targetPercent: 80,
        evSocPercent: 45,
      })
    ).toBe('🔌❌ plugged in (SoC 45%) — auto-start failed · actuation failed: proxy down');
  });

  it('formats other declines with the reason code', () => {
    expect(
      formatNotificationEvent({
        ...base,
        type: 'decision-made',
        sessionId: 7,
        accepted: false,
        dryRun: false,
        reasonCode: 'filter_declined',
        reasonDetail: 'vehicle not at home',
        targetPercent: null,
        evSocPercent: null,
      })
    ).toBe('🔌⛔ plugged in (SoC unknown) — not started: filter_declined · vehicle not at home');
  });

  it('formats charge transitions and an unknown SoC', () => {
    expect(
      formatNotificationEvent({ ...base, type: 'charging-started', sessionId: 7, evSocPercent: 46 })
    ).toBe('⚡️ charging started (SoC 46%)');
    expect(
      formatNotificationEvent({
        ...base,
        type: 'charging-stopped',
        sessionId: 7,
        evSocPercent: null,
        reason: null,
        initialTargetPercent: null,
        targetPercent: null,
      })
    ).toBe('🛑 charging stopped (SoC unknown)');
  });

  it('names the monitor\u2019s stop reason and the net target change; manual stops stay bare', () => {
    expect(
      formatNotificationEvent({
        ...base,
        type: 'charging-stopped',
        sessionId: 7,
        evSocPercent: 43,
        reason: 'target_reached',
        initialTargetPercent: 45,
        targetPercent: 55,
      })
    ).toBe('🛑 charging stopped (SoC 43%) — target reached · target 45% → 55% this session');
    expect(
      formatNotificationEvent({
        ...base,
        type: 'charging-stopped',
        sessionId: 7,
        evSocPercent: 20,
        reason: 'battery_buffer',
        initialTargetPercent: 20,
        targetPercent: 20,
      })
    ).toBe('🛑 charging stopped (SoC 20%) — battery hit buffer');
  });

  it('formats a service failure with its component', () => {
    expect(
      formatNotificationEvent({
        type: 'failure',
        tsMs: 1_000,
        component: 'battery-sample',
        message: 'Franklin 502',
      })
    ).toBe('⚠️ battery-sample failed: Franklin 502');
  });

  it('formats the CLI test event, with an optional note tag', () => {
    expect(formatNotificationEvent({ type: 'test', tsMs: 1_000 })).toBe(
      '🧪 evcc test notification — notifiers are wired'
    );
    expect(
      formatNotificationEvent({ type: 'test', tsMs: 1_000, note: 'pill-test' })
    ).toBe('🧪 evcc test notification — notifiers are wired · pill-test');
  });

  it('formats the session-released event', () => {
    expect(
      formatNotificationEvent({
        type: 'session-released',
        tsMs: 1_000,
        sessionId: 7,
        vehicleId: 'VIN',
        detail:
          'handed over to the OEM scheduled charge (window activated, 1380 min); charging continues as configured',
      })
    ).toBe(
      '⏭️ EVCC released control — handed over to the OEM scheduled charge (window activated, 1380 min); charging continues as configured'
    );
  });

  it('formats the scheduled_window decision decline', () => {
    expect(
      formatNotificationEvent({
        type: 'decision-made',
        tsMs: 1_000,
        sessionId: 7,
        vehicleId: 'VIN',
        accepted: false,
        dryRun: false,
        reasonCode: 'scheduled_window',
        reasonDetail: 'an OEM charging schedule is active or starts soon — prioritizing it',
        targetPercent: null,
        evSocPercent: 40,
      })
    ).toContain('🔌⏭️ plugged in (SoC 40%) — not starting: the OEM scheduled charge has priority');
  });

  it('formats a session retarget with direction arrows', () => {
    expect(
      formatNotificationEvent({
        ...base,
        type: 'session-retargeted',
        sessionId: 1,
        direction: 'raise',
        detail: 're-target 45% → 63% (solar surplus, battery 70%)',
      })
    ).toBe('📈 re-target 45% → 63% (solar surplus, battery 70%)');
    expect(
      formatNotificationEvent({
        ...base,
        type: 'session-retargeted',
        sessionId: 1,
        direction: 'lower',
        detail: 're-target 59% → 55% (battery 45%)',
      })
    ).toBe('📉 re-target 59% → 55% (battery 45%)');
  });

  it('covers every event type exhaustively (compile-time) with one sample each', () => {
    const events: NotificationEvent[] = [
      { ...base, type: 'plug-in-detected', sessionId: 1, evSocPercent: null },
      {
        ...base,
        type: 'decision-made',
        sessionId: 1,
        accepted: false,
        dryRun: false,
        reasonCode: 'duplicate_session',
        reasonDetail: null,
        targetPercent: null,
        evSocPercent: null,
      },
      { ...base, type: 'charging-started', sessionId: 1, evSocPercent: null },
      { ...base, type: 'charging-stopped', sessionId: 1, evSocPercent: null, reason: null, initialTargetPercent: null, targetPercent: null },
      { ...base, type: 'session-retargeted', sessionId: 1, direction: 'raise', detail: 're-target 45% → 63%' },
      { ...base, type: 'session-released', sessionId: 1, vehicleId: 'VIN', detail: 'released' },
      { type: 'failure', tsMs: 1, component: 'ev-poll', message: 'boom' },
    ];
    for (const event of events) expect(formatNotificationEvent(event)).not.toBe('');
  });
});

describe('notificationTitle', () => {
  const base = { tsMs: 1_000, vehicleId: 'VIN' } as const;

  it('humanizes the push Title header per event type', () => {
    const decision = {
      ...base,
      type: 'decision-made' as const,
      sessionId: 1,
      accepted: true,
      dryRun: false,
      reasonCode: 'started' as const,
      reasonDetail: null,
      targetPercent: 55,
      evSocPercent: 45,
    };
    expect(
      notificationTitle({ ...base, type: 'plug-in-detected', sessionId: 1, evSocPercent: 45 })
    ).toBe('[evcc] plugged in');
    expect(notificationTitle(decision)).toBe('[evcc] plugged in');
    expect(
      notificationTitle({
        ...base,
        type: 'charging-stopped',
        sessionId: 1,
        evSocPercent: 45,
        reason: null,
        initialTargetPercent: null,
        targetPercent: null,
      })
    ).toBe('[evcc] charging stopped');
    expect(notificationTitle({ type: 'failure', tsMs: 1, component: 'ev-poll', message: 'x' })).toBe(
      '[evcc] ⚠️'
    );
    expect(notificationTitle({ type: 'test', tsMs: 1 })).toBe('[evcc] test');
  });
});
