/**
 * D3 binding for the BSoC chart — consumes the renderer-neutral
 * `BsocSpec` and implements the `ChartHandle` seam `Then.svelte` drives.
 * Scene rendering (dual lines, bands, gap dashes, axes) lives here;
 * interaction handling, cursor overlays, transitions, and the handle
 * plumbing are shared with the system-monitor view in `chartViewCore.ts`.
 *
 * SVG + HTML overlays, no `getBBox` (jsdom-testable): lines/axes/bands are
 * SVG; the down-only cursor rule and intersection dots stay absolutely
 * positioned divs for pixel parity with the canvas view.
 */
import { axisBottom, axisLeft } from 'd3-axis';
import { select } from 'd3-selection';
import { scaleLinear, scaleTime, type ScaleLinear, type ScaleTime } from 'd3-scale';
import { line } from 'd3-shape';
import {
  AXIS_LABEL_COLOR,
  AXIS_TICK_LENGTH,
  EV_COLOR,
  HOME_COLOR,
  formatXTick,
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

export function createChart(
  el: HTMLElement,
  onDataZoom: (win: TimeWindow) => void
): ChartHandle {
  let x: ScaleTime<number, number> | null = null;
  let y: ScaleLinear<number, number> | null = null;
  /** Baked tick labels from the spec (renderer stays label-agnostic). */
  let xLabels = new Map<number, string>();
  let yLabels = new Map<number, string>();
  /** Null-free point copies for the readout dot lookup. */
  let evReadout: BsocPoint[] = [];
  let homeReadout: BsocPoint[] = [];
  const chartWidth = (): number => chartWidthOf(el);

  if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
  const clipId = nextClipId();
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
    evReadout = spec.series.ev.points.filter((p): p is BsocPoint => p !== null);
    homeReadout = spec.series.home.points;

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

    // Ticks are absolute spec values; clip the set to the visible window.
    const tickTs = spec.xTicks
      .filter((t) => t.ts >= win.from && t.ts <= win.to)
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
