/**
 * D3 binding for the system-monitor chart (P2 step 6a) — the second D3
 * module on the Then page. Duplicates the `bsocChartView.ts` shell on
 * purpose (see the workplan's step-6 DRY section): the shipped BSoC view
 * stays untouched and stable, while this scene diverges structurally —
 * bipolar kWh areas around a centered zero line instead of bands/lines.
 * Shares the same MARGIN so both SVGs' x-scales pixel-align (the linked
 * cursor reads both legends at one timestamp).
 *
 * Window math + wheel path stay in Then.svelte (same as the BSoC chart);
 * drag-scrub, two-pointer pinch, and the down-only cursor rule live here.
 * SVG + HTML overlays, no `getBBox` (jsdom-testable).
 */
import { axisBottom, axisLeft } from 'd3-axis';
import { pointers, select } from 'd3-selection';
import { scaleLinear, scaleTime, type ScaleLinear, type ScaleTime } from 'd3-scale';
import { area, line } from 'd3-shape';
import {
  AXIS_LABEL_COLOR,
  AXIS_TICK_LENGTH,
  formatXTick,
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
  formatKwh,
  GRID_EXPORT_COLOR,
  GRID_IMPORT_COLOR,
  HOME_LOAD_COLOR,
  SOLAR_COLOR,
  SYS_SERIES_KEYS,
  type SysPoint,
  type SysSpec,
  type SysSeriesKey,
} from './sysChart';
import {
  FOCUS_DURATION_MS,
  startTransition,
  type TransitionClock,
} from './sessionsSelector';

export interface SysChartHandle {
  /** Apply the renderer-neutral scene (the window rides along in the spec). */
  setSpec(spec: SysSpec): void;
  /** Dispatch a programmatic zoom to `win` (fires the window-change handler). */
  applyWindow(win: TimeWindow): void;
  /** Ease the window to `win` (default 1 s), superseded by user input. */
  animateTo(win: TimeWindow, durationMs?: number): void;
  /** Replace the window-change sink (the page rebinds across effect runs). */
  onDataZoom(handler: (win: TimeWindow) => void): void;
  /** Replace the pointer sink: x-axis timestamp under the cursor, or null. */
  onPointerMove(handler: (tsMs: number | null) => void): void;
  /** Show the preload spinner anchored to `win`, or hide it with null. */
  setLoadingWindow(win: TimeWindow | null): void;
  /** Chart x pixel → axis timestamp (for cursor-anchored wheel zoom). */
  pixelToTs(px: number): number | null;
  width(): number;
  resize(): void;
  dispose(): void;
}

/**
 * Plot padding — MUST equal bsocChartView's MARGIN: the two charts stack
 * vertically and their x-scales must pixel-align for linked-cursor reads.
 */
const MARGIN = { top: 16, right: 16, bottom: 26, left: 46 };
/** jsdom has no layout — keep tick/pan math sane when the box measures 0. */
const FALLBACK_WIDTH = 600;
const FALLBACK_HEIGHT = 300;
/** Cursor-rule intersection marker: outer size incl. the 2 px stroke (px). */
const DOT_SIZE = 9;
const DOT_R = DOT_SIZE / 2;
/** Unique clip-path ids across every view on the page (own prefix + counter). */
let clipSeq = 0;

const SERIES_COLORS: Record<SysSeriesKey, string> = {
  solar: SOLAR_COLOR,
  gridExport: GRID_EXPORT_COLOR,
  gridImport: GRID_IMPORT_COLOR,
  homeLoad: HOME_LOAD_COLOR,
};

