/**
 * D3 binding for the system-monitor chart — consumes the renderer-neutral
 * `SysSpec` and implements the `SysChartHandle` seam. Scene rendering
 * (bipolar areas, centered zero line, axes) lives here; interaction
 * handling, cursor overlays, transitions, and the handle plumbing are
 * shared with the BSoC view in `chartViewCore.ts`.
 *
 * SVG + HTML overlays, no `getBBox` (jsdom-testable).
 */
import { axisBottom, axisLeft } from 'd3-axis';
import { select } from 'd3-selection';
import { scaleLinear, scaleTime, type ScaleLinear, type ScaleTime } from 'd3-scale';
import { area, line } from 'd3-shape';
import {
  AXIS_LABEL_COLOR,
  AXIS_TICK_LENGTH,
  formatXTick,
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
import {
  formatKwh,
  GRID_EXPORT_COLOR,
  GRID_IMPORT_COLOR,
  HOME_LOAD_COLOR,
  SOLAR_COLOR,
  SYS_SERIES_KEYS,
  type SysPoint,
  type SysSeriesKey,
  type SysSpec,
} from './sysChart';

export type SysChartHandle = CoreChartHandle<SysSpec>;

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
  /** Current bipolar domain — the rule/spinner bounds derive from it. */
  let yDomain: { min: number; max: number } | null = null;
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

  const render = (spec: SysSpec, win: TimeWindow): void => {
    xLabels = new Map(spec.xTicks.map((t) => [t.ts, t.label]));
    yLabels = new Map(spec.yTicks.map((t) => [t.value, t.label]));
    for (const key of SYS_SERIES_KEYS) {
      readoutPoints[key] = spec.series[key].filter((p): p is SysPoint => p !== null);
    }
    yDomain = spec.yDomain;

    const w = chartWidth();
    const h = el.clientHeight || FALLBACK_HEIGHT;
    const top = MARGIN.top;
    const bottom = h - MARGIN.bottom;
    svg.attr('width', w).attr('height', h);
    x = scaleTime()
      .domain([win.from, win.to])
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

    const rows = SYS_SERIES_KEYS.map((key) => ({ key, points: spec.series[key] }));
    fillsG
      .selectAll<SVGPathElement, { key: SysSeriesKey; points: Array<SysPoint | null> }>(
        'path.area'
      )
      .data(rows)
      .join('path')
      .attr('class', (d) => `area area-${d.key}`)
      .attr('stroke', 'none')
      .attr('fill', (d) => spec.colors[d.key])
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
      .attr('stroke', (d) => spec.colors[d.key])
      .attr('stroke-width', 1.5)
      .attr('d', (d) => genEdge(d.points) ?? '');

    zeroPath
      .attr('stroke', spec.colors.zeroLine)
      .attr('d', `M${MARGIN.left},${y(0)}L${w - MARGIN.right},${y(0)}`);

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
        .tickFormat((d) => yLabels.get(+d) ?? formatKwh(+d))
    );
    yAxisG.select('.domain').remove();
    yAxisG.selectAll('.tick line').attr('stroke', AXIS_LABEL_COLOR);
    yAxisG.selectAll('.tick text').attr('fill', AXIS_LABEL_COLOR);
  };

  const config: ChartViewConfig<SysSpec> = {
    window: (spec) => spec.window,
    render,
    tsAtX: (px) => (x !== null ? +x.invert(px) : null),
    xAtTs: (ts) => (x !== null ? x(ts) : null),
    markerPx: (ts, value) => (x === null || y === null ? null : { x: x(ts), y: y(value) }),
    ruleBounds: () =>
      y === null || yDomain === null
        ? null
        : { top: y(yDomain.max), bottom: y(yDomain.min) },
    markers: () =>
      SYS_SERIES_KEYS.map((key) => ({ color: SERIES_COLORS[key], points: readoutPoints[key] })),
    teardown: () => svg.remove(),
  };
  return createChartViewCore<SysSpec>(el, onDataZoom, config);
}
