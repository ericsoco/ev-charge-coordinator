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
  AXIS_LABEL_FONT_PX,
  AXIS_LABEL_MUTED_COLOR,
  AXIS_LABEL_STRONG_COLOR,
  AXIS_TICK_LENGTH,
  formatXTick,
  sliceBrokenRun,
  spanOf,
  xTickLabelPlacement,
  xTicksInWindow,
  yTicksMinSpacing,
  Y_TICK_LABEL_INSET_PX,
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
  SYS_DIRECTION,
  SYS_SERIES_KEYS,
  weatherHoursInWindow,
  type SysPoint,
  type SysSeriesKey,
  type SysSpec,
} from './sysChart';
import {
  iconColor,
  iconFitsInRect,
  iconGlyph,
  iconStride,
  ICON_FONT_PX,
  IRRADIANCE_FILL_ALPHA,
  irradianceColor,
  wmoIcon,
} from './weatherIcons';

export type SysChartHandle = CoreChartHandle<SysSpec>;

/**
 * Reserved headroom at the plot top for the weather bar: the areas' y
 * range stops below it, so the bar never overlaps the series (the
 * requirement's buffer) and the geometry stays put across the bar's
 * visibility gate.
 */
export const WEATHER_STRIP_PX = 24;

/** Area fill opacity at the gradient's dark end — the former flat fill. */
export const AREA_FILL_OPACITY = 0.75;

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
  /** Ts of the significant period-boundary ticks — bolder mark + label. */
  let xBold = new Set<number>();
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
  const defs = svg.append('defs');
  const clipRect = defs.append('clipPath').attr('id', clipId).append('rect');
  // Per-series alpha ramp for the area fills: AREA_FILL_OPACITY at the
  // chart's extreme pixel (peak above / trough below the zero line)
  // down to zero AT the centerline — vertical (x1 = x2), userSpaceOnUse
  // so every series shares the same extreme positions.
  for (const key of SYS_SERIES_KEYS) {
    const gradient = defs
      .append('linearGradient')
      .attr('id', `${clipId}-${key}`)
      .attr('gradientUnits', 'userSpaceOnUse')
      .attr('x1', 0)
      .attr('x2', 0);
    // Above: dark at y1 (the peak). Below the ramp reflects — dark at y2
    // (the trough), clear at y1 (the centerline).
    const stops =
      SYS_DIRECTION[key] === 1
        ? [
            { offset: '0%', opacity: AREA_FILL_OPACITY },
            { offset: '100%', opacity: 0 },
          ]
        : [
            { offset: '0%', opacity: 0 },
            { offset: '100%', opacity: AREA_FILL_OPACITY },
          ];
    for (const stop of stops) {
      gradient
        .append('stop')
        .attr('offset', stop.offset)
        .attr('stop-color', SERIES_COLORS[key])
        .attr('stop-opacity', stop.opacity);
    }
  }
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
    xBold = new Set(spec.xTicks.filter((t) => t.bold).map((t) => t.ts));
    yLabels = new Map(spec.yTicks.map((t) => [t.value, t.label]));
    yUnits = new Map<number, string>();
    for (const tick of spec.yTicks) {
      if (tick.unit !== undefined) yUnits.set(tick.value, tick.unit);
    }
    // Render buffer: the spec carries every session-cached point, so each
    // draw narrows to the live window plus one span of context per side —
    // bounded path building at any cache size (the clip cuts the overflow).
    const bufFrom = win.from - spanOf(win);
    const bufTo = win.to + spanOf(win);
    const sliced = {} as Record<SysSeriesKey, Array<SysPoint | null>>;
    for (const key of SYS_SERIES_KEYS) {
      sliced[key] = sliceBrokenRun(spec.series[key], bufFrom, bufTo);
      readoutPoints[key] = sliced[key].filter((p): p is SysPoint => p !== null);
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
    // Right-inset (anchored inward) so they clear the inside-left y labels.
    labelAdded.attr('x', w - 6).attr('y', dataTop + 14).attr('text-anchor', 'end');
    labelUsed.attr('x', w - 6).attr('y', bottom - 6).attr('text-anchor', 'end');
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

    // Ramp box: the shown series' extreme pixels within the window → the
    // centerline, vertical (no angle). Above series ramp down from the
    // peak; below series ramp up from the centerline to the trough.
    let peakY = Infinity;
    let troughY = -Infinity;
    for (const key of SYS_SERIES_KEYS) {
      for (const point of readoutPoints[key]) {
        if (point[0] < win.from || point[0] > win.to) continue;
        const pointY = y(point[1]);
        peakY = Math.min(peakY, pointY);
        troughY = Math.max(troughY, pointY);
      }
    }
    if (!Number.isFinite(peakY)) peakY = y(spec.yDomain.max);
    if (!Number.isFinite(troughY)) troughY = y(spec.yDomain.min);
    for (const key of SYS_SERIES_KEYS) {
      const gradient = defs.select<SVGLinearGradientElement>(`#${clipId}-${key}`);
      if (SYS_DIRECTION[key] === 1) {
        gradient.attr('y1', peakY).attr('y2', y(0));
      } else {
        gradient.attr('y1', y(0)).attr('y2', troughY);
      }
    }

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

    const rows = SYS_SERIES_KEYS.map((key) => ({ key, points: sliced[key] }));
    fillsG
      .selectAll<SVGPathElement, { key: SysSeriesKey; points: Array<SysPoint | null> }>(
        'path.area'
      )
      .data(rows)
      .join('path')
      .attr('class', (d) => `area area-${d.key}`)
      .attr('stroke', 'none')
      .attr('fill', (d) => `url(#${clipId}-${d.key})`)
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

    // Weather bar: per-hour ramp rects + stride-thinned weather-icons glyphs
    // in the reserved strip; the hidden class fades it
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
      .attr('fill-opacity', IRRADIANCE_FILL_ALPHA);

    const hourWidthPx = Math.abs(x!(win.from + HOUR_MS) - x!(win.from));
    // Glyphs draw only while one fits inside its hour's rect — zoomed out
    // past that width the rects alone carry the weather.
    const stride = iconStride(hourWidthPx);
    const icons = iconFitsInRect(hourWidthPx)
      ? hours
          .filter((hour) => Math.floor(hour.tsMs / HOUR_MS) % stride === 0)
          .map((hour) => {
            const name = wmoIcon(hour.weatherCode, hour.isDay);
            return {
              ts: hour.tsMs + HOUR_MS / 2,
              glyph: name === null ? null : iconGlyph(name),
              color: iconColor(hour.irradianceWm2),
            };
          })
          .filter((icon): icon is WeatherIconDatum => icon.glyph !== null)
      : [];
    weatherG
      .selectAll<SVGTextElement, WeatherIconDatum>('text')
      .data(icons)
      .join('text')
      .attr('class', 'wi-glyph')
      .attr('x', (d) => x!(d.ts))
      .attr('y', top + 16) // baseline near the strip's center for a 12 px glyph
      .attr('text-anchor', 'middle')
      .attr('font-size', `${ICON_FONT_PX}px`)
      // Inline fill overrides the CSS currentColor fallback with the glyph's
      // white/black contrast ink; gap hours carry no override.
      .attr('style', (d) => (d.color === null ? null : `fill: ${d.color}`))
      .text((d) => d.glyph);

    // Top + bottom rules in the axis-tick color frame the strip (they ride
    // the group's fade past the one-month visibility gate).
    weatherG
      .selectAll<SVGLineElement, number>('line.weather-edge')
      .data([0, 1])
      .join('line')
      .attr('class', 'weather-edge')
      .attr('x1', MARGIN.left)
      .attr('x2', w - MARGIN.right)
      .attr('y1', (d) => (d === 0 ? top : top + WEATHER_STRIP_PX))
      .attr('y2', (d) => (d === 0 ? top : top + WEATHER_STRIP_PX))
      .attr('stroke', AXIS_LABEL_COLOR);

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
    // axis. The outer label blocks shift off their tick — the bottom one up
    // (clears the x tick row), the top one down (clears the weather strip).
    // The ladder thins to Y_TICK_MIN_GAP_PX on short plots; the zero tick is
    // an anchor (the zero line's label), the outer pair always renders.
    const yTicks = yTicksMinSpacing(
      spec.yTicks.map((t) => t.value),
      spec.yDomain,
      bottom - dataTop,
      [0]
    );
    yAxisG.attr('transform', `translate(${MARGIN.left},0)`).call(
      axisLeft(y)
        .tickValues(yTicks)
        .tickSize(-AXIS_TICK_LENGTH)
        .tickFormat((d) => yLabels.get(+d) ?? formatKwh(+d))
    );
    yAxisG.select('.domain').remove();
    yAxisG.selectAll('.tick line').attr('stroke', AXIS_LABEL_COLOR);
    yAxisG
      .selectAll<SVGTextElement, number>('.tick text')
      .attr('fill', AXIS_LABEL_COLOR)
      .attr('font-size', AXIS_LABEL_FONT_PX)
      .attr('x', Y_TICK_LABEL_INSET_PX)
      .attr('text-anchor', 'start')
      .attr('dy', (_, i) =>
        i === 0 ? '-1.65em' : i === yTicks.length - 1 ? '1.02em' : '0.32em'
      );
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