export function createSysChart(
  el: HTMLElement,
  onDataZoom: (win: TimeWindow) => void
): SysChartHandle {
  let sink = onDataZoom;
  let pointerSink: (tsMs: number | null) => void = () => {};
  let spec: SysSpec | null = null;
  let currentWindow: TimeWindow | null = null;
  let x: ScaleTime<number, number> | null = null;
  let y: ScaleLinear<number, number> | null = null;
  /** Baked tick labels from the spec (renderer stays label-agnostic). */
  let xLabels = new Map<number, string>();
  let yLabels = new Map<number, string>();
  /** Null-free point copies for the readout dot lookup. */
  let readoutPoints: Record<SysSeriesKey, SysPoint[]> = {
    solar: [],
    gridExport: [],
    gridImport: [],
    homeLoad: [],
  };
  /** Window whose preload is in flight (spinner anchor), null = hidden. */
  let loadingWin: TimeWindow | null = null;
  const chartWidth = (): number => el.clientWidth || FALLBACK_WIDTH;
  const tsAtX = (px: number): number | null => (x !== null ? +x.invert(px) : null);

  if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
  const clipId = `evcc-sys-plot-${++clipSeq}`;
  const svg = select(el).append('svg');
  const clipRect = svg
    .append('defs')
    .append('clipPath')
    .attr('id', clipId)
    .append('rect');
  const plot = svg.append('g').attr('clip-path', `url(#${clipId})`);
  const fillsG = plot.append('g');
  const edgesG = plot.append('g');
  const zeroG = plot.append('g');
  const xAxisG = svg.append('g');
  const yAxisG = svg.append('g');
  const zeroPath = zeroG
    .append('path')
    .attr('class', 'zero-line')
    .attr('fill', 'none')
    .attr('stroke-width', 1);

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
    // Bipolar domain: min < 0 < max, so y(0) lands dead center.
    y = scaleLinear()
      .domain([spec.yDomain.min, spec.yDomain.max])
      .range([bottom, top]);
    clipRect
      .attr('x', MARGIN.left)
      .attr('y', top)
      .attr('width', Math.max(0, w - MARGIN.left - MARGIN.right))
      .attr('height', Math.max(0, bottom - top));

    // Areas span zero → value: positive series rise, negative sink.
    const genArea = area<SysPoint | null>()
      .defined((d): d is SysPoint => d !== null)
      .x((d) => x!(d![0]))
      .y0(y!(0))
      .y1((d) => y!(d![1]));
    const genEdge = line<SysPoint | null>()
      .defined((d): d is SysPoint => d !== null)
      .x((d) => x!(d![0]))
      .y((d) => y!(d![1]));

    const rows = SYS_SERIES_KEYS.map((key) => ({ key, points: spec!.series[key] }));
    fillsG
      .selectAll<SVGPathElement, { key: SysSeriesKey; points: Array<SysPoint | null> }>(
        'path.area'
      )
      .data(rows)
      .join('path')
      .attr('class', (d) => `area area-${d.key}`)
      .attr('stroke', 'none')
      .attr('fill', (d) => spec!.colors[d.key])
      .attr('fill-opacity', 0.35)
      .attr('d', (d) => genArea(d.points) ?? '');
    edgesG
      .selectAll<SVGPathElement, { key: SysSeriesKey; points: Array<SysPoint | null> }>(
        'path.area-edge'
      )
      .data(rows)
      .join('path')
      .attr('class', (d) => `area-edge area-edge-${d.key}`)
      .attr('fill', 'none')
      .attr('stroke', (d) => spec!.colors[d.key])
      .attr('stroke-width', 1.5)
      .attr('d', (d) => genEdge(d.points) ?? '');

    zeroPath
      .attr('stroke', spec.colors.zeroLine)
      .attr('d', `M${MARGIN.left},${y(0)}L${w - MARGIN.right},${y(0)}`);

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
        .tickFormat((d) => yLabels.get(+d) ?? formatKwh(+d))
    );
    yAxisG.select('.domain').remove();
    yAxisG.selectAll('.tick line').attr('stroke', AXIS_LABEL_COLOR);
    yAxisG.selectAll('.tick text').attr('fill', AXIS_LABEL_COLOR);

    positionSpinner(); // scales just moved — keep the anchor on the data
  };

  // Eased focus transition (animateTo): any user input cancels it so a
  // wheel/pinch/drag supersedes the programmatic zoom (same as bsocChartView).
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

  // Down-only cursor rule: a 1 px medium-light grey line at the pointer x,
  // truncated to the plot bounds; four intersection markers sit where it
  // crosses the area edges (stroked in the series color, 60% white fill).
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
  const dots: Record<SysSeriesKey, HTMLElement> = {
    solar: makeDot(SOLAR_COLOR),
    gridExport: makeDot(GRID_EXPORT_COLOR),
    gridImport: makeDot(GRID_IMPORT_COLOR),
    homeLoad: makeDot(HOME_LOAD_COLOR),
  };
  // Preload spinner: child of the chart container, anchored in data space
  // (fixed 18 px + spin animation live in app.css).
  const spinner = overlay({});
  spinner.className = 'chart-spinner';
  let currentPx: number | null = null;

  const positionDot = (dot: HTMLElement, ts: number | null, points: SysPoint[]): void => {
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
      for (const key of SYS_SERIES_KEYS) dots[key].style.display = 'none';
      return;
    }
    // Truncate to the y-axis (plot) bounds — the rule marks values, not margins.
    if (y !== null && spec !== null) {
      const top = y(spec.yDomain.max);
      const bottom = y(spec.yDomain.min);
      rule.style.top = `${top}px`;
      rule.style.height = `${Math.max(0, bottom - top)}px`;
    }
    rule.style.left = `${px}px`;
    rule.style.display = 'block';
    const ts = tsAtX(px);
    for (const key of SYS_SERIES_KEYS) positionDot(dots[key], ts, readoutPoints[key]);
  };
  /**
   * Anchor the spinner to the midpoint of the window being fetched: it pans
   * and zooms WITH the data; `.chart`'s overflow clips it offscreen.
   */
  /**
   * Anchor the spinner to the midpoint of the window being fetched: it pans
   * and zooms WITH the data; `.chart`'s overflow clips it offscreen.
   */
  const positionSpinner = (): void => {
    if (loadingWin === null || x === null || y === null) {
      spinner.style.display = 'none';
      return;
    }
    const mid = (loadingWin.from + loadingWin.to) / 2;
    spinner.style.left = `${x(mid) - 9}px`; // −half of the CSS 18 px box
    spinner.style.top = `${y(0) - 9}px`; // symmetric domain → plot center
    spinner.style.display = 'block';
  };

  // Mouse: down-only rule + drag-scrub pan (the wheel path stays in
  // Then.svelte). The pan tracks on the window so the scrub survives the
  // cursor leaving the chart mid-drag; the rule anchors at the exact press
  // point and pins the readout there; release clears it.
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
  // bubbling from the chart itself are skipped (its own handler panned them).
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
    // Re-anchor the pinch baseline whenever the touch set changes: an added
    // or lifted finger must never zoom against a stale distance.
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
    // Cancel the touch at the source: no emulated mousemove/click, no
    // long-press callout, no double-tap page zoom.
    event.preventDefault();
    handleTouch('start', event);
  };
  const onTouchMove = (event: TouchEvent): void => {
    // Chart gestures consume the touch — keep the page from scrolling or
    // pinch-zooming underneath.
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
  // Non-passive so the preventDefaults take: touchstart suppresses the
  // browser's emulated mouse events; touchmove blocks residual page scroll.
  el.addEventListener('touchstart', onTouchStart, { passive: false, capture: true });
  el.addEventListener('touchmove', onTouchMove, { passive: false, capture: true });
  el.addEventListener('touchend', onTouchEnd, { passive: true, capture: true });
  el.addEventListener('touchcancel', onTouchEnd, { passive: true, capture: true });

  return {
    setSpec(next) {
      spec = next;
      xLabels = new Map(next.xTicks.map((t) => [t.ts, t.label]));
      yLabels = new Map(next.yTicks.map((t) => [t.value, t.label]));
      for (const key of SYS_SERIES_KEYS) {
        readoutPoints[key] = next.series[key].filter((p): p is SysPoint => p !== null);
      }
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
      for (const key of SYS_SERIES_KEYS) dots[key].remove();
      spinner.remove();
      svg.remove();
    },
  };
}
