/**
 * D3 binding for the system-monitor chart — consumes the renderer-neutral
 * `SysSpec` and implements the `SysChartHandle` seam. Scene rendering
 * (six bipolar areas around the centered zero line, axes) lives here;
 * interaction handling, cursor overlays, transitions, and the handle
 * plumbing are shared with the BSoC view in `chartViewCore.ts`.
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
  BATTERY_COLOR,
  formatKwh,
  GRID_COLOR,
  HOME_LOAD_COLOR,
  HOUR_MS,
  SOLAR_COLOR,
  SYS_SERIES_KEYS,
  weatherHoursInWindow,
  type SysPoint,
  type SysSeriesKey,
  type SysSpec,
} from './sysChart';
import { iconColor, iconGlyph, iconStride, irradianceColor, wmoIcon } from './weatherIcons';

export type SysChartHandle = CoreChartHandle<SysSpec>;

/**
 * Reserved headroom at the plot top for the weather bar: the areas' y
 * range stops below it, so the bar never overlaps the series (the
 * requirement's buffer) and the geometry stays put across the bar's
 * visibility gate.
 */
export const WEATHER_STRIP_PX = 24;

/** One color per group — import/export and charge/discharge share theirs. */
const SERIES_COLORS: Record<SysSeriesKey, string> = {
  solar: SOLAR_COLOR,
  gridImport: GRID_COLOR,
  gridExport: GRID_COLOR,
  batteryCharge: BATTERY_COLOR,
  batteryDischarge: BATTERY_COLOR,
  homeLoad: HOME_LOAD_COLOR,
};

/** A rendered weather glyph: the font glyph plus its contrast ink. */
interface WeatherIconDatum {
  ts: number;
  glyph: string;
  /** `iconColor`'s `light-dark()` fill; null → theme color (gap hour). */
  color: string | null;
}

