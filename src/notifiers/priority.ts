/**
 * The single push-vs-log mapping. Every event still exists for the log
 * client (granular history — and the future Messages tab), but push channels
 * gate on priority so the phone stream stays actionable:
 * - high: the one decision per plug-in (accepted, declined, or failed), the
 *   session-completion stop (carrying the net target change), scheduled
 *   hand-overs, and failures that mean a planned session failed (auto-start
 *   aborted/crashed, a blind EV poller);
 * - default: state truth a higher event already explains (plug-in preamble,
 *   observed charge starts, dry-run verdicts);
 * - low: re-target churn (aggregated into the completion push) and transient
 *   non-actionable failures (battery-sample, session-monitor, re-target, …).
 */
import type { NotificationEvent, NotificationPriority } from './types.js';

const RANK: Record<NotificationPriority, number> = { low: 1, default: 2, high: 3 };

export function eventPriority(event: NotificationEvent): NotificationPriority {
  switch (event.type) {
    case 'decision-made':
      // Dry-run/disabled verdicts are hypotheticals — see them in the log.
      return event.reasonCode === 'dry_run' || event.dryRun ? 'default' : 'high';
    case 'charging-stopped':
    case 'session-released':
    case 'test':
      return 'high';
    case 'failure':
      // Only failures that mean a planned session failed (or can't even be
      // seen) are actionable; the rest are transient and non-actionable.
      return event.component === 'decision' || event.component === 'ev-poll' ? 'high' : 'low';
    case 'session-retargeted':
      return 'low';
    case 'plug-in-detected':
    case 'charging-started':
      return 'default';
  }
}

/** Push gate predicate: does this event clear the channel's floor? */
export function meetsMinPriority(
  event: NotificationEvent,
  minPriority: NotificationPriority
): boolean {
  return RANK[eventPriority(event)] >= RANK[minPriority];
}