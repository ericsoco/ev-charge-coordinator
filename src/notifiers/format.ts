/**
 * The one pure renderer: event → the single line every client ships.
 * Deliberately timestamp-free — push services stamp delivery time, and
 * daemon.log already prefixes its own local timestamps.
 */
import type { ChargingStoppedEvent, NotificationEvent } from './types.js';
import type { SessionStopReason } from '../store/types.js';

type DecisionEvent = Extract<NotificationEvent, { type: 'decision-made' }>;

export function formatNotificationEvent(event: NotificationEvent): string {
  switch (event.type) {
    case 'plug-in-detected':
      return `🔌 plugged in (session ${event.sessionId}, ${soc(event.evSocPercent)}) — evaluating auto-start…`;
    case 'decision-made':
      return formatDecision(event);
    case 'charging-started':
      return `⚡️ charging started (${soc(event.evSocPercent)})`;
    case 'charging-stopped':
      return `🛑 charging stopped (${soc(event.evSocPercent)})${stopReason(event.reason)}${targetChange(event)}`;
    case 'session-retargeted':
      return `${event.direction === 'raise' ? '📈' : '📉'} ${event.detail}`;
    case 'session-released':
      return `⏭️ EVCC released control — ${event.detail}`;
    case 'failure':
      return `⚠️ ${event.component} failed: ${event.message}`;
    case 'test':
      return `🧪 evcc test notification — notifiers are wired${
        event.note !== undefined && event.note !== '' ? ` · ${event.note}` : ''
      }`;
  }
}

function soc(value: number | null): string {
  return value === null ? 'SoC unknown' : `SoC ${value}%`;
}

/**
 * Human push title (ntfy `Title` header) — the body carries the detail.
 * Format `[evcc] <message>` with no `·` separator: it renders incorrectly in
 * the iOS ntfy app.
 */
export function notificationTitle(event: NotificationEvent): string {
  switch (event.type) {
    case 'plug-in-detected':
    case 'decision-made':
      return '[evcc] plugged in';
    case 'charging-started':
      return '[evcc] charging started';
    case 'charging-stopped':
      return '[evcc] charging stopped';
    case 'session-retargeted':
      return '[evcc] re-target';
    case 'session-released':
      return '[evcc] released control';
    case 'failure':
      return '[evcc] ⚠️';
    case 'test':
      return '[evcc] test';
  }
}

/** Suffix for a monitor-initiated stop; empty for manual/car stops. */
function stopReason(reason: SessionStopReason | null): string {
  if (reason === 'target_reached') return ' — target reached';
  if (reason === 'battery_buffer') return ' — battery hit buffer';
  return '';
}

/**
 * The single plug-in push: plug-in + verdict + (when accepted) the actuated
 * start in one line — push channels fold the plug-in-detected and
 * charging-started events into this (routing.ts keeps them log-only).
 * `reasonDetail` (the decisions-row audit string) appends after ` · ` with
 * its sentence-style prefixes trimmed — the voice already says them.
 */
function formatDecision(event: DecisionEvent): string {
  const head = `plugged in (${soc(event.evSocPercent)})`;
  const detail = event.reasonDetail ? ` · ${trimAuditPrefix(event.reasonDetail)}` : '';
  switch (event.reasonCode) {
    case 'started':
      return `🔌✅ ${head} — auto-start: set limit ${event.targetPercent ?? '?'}% → charging${detail}`;
    case 'dry_run':
      return `🔌🧪 ${head} — dry-run: would set limit ${event.targetPercent ?? '?'}% and start charging`;
    case 'below_buffer':
      return `🔌⛔ ${head} — not starting: home battery below the buffer${detail}`;
    case 'scheduled_window':
      return `🔌⏭️ ${head} — not starting: the OEM scheduled charge has priority`;
    case 'service_error':
      return `🔌❌ ${head} — auto-start failed${detail}`;
    default:
      return `🔌⛔ ${head} — not started: ${event.reasonCode}${detail}`;
  }
}

/** Drop the engine's sentence-style prefixes — the voice already says them. */
function trimAuditPrefix(detail: string): string {
  return detail
    .replace(/^starting: /, '')
    .replace(/^would start \([^)]*\): /, '')
    .replace(/^decision accepted — /, '');
}

/**
 * The one place re-targeting surfaces to push: the session's net target
 * change at completion (per-change re-targets stay log-only).
 */
function targetChange(event: ChargingStoppedEvent): string {
  const { initialTargetPercent: initial, targetPercent: current } = event;
  return initial !== null && current !== null && initial !== current
    ? ` · target ${initial}% → ${current}% this session`
    : '';
}
