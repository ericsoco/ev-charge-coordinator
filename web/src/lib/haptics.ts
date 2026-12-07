/**
 * Light haptic ticks for chart gestures.
 *
 * navigator.vibrate covers Android/Chrome, but WebKit never implements it —
 * an iPhone silently no-ops there. The iOS fallback is the
 * `<input type="checkbox" switch">` trick (WebKit bug 266066): toggling the
 * switch control from a label click fires the system tick — the pattern
 * cobalt.tools ships. Programmatic label.click() works unconditionally
 * through iOS 18.3; iOS ~18.4+ (WebKit PR #38473) additionally requires a
 * trusted click within the preceding second, which an active touch-hold
 * cannot provide (a hold produces no click until lift, and a real click
 * within the preceding second is rare mid-hold) — best-effort there, and
 * silent if neither channel exists.
 */

/** Try `navigator.vibrate(durationMs)` first, else the iOS switch tick. */
export function hapticTick(durationMs: number): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(durationMs);
      return;
    }
    iosSwitchTick();
  } catch {
    // No haptic channel available — gestures continue without the tick.
  }
}

/** iOS-only: a hidden switch checkbox toggled through its label. */
function iosSwitchTick(): void {
  const label = document.createElement('label');
  label.setAttribute('aria-hidden', 'true');
  label.style.display = 'none';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.setAttribute('switch', '');
  label.appendChild(input);
  document.head.appendChild(label);
  label.click(); // the LABEL's click ticks; input.click() alone does not
  label.remove();
}
