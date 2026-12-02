/**
 * The single push-vs-log routing map — deliberately independent of the ntfy
 * display label (ntfy.ts owns that). Every event still exists for the log
 * client (granular history — and the future Messages tab); push channels only
 * ship the curated actionable stream:
 * - push: the one decision per plug-in (accepted, declined, or failed), the
 *   session-completion stop (carrying the net target change), scheduled
 *   hand-overs, failures that mean a planned session failed (auto-start
 *   aborted/crashed, a blind EV poller), and the CLI wiring test;
 * - log-only: state truth a higher event already explains (plug-in preamble,
 *   observed charge starts, dry-run verdicts), re-target churn (aggregated
 *   into the completion push), and transient non-actionable failures
 *   (battery-sample, session-monitor, re-target, …).
 */
import type { NotificationEvent } from './types.js';

export function shouldPush(event: NotificationEvent): boolean {
  switch (event.type) {
    case 'decision-made':
      // Dry-run verdicts are hypotheticals — see them in the log.
      return !(event.reasonCode === 'dry_run' || event.dryRun);
    case 'charging-stopped':
    case 'session-released':
    case 'test':
      return true;
    case 'failure':
      // Only failures that mean a planned session failed (or can't even be
      // seen) are actionable; the rest are transient and non-actionable.
      return event.component === 'decision' || event.component === 'ev-poll';
    case 'session-retargeted':
    case 'plug-in-detected':
    case 'charging-started':
      return false;
  }
}