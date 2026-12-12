/**
 * Shared view core for the D3 time charts (BSoC + system monitor): the
 * interaction surface both charts expose identically — window transitions
 * (applyWindow/animateTo), the persistent cursor rule + intersection
 * markers, the preload spinner, mouse drag-scrub, touch page-scroll vs
 * pan-vs-scrub gestures (with edge auto-pan), two-pointer pinch, and the
 * handle plumbing. Each view keeps its own scene rendering (scales, paths, axes)
 * and supplies it through `ChartViewConfig` hooks.
 *
 * SVG + HTML overlays, no `getBBox` (jsdom-testable). MARGIN lives here
 * and is imported by every view: stacked charts must share x-scale
 * geometry so the linked cursor lines up across them.
 */
import { pointers } from 'd3-selection';
import { hapticTick } from '../lib/haptics';
import { createSpinnerElement } from '../lib/spinner';
import {
  panBy,
  panMsFor,
  sampleAtOrBefore,
  settledWindow,
  spanOf,
  touchReadout,
  zoomAt,
  type TimeWindow,
  type TouchPhase,
} from './bsocChart';
import {
  easeInOutCubic,
  easeOutCubic,
  FOCUS_DURATION_MS,
  startTransition,
  type EaseFn,
  type TransitionClock,
} from './sessionsSelector';

/**
 * Plot padding — shared by every view on the page (x-scales must align).
 * Full-bleed in x: the container's own 16 px panel padding is the only inset,
 * so both charts plot [0, width] and the linked cursor lines up; y tick labels
 * live inside the plot and edge x labels anchor inward (nothing may clip).
 * top/bottom keep headroom for the weather strip and the x tick labels.
 */
export const MARGIN = { top: 16, right: 0, bottom: 26, left: 0 };
/** jsdom has no layout — keep tick/pan math sane when the box measures 0. */
export const FALLBACK_WIDTH = 600;
export const FALLBACK_HEIGHT = 300;
/** Cursor-rule intersection marker: outer size incl. the 2 px stroke (px). */
export const DOT_SIZE = 9;
const DOT_R = DOT_SIZE / 2;

/**
 * Touch-pan feel knobs — the single tunable block for how a single-finger
 * drag moves the window, shared by every chart (the behavior runs in
 * createChartViewCore below).
 */

/**
 * Touch single-finger drag rate: the drag slides the printed chart under
 * the finger (grab-the-chart) at this multiple of the finger travel, so the
 * chart glides faster than the touch. 1 = chart matches the finger; 2 = one
 * finger-width of drag sweeps two chart-widths' worth of time.
 */
export const TOUCH_PAN_RATE = 2;

/**
 * Touch single-finger drag delta → window delta: drag LEFT moves the window
 * FORWARD (the chart follows the finger, like sliding a printed chart).
 * Opposite sign to the mouse drag-scrub (panMsFor), scaled by
 * TOUCH_PAN_RATE — touch-only; the mouse drag-scrub and the wheel scrub
 * keep their own direction and 1:1 rate.
 */
export function touchPanMsFor(deltaX: number, pxWidth: number, span: number): number {
  return -TOUCH_PAN_RATE * panMsFor(deltaX, pxWidth, span);
}

/**
 * The ≈60 Hz frame TOUCH_INERTIA_DECAY is calibrated to: touch velocities
 * are tracked in px per frame of this duration (rAF delivers such frames).
 */
export const TOUCH_INERTIA_FRAME_MS = 1000 / 60;

/**
 * Touch-pan inertia: after a single-finger pan lifts, the window keeps
 * gliding with slight inertia — each frame covers TOUCH_INERTIA_DECAY × the
 * previous frame's distance — until it comes to rest or the next
 * interaction. THE feel knob: 0.85 ≈ a short ~0.4 s coast from a flick,
 * sweeping ~6.7× the last frame's pan; raise toward 0.95 for a long floaty
 * glide, lower toward 0.7 for a nudge. Skipped under
 * prefers-reduced-motion.
 */
export const TOUCH_INERTIA_DECAY = 0.85;
/** Inertia rests once the decayed per-frame glide drops below this (px). */
export const TOUCH_INERTIA_STOP_PX = 0.25;

/**
 * One inertia frame: decay `velocityPx` (finger px per TOUCH_INERTIA_FRAME_MS
 * frame) to the next frame's velocity — null once the glide has come to rest.
 */
export function inertiaStep(velocityPx: number): number | null {
  const next = velocityPx * TOUCH_INERTIA_DECAY;
  return Math.abs(next) < TOUCH_INERTIA_STOP_PX ? null : next;
}

/**
 * Pan-vs-scrub knobs — how a single-finger touch picks between panning the
 * window (immediate drag) and scrubbing the cursor rule (long-hold drag).
 * The feel band is ~150–250 ms: a drag that starts before TOUCH_PAN_MAX_MS
 * pans; holding still until TOUCH_SCRUB_HOLD_MS snaps into scrub.
 */

/**
 * A first meaningful drag (past TOUCH_TAP_MAX_MOVE_PX) starting within this
 * much of touchstart locks the gesture into PAN. Tweak: smaller = drags must
 * start faster to pan (more become scrubs).
 */
export const TOUCH_PAN_MAX_MS = 150;
/**
 * Holding still this long snaps the gesture into SCRUB (rule pins under the
 * finger + a light haptic tick), even before any movement — pair with
 * TOUCH_PAN_MAX_MS inside the ~150–250 ms band. Tweak: larger = longer hold
 * required before a drag scrubs.
 */