export function createSysChart(
  el: HTMLElement,
  onDataZoom: (win: TimeWindow) => void
): SysChartHandle {
  let x: ScaleTime<number, number> | null = null;
  let y: ScaleLinear<number, number> | null = null;
  /** Baked tick labels from the spec (renderer stays label-agnostic). */
  let xLabels = new Map<number, string>();
  let yLabels = new Map<number, string>();
  /** Unit strings for the outermost y ticks — the second line under them. */
  let yUnits = new Map<number, string>();
  /** Null-free point copies for the readout dot lookup. */
  let readoutPoints: Record<SysSeriesKey, SysPoint[]> = {
    solar: [],
    gridImport: [],
    batteryCharge: [],
    batteryDischarge: [],
    gridExport: [],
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
  // Above the areas, inside the clip; fades via class past the gate.
  const weatherG = plot
    .append('g')
    .attr('class', 'weather-bar')
    .attr('aria-hidden', 'true');
  // Corner annotations: which side of the zero line is which. Appended
  // after the areas so they paint above them; low-contrast ink that
  // inverts with the color scheme (same contrast on either surface).
  const cornerG = plot.append('g').attr('class', 'corner-labels');
  const labelAdded = cornerG
    .append('text')
    .attr('class', 'corner-label')
    .attr('font-size', '11px')
    .attr('style', 'fill: light-dark(#a0a0a0, #5f5f5f)')
    .text('Energy added');
  const labelUsed = cornerG
    .append('text')
    .attr('class', 'corner-label')
    .attr('font-size', '11px')
    .attr('style', 'fill: light-dark(#a0a0a0, #5f5f5f)')
    .text('Energy used');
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
    yUnits = new Map<number, string>();
    for (const tick of spec.yTicks) {
      if (tick.unit !== undefined) yUnits.set(tick.value, tick.unit);
    }
    for (const key of SYS_SERIES_KEYS) {
      readoutPoints[key] = spec.series[key].filter((p): p is SysPoint => p !== null);
    }
    yDomain = spec.yDomain;

    const w = chartWidth();
    const h = el.clientHeight || FALLBACK_HEIGHT;
    const top = MARGIN.top;
    // Areas live below the reserved weather strip.
    const dataTop = top + WEATHER_STRIP_PX;
    const bottom = h - MARGIN.bottom;
    svg.attr('width', w).attr('height', h);
    // Corners: top just under the weather strip, bottom just above the axis.
    labelAdded.attr('x', MARGIN.left + 6).attr('y', dataTop + 14);
    labelUsed.attr('x', MARGIN.left + 6).attr('y', bottom - 6);
    x = scaleTime()
      .domain([win.from, win.to])
      .range([MARGIN.left, w - MARGIN.right]);
    // Bipolar domain: min < 0 < max, so y(0) lands at the data region's
    // center — below the strip, which keeps the areas out of the bar.
    y = scaleLinear()
      .domain([spec.yDomain.min, spec.yDomain.max])
      .range([bottom, dataTop]);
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

    // Weather bar: per-hour ramp rects (60% alpha) + stride-thinned
    // weather-icons glyphs in the reserved strip; the hidden class fades it
    // over 0.5 s. Hours filter to the live window each draw — the spec
    // carries the full fetched set (the render buffer), so a pan keeps
    // painting from loaded hours.
    const weather = spec.weather;
    weatherG.attr(
      'class',
      weather?.visible ? 'weather-bar' : 'weather-bar weather-hidden'
    );
    const hours = weatherHoursInWindow(weather?.hours ?? [], win);
    const rects = hours
      .map((hour) => ({
        from: hour.tsMs,
        to: hour.tsMs + HOUR_MS,
        fill: irradianceColor(hour.irradianceWm2),
      }))
      .filter((rect): rect is { from: number; to: number; fill: string } => rect.fill !== null);
    weatherG
      .selectAll<SVGRectElement, { from: number; to: number; fill: string }>('rect')
      .data(rects)
      .join('rect')
      .attr('x', (d) => x!(d.from))
      .attr('width', (d) => Math.max(0, x!(d.to) - x!(d.from)))
      .attr('y', top)
      .attr('height', WEATHER_STRIP_PX)
      .attr('fill', (d) => d.fill)
      .attr('fill-opacity', 0.6);

    const hourWidthPx = Math.abs(x!(win.from + HOUR_MS) - x!(win.from));
    const stride = iconStride(hourWidthPx);
    const icons = hours
      .filter((hour) => Math.floor(hour.tsMs / HOUR_MS) % stride === 0)
      .map((hour) => {
        const name = wmoIcon(hour.weatherCode, hour.isDay);
        return {
          ts: hour.tsMs + HOUR_MS / 2,
          glyph: name === null ? null : iconGlyph(name),
          color: iconColor(hour.irradianceWm2),
        };
      })
      .filter((icon): icon is WeatherIconDatum => icon.glyph !== null);
    weatherG
      .selectAll<SVGTextElement, WeatherIconDatum>('text')
      .data(icons)
      .join('text')
      .attr('class', 'wi-glyph')
      .attr('x', (d) => x!(d.ts))
      .attr('y', top + 16) // baseline near the strip's center for a 12 px glyph
      .attr('text-anchor', 'middle')
      .attr('font-size', '12px')
      // Inline fill overrides the CSS currentColor fallback with the glyph's
      // white/black contrast ink; gap hours carry no override.
      .attr('style', (d) => (d.color === null ? null : `fill: ${d.color}`))
      .text((d) => d.glyph);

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
    // Second line for the outer ticks: `kWh` stacked under the value,
    // right-aligned with it (the tspan reuses the tick text's x; the axis
    // resets textContent on every call, so this never duplicates).
    yAxisG.selectAll<SVGTextElement, number>('.tick text').each(function (value) {
      const unit = yUnits.get(value);
      if (unit !== undefined) {
        select(this)
          .append('tspan')
          .attr('x', this.getAttribute('x') ?? '0')
          .attr('dy', '1.15em')
          .text(unit);
      }
    });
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
