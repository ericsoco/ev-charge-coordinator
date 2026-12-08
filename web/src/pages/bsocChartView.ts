/**
 * D3 binding for the BSoC chart — consumes the renderer-neutral
 * `BsocSpec` and implements the `ChartHandle` seam `Then.svelte` drives.
 * Scene rendering (dual lines, the home-line alpha fill, bands, gap
 * dashes, axes) lives here; interaction handling, cursor overlays,
 * transitions, and the handle plumbing are shared with the
 * system-monitor view in `chartViewCore.ts`.
 *
 * SVG + HTML overlays, no `getBBox` (jsdom-testable): lines/axes/bands are
 * SVG; the persistent cursor rule and intersection dots stay absolutely
 * positioned divs for pixel parity with the canvas view.
 */
import { axisBottom, axisLeft } from 'd3-axis';
import { select } from 'd3-selection';
import { scaleLinear, scaleTime, type ScaleLinear, type ScaleTime } from 'd3-scale';
import { area, line } from 'd3-shape';
import {
  AXIS_LABEL_COLOR,
  AXIS_LABEL_FONT_PX,
  AXIS_LABEL_MUTED_COLOR,
  AXIS_LABEL_STRONG_COLOR,
  AXIS_TICK_LENGTH,
  EV_COLOR,
  HOME_COLOR,
  formatXTick,
  pointsInWindow,
  sliceBrokenRun,
  spanOf,
  xTickLabelPlacement,
  xTicksInWindow,
  yTicksMinSpacing,
  Y_TICK_LABEL_INSET_PX,
  type BsocPoint,
  type BsocSpec,
  type TimeWindow,
} from './bsocChart';
import {
  chartWidthOf,
  createChartViewCore,
  FALLBACK_HEIGHT,
  MARGIN,
  nextClipId,
  type ChartViewConfig,
  type CoreChartHandle,
} from './chartViewCore';

export type ChartHandle = CoreChartHandle<BsocSpec>;

/** Fill opacity at the home-line ramp's dark end — mirrors the sys chart. */
export const AREA_FILL_OPACITY = 0.75;