export const TOUCH_SCRUB_HOLD_MS = 200;
/**
 * Finger path length (px) below which a gesture is not a drag yet: small
 * enough to still count as a tap on release, and small jitter does not lock
 * pan mode.
 */
export const TOUCH_TAP_MAX_MOVE_PX = 10;

/**
 * Page-scroll vs chart-gesture knobs — how a single-finger touch picks
 * between scrolling the PAGE (a vertical drag the chart has no use for) and
 * driving the chart (pan/scrub). Decided once per gesture, at the first move
 * past TOUCH_TAP_MAX_MOVE_PX, from the displacement since touchstart; the
 * winner owns the rest of the gesture (a scroll gesture's touchmoves are
 * never cancelled, so the browser keeps scrolling).
 */
/**
 * Vertical displacement must exceed horizontal by this factor for the
 * gesture to become a page scroll. Tweak: lower = more diagonal drags scroll
 * the page (fewer reach the chart); higher = the chart keeps more diagonals.
 */
export const TOUCH_SCROLL_DOMINANCE = 1.5;
/**
 * Scrub auto-pan zone: while scrubbing, a touch within this fraction of the
 * chart width of either edge pans the window under it (rule keeps scrubbing
 * through the data) until the touch leaves the zone.
 */
export const SCRUB_EDGE_RATIO = 0.1;
/**
 * Scrub edge auto-pan speed: synthetic finger travel per second (px/s),
 * fed through touchPanMsFor — so the window moves TOUCH_PAN_RATE× this.
 * Tweak: larger = faster auto-scroll at the edges.
 */
export const SCRUB_EDGE_PAN_SPEED_PX_PER_S = 300;
/** Light haptic tick on the snap into scrub mode (ms of navigator.vibrate). */
export const SCRUB_HAPTIC_MS = 10;

/**
 * Two-finger horizontal pan knobs — a sideways pair-move pans the chart
 * without stealing pinch-zoom. Classified per move: PAN only when the
 * finger-pair distance is essentially stable AND the midpoint actually
 * moved sideways; anything else keeps the existing pinch. Centered pinches
 * barely move the midpoint, so they can never be misread as a pan.
 */

/**
 * Largest per-move change in the finger-pair distance (px) still treated
 * as "not pinching". Raise if slow pinches get eaten by the pan; lower if
 * two-finger pans twitch the zoom.
 */
export const TWO_FINGER_PAN_MAX_DIST_CHANGE_PX = 2;
/**
 * Minimum midpoint travel (px) in a single move to count as a two-finger
 * pan. Raise if pinch drags with a drifting center pan by accident; lower
 * for more sensitive sideways panning.
 */
export const TWO_FINGER_PAN_MIN_DX_PX = 2;

/**
 * Edge-bounce (rubber-band) knobs — the mobile-native feel when a drag pan
 * or a flick coast runs out of domain: the window hangs past the edge
 * against a give that weakens the further it is pulled — the finger can
 * keep dragging, ever more slowly — and springs back on release. Every
 * direct pan (single-finger, two-finger, mouse drag, inertia) bounces;
 * programmatic windows and the scrub edge auto-pan keep the hard stop.
 */

/**
 * The give at first contact: fraction of travel applied once the window
 * just hangs past a domain edge — the rest is absorbed, so the chart
 * follows the finger with resistance.
 * THE feel knob: 0 = hard stop, 1 = no resistance (no bounce).
 */
export const BOUNCE_RESIST = 0.35;

/**
 * Falloff of that give (px of chart width at the visible span): the
 * marginal share of further travel is BOUNCE_RESIST / (1 + hang / falloff),
 * halving with every BOUNCE_FALLOFF_PX the window already hangs past the
 * edge — the drag keeps following the finger with progressively less yield
 * instead of pinning at a cap.
 */
export const BOUNCE_FALLOFF_PX = 64;

/** Spring-back duration (ms) — the eased return to the edge on release. */
export const BOUNCE_SETTLE_MS = 320;

/** How far `win` hangs past either edge of `bounds` (ms; 0 when inside). */
export function overshootMs(win: TimeWindow, bounds: TimeWindow): number {
  return Math.max(0, bounds.from - win.from, win.to - bounds.to);
}

/**
 * The hang past an edge (ms) after `travelMs` more raw travel while it
 * already hangs `over0Ms` out: integrates the decaying give
 * `d(hang)/d(travel) = BOUNCE_RESIST / (1 + hang / fallMs)` in closed form,
 * so steps of any size land on one curve — a first push resists at
 * BOUNCE_RESIST, further pushes keep yielding a progressively smaller
 * share, and nothing ever saturates (hang grows ~√travel). `fallMs` ≤ 0
 * (no usable width) never stretches.
 */
export function bounceStretchMs(over0Ms: number, travelMs: number, fallMs: number): number {
  if (fallMs <= 0) return 0;
  const fromEdge = 1 + over0Ms / fallMs;
  return fallMs * (Math.sqrt(fromEdge * fromEdge + (2 * BOUNCE_RESIST * travelMs) / fallMs) - 1);
}

/**
 * One rubber-band pan step — `panBy` with the edge bounce: full-speed travel
 * inside the domain, travel past the edge landing at `bounceStretchMs` of
 * hang (initially BOUNCE_RESIST of the travel, then a decaying share — pull
 * as far as the gesture goes, never a cap; span preserved). Travel back
 * toward the domain runs at full speed again and may cross into it.
 */
