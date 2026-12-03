/**
 * D3 binding for the BSoC chart — the only module that imports d3 runtime
 * code. Consumes the renderer-neutral `BsocSpec` (Phase B) and implements the
 * `ChartHandle` seam `Then.svelte` drives: scenes arrive via `setSpec`, window
 * changes flow through `applyWindow`/`animateTo`, and the direction-aware wheel
 * path stays in `Then.svelte` (`classifyWheel`/`zoomAt`/`panBy` anchored
 * through `pixelToTs`). Drag-scrub, two-pointer pinch, and the touch readout
 * live here.
 *
 * SVG + HTML overlays, no `getBBox` (jsdom-testable): lines/axes/bands are
 * SVG; the down-only cursor rule and intersection dots stay absolutely
 * positioned divs for pixel parity with the canvas view.
 */
import { axisBottom, axisLeft } from 'd3-axis';
import { pointers, select } from 'd3-selection';
import { scaleLinear, scaleTime, type ScaleLinear, type ScaleTime } from 'd3-scale';
import { line } from 'd3-shape';
import {
  AXIS_LABEL_COLOR,
  AXIS_TICK_LENGTH,
  EV_COLOR,
  HOME_COLOR,
  formatXTick,
  panBy,
  panMsFor,
  sampleAtOrBefore,
  spanOf,
  touchReadout,
  zoomAt,
  type BsocPoint,
  type BsocSpec,
  type TimeWindow,
  type TouchPhase,
} from './bsocChart';
import {
  FOCUS_DURATION_MS,
  startTransition,
  type TransitionClock,
} from './sessionsSelector';

export interface ChartHandle {
  /** Apply the renderer-neutral scene (the window rides along in the spec). */
  setSpec(spec: BsocSpec): void;
  /** Dispatch a programmatic zoom to `win` (fires the window-change handler). */
  applyWindow(win: TimeWindow): void;
  /**
   * Ease the window to `win` over `durationMs` (default 1 s — requirements
   * 2b). Superseded by user interaction (wheel/pinch/drag) or a newer call.
   */
  animateTo(win: TimeWindow, durationMs?: number): void;
  /** Replace the window-change sink (the page rebinds across effect runs). */
  onDataZoom(handler: (win: TimeWindow) => void): void;
  /**
   * Replace the pointer sink: the x-axis timestamp under the cursor, or null
   * when the cursor leaves the chart (page shows the newest sample then).
   */
  onPointerMove(handler: (tsMs: number | null) => void): void;
  /** Show the preload spinner anchored to `win`, or hide it with null. */
  setLoadingWindow(win: TimeWindow | null): void;
  /** Chart x pixel → axis timestamp (for cursor-anchored wheel zoom). */
  pixelToTs(px: number): number | null;
  width(): number;
  resize(): void;
  dispose(): void;
}

/** Plot padding — space for the y labels and the x label row. */
const MARGIN = { top: 16, right: 16, bottom: 26, left: 46 };
/** jsdom has no layout — keep tick/pan math sane when the box measures 0. */
const FALLBACK_WIDTH = 600;
const FALLBACK_HEIGHT = 300;
/** Cursor-rule intersection marker: outer size incl. the 2 px stroke (px). */
const DOT_SIZE = 9;
const DOT_R = DOT_SIZE / 2;
/** Dash pattern for EV gap segments and session edge lines. */
const DASH = '5 5';
/** Unique clip-path ids across multiple views on one page. */
let clipSeq = 0;


