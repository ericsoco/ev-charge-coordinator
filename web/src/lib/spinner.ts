/**
 * The app's one loading-spinner visual: a fixed 18 px ring whose styles live
 * in app.css (global — view-created DOM can't use Svelte-scoped styles).
 * Chart views create their element through this factory; Svelte pages render
 * <LoaderSpinner>, which wraps the same class — one source of truth, so the
 * visual can't diverge between contexts.
 */
export const SPINNER_CLASS = 'evcc-spinner';

/** The CSS box size; callers anchoring the ring offset by half of it. */
export const SPINNER_SIZE_PX = 18;

/** A detached, absolutely-positioned, aria-hidden ring (caller appends). */
export function createSpinnerElement(): HTMLDivElement {
  const node = document.createElement('div');
  node.className = SPINNER_CLASS;
  node.setAttribute('aria-hidden', 'true');
  Object.assign(node.style, {
    position: 'absolute',
    pointerEvents: 'none',
    display: 'none',
  });
  return node;
}