export function panByBounce(
  win: TimeWindow,
  bounds: TimeWindow,
  deltaMs: number,
  pxWidth: number
): TimeWindow {
  const span = spanOf(win);
  const pMin = bounds.from;
  const pMax = bounds.to - span;
  if (pMax <= pMin) return { from: pMin, to: pMin + span }; // no room to pan
  const fallMs = (pxWidth > 0 ? span / pxWidth : 0) * BOUNCE_FALLOFF_PX;
  const p = win.from;
  let next: number;
  if (p < pMin) {
    // Past the left edge: pressing on keeps stretching (the give decays
    // with the hang); sliding back runs at full speed (and may cross the
    // domain out the far side).
    next = deltaMs < 0 ? pMin - bounceStretchMs(pMin - p, -deltaMs, fallMs) : p + deltaMs;
    if (next > pMax) next = pMax + bounceStretchMs(0, next - pMax, fallMs);
  } else if (p > pMax) {
    next = deltaMs > 0 ? pMax + bounceStretchMs(p - pMax, deltaMs, fallMs) : p + deltaMs;
    if (next < pMin) next = pMin - bounceStretchMs(0, pMin - next, fallMs);
  } else {
    next = p + deltaMs;
    // Crossing an edge from inside: only the travel past it is resisted.
    if (next > pMax) next = pMax + bounceStretchMs(0, next - pMax, fallMs);
    else if (next < pMin) next = pMin - bounceStretchMs(0, pMin - next, fallMs);
  }
  return { from: next, to: next + span };
}

/** Unique clip-path ids across every view sharing this module. */
let clipSeq = 0;
export function nextClipId(): string {
  return `evcc-plot-${++clipSeq}`;
}

/**
 * Every mounted chart element — "the charts" for the cursor rule's
 * press-clear: a press/touch outside all of them clears a shown rule,
 * while a press inside any chart re-anchors that chart's rule instead.
 */
const mountedCharts = new Set<HTMLElement>();

/** Chart width with the jsdom fallback (shared by views and pan math). */
export function chartWidthOf(el: HTMLElement): number {
  return el.clientWidth || FALLBACK_WIDTH;
}

/** The public seam a view returns — identical shape for every chart. */
export interface CoreChartHandle<TSpec> {
  /** Apply the renderer-neutral scene (the window rides along in the spec). */
  setSpec(spec: TSpec): void;
  /** Dispatch a programmatic zoom to `win` (fires the window-change handler). */
  applyWindow(win: TimeWindow): void;
  /**
   * Ease the window to `win` over `durationMs` (default 1 s, `ease` default
   * ease-in-out cubic). Superseded by user interaction (wheel/pinch/drag) or
   * a newer call; `onEnd` settles exactly once — when the target lands or the
   * transition is superseded.
   */
  animateTo(win: TimeWindow, durationMs?: number, ease?: EaseFn, onEnd?: () => void): void;
  /** Replace the window-change sink (the page rebinds across effect runs). */
  onDataZoom(handler: (win: TimeWindow) => void): void;
  /**
   * Replace the pointer sink: the x-axis timestamp under the cursor, or null
   * when the cursor leaves the chart (page shows the newest sample then).
   */
  onPointerMove(handler: (tsMs: number | null) => void): void;
  /**
   * Anchor the cursor rule + dots at `tsMs`'s x, or clear them with null.
   * Programmatic (the page's cross-chart mirror): emits nothing back through
   * `onRuleChange`; a no-op while the view has no x scale yet.
   */
  setRuleTs(tsMs: number | null): void;
  /**
   * Replace the rule sink: the x-axis timestamp of a gesture-anchored rule,
   * or null when it is cleared — the page mirrors the rule into the peer
   * chart while the charts are synced.
   */
  onRuleChange(handler: (tsMs: number | null) => void): void;
  /** Show the preload spinner anchored to `win`, or hide it with null. */
  setLoadingWindow(win: TimeWindow | null): void;
  /** Chart x pixel → axis timestamp (for cursor-anchored wheel zoom). */
  pixelToTs(px: number): number | null;
  width(): number;
  resize(): void;
  dispose(): void;
}

/** What a view must supply: its scene renderer + scale accessors. */
export interface ChartViewConfig<TSpec> {
  /** The spec's visible window + domain (axis extent). */
  window(spec: TSpec): { visible: TimeWindow; domain: TimeWindow };
  /** Redraw the scene for this window — called after every window change. */
  render(spec: TSpec, win: TimeWindow): void;
  /** x pixel → timestamp (the view's x scale). */
  tsAtX(px: number): number | null;
  /** timestamp → x pixel; null before the first render. */
  xAtTs(ts: number): number | null;
  /** Marker position in px for (ts, value); null when either scale is absent. */
  markerPx(ts: number, value: number): { x: number; y: number } | null;
  /** Plot bounds for the cursor rule + spinner anchor; null before first render. */
  ruleBounds(): { top: number; bottom: number } | null;
  /** Marker dots along the rule — fixed set per view (color + live points). */
  markers(): Array<{ color: string; points: Array<[number, number]> }>;
  /** View-owned teardown (its svg); runs after the core removes overlays. */
  teardown?(): void;
}

