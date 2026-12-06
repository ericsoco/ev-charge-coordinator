/**
 * Shared view core for the D3 time charts (BSoC + system monitor): the
 * interaction surface both charts expose identically — window transitions
 * (applyWindow/animateTo), the persistent cursor rule + intersection
 * markers, the preload spinner, mouse drag-scrub, two-pointer pinch, and
 * the handle plumbing. Each view keeps its own scene rendering (scales,
 * paths, axes) and supplies it through `ChartViewConfig` hooks.
 *
 * SVG + HTML overlays, no `getBBox` (jsdom-testable). MARGIN lives here
 * and is imported by every view: stacked charts must share x-scale
 * geometry so the linked cursor lines up across them.
 */
import { pointers } from 'd3-selection';
import {
  panBy,
  panMsFor,
  sampleAtOrBefore,
  spanOf,
  touchReadout,
  zoomAt,
  type TimeWindow,
  type TouchPhase,
} from './bsocChart';
import {
  easeInOutCubic,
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
  // on the transition clock's rAF — until rest or the next interaction.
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
  const startInertia = (): void => {
    stopInertia();
    let v = touchVelocityPx;
    // No glide under reduced motion, or when the very next frame would rest.
    if (transitionClock.reducedMotion() || inertiaStep(v) === null) return;
    const frame = (): void => {
      inertiaFrame = null;
      if (currentWindow === null || spec === null) return;
      applyWin(
        panBy(
          currentWindow,
          config.window(spec).domain,
          touchPanMsFor(v, chartWidth(), spanOf(currentWindow))
        )
      );
      const next = inertiaStep(v);
      if (next === null) return;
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
  // by positionSpinner() (fixed 18 px size + spin animation live in app.css).
  const spinner = overlay({});
  spinner.className = 'chart-spinner';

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
      return;
    }
    if (lastDragX === null || currentWindow === null || spec === null) return;
    const dx = px - lastDragX;
    lastDragX = px;
    if (dx !== 0) {
      applyWin(
        panBy(
          currentWindow,
          config.window(spec).domain,
          panMsFor(dx, chartWidth(), spanOf(currentWindow))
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
    dragging = false;
    lastDragX = null;
  };
  const onMouseLeave = (): void => {
    pointerSink(null); // readout falls back to the newest sample
  };

  // Touch: single-finger grab-the-chart pan + pinned readout, two-finger
  // pinch zoom anchored at the midpoint timestamp; `touchReadout` owns the
  // readout's pin/freeze/reset state (mid-pinch freeze, reset on full lift).
  let touchPhase: TouchPhase = { fingers: 0, multi: false };
  let pinchDist: number | null = null;
  let lastTouchX: number | null = null;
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
    if (kind === 'start' || kind === 'end') pinchDist = null;
    if (kind !== 'end' && event.touches.length >= 2) {
      const [a, b] = pointers(event, el);
      const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (pinchDist !== null && pinchDist > 0 && dist > 0 && currentWindow !== null && spec !== null) {
        const midPx = (a[0] + b[0]) / 2;
        const anchor = tsAtX(midPx) ?? (currentWindow.from + currentWindow.to) / 2;
        // Spread (dist grows) → factor > 1 → zoom in; zoomAt clamps 2 h–1 yr.
        applyWin(zoomAt(currentWindow, config.window(spec).domain, anchor, dist / pinchDist));
      }
      pinchDist = dist;
      lastTouchX = null;
      return; // two or more fingers down: readout frozen (touchReadout 'freeze')
    }
    if (next.action === 'freeze') return; // still down: rule stays put
    if (next.action === 'keep') {
      lastTouchX = null;
      lastTouchT = null;
      startInertia(); // a flick glides to rest; a careful lift goes nowhere
      return; // single-finger lift: rule + readout persist at their anchor
    }
    if (next.action === 'reset') {
      lastTouchX = null;
      lastTouchT = null;
      pointerSink(null);
      return; // multi-finger lift: readout resets, the rule stays
    }
    // 'pin': single finger — slide the printed chart under the touch and pin
    // the rule + readout at the touch x.
    const px = pointers(event, el)[0][0];
    if (kind === 'move' && lastTouchX !== null && currentWindow !== null && spec !== null) {
      const dx = px - lastTouchX;
      const t = transitionClock.now();
      if (lastTouchT !== null && t > lastTouchT) {
        // EMA over the instantaneous rate — one noisy sample must not fake a flick.
        touchVelocityPx = (touchVelocityPx + (dx / (t - lastTouchT)) * TOUCH_INERTIA_FRAME_MS) / 2;
      }
      lastTouchT = t;
      if (dx !== 0) {
        applyWin(
          panBy(
            currentWindow,
            config.window(spec).domain,
            touchPanMsFor(dx, chartWidth(), spanOf(currentWindow))
          )
        );
      }
    }
    lastTouchX = px;
    anchorRule(px);
    pointerSink(tsAtX(px));
  };
  const onTouchStart = (event: TouchEvent): void => {
    // Cancel the touch at the source (the multitouch article's "bad™"
    // lesson): no emulated mousemove/click, no long-press callout on tick
    // labels, no double-tap page zoom — replaces the recentTouch() clock.
    event.preventDefault();
    handleTouch('start', event);
  };
  const onTouchMove = (event: TouchEvent): void => {
    // Chart gestures consume the touch — keep the page from scrolling or
    // pinch-zooming underneath (the removed zrender listeners did this).
    event.preventDefault();
    handleTouch('move', event);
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
  // Non-passive so the preventDefaults take: touchstart's suppresses the
  // browser's emulated mouse events (above); touchmove's blocks any residual
  // page scroll while a gesture is in flight.
  el.addEventListener('touchstart', onTouchStart, { passive: false, capture: true });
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