export function createChart(
  el: HTMLElement,
  onDataZoom: (win: TimeWindow) => void
): ChartHandle {
  let x: ScaleTime<number, number> | null = null;
  let y: ScaleLinear<number, number> | null = null;
  /** Baked tick labels from the spec (renderer stays label-agnostic). */
  let xLabels = new Map<number, string>();
  let yLabels = new Map<number, string>();
  /** Ts of the significant period-boundary ticks — bolder mark + label. */
  let xBold = new Set<number>();
  /** Null-free point copies for the readout dot lookup. */
  let evReadout: BsocPoint[] = [];
  let homeReadout: BsocPoint[] = [];
  const chartWidth = (): number => chartWidthOf(el);

  if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
  const clipId = nextClipId();
  const svg = select(el).append('svg');
  const defs = svg.append('defs');
  const clipRect = defs.append('clipPath').attr('id', clipId).append('rect');
  // Alpha ramp for the home-battery under-line fill: dark at the line's
  // highest visible point, clear at the 0% baseline — vertical
  // (x1 = x2), userSpaceOnUse; the sys chart's area-ramp technique.
  const homeFillGradient = defs
    .append('linearGradient')
    .attr('id', `${clipId}-home-fill`)
    .attr('gradientUnits', 'userSpaceOnUse')
    .attr('x1', 0)
    .attr('x2', 0);
  homeFillGradient
    .append('stop')
    .attr('offset', '0%')
    .attr('stop-color', HOME_COLOR)
    .attr('stop-opacity', AREA_FILL_OPACITY);
  homeFillGradient
    .append('stop')
    .attr('offset', '100%')
    .attr('stop-color', HOME_COLOR)
    .attr('stop-opacity', 0);
  const plot = svg.append('g').attr('clip-path', `url(#${clipId})`);
  const bandsG = plot.append('g');
  // Charging spans ride in their own group so they always stack above the
  // outer tint but below the series lines.
  const bandsInnerG = plot.append('g');
  // Home-battery under-line fill: above the session bands, below the lines.
  const homeAreaPath = plot
    .append('path')
    .attr('class', 'home-area')
    .attr('stroke', 'none')
    .attr('fill', `url(#${clipId}-home-fill)`);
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
    .attr('stroke-dasharray', '5 5');
  const edgePath = edgesG
    .append('path')
    .attr('fill', 'none')
    .attr('stroke-width', 1)
    .attr('stroke-dasharray', '5 5')
    .attr('opacity', 0.6);

  const render = (spec: BsocSpec, win: TimeWindow): void => {
    xLabels = new Map(spec.xTicks.map((t) => [t.ts, t.label]));
    yLabels = new Map(spec.yTicks.map((t) => [t.value, t.label]));
    xBold = new Set(spec.xTicks.filter((t) => t.bold).map((t) => t.ts));
    // Render buffer: the spec carries every session-cached point, so each
    // draw narrows to the live window plus one span of context per side —
    // bounded path building at any cache size (the clip cuts the overflow).
    const bufFrom = win.from - spanOf(win);
    const bufTo = win.to + spanOf(win);
    const evRun = sliceBrokenRun(spec.series.ev.points, bufFrom, bufTo);
    evReadout = evRun.filter((p): p is BsocPoint => p !== null);
    homeReadout = pointsInWindow(spec.series.home.points, bufFrom, bufTo);
    const evDashed = spec.series.ev.dashed.filter(([a, b]) => b[0] >= bufFrom && a[0] <= bufTo);

    const w = chartWidth();
    const h = el.clientHeight || FALLBACK_HEIGHT;
    const top = MARGIN.top;
    const bottom = h - MARGIN.bottom;
    svg.attr('width', w).attr('height', h);
    x = scaleTime()
      .domain([win.from, win.to])
      .range([MARGIN.left, w - MARGIN.right]);
    y = scaleLinear().domain([0, 100]).range([bottom, top]);
    clipRect
      .attr('x', MARGIN.left)
      .attr('y', top)
      .attr('width', Math.max(0, w - MARGIN.left - MARGIN.right))
      .attr('height', Math.max(0, bottom - top));

    // Ramp box: the home line's highest visible point → the 0% baseline
    // (the fill's bottom edge), vertical. Hidden/empty → box collapses
    // to the top (the fill has no points to paint anyway).
    let peakY = Infinity;
    for (const point of homeReadout) {
      if (point[0] < win.from || point[0] > win.to) continue;
      peakY = Math.min(peakY, y!(point[1]));
    }
    homeFillGradient.attr('y1', Number.isFinite(peakY) ? peakY : top).attr('y2', y!(0));

    const gen = line<BsocPoint | null>()
      .defined((d): d is BsocPoint => d !== null)
      .x((d) => x!(d![0]))
      .y((d) => y!(d![1]));
    const genHomeArea = area<BsocPoint>()
      .x((d) => x!(d[0]))
      .y0(y!(0))
      .y1((d) => y!(d[1]));
    homeAreaPath.attr('d', genHomeArea(homeReadout) ?? '');
    evPath.attr('stroke', spec.colors.ev).attr('d', gen(evRun) ?? '');
    homePath.attr('stroke', spec.colors.home).attr('d', gen(homeReadout) ?? '');
    dashedPath
      .attr('stroke', spec.colors.ev)
      .attr(
        'd',
        evDashed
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

    // Baked tick positions span the loaded bounds (the render buffer); slice
    // to the live window every draw so a pan within loaded data is labeled at
    // once — the debounced spec rebuild only refreshes labels/step.
    const tickTs = xTicksInWindow(
      spec.xTicks.map((t) => t.ts),
      win,
      w
    );
    xAxisG.attr('transform', `translate(0,${bottom})`).call(
      axisBottom(x)
        .tickValues(tickTs)
        .tickSize(AXIS_TICK_LENGTH)
        .tickFormat((d) => xLabels.get(+d) ?? formatXTick(+d))
    );
    xAxisG.select('.domain').remove();
    xAxisG.selectAll('.tick line').attr('stroke', AXIS_LABEL_COLOR);
    // Significant period boundaries (date labels at sub-day zoom, month
    // starts at the 1-day step): bolder tick mark + label in darker ink; the
    // ordinary labels stay lighter so the boundary reads at a glance.
    xAxisG
      .selectAll<SVGLineElement, number>('.tick line')
      .attr('stroke-width', (d) => (xBold.has(d) ? 2 : null));
    xAxisG
      .selectAll<SVGTextElement, number>('.tick text')
      .attr('font-size', AXIS_LABEL_FONT_PX)
      .attr('text-anchor', (d) => xTickLabelPlacement(x!(d), w).textAnchor)
      .attr('x', (d) => xTickLabelPlacement(x!(d), w).dxPx)
      .attr('font-weight', (d) => (xBold.has(d) ? 'bold' : null))
      .attr('fill', (d) => (xBold.has(d) ? AXIS_LABEL_STRONG_COLOR : AXIS_LABEL_MUTED_COLOR));

    // Y labels live inside the plot (the x axis is full-bleed — nothing may
    // consume the left gutter): inward tick marks, labels just right of the
    // axis. The bottom label rides above its tick so it clears the x tick row.
    // The ladder thins to Y_TICK_MIN_GAP_PX on short plots (outer pair kept).
    const [yMin, yMax] = y.domain();
    const yTicks = yTicksMinSpacing(
      spec.yTicks.map((t) => t.value),
      { min: yMin, max: yMax },
      bottom - top
    );
    yAxisG.attr('transform', `translate(${MARGIN.left},0)`).call(
      axisLeft(y)
        .tickValues(yTicks)
        .tickSize(-AXIS_TICK_LENGTH)
        .tickFormat((d) => yLabels.get(+d) ?? `${d}%`)
    );
    yAxisG.select('.domain').remove();
    yAxisG.selectAll('.tick line').attr('stroke', AXIS_LABEL_COLOR);
    yAxisG
      .selectAll<SVGTextElement, number>('.tick text')
      .attr('fill', AXIS_LABEL_COLOR)
      .attr('font-size', AXIS_LABEL_FONT_PX)
      .attr('x', Y_TICK_LABEL_INSET_PX)
      .attr('text-anchor', 'start')
      .attr('dy', (_, i) => (i === 0 ? '-0.5em' : '0.32em'));
  };

  const config: ChartViewConfig<BsocSpec> = {
    window: (spec) => spec.window,
    render,
    tsAtX: (px) => (x !== null ? +x.invert(px) : null),
    xAtTs: (ts) => (x !== null ? x(ts) : null),
    markerPx: (ts, value) => (x === null || y === null ? null : { x: x(ts), y: y(value) }),
    ruleBounds: () => (y === null ? null : { top: y(100), bottom: y(0) }),
    markers: () => [
      { color: EV_COLOR, points: evReadout },
      { color: HOME_COLOR, points: homeReadout },
    ],
    teardown: () => svg.remove(),
  };
  return createChartViewCore<BsocSpec>(el, onDataZoom, config);
}