export function createChartViewCore<TSpec>(
  el: HTMLElement,
  onDataZoom: (win: TimeWindow) => void,
  config: ChartViewConfig<TSpec>
): CoreChartHandle<TSpec> {
  mountedCharts.add(el);
  let sink = onDataZoom;
  let pointerSink: (tsMs: number | null) => void = () => {};
  let spec: TSpec | null = null;
  let currentWindow: TimeWindow | null = null;
  /** Window whose preload is in flight (spinner anchor), null = hidden. */
  let loadingWin: TimeWindow | null = null;
  /** Px anchor of a shown cursor rule; re-applied on every redraw. */
  let currentPx: number | null = null;
  const chartWidth = (): number => chartWidthOf(el);
  const tsAtX = (px: number): number | null => config.tsAtX(px);

  const draw = (): void => {
    if (spec === null || currentWindow === null) return;
    config.render(spec, currentWindow);
    // Scales just moved — keep the anchors on the data: the spinner tracks
    // its window, and a shown rule stays px-anchored (scrubbing along as
    // the window pans/zooms).
    positionSpinner();
    if (currentPx !== null) setRule(currentPx);
  };

  // Eased focus transition (animateTo): any user input cancels it so a
  // wheel/pinch/drag supersedes the programmatic zoom.
  let cancelTransition: () => void = () => {};
  const transitionClock: TransitionClock = {
    now: () => performance.now(),
    requestFrame: (callback) => requestAnimationFrame(callback),
    cancelFrame: (handle) => cancelAnimationFrame(handle),
    reducedMotion: () =>
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  };
  const applyWin = (win: TimeWindow): void => {
    cancelTransition();
    currentWindow = win;
    draw();
    sink(win);
  };
  // Touch-pan inertia: a single-finger flick keeps gliding after lift —
  // per-frame velocity decay in pure math (inertiaStep above), driven
  // on the transition clock's rAF — until rest, the next interaction, or
  // a domain edge met mid-glide (the bounce springs there at once).
  // Skipped entirely under prefers-reduced-motion.
  let inertiaFrame: number | null = null;
  /** Finger velocity in px per ≈60 Hz frame, EMA-smoothed from touch moves. */
  let touchVelocityPx = 0;
  let lastTouchT: number | null = null;
  const stopInertia = (): void => {
    if (inertiaFrame !== null) {
      transitionClock.cancelFrame(inertiaFrame);
      inertiaFrame = null;
    }
  };
  // Edge bounce: a pan that stretches past the domain springs back to the
  // edge — eased on the transition clock (superseded by the next interaction,
  // applied at once under prefers-reduced-motion). The frames ride the sink
  // like any pan, so linked charts settle in step.
  const settleBounce = (): void => {
    if (currentWindow === null || spec === null) return;
    const rest = settledWindow(currentWindow, config.window(spec).domain);
    if (rest.from === currentWindow.from && rest.to === currentWindow.to) return;
    cancelTransition();
    cancelTransition = startTransition(
      transitionClock,
      currentWindow,
      rest,
      (frame) => {
        currentWindow = frame;
        draw();
        sink(frame);
      },
      BOUNCE_SETTLE_MS,
      easeOutCubic
    );
  };
  /** True while the live window hangs past its domain's edge. */
  const hangsPastEdge = (): boolean =>
    currentWindow !== null &&
    spec !== null &&
    overshootMs(currentWindow, config.window(spec).domain) > 0;
  const startInertia = (): void => {
    stopInertia();
    let v = touchVelocityPx;
    // No glide under reduced motion, when the very next frame would rest,
    // or when the release finds the window already past the edge — residual
    // glide velocity must never delay the spring.
    if (transitionClock.reducedMotion() || inertiaStep(v) === null || hangsPastEdge()) {
      settleBounce();
      return;
    }
    const frame = (): void => {
      inertiaFrame = null;
      if (currentWindow === null || spec === null) return;
      applyWin(
        panByBounce(
          currentWindow,
          config.window(spec).domain,
          touchPanMsFor(v, chartWidth(), spanOf(currentWindow)),
          chartWidth()
        )
      );
      // The coast ran into the edge: spring from the contact hang rather
      // than press on until the velocity bleeds out.
      if (hangsPastEdge()) {
        settleBounce();
        return;
      }
      const next = inertiaStep(v);
      if (next === null) {
        settleBounce(); // at rest: settles a hang, no-op inside the domain
        return;
      }
      v = next;
      inertiaFrame = transitionClock.requestFrame(frame);
    };
    inertiaFrame = transitionClock.requestFrame(frame);
  };
  const onUserInput = (): void => {
    cancelTransition();
    stopInertia();
  };
  el.addEventListener('wheel', onUserInput, { passive: true, capture: true });
  el.addEventListener('pointerdown', onUserInput, { passive: true, capture: true });
  el.addEventListener('touchstart', onUserInput, { passive: true, capture: true });

  // Cursor rule: a 1 px medium-light grey line at the pointer x — the
  // readout's anchor — truncated to the y-axis (plot) bounds. Shown while a
  // button/finger is down and kept at its last anchor after release; a
  // press/touch re-anchors or clears it. One intersection marker per series
  // sits where it crosses the series edge: stroked in the series color, 60%
  // white fill.
  const overlay = (style: Record<string, string>): HTMLElement => {
    const node = document.createElement('div');
    node.setAttribute('aria-hidden', 'true');
    Object.assign(node.style, {
      position: 'absolute',
      pointerEvents: 'none',
      display: 'none',
      ...style,
    });
    el.appendChild(node);
    return node;
  };
  const rule = overlay({
    top: '0',
    height: '100%',
    width: '1px',
    background: '#a6a6a6',
  });
  const makeDot = (color: string): HTMLElement =>
    overlay({
      width: `${DOT_SIZE}px`,
      height: `${DOT_SIZE}px`,
      borderRadius: '50%',
      border: `2px solid ${color}`,
      background: 'rgba(255, 255, 255, 0.6)',
      boxSizing: 'border-box',
    });
  const dots = config.markers().map((marker) => makeDot(marker.color));
  // Preload spinner: a child of the chart container, anchored in data space
  // by positionSpinner() (fixed 18 px size + spin animation live in app.css;
  // element via the shared lib/spinner.ts factory).
  const spinner = createSpinnerElement();
  el.appendChild(spinner);

  const positionDot = (dot: HTMLElement, ts: number | null, points: Array<[number, number]>): void => {
    const value = ts === null ? null : sampleAtOrBefore(points, ts);
    const pos = ts === null || value === null ? null : config.markerPx(ts, value);
    if (pos === null) {
      dot.style.display = 'none';
      return;
    }
    dot.style.left = `${pos.x - DOT_R}px`;
    dot.style.top = `${pos.y - DOT_R}px`;
    dot.style.display = 'block';
  };
  const setRule = (px: number | null): void => {
    currentPx = px;
    if (px === null || !Number.isFinite(px)) {
      rule.style.display = 'none';
      for (const dot of dots) dot.style.display = 'none';
      return;
    }
    // Truncate to the y-axis (plot) bounds — the rule marks values, not margins.
    const bounds = config.ruleBounds();
    if (bounds !== null && bounds.bottom > bounds.top) {
      rule.style.top = `${bounds.top}px`;
      rule.style.height = `${bounds.bottom - bounds.top}px`;
    }
    rule.style.left = `${px}px`;
    rule.style.display = 'block';
    const ts = tsAtX(px);
    config.markers().forEach((marker, index) => positionDot(dots[index]!, ts, marker.points));
  };
  let ruleSink: (tsMs: number | null) => void = () => {};
  /** Anchor the rule for a gesture + announce its timestamp (page mirror). */
  const anchorRule = (px: number): void => {
    setRule(px);
    ruleSink(tsAtX(px));
  };
  /** Clear a shown rule + announce it (idempotent). */
  const clearRule = (): void => {
    if (currentPx === null) return;
    setRule(null);
    ruleSink(null);
  };
  /**
   * Anchor the spinner to the midpoint of the window being fetched: it pans
   * and zooms WITH the data (recomputed from the live scales each draw)
   * while its size stays fixed; `.chart`'s overflow clips it when the
   * midpoint pans offscreen.
   */
  const positionSpinner = (): void => {
    const bounds = config.ruleBounds();
    if (loadingWin === null || bounds === null) {
      spinner.style.display = 'none';
      return;
    }
    const mid = (loadingWin.from + loadingWin.to) / 2;
    const px = config.xAtTs(mid);
    if (px === null) {
      spinner.style.display = 'none';
      return;
    }
    spinner.style.left = `${px - 9}px`; // −half of the CSS 18 px box
    spinner.style.top = `${(bounds.top + bounds.bottom) / 2 - 9}px`; // plot center
    spinner.style.display = 'block';
  };

  // Mouse: persistent rule + drag-scrub pan (the wheel path stays in the
  // page). The pan tracks on the window so the scrub survives the cursor
  // leaving the chart mid-drag (the multitouch article's pointer capture
  // note); the rule anchors at the exact press point (covering
  // click-without-move) and pins the readout there. Release keeps the rule
  // at its last anchor; passive hover neither moves nor clears it.
  let dragging = false;
  let lastDragX: number | null = null;
  const onMouseDown = (event: MouseEvent): void => {
    if (event.button !== 0) return;
    dragging = true;
    const px = pointers(event, el)[0][0];
    lastDragX = px;
    anchorRule(px);
    pointerSink(tsAtX(px));
  };
  const panDrag = (px: number, buttons: number): void => {
    if (!dragging) return;
    if (buttons === 0) {
      dragging = false; // missed mouseup
      lastDragX = null;
      settleBounce();
      return;
    }
    if (lastDragX === null || currentWindow === null || spec === null) return;
    const dx = px - lastDragX;
    lastDragX = px;
    if (dx !== 0) {
      applyWin(
        panByBounce(
          currentWindow,
          config.window(spec).domain,
          panMsFor(dx, chartWidth(), spanOf(currentWindow)),
          chartWidth()
        )
      );
    }
  };
  const onMouseMove = (event: MouseEvent): void => {
    const px = pointers(event, el)[0][0];
    // Pan first, then align the rule/dots to the scale the pan just moved.
    panDrag(px, event.buttons);
    // A held button drags the rule along; hover only feeds the readout.
    if (event.buttons > 0) anchorRule(px);
    pointerSink(tsAtX(px));
  };
  // Window-level tracking so a drag keeps panning outside the chart; events
  // bubbling from the chart itself are skipped (its own handler panned them,
  // in pan-then-rule order). Touch needs no equivalent — touchmove keeps
  // firing at the element where the touch started.
  const onDragMove = (event: MouseEvent): void => {
    if (!dragging) return;
    const target = event.target;
    if (target instanceof Node && el.contains(target)) return;
    panDrag(pointers(event, el)[0][0], event.buttons);
  };
  const onMouseUp = (): void => {
    if (!dragging) return;
    dragging = false;
    lastDragX = null;
    settleBounce(); // a drag stretched past the edge springs back on release
  };
  const onMouseLeave = (): void => {
    pointerSink(null); // readout falls back to the newest sample
  };

  // Touch: single-finger gestures split into PAGE SCROLL (a vertical-dominant
  // drag the browser owns), PAN (an immediate drag — the window slides under
  // the finger and a shown rule rides its data) and SCRUB (a long-hold drag —
  // the rule + points follow the touch, with
  // edge auto-pan); two-finger pinch zooms anchored at the midpoint
  // timestamp. `touchReadout` owns the readout's pin/freeze/reset state
  // (mid-pinch freeze, reset on full lift).
  let touchPhase: TouchPhase = { fingers: 0, multi: false };
  let pinchDist: number | null = null;
  /** Midpoint x of the current two-finger baseline (two-finger pan input). */
  let lastMidX: number | null = null;
  let lastTouchX: number | null = null;
  let lastTouchY: number | null = null;
  /** Single-finger gesture mode; 'multi' once a second finger joins. */
  let touchMode: 'idle' | 'pending' | 'pan' | 'scrub' | 'scroll' | 'multi' = 'idle';
  /** Finger path length this gesture (px) — tap vs drag discrimination. */
  let gestureTravelPx = 0;
  /** touchstart clock — pan/scrub decision input. */
  let gestureStartT = 0;
  /** touchstart position — the scroll-vs-chart axis decision reads it. */
  let gestureStartX = 0;
  let gestureStartY = 0;
  /** Hold timer that snaps a stationary touch into scrub mode. */
  let scrubHoldTimer: ReturnType<typeof setTimeout> | null = null;

  const clearScrubHold = (): void => {
    if (scrubHoldTimer !== null) {
      clearTimeout(scrubHoldTimer);
      scrubHoldTimer = null;
    }
  };
  /** Snap into scrub: the rule + points pin under the finger and the
   * haptic tick (vibrate where available, iOS switch trick otherwise)
   * confirms the mode change. */
  const snapScrub = (px: number): void => {
    clearScrubHold();
    touchMode = 'scrub';
    anchorRule(px);
    pointerSink(tsAtX(px));
    hapticTick(SCRUB_HAPTIC_MS);
  };

  // Scrub edge auto-pan: while the touch parks within SCRUB_EDGE_RATIO of
  // a chart edge in scrub mode, pan the window under it at a constant speed
  // so the rule keeps scrubbing through the data; the loop stops when the
  // touch leaves the zone or the gesture ends.
  let edgePanFrame: number | null = null;
  let edgePanLastT: number | null = null;
  const stopEdgePan = (): void => {
    if (edgePanFrame !== null) {
      transitionClock.cancelFrame(edgePanFrame);
      edgePanFrame = null;
    }
    edgePanLastT = null;
  };
  const startEdgePan = (): void => {
    if (edgePanFrame !== null) return;
    edgePanLastT = null;
    const frame = (): void => {
      edgePanFrame = null;
      if (touchMode !== 'scrub' || lastTouchX === null || currentWindow === null || spec === null) {
        return;
      }
      const width = chartWidth();
      const zone = width * SCRUB_EDGE_RATIO;
      const px = lastTouchX;
      if (px > zone && px < width - zone) return; // left the edge zone
      const now = transitionClock.now();
      const dt = edgePanLastT === null ? 0 : now - edgePanLastT;
      edgePanLastT = now;
      if (dt > 0) {
        // Parked left → pan into the past; parked right → into the future
        // (the chart scrolls toward the edge you are holding).
        const dir = px <= zone ? 1 : -1;
        const dx = (dir * SCRUB_EDGE_PAN_SPEED_PX_PER_S * dt) / 1000;
        // Hard stop at the domain edge (panBy, no bounce): the rule scrubs
        // data under a parked finger, and a stretch would scrub past it.
        applyWin(
          panBy(
            currentWindow,
            config.window(spec).domain,
            touchPanMsFor(dx, width, spanOf(currentWindow))
          )
        );
        anchorRule(px); // rule rides the fixed touch x → scrubs through data
      }
      edgePanFrame = transitionClock.requestFrame(frame);
    };
    edgePanFrame = transitionClock.requestFrame(frame);
  };
  /**
   * Run `pan` while keeping a shown rule on its data timestamp: a pan moves
   * the whole scene (rule included) — only a scrub moves the rule across
   * the scene. Captures the timestamp BEFORE the pan and re-emits it (same
   * ts → the mirrored chart stays put).
   */
  const rideRuleWithPan = (pan: () => void): void => {
    const ruleTs = currentPx !== null ? tsAtX(currentPx) : null;
    pan();
    if (ruleTs === null) return;
    const rulePx = config.xAtTs(ruleTs);
    if (rulePx !== null) anchorRule(rulePx);
  };
  const handleTouch = (kind: 'start' | 'move' | 'end', event: TouchEvent): void => {
    if (kind === 'start') {
      stopInertia(); // a new touch is the next interaction
      touchVelocityPx = 0;
      lastTouchT = null;
    }
    const next = touchReadout(touchPhase, kind, event.touches.length);
    touchPhase = next.phase;
    // Re-anchor the pinch baseline whenever the touch set changes (any
    // start/end): an added or lifted finger must never zoom against a stale
    // distance (the article re-inits on touchstart; nulling on both events
    // also covers lifts and 3+-finger resumes).
    if (kind === 'start' || kind === 'end') {
      pinchDist = null;
      lastMidX = null;
    }
    if (kind !== 'end' && event.touches.length >= 2) {
      // The single-finger pan/scrub gesture is over — the pinch owns the
      // touch set now (no hold timer, no edge pan).
      if (touchMode !== 'multi') {
        clearScrubHold();
        stopEdgePan();
        touchMode = 'multi';
      }
      const [a, b] = pointers(event, el);
      const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const midPx = (a[0] + b[0]) / 2;
      if (pinchDist !== null && pinchDist > 0 && dist > 0 && currentWindow !== null && spec !== null) {
        const distShift = Math.abs(dist - pinchDist);
        const midDx = midPx - (lastMidX ?? midPx);
        if (distShift <= TWO_FINGER_PAN_MAX_DIST_CHANGE_PX && Math.abs(midDx) >= TWO_FINGER_PAN_MIN_DX_PX) {
          // Sideways pair-move with a stable span → grab-the-chart pan at
          // the midpoint's travel (same feel as a single-finger pan); a
          // shown rule rides its data like any other pan.
          const win = currentWindow;
          const sp = spec;
          rideRuleWithPan(() =>
            applyWin(
              panByBounce(
                win,
                config.window(sp).domain,
                touchPanMsFor(midDx, chartWidth(), spanOf(win)),
                chartWidth()
              )
            )
          );
        } else {
          // Distance changed (or the midpoint stood still) → pinch zoom at
          // the midpoint timestamp; spread (dist grows) → factor > 1 → zoom
          // in; zoomAt clamps 2 h–1 yr. The default keeps slow/centered
          // pinches safe from the pan classifier.
          const anchor = tsAtX(midPx) ?? (currentWindow.from + currentWindow.to) / 2;
          applyWin(zoomAt(currentWindow, config.window(spec).domain, anchor, dist / pinchDist));
        }
      }
      pinchDist = dist;
      lastMidX = midPx;
      lastTouchX = null;
      lastTouchY = null;
      return; // two or more fingers down: readout frozen (touchReadout 'freeze')
    }
    if (next.action === 'freeze') return; // still down: rule stays put
    if (next.action === 'keep') {
      // Single-finger lift: a tap repositions the rule + points at the
      // touch; a pan flick glides to rest (a careful lift goes nowhere);
      // a scrub leaves the rule pinned where the drag left it.
      const tapPx = lastTouchX;
      const mode = touchMode;
      touchMode = 'idle';
      clearScrubHold();
      stopEdgePan();
      lastTouchX = null;
      lastTouchY = null;
      lastTouchT = null;
      if (mode === 'pending' && tapPx !== null) {
        anchorRule(tapPx);
        pointerSink(tsAtX(tapPx));
      }
      // A pan glides on only while the window stays inside the domain: a
      // stretch — at release or met mid-glide — springs back at once.
      if (mode === 'pan') startInertia();
      else settleBounce();
      return; // rule + readout persist at their anchor
    }
    if (next.action === 'reset') {
      touchMode = 'idle';
      clearScrubHold();
      stopEdgePan();
      lastTouchX = null;
      lastTouchY = null;
      lastTouchT = null;
      pointerSink(null);
      settleBounce();
      return; // multi-finger lift: readout resets, the rule stays
    }
    // 'pin': a single finger is down (start or move).
    const [px, py] = pointers(event, el)[0];
    if (kind === 'start') {
      // Pre-mode: the rule/readout stay untouched until the gesture proves
      // itself — a release before either decision is a tap (anchored then).
      touchMode = 'pending';
      gestureTravelPx = 0;
      gestureStartT = transitionClock.now();
      gestureStartX = px;
      gestureStartY = py;
      lastTouchX = px;
      lastTouchY = py;
      clearScrubHold();
      scrubHoldTimer = setTimeout(() => {
        scrubHoldTimer = null;
        if (touchMode === 'pending' && lastTouchX !== null) snapScrub(lastTouchX);
      }, TOUCH_SCRUB_HOLD_MS);
      return;
    }
    // kind === 'move'
    if (touchMode === 'scroll') return; // the page owns this gesture
    const dx = px - (lastTouchX ?? px);
    const dy = py - (lastTouchY ?? py);
    gestureTravelPx += Math.hypot(dx, dy);
    if (touchMode === 'pending') {
      if (gestureTravelPx <= TOUCH_TAP_MAX_MOVE_PX) {
        lastTouchX = px;
        lastTouchY = py;
        return; // jitter or slow drift: still pre-mode
      }
      // Axis lock: the chart has no vertical interaction, so a
      // vertical-dominant drag becomes a PAGE scroll — the touchmove
      // listener stops cancelling from here and the browser scrolls.
      if (
        Math.abs(py - gestureStartY) >
        Math.abs(px - gestureStartX) * TOUCH_SCROLL_DOMINANCE
      ) {
        clearScrubHold();
        touchMode = 'scroll';
        return;
      }
      if (transitionClock.now() - gestureStartT < TOUCH_PAN_MAX_MS) {
        clearScrubHold();
        touchMode = 'pan'; // quick drag → pan (inertia settings unchanged)
      } else {
        snapScrub(px); // first meaningful drag after the pan cutoff → scrub
      }
    }
    if (touchMode === 'pan') {
      const t = transitionClock.now();
      if (lastTouchT !== null && t > lastTouchT) {
        // EMA over the instantaneous rate — one noisy sample must not fake a flick.
        touchVelocityPx = (touchVelocityPx + (dx / (t - lastTouchT)) * TOUCH_INERTIA_FRAME_MS) / 2;
      }
      lastTouchT = t;
      if (dx !== 0 && currentWindow !== null && spec !== null) {
        const win = currentWindow; // narrowed copies — the closure below
        const sp = spec;           // re-reads would not narrow
        rideRuleWithPan(() =>
          applyWin(
            panByBounce(
              win,
              config.window(sp).domain,
              touchPanMsFor(dx, chartWidth(), spanOf(win)),
              chartWidth()
            )
          )
        );
      }
      lastTouchX = px;
      lastTouchY = py;
      return;
    }
    // scrub: the rule + points follow the touch x; the window only moves
    // through the edge auto-pan.
    lastTouchX = px;
    lastTouchY = py;
    anchorRule(px);
    pointerSink(tsAtX(px));
    const width = chartWidth();
    const zone = width * SCRUB_EDGE_RATIO;
    if (px <= zone || px >= width - zone) startEdgePan();
    else stopEdgePan();
  };
  const onTouchStart = (event: TouchEvent): void => {
    // Deliberately NOT cancelled: cancelling touchstart would cancel page
    // scrolling for the whole gesture, and a vertical drag over the chart
    // must scroll the page (touchMode 'scroll'). The protections that
    // cancel used to buy live in CSS on the chart container
    // (`touch-action: pan-y` — native vertical panning, no pinch/double-tap
    // zoom; `user-select: none` — no long-press callout). Compat mouse
    // events only follow taps (movement cancels them), and a tap's
    // emulated mousedown re-anchors the rule at the same point — idempotent.
    handleTouch('start', event);
  };
  const onTouchMove = (event: TouchEvent): void => {
    handleTouch('move', event);
    // Only a chart-owned gesture consumes its touch: pan/scrub keep the page
    // from scrolling (and pinch from zooming) underneath. A scroll gesture —
    // and the not-yet-decided sub-slop moves — must reach the browser
    // untouched or it cannot scroll (the removed zrender listeners did this
    // unconditionally).
    if (touchMode === 'pan' || touchMode === 'scrub' || touchMode === 'multi') {
      event.preventDefault();
    }
  };
  const onTouchEnd = (event: TouchEvent): void => handleTouch('end', event);

  el.addEventListener('mousedown', onMouseDown);
  const docWin = el.ownerDocument.defaultView;
  docWin?.addEventListener('mouseup', onMouseUp);
  docWin?.addEventListener('mousemove', onDragMove);
  el.addEventListener('mousemove', onMouseMove);
  el.addEventListener('mouseleave', onMouseLeave);
  // A press/touch outside every chart clears a shown rule (the "next
  // interaction" that ends its persistence). Capture phase: a press inside
  // any chart — which re-anchors that chart's rule in its own handlers —
  // is skipped here and wins after.
  const onDocumentPress = (event: Event): void => {
    const target = event.target;
    if (target instanceof Node) {
      for (const chart of mountedCharts) {
        if (chart.contains(target)) return;
      }
    }
    clearRule();
  };
  const doc = el.ownerDocument;
  doc.addEventListener('mousedown', onDocumentPress, { capture: true });
  doc.addEventListener('touchstart', onDocumentPress, { capture: true });
  // touchstart is passive (it never cancels — see onTouchStart); touchmove
  // stays non-passive so its preventDefault can take while the chart owns
  // the gesture, leaving vertical drags free to scroll the page.
  el.addEventListener('touchstart', onTouchStart, { passive: true, capture: true });
  el.addEventListener('touchmove', onTouchMove, { passive: false, capture: true });
  el.addEventListener('touchend', onTouchEnd, { passive: true, capture: true });
  el.addEventListener('touchcancel', onTouchEnd, { passive: true, capture: true });

  return {
    setSpec(next) {
      spec = next;
      currentWindow = config.window(next).visible;
      draw(); // re-anchors a shown rule + the spinner on the fresh scales
    },
    applyWindow: applyWin,
    animateTo(win, durationMs = FOCUS_DURATION_MS, ease = easeInOutCubic, onEnd) {
      cancelTransition();
      cancelTransition = startTransition(
        transitionClock,
        currentWindow ?? win,
        win,
        (frame) => {
          currentWindow = frame;
          draw();
          sink(frame);
        },
        durationMs,
        ease,
        onEnd
      );
    },
    onDataZoom(handler) {
      sink = handler;
    },
    onPointerMove(handler) {
      pointerSink = handler;
    },
    setRuleTs(tsMs) {
      if (tsMs === null) {
        setRule(null);
        return;
      }
      const px = config.xAtTs(tsMs);
      if (px !== null) setRule(px);
    },
    onRuleChange(handler) {
      ruleSink = handler;
    },
    setLoadingWindow(win) {
      loadingWin = win;
      positionSpinner();
    },
    pixelToTs(px) {
      return tsAtX(px);
    },
    width() {
      return chartWidth();
    },
    resize() {
      clearRule(); // px anchors break across a resize; the readout re-syncs on move
      draw();
    },
    dispose() {
      cancelTransition();
      stopInertia();
      clearScrubHold();
      stopEdgePan();
      mountedCharts.delete(el);
      doc.removeEventListener('mousedown', onDocumentPress, { capture: true });
      doc.removeEventListener('touchstart', onDocumentPress, { capture: true });
      el.removeEventListener('wheel', onUserInput, { capture: true });
      el.removeEventListener('pointerdown', onUserInput, { capture: true });
      el.removeEventListener('touchstart', onUserInput, { capture: true });
      el.removeEventListener('mousedown', onMouseDown);
      docWin?.removeEventListener('mouseup', onMouseUp);
      docWin?.removeEventListener('mousemove', onDragMove);
      el.removeEventListener('mousemove', onMouseMove);
      el.removeEventListener('mouseleave', onMouseLeave);
      el.removeEventListener('touchstart', onTouchStart, { capture: true });
      el.removeEventListener('touchmove', onTouchMove, { capture: true });
      el.removeEventListener('touchend', onTouchEnd, { capture: true });
      el.removeEventListener('touchcancel', onTouchEnd, { capture: true });
      rule.remove();
      for (const dot of dots) dot.remove();
      spinner.remove();
      config.teardown?.();
    },
  };
}