export function createChart(
  el: HTMLElement,
  onDataZoom: (win: TimeWindow) => void
): ChartHandle {
  let sink = onDataZoom;
  let pointerSink: (tsMs: number | null) => void = () => {};
  let spec: BsocSpec | null = null;
  let currentWindow: TimeWindow | null = null;
  let x: ScaleTime<number, number> | null = null;
  let y: ScaleLinear<number, number> | null = null;
  /** Baked tick labels from the spec (renderer stays label-agnostic). */
  let xLabels = new Map<number, string>();
  let yLabels = new Map<number, string>();
  /** Null-free point copies for the readout dot lookup. */
  let evReadout: BsocPoint[] = [];
  let homeReadout: BsocPoint[] = [];
  /** Window whose preload is in flight (spinner anchor), null = hidden. */
  let loadingWin: TimeWindow | null = null;
  const chartWidth = (): number => el.clientWidth || FALLBACK_WIDTH;
  const tsAtX = (px: number): number | null => (x !== null ? +x.invert(px) : null);

  if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
  const clipId = `evcc-plot-${++clipSeq}`;
  const svg = select(el).append('svg');
  const clipRect = svg
    .append('defs')
    .append('clipPath')
    .attr('id', clipId)
    .append('rect');
  const plot = svg.append('g').attr('clip-path', `url(#${clipId})`);
  const bandsG = plot.append('g');
  // Charging spans ride in their own group so they always stack above the
  // outer tint but below the series lines.
  const bandsInnerG = plot.append('g');
  const linesG = plot.append('g');
  const edgesG = plot.append('g');
  const xAxisG = svg.append('g');
  const yAxisG = svg.append('g');
  const evPath = linesG.append('path').attr('fill', 'none').attr('stroke-width', 2);
  const homePath = linesG.append('path').attr('fill', 'none').attr('stroke-width', 2);
  const dashedPath = linesG
    .append('path')
    .attr('fill', 'none')
    .attr('stroke-width', 2)
    .attr('stroke-dasharray', DASH);
  const edgePath = edgesG
    .append('path')
    .attr('fill', 'none')
    .attr('stroke-width', 1)
    .attr('stroke-dasharray', DASH)
    .attr('opacity', 0.6);

  const render = (): void => {
    if (spec === null || currentWindow === null) return;
    const w = chartWidth();
    const h = el.clientHeight || FALLBACK_HEIGHT;
    const top = MARGIN.top;
    const bottom = h - MARGIN.bottom;
    svg.attr('width', w).attr('height', h);
    x = scaleTime()
      .domain([currentWindow.from, currentWindow.to])
      .range([MARGIN.left, w - MARGIN.right]);
    y = scaleLinear().domain([0, 100]).range([bottom, top]);
    clipRect
      .attr('x', MARGIN.left)
      .attr('y', top)
      .attr('width', Math.max(0, w - MARGIN.left - MARGIN.right))
      .attr('height', Math.max(0, bottom - top));

    const gen = line<BsocPoint | null>()
      .defined((d): d is BsocPoint => d !== null)
      .x((d) => x!(d![0]))
      .y((d) => y!(d![1]));
    evPath
      .attr('stroke', spec.colors.ev)
      .attr('d', gen(spec.series.ev.points) ?? '');
    homePath
      .attr('stroke', spec.colors.home)
      .attr('d', gen(spec.series.home.points) ?? '');
    dashedPath
      .attr('stroke', spec.colors.ev)
      .attr(
        'd',
        spec.series.ev.dashed
          .map(([a, b]) => `M${x!(a[0])},${y!(a[1])}L${x!(b[0])},${y!(b[1])}`)
          .join('')
      );
    edgePath
      .attr('stroke', spec.colors.sessionLine)
      .attr(
        'd',
        spec.edgeLines
          .map((ts) => `M${x!(ts)},${top}L${x!(ts)},${bottom}`)
          .join('')
      );

    const bandHeight = Math.max(0, bottom - top);
    bandsG
      .selectAll<SVGRectElement, BsocSpec['bands'][number]>('rect.band-outer')
      .data(spec.bands)
      .join('rect')
      .attr('class', 'band-outer')
      .attr('x', (d) => x!(d.from))
      .attr('width', (d) => Math.max(0, x!(d.to) - x!(d.from)))
      .attr('y', top)
      .attr('height', bandHeight)
      .attr('fill', spec.colors.sessionTint);

    // Nested inner tint: each charging span over its session's band.
    const chargingSpans = spec.bands.flatMap((band) => band.charging);
    bandsInnerG
      .selectAll<SVGRectElement, BsocSpec['bands'][number]['charging'][number]>('rect.band-inner')
      .data(chargingSpans)
      .join('rect')
      .attr('class', 'band-inner')
      .attr('x', (d) => x!(d.from))
      .attr('width', (d) => Math.max(0, x!(d.to) - x!(d.from)))
      .attr('y', top)
      .attr('height', bandHeight)
      .attr('fill', spec.colors.sessionTintInner);

    // Ticks are absolute spec values; clip the set to the visible window
    // (ECharts' customValues clipped the same way at the grid).
    const tickTs = spec.xTicks
      .filter((t) => t.ts >= currentWindow!.from && t.ts <= currentWindow!.to)
      .map((t) => t.ts);
    xAxisG.attr('transform', `translate(0,${bottom})`).call(
      axisBottom(x)
        .tickValues(tickTs)
        .tickSize(AXIS_TICK_LENGTH)
        .tickFormat((d) => xLabels.get(+d) ?? formatXTick(+d))
    );
    xAxisG.select('.domain').remove();
    xAxisG.selectAll('.tick line').attr('stroke', AXIS_LABEL_COLOR);
    xAxisG.selectAll('.tick text').attr('fill', AXIS_LABEL_COLOR);

    yAxisG.attr('transform', `translate(${MARGIN.left},0)`).call(
      axisLeft(y)
        .tickValues(spec.yTicks.map((t) => t.value))
        .tickSize(AXIS_TICK_LENGTH)
        .tickFormat((d) => yLabels.get(+d) ?? `${d}%`)
    );
    yAxisG.select('.domain').remove();
    yAxisG.selectAll('.tick line').attr('stroke', AXIS_LABEL_COLOR);
    yAxisG.selectAll('.tick text').attr('fill', AXIS_LABEL_COLOR);

    positionSpinner(); // scales just moved — keep the anchor on the data
  };

  // Eased focus transition (animateTo): startTransition drives the window
  // through eased frames; any user input on the chart cancels it so a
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
    render();
    sink(win);
  };
  const onUserInput = (): void => cancelTransition();
  el.addEventListener('wheel', onUserInput, { passive: true, capture: true });
  el.addEventListener('pointerdown', onUserInput, { passive: true, capture: true });
  el.addEventListener('touchstart', onUserInput, { passive: true, capture: true });

  // Down-only cursor rule: a 1 px medium-light grey line at the pointer x —
  // the readout's anchor — visible only while a button/finger is down, and
  // truncated to the y-axis (plot) bounds. Two intersection markers sit where
  // it crosses the BSoC lines: stroked in the series color, 60% white fill.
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
  const evDot = makeDot(EV_COLOR);
  const homeDot = makeDot(HOME_COLOR);
  // Preload spinner: a child of the chart container, anchored in data space
  // by positionSpinner() (fixed 18 px size + spin animation live in app.css).
  const spinner = overlay({});
  spinner.className = 'chart-spinner';
  let currentPx: number | null = null;

  const positionDot = (dot: HTMLElement, ts: number | null, points: BsocPoint[]): void => {
    const value = ts === null ? null : sampleAtOrBefore(points, ts);
    if (ts === null || value === null || x === null || y === null) {
      dot.style.display = 'none';
      return;
    }
    dot.style.left = `${x(ts) - DOT_R}px`;
    dot.style.top = `${y(value) - DOT_R}px`;
    dot.style.display = 'block';
  };
  const setRule = (px: number | null): void => {
    currentPx = px;
    if (px === null || !Number.isFinite(px)) {
      rule.style.display = 'none';
      evDot.style.display = 'none';
      homeDot.style.display = 'none';
      return;
    }
    // Truncate to the y-axis (plot) bounds — the rule marks values, not margins.
    if (y !== null) {
      const top = y(100);
      const bottom = y(0);
      if (bottom > top) {
        rule.style.top = `${top}px`;
        rule.style.height = `${bottom - top}px`;
      }
    }
    rule.style.left = `${px}px`;
    rule.style.display = 'block';
    const ts = tsAtX(px);
    positionDot(evDot, ts, evReadout);
    positionDot(homeDot, ts, homeReadout);
  };
  /**
   * Anchor the spinner to the midpoint of the window being fetched: it pans
   * and zooms WITH the data (recomputed from the live scales each render)
   * while its size stays fixed; `.chart`'s overflow clips it when the
   * midpoint pans offscreen.
   */
  const positionSpinner = (): void => {
    if (loadingWin === null || x === null || y === null) {
      spinner.style.display = 'none';
      return;
    }
    const mid = (loadingWin.from + loadingWin.to) / 2;
    spinner.style.left = `${x(mid) - 9}px`; // −half of the CSS 18 px box
    spinner.style.top = `${y(50) - 9}px`; // plot vertical center
    spinner.style.display = 'block';
  };


  // Mouse: down-only rule + drag-scrub pan (the wheel path stays in
  // Then.svelte). The pan tracks on the window so the scrub survives the
  // cursor leaving the chart mid-drag (the multitouch article's pointer
  // capture note); the rule anchors at the exact press point (covering
  // click-without-move) and pins the readout there; release clears it.
  let dragging = false;
  let lastDragX: number | null = null;
  const onMouseDown = (event: MouseEvent): void => {
    if (event.button !== 0) return;
    dragging = true;
    const px = pointers(event, el)[0][0];
    lastDragX = px;
    setRule(px);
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
          spec.window.domain,
          panMsFor(dx, chartWidth(), spanOf(currentWindow))
        )
      );
    }
  };
  const onMouseMove = (event: MouseEvent): void => {
    const px = pointers(event, el)[0][0];
    // Pan first, then align the rule/dots to the scale the pan just moved.
    panDrag(px, event.buttons);
    // Rule is down-only: shown while a button is held, hidden on hover.
    setRule(event.buttons > 0 ? px : null);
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
    setRule(null);
  };
  const onMouseLeave = (): void => {
    setRule(null);
    pointerSink(null);
  };

  // Touch: single-finger drag-scrub + pinned readout, two-finger pinch zoom
  // anchored at the midpoint timestamp; `touchReadout` owns the readout's
  // pin/freeze/reset state (mid-pinch freeze, reset on full lift).
  let touchPhase: TouchPhase = { fingers: 0, multi: false };
  let pinchDist: number | null = null;
  let lastTouchX: number | null = null;
  const handleTouch = (kind: 'start' | 'move' | 'end', event: TouchEvent): void => {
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
        applyWin(zoomAt(currentWindow, spec.window.domain, anchor, dist / pinchDist));
      }
      pinchDist = dist;
      lastTouchX = null;
      return; // two or more fingers down: readout frozen (touchReadout 'freeze')
    }
    if (next.action === 'freeze') return; // still down: rule stays put
    if (next.action !== 'pin') setRule(null); // lifted: the rule is down-only
    if (next.action === 'keep') {
      lastTouchX = null;
      return; // single-finger lift: readout persists
    }
    if (next.action === 'reset') {
      lastTouchX = null;
      pointerSink(null);
      return;
    }
    // 'pin': single finger — scrub the window and pin the readout at the touch.
    const px = pointers(event, el)[0][0];
    if (kind === 'move' && lastTouchX !== null && currentWindow !== null && spec !== null) {
      const dx = px - lastTouchX;
      if (dx !== 0) {
        applyWin(
          panBy(
            currentWindow,
            spec.window.domain,
            panMsFor(dx, chartWidth(), spanOf(currentWindow))
          )
        );
      }
    }
    lastTouchX = px;
    setRule(px);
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
      xLabels = new Map(next.xTicks.map((t) => [t.ts, t.label]));
      yLabels = new Map(next.yTicks.map((t) => [t.value, t.label]));
      evReadout = next.series.ev.points.filter((p): p is BsocPoint => p !== null);
      homeReadout = next.series.home.points;
      currentWindow = next.window.visible;
      render();
      if (currentPx !== null) setRule(currentPx); // data reloaded under a held pointer
    },
    applyWindow: applyWin,
    animateTo(win, durationMs = FOCUS_DURATION_MS) {
      cancelTransition();
      cancelTransition = startTransition(
        transitionClock,
        currentWindow ?? win,
        win,
        (frame) => {
          currentWindow = frame;
          render();
          sink(frame);
        },
        durationMs
      );
    },
    onDataZoom(handler) {
      sink = handler;
    },
    onPointerMove(handler) {
      pointerSink = handler;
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
      setRule(null); // px anchors break across a resize; the readout re-syncs on move
      render();
    },
    dispose() {
      cancelTransition();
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
      evDot.remove();
      homeDot.remove();
      spinner.remove();
      svg.remove();
    },
  };
}

