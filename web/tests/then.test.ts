import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Then from '../src/pages/Then.svelte';
import thenSource from '../src/pages/Then.svelte?raw';
import { session } from '../src/lib/apiSession.svelte';
import { resetDataCaches } from '../src/lib/dataCache';
import { easeOutCubic } from '../src/pages/sessionsSelector';
import type {
  SeriesMetricName,
  SeriesResult,
  SessionSummary,
  WeatherHour,
} from '../../src/api/types';

// The view is mocked so selection wiring (animateTo focus window) is
// observable and the test doesn't depend on jsdom layout. Everything below
// the view seam (specs, readout, catalog/pagination) is the real component.
const chart = vi.hoisted(() => ({
  animateTo: vi.fn(),
  applyWindow: vi.fn(),
  setSpec: vi.fn(),
  setLoadingWindow: vi.fn(),
  setRuleTs: vi.fn(),
  dispose: vi.fn(),
  /** Page-registered sinks, captured so tests can drive view events. */
  dataZoom: undefined as ((win: { from: number; to: number }) => void) | undefined,
  pointerMove: undefined as ((ts: number | null) => void) | undefined,
  ruleChange: undefined as ((ts: number | null) => void) | undefined,
}));
vi.mock('../src/pages/bsocChartView', () => ({
  createChart: (_el: unknown, onDataZoom: (win: { from: number; to: number }) => void) => {
    chart.dataZoom = onDataZoom;
    return {
      ...chart,
      onDataZoom: (handler: (win: { from: number; to: number }) => void) => {
        chart.dataZoom = handler;
      },
      onPointerMove: (handler: (ts: number | null) => void) => {
        chart.pointerMove = handler;
      },
      onRuleChange: (handler: (ts: number | null) => void) => {
        chart.ruleChange = handler;
      },
      pixelToTs: () => null,
      width: () => 800,
      resize: vi.fn(),
    };
  },
}));

// The system monitor's view — same spy treatment, own handle.
const sysChart = vi.hoisted(() => ({
  animateTo: vi.fn(),
  applyWindow: vi.fn(),
  setSpec: vi.fn(),
  setLoadingWindow: vi.fn(),
  setRuleTs: vi.fn(),
  dispose: vi.fn(),
  dataZoom: undefined as ((win: { from: number; to: number }) => void) | undefined,
  pointerMove: undefined as ((ts: number | null) => void) | undefined,
  ruleChange: undefined as ((ts: number | null) => void) | undefined,
}));
vi.mock('../src/pages/sysChartView', () => ({
  createSysChart: (_el: unknown, onDataZoom: (win: { from: number; to: number }) => void) => {
    sysChart.dataZoom = onDataZoom;
    return {
      ...sysChart,
      onDataZoom: (handler: (win: { from: number; to: number }) => void) => {
        sysChart.dataZoom = handler;
      },
      onPointerMove: (handler: (ts: number | null) => void) => {
        sysChart.pointerMove = handler;
      },
      onRuleChange: (handler: (ts: number | null) => void) => {
        sysChart.ruleChange = handler;
      },
      pixelToTs: () => null,
      width: () => 800,
      resize: vi.fn(),
    };
  },
}));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The weather-bar visibility gate: one month of visible data. */
const MONTH = 30 * 24 * HOUR;
const DAY = 24 * HOUR;

/** Local-time fixtures (matching the API's label format) — TZ-independent. */
const PLUG7 = new Date(2026, 10, 12, 16, 51).getTime();
const UNPLUG7 = PLUG7 + 3 * HOUR;
const PLUG8 = new Date(2026, 10, 13, 9, 30).getTime();

const CLOSED: SessionSummary = {
  id: 7,
  label: '2026-11-12 16:51',
  plugTsMs: PLUG7,
  unplugTsMs: UNPLUG7,
  open: false,
  targetPercent: 42,
  initialTargetPercent: 42,
  targetChangeReason: null,
  stopReason: 'target_reached',
  energyKwh: 6.3,
  charging: [{ startTsMs: PLUG7, endTsMs: UNPLUG7, energyKwh: 6.3 }],
  energyPercent: 10,
  efficiency: 0.87,
  evSocStartPercent: 32,
  evSocEndPercent: 42,
  batterySocStartPercent: 71,
  batterySocEndPercent: 65,
  owners: [{ owner: 'evcc', from: 1762000000000 }],
};

const OPEN: SessionSummary = {
  id: 8,
  label: '2026-11-13 09:30',
  plugTsMs: PLUG8,
  unplugTsMs: null,
  open: true,
  targetPercent: 60,
  initialTargetPercent: 60,
  targetChangeReason: null,
  stopReason: null,
  energyKwh: null,
  charging: [{ startTsMs: PLUG8, endTsMs: PLUG8 + 40 * 60_000, energyKwh: null }],
  energyPercent: null,
  efficiency: null,
  evSocStartPercent: 21,
  evSocEndPercent: null,
  batterySocStartPercent: 24,
  batterySocEndPercent: null,
  owners: [],
};

/**
 * Per-metric sample values. The SoC metrics keep the percent fixtures; the
 * sys metrics carry decimals that pin the readout's truncation end-to-end
 * (32.004 → 32 kWh, 42.345 → 42.34 kWh, 0.019 → 0.01 kWh, 0.1 → 0.1 kWh,
 * 0.004 → 0 kWh, 12.345 → 12.34 kWh). All magnitudes — direction is a
 * scene concern, never a readout one.
 */
const SYS_VALUES: Partial<Record<SeriesMetricName, [number, number]>> = {
  solar: [32.004, 42.345],
  grid_import: [1.2, 0.004],
  battery_charge: [0.5, 5.5],
  battery_discharge: [1.5, 7.5],
  grid_export: [0.019, 0.1],
  home_load: [2.4, 12.345],
};

function series(metric: SeriesMetricName = 'ev_soc'): SeriesResult {
  const [first, last] = SYS_VALUES[metric] ?? [32, 42];
  return {
    metric,
    unit: 'percent',
    aggregation: 'avg',
    from: PLUG7 - HOUR,
    to: PLUG8 + HOUR,
    bucketMs: 5 * MINUTE,
    points: [
      [PLUG7 - HOUR, first],
      [PLUG8 + HOUR, last],
    ],
  };
}

/** Sessions served by the stub's first page; the pagination test adds pages. */
let sessionsServed: SessionSummary[];
let sessionsTotal: number;

/** Oldest row — served as the second page in the pagination test. */
const OLDER: SessionSummary = {
  ...CLOSED,
  id: 9,
  label: '2026-11-11 08:15',
  plugTsMs: new Date(2026, 10, 11, 8, 15).getTime(),
  unplugTsMs: new Date(2026, 10, 11, 10, 15).getTime(),
};

/** Weather rows served for the sys readout's irradiance item: hour-aligned
 *  rows covering the fixture readout timestamps (Nov 12 15:xx → 412,
 *  Nov 13 10:xx → 250) with a deliberate evening gap — no hour covers it. */
const WEATHER_HOURS: WeatherHour[] = [
  { tsMs: new Date(2026, 10, 12, 15, 0).getTime(), weatherCode: 0, isDay: 1, irradianceWm2: 412 },
  { tsMs: new Date(2026, 10, 13, 10, 0).getTime(), weatherCode: 1, isDay: 1, irradianceWm2: 250 },
];

/** Minimal Response stand-in — jsdom need not implement the real class. */
const ok = (data: unknown): Response =>
  ({ ok: true, status: 200, json: async () => data }) as unknown as Response;

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  window.localStorage.clear();
  session.needsToken = false;
  resetDataCaches(); // module-level session caches: cold start per test
  chart.animateTo.mockClear();
  chart.applyWindow.mockClear();
  sysChart.animateTo.mockClear();
  sysChart.applyWindow.mockClear();
  sysChart.setSpec.mockClear();
  sessionsServed = [OPEN, CLOSED];
  sessionsTotal = 2;
  fetchMock = vi.fn().mockImplementation((url: string) => {
    if (url.startsWith('/api/series')) {
      const metric = new URLSearchParams(url.split('?')[1]).get('metric') ?? 'ev_soc';
      return Promise.resolve(ok(series(metric as SeriesMetricName)));
    }
    if (url.startsWith('/api/weather')) {
      return Promise.resolve(ok({ hours: WEATHER_HOURS }));
    }
    if (url.startsWith('/api/sessions')) {
      const offset = Number(new URLSearchParams(url.split('?')[1]).get('offset') ?? '0');
      return Promise.resolve(
        ok({
          total: sessionsTotal,
          limit: 200,
          offset,
          sessions: offset === 0 ? sessionsServed : [OLDER],
        })
      );
    }
    return Promise.resolve(ok({}));
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/**
 * The menu item carrying `label`. Scoped to the Noph menu container: the
 * Select also renders a hidden native <option> list (its form value), which
 * role/text queries would otherwise hit. Closed-popover items are display:none
 * in jsdom (as in real a11y trees) — clicks still dispatch fine.
 */
function optionButton(label: string): HTMLElement {
  const menu = document.querySelector('.np-menu-container');
  expect(menu).not.toBeNull();
  return within(menu as HTMLElement).getByText(label).closest('button') as HTMLElement;
}

async function renderThen(): Promise<void> {
  render(Then);
  // Wait for the loader's first fetch to fill the catalog.
  await waitFor(() => expect(document.querySelector('.np-menu-container')).not.toBeNull());
  await waitFor(() => expect(optionButton('2026-11-12 16:51')).toBeTruthy());
}

/**
 * The component's `<style>` source. jsdom applies no media queries, so the
 * legend's responsive switch is pinned as its CSS contract (on this source)
 * plus the DOM selector contract the switch keys off (on the render).
 */
const thenStyle = /<style>([\s\S]*?)<\/style>/.exec(thenSource)?.[1] ?? '';

/** The brace-balanced body of the `@media (<prelude>)` block in `css`. */
function mediaBlock(css: string, prelude: string): string {
  const start = css.indexOf(`@media (${prelude})`);
  expect(start).toBeGreaterThanOrEqual(0);
  const open = css.indexOf('{', start);
  let depth = 1;
  let i = open + 1;
  while (depth > 0 && i < css.length) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') depth -= 1;
    i += 1;
  }
  return css.slice(open + 1, i - 1);
}

/** The declarations of `selector`'s rule inside `css` (first match). */
function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, (ch) => '\\' + ch);
  const pattern = escaped.replace(/\s+/g, '\\s+');
  const body = new RegExp(`${pattern}\\s*\\{([^}]*)\\}`).exec(css)?.[1];
  expect(body, `no rule for \`${selector}\``).toBeTruthy();
  return body as string;
}

describe('Then preload', () => {
  it('the first series load preloads ×7 around the 24 h visible window', async () => {
    await renderThen();
    const seriesCall = fetchMock.mock.calls
      .map((call) => String(call[0]))
      .find((url) => url.startsWith('/api/series'));
    expect(seriesCall).toBeTruthy();
    const params = new URLSearchParams(seriesCall!.split('?')[1]);
    const span = Number(params.get('to')) - Number(params.get('from'));
    // Initial fetch = visible ×7 (168 h; the top pad clamps at `now`, which
    // shifts the whole span down — the domain edge keeps it whole).
    expect(span).toBeGreaterThan(24 * 60 * 60 * 1000);
    // Bucket pinned to the 24 h visible rung (5 min), not the preload span's.
    expect(params.get('bucket')).toBe('300000');
  });

  it('drives the view loading state from the loader', async () => {
    await renderThen();
    // Settles to hidden once the load lands (keep-last-good — no spinner).
    await waitFor(() => expect(chart.setLoadingWindow).toHaveBeenCalledWith(null));
  });
});

describe('Then sessions selector', () => {
  it('lists sessions with start date+time labels and 🔄 on the open session', async () => {
    await renderThen();
    expect(optionButton('Select a session…')).toBeTruthy();
    expect(optionButton('2026-11-12 16:51')).toBeTruthy();
    expect(optionButton('2026-11-13 09:30 🔄')).toBeTruthy();
  });

  it('selecting a session eases the chart to the padded session window', async () => {
    await renderThen();
    fireEvent.click(optionButton('2026-11-12 16:51'));
    await waitFor(() => expect(chart.animateTo).toHaveBeenCalledTimes(1));
    // 3 h session + FOCUS_PAD_RATIO (10 %) padding each side = 18 min.
    expect(chart.animateTo).toHaveBeenCalledWith({
      from: PLUG7 - 18 * MINUTE,
      to: UNPLUG7 + 18 * MINUTE,
    });
  });

  it('renders the selected-session readout (the removed tooltip content)', async () => {
    await renderThen();
    fireEvent.click(optionButton('2026-11-12 16:51'));
    await waitFor(() => expect(screen.getByText('2026-11-12 16:51 → 19:51')).toBeTruthy());
    expect(
      screen.getByText('target 42% · stopped: target reached · charged 3 h · 6.3 kWh')
    ).toBeTruthy();
    expect(screen.getByText('🚗: 32.0% → 42.0%')).toBeTruthy();
    expect(screen.getByText('🏠: 71.0% → 65.0%')).toBeTruthy();
  });

  it('an open session reads → now 🔄 with live SoC values for the end', async () => {
    await renderThen();
    fireEvent.click(optionButton('2026-11-13 09:30 🔄'));
    await waitFor(() => expect(screen.getByText('2026-11-13 09:30 → now 🔄')).toBeTruthy());
    // Open end falls back to the newest loaded sample (42.0 % in the fixture).
    expect(screen.getByText('🚗: 21.0% → 42.0%')).toBeTruthy();
    expect(screen.getByText('🏠: 24.0% → 42.0%')).toBeTruthy();
  });

  it('re-selecting the placeholder clears the readout', async () => {
    await renderThen();
    fireEvent.click(optionButton('2026-11-12 16:51'));
    await waitFor(() => expect(screen.getByText('2026-11-12 16:51 → 19:51')).toBeTruthy());
    fireEvent.click(optionButton('Select a session…'));
    await waitFor(() =>
      expect(screen.queryByText('2026-11-12 16:51 → 19:51')).toBeNull()
    );
    expect(chart.animateTo).toHaveBeenCalledTimes(1); // placeholder never focuses
  });
});

describe('Then sessions pagination', () => {
  /**
   * The menu's inner scroller (.np-menu) with layout metrics jsdom cannot
   * produce (no layout engine). Scrolling it must reach the capture-phase
   * listener on the listbox container — as in a real browser.
   */
  function menuScrolledTo(end: boolean): HTMLElement {
    const box = document.querySelector('.np-menu-container .np-menu') as HTMLElement;
    expect(box).not.toBeNull();
    Object.defineProperty(box, 'clientHeight', { value: 100, configurable: true });
    Object.defineProperty(box, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(box, 'scrollTop', {
      value: end ? 900 : 500,
      configurable: true,
      writable: true,
    });
    return box;
  }

  const sessionFetches = (): number =>
    fetchMock.mock.calls.filter((call: unknown[]) =>
      String(call[0]).startsWith('/api/sessions')
    ).length;

  it('pages in older sessions at the menu scroll end, once', async () => {
    sessionsTotal = 3;
    await renderThen();
    fireEvent.scroll(menuScrolledTo(false));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sessionFetches()).toBe(1); // not near the end — no page

    fireEvent.scroll(menuScrolledTo(true));
    await waitFor(() => expect(optionButton('2026-11-11 08:15')).toBeTruthy());
    expect(
      fetchMock.mock.calls.some((call: unknown[]) => String(call[0]).includes('offset=2'))
    ).toBe(true);

    // Catalog is complete (3 / 3): another scroll to the end does not refetch.
    fireEvent.scroll(menuScrolledTo(true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sessionFetches()).toBe(2); // coverage fetch + one page
  });
});

describe('System monitor', () => {
  it('renders the sync toggle, the kWh readout, and the sys scene', async () => {
    await renderThen();
    await waitFor(() => expect(sysChart.setSpec).toHaveBeenCalled());
    expect(screen.getByText('Sync charts')).toBeTruthy();
    expect(screen.queryByText('Loading energy flows…')).toBeNull();
    // Newest sample across the stub series lands on all six readout rows,
    // truncated to hundredths (42.345 → 42.34, 0.004 → 0, 12.345 → 12.34).
    expect(screen.getByText('☀️⚡️ Solar produced:')).toBeTruthy();
    expect(screen.getByText('42.34 kWh')).toBeTruthy();
    expect(screen.getByText('🏭➡️🏠 Imported from grid:')).toBeTruthy();
    expect(screen.getByText('0 kWh')).toBeTruthy();
    expect(screen.getByText('🏠🔋📈 Battery charged:')).toBeTruthy();
    expect(screen.getByText('5.5 kWh')).toBeTruthy();
    expect(screen.getByText('🏠🪫📉 Battery discharged:')).toBeTruthy();
    expect(screen.getByText('7.5 kWh')).toBeTruthy();
    expect(screen.getByText('🏠➡️🏭 Exported to grid:')).toBeTruthy();
    expect(screen.getByText('0.1 kWh')).toBeTruthy();
    expect(screen.getByText('🏠🔌⚡️ Home load:')).toBeTruthy();
    expect(screen.getByText('12.34 kWh')).toBeTruthy();
    // Irradiance row: the weather hour covering the newest sample (Nov 13 10:30).
    await waitFor(() => expect(screen.getByText('250 W/m²')).toBeTruthy());
  });

  it('irradiance samples the covering weather hour, — when none covers', async () => {
    await renderThen();
    // The value (not just the label) waits out the weather fetch — the row
    // renders with `—` until the hour set lands.
    await waitFor(() => expect(screen.getByText('250 W/m²')).toBeTruthy());
    chart.pointerMove!(PLUG7 - HOUR); // Nov 12 15:51 — covered by the 15:00 hour
    await waitFor(() => expect(screen.getByText('412 W/m²')).toBeTruthy());
    chart.pointerMove!(PLUG7 + 3 * HOUR); // Nov 12 19:51 — in the evening gap
    await waitFor(() => expect(screen.getByText('—')).toBeTruthy());
  });

  it('stacks the sys legend: ts row, table rows, group separator', async () => {
    await renderThen();
    await waitFor(() => expect(sysChart.setSpec).toHaveBeenCalled());
    const legend = document.querySelector('.sys-readout') as HTMLElement;
    expect(legend).not.toBeNull();
    // Direct children: the timestamp row, six series toggle buttons split
    // around the group separator, then the (non-toggle) irradiance row.
    const kids = Array.from(legend.children);
    expect(kids[0]?.classList.contains('readout-ts')).toBe(true);
    expect(kids.filter((el) => el.classList.contains('readout-item'))).toHaveLength(7);
    expect(legend.querySelectorAll('button.readout-item')).toHaveLength(6);
    expect(legend.querySelectorAll('.sys-legend-sep')).toHaveLength(1);
    // The separator sits after the three into-system rows.
    expect(kids[4]?.classList.contains('sys-legend-sep')).toBe(true);
    expect(legend.querySelector('.readout-sep')).toBeNull();
    // Legend order: into-system group, then out-of-system, then irradiance.
    const labels = [...legend.querySelectorAll('.legend-label')].map((el) => el.textContent);
    expect(labels).toEqual([
      '☀️⚡️ Solar produced:',
      '🏭➡️🏠 Imported from grid:',
      '🏠🔋📈 Battery charged:',
      '🏠🪫📉 Battery discharged:',
      '🏠➡️🏭 Exported to grid:',
      '🏠🔌⚡️ Home load:',
      '☀️⬇️ Solar irradiance:',
    ]);
    // The BSoC readout keeps its inline separators (only the sys legend stacks).
    const bsocLegend = document.querySelector('.readout:not(.sys-readout)') as HTMLElement;
    expect(bsocLegend.querySelector('.readout-sep')).not.toBeNull();
  });

  it('wide viewports split the legend into two columns around the separator', async () => {
    await renderThen();
    await waitFor(() => expect(sysChart.setSpec).toHaveBeenCalled());
    const legend = document.querySelector('.sys-readout') as HTMLElement;
    const labels = (els: NodeListOf<Element>): (string | null)[] =>
      [...els].map((el) => el.querySelector('.legend-label')?.textContent ?? null);

    // DOM contract: the wide-mode split keys off the separator — the sibling
    // selector resolves to exactly the out-of-system rows (right column).
    expect(labels(legend.querySelectorAll('.sys-legend-sep ~ .readout-item'))).toEqual([
      '🏠🪫📉 Battery discharged:',
      '🏠➡️🏭 Exported to grid:',
      '🏠🔌⚡️ Home load:',
      '☀️⬇️ Solar irradiance:',
    ]);

    // CSS contract (jsdom runs no media queries — pin the source): at the
    // measured breakpoint the grid gains a gutter track between two
    // label|value pairs; rows before the separator span the left pair, rows
    // after it the right (left = the remaining three, per the stacked pin);
    // dense flow top-aligns the columns despite the 3/4 row split; the
    // hairline is dropped — the split replaces it.
    const wide = mediaBlock(thenStyle, 'min-width: 768px');
    const grid = ruleBody(wide, '.sys-readout');
    expect(grid).toMatch(
      /grid-template-columns:[^;]*max-content\s+max-content\s+var\([^)]*\)\s+max-content\s+max-content/
    );
    expect(grid).toMatch(/grid-auto-flow:\s*row\s+dense/);
    expect(ruleBody(wide, '.sys-readout .readout-item')).toMatch(/grid-column:\s*1\s*\/\s*3/);
    expect(ruleBody(wide, '.sys-readout .sys-legend-sep ~ .readout-item')).toMatch(
      /grid-column:\s*4\s*\/\s*6/
    );
    expect(ruleBody(wide, '.sys-readout .sys-legend-sep')).toMatch(/display:\s*none/);
  });

  it('a sys-chart zoom fans out to the BSoC view while linked', async () => {
    await renderThen();
    await waitFor(() => expect(sysChart.setSpec).toHaveBeenCalled());
    const win = { from: 10_000, to: 20_000 };
    sysChart.dataZoom!(win);
    expect(chart.applyWindow).toHaveBeenCalledWith(win);
  });

  it('unlinking stops the fan-out; re-linking eases the sys chart to the BSoC window', async () => {
    await renderThen();
    await waitFor(() => expect(sysChart.setSpec).toHaveBeenCalled());
    // Drive the BSoC view to a known window — fans out while linked.
    const winA = { from: 10_000, to: 20_000 };
    chart.dataZoom!(winA);
    await waitFor(() => expect(sysChart.applyWindow).toHaveBeenCalledWith(winA));

    // Unlink: no snap, and a sys gesture leaves the BSoC view alone.
    fireEvent.click(screen.getByRole('checkbox'));
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
    chart.applyWindow.mockClear();
    sysChart.dataZoom!({ from: 30_000, to: 40_000 });
    expect(chart.applyWindow).not.toHaveBeenCalled();

    // Re-link: the sys chart animates to the BSoC window (0.5 s easeOut);
    // the BSoC chart is the reference and never moves from toggling.
    sysChart.applyWindow.mockClear();
    sysChart.animateTo.mockClear();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(sysChart.animateTo).toHaveBeenCalledWith(winA, 500, easeOutCubic, expect.any(Function));
    expect(sysChart.applyWindow).not.toHaveBeenCalled();
    expect(chart.applyWindow).not.toHaveBeenCalled();
  });

  it('re-link frames never move the BSoC chart; settled, the fan-out guards hold', async () => {
    await renderThen();
    await waitFor(() => expect(sysChart.setSpec).toHaveBeenCalled());
    const winA = { from: 10_000, to: 20_000 };
    chart.dataZoom!(winA);
    await waitFor(() => expect(sysChart.applyWindow).toHaveBeenCalledWith(winA));
    fireEvent.click(screen.getByRole('checkbox')); // unlink
    fireEvent.click(screen.getByRole('checkbox')); // re-link
    const settle = sysChart.animateTo.mock.calls[0]![3] as () => void;

    // A re-link transition frame reaches the sys sink but not the reference chart.
    chart.applyWindow.mockClear();
    sysChart.dataZoom!({ from: 12_000, to: 18_000 });
    expect(chart.applyWindow).not.toHaveBeenCalled();

    // Once the transition settles, a sys gesture fans out again — exactly
    // once per window (the equality guard drops echoes).
    settle();
    const winB = { from: 40_000, to: 50_000 };
    sysChart.dataZoom!(winB);
    expect(chart.applyWindow).toHaveBeenCalledTimes(1);
    sysChart.dataZoom!(winB);
    expect(chart.applyWindow).toHaveBeenCalledTimes(1);
  });

  it('the BSoC cursor drives both readouts while linked; independent when unlinked', async () => {
    await renderThen();
    await waitFor(() => expect(chart.pointerMove).toBeTruthy());
    chart.pointerMove!(PLUG7 - HOUR);
    await waitFor(() => expect(screen.getByText('🚗: 32.0%')).toBeTruthy());
    // Oldest sample: 32.004 → 32, 0.019 → 0.01 (truncation, not rounding).
    expect(screen.getByText('32 kWh')).toBeTruthy();
    expect(screen.getByText('0.01 kWh')).toBeTruthy();

    fireEvent.click(screen.getByRole('checkbox')); // unlink
    sysChart.pointerMove!(PLUG8 + HOUR);
    await waitFor(() => expect(screen.getByText('42.34 kWh')).toBeTruthy());
    // The BSoC readout kept its own cursor across the sys move.
    expect(screen.getByText('🚗: 32.0%')).toBeTruthy();
  });

  it('toggling a sys series empties it in the spec', async () => {
    await renderThen();
    await waitFor(() => expect(sysChart.setSpec).toHaveBeenCalled());
    fireEvent.click(screen.getByLabelText('Toggle solar series, currently 42.34 kWh'));
    await waitFor(() => {
      const last = sysChart.setSpec.mock.calls.at(-1)?.[0] as {
        series: { solar: unknown[] };
        shown: { solar: boolean };
      };
      expect(last.series.solar).toEqual([]);
      expect(last.shown.solar).toBe(false);
    });
  });

  it('links pair visibility: one row of a pair toggles both series', async () => {
    await renderThen();
    await waitFor(() => expect(sysChart.setSpec).toHaveBeenCalled());
    /** The last applied sys spec, narrowed to what this test reads. */
    const lastSpec = (): { series: Record<string, unknown[]>; shown: Record<string, boolean> } =>
      sysChart.setSpec.mock.calls.at(-1)?.[0] as {
        series: Record<string, unknown[]>;
        shown: Record<string, boolean>;
      };
    const batteryRow = screen.getByLabelText(
      'Toggle battery discharge series, currently 7.5 kWh'
    );
    expect(batteryRow.getAttribute('aria-pressed')).toBe('true');

    // One battery row flips the whole battery group…
    await fireEvent.click(batteryRow);
    await waitFor(() => {
      const last = lastSpec();
      expect(last.series.batteryCharge).toEqual([]);
      expect(last.series.batteryDischarge).toEqual([]);
      expect(last.shown.battery).toBe(false);
      expect(last.shown.grid).toBe(true);
    });
    // …reflected on BOTH rows; other groups untouched.
    expect(batteryRow.getAttribute('aria-pressed')).toBe('false');
    expect(
      screen.getByLabelText('Toggle battery charge series, currently 5.5 kWh').getAttribute('aria-pressed')
    ).toBe('false');

    // Same wiring for the grid pair.
    const gridRow = screen.getByLabelText('Toggle grid import series, currently 0 kWh');
    await fireEvent.click(gridRow);
    await waitFor(() => {
      const last = lastSpec();
      expect(last.series.gridImport).toEqual([]);
      expect(last.series.gridExport).toEqual([]);
      expect(last.shown.grid).toBe(false);
    });
    expect(
      screen.getByLabelText('Toggle grid export series, currently 0.1 kWh').getAttribute('aria-pressed')
    ).toBe('false');
    expect(batteryRow.getAttribute('aria-pressed')).toBe('false'); // stays off
  });

  it('fetches weather at month-or-narrower spans, refetching only when coverage escapes', async () => {
    await renderThen();
    const weatherCalls = () =>
      fetchMock.mock.calls
        .map((call) => String(call[0]))
        .filter((url) => url.startsWith('/api/weather'));
    /** The bar's visibility flag off the last applied sys spec; null = not built. */
    const lastWeather = (): { visible: boolean } | null => {
      const spec = sysChart.setSpec.mock.calls.at(-1)?.[0] as
        | { weather: { visible: boolean } | null }
        | undefined;
      return spec?.weather ?? null;
    };
    await waitFor(() => expect(weatherCalls()).toHaveLength(1));
    const first = new URLSearchParams(weatherCalls()[0].split('?')[1]);
    const firstSpan = Number(first.get('to')) - Number(first.get('from'));
    expect(firstSpan).toBe(7 * 24 * HOUR); // chart-parity preload: 7× the visible span (pad 3)
    await waitFor(() => expect(lastWeather()).not.toBeNull()); // fetch landed

    // Just over the one-month gate: no request once the debounce window passes,
    // and the spec flag drops so the view fades the bar out.
    let now = Date.now();
    sysChart.dataZoom!({ from: now - (MONTH + 1), to: now });
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(weatherCalls()).toHaveLength(1);
    await waitFor(() => expect(lastWeather()?.visible).toBe(false));

    // Just under the gate: the month-wide view fetches (visible ±100 %) and
    // the bar stays visible.
    now = Date.now();
    sysChart.dataZoom!({ from: now - (MONTH - 1), to: now });
    await waitFor(() => expect(weatherCalls()).toHaveLength(2));
    const second = new URLSearchParams(weatherCalls()[1].split('?')[1]);
    const secondSpan = Number(second.get('to')) - Number(second.get('from'));
    expect(secondSpan).toBe(7 * (MONTH - 1));
    await waitFor(() => expect(lastWeather()?.visible).toBe(true));

    // Inside the loaded runway: a narrow pan does not refetch — the rows are
    // native hourly, so no narrower view may re-fetch what the month-wide
    // fetch already loaded (no over-fetching at narrow spans).
    now = Date.now();
    sysChart.dataZoom!({ from: now - 30 * HOUR, to: now - 6 * HOUR });
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(weatherCalls()).toHaveLength(2);

    // Back inside the gate but outside the loaded coverage (the pad-3
    // month-wide fetch reaches ~210 days back): refetch.
    now = Date.now();
    sysChart.dataZoom!({ from: now - 300 * 24 * HOUR, to: now - 297 * 24 * HOUR });
    await waitFor(() => expect(weatherCalls()).toHaveLength(3));
  });

  it('keeps fetched windows cached: covered pans never refetch, even after an escape fetch', async () => {
    await renderThen();
    const evCalls = () =>
      fetchMock.mock.calls
        .map((call) => String(call[0]))
        .filter((url) => url.startsWith('/api/series') && url.includes('metric=ev_soc'));
    await waitFor(() => expect(evCalls().length).toBeGreaterThanOrEqual(1));
    const initial = evCalls().length;

    // Pan sideways at the SAME 24 h span, inside the initial preload runway
    // (visible ±100 %): covered ground must not refetch.
    let now = Date.now();
    chart.dataZoom!({ from: now - 36 * HOUR, to: now - 12 * HOUR });
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(evCalls()).toHaveLength(initial);

    // Escape the loaded coverage → one refetch (the run lands beyond it).
    chart.dataZoom!({ from: now - 10 * DAY, to: now - 9 * DAY });
    await waitFor(() => expect(evCalls().length).toBeGreaterThan(initial));
    const afterEscape = evCalls().length;

    // Pan back into the ORIGINAL window: pre-cache code evicted it when the
    // escape fetch replaced the bounds (blank + refetch loop); the session
    // cache keeps the punched-out remnant covered → still no fetch.
    // Pan back over the originally-fetched window: pre-cache code evicted it
    // when the escape fetch replaced the bounds (blank + refetch loop); the
    // session cache keeps it covered → still no fetch. (1 h inside the domain
    // edge: Date.now() drifts past the mount-time domain.to, and the real
    // chart settles at the domain edge — its edge-bounce overshoot aside.)
    now = Date.now();
    chart.dataZoom!({ from: now - 25 * HOUR, to: now - HOUR });
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(evCalls()).toHaveLength(afterEscape);

    // Zoom into a narrow view: the cached runs there are 5-minute buckets
    // while the 3 h view wants 1-minute — the rung check still refetches.
    chart.dataZoom!({ from: now - 6 * HOUR, to: now - 3 * HOUR });
    await waitFor(() => expect(evCalls().length).toBeGreaterThan(afterEscape));
  });

  it('re-linking sync zoom rebuilds the sys spec at the target window', async () => {
    await renderThen();
    const toggle = screen.getByRole('checkbox') as HTMLInputElement;
    fireEvent.click(toggle); // unlink — the sys chart keeps its own window
    expect(toggle.checked).toBe(false);

    const target = { from: Date.now() - 30 * HOUR, to: Date.now() - 6 * HOUR };
    chart.dataZoom!(target); // move the BSoC chart while unlinked
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(sysChart.applyWindow).not.toHaveBeenCalled();
    expect(chart.applyWindow).not.toHaveBeenCalled();

    fireEvent.click(toggle); // re-link eases the sys chart to the target
    expect(sysChart.animateTo.mock.calls[0]?.[0]).toEqual(target);
    expect(chart.applyWindow).not.toHaveBeenCalled(); // reference never moves
    // The mocked view never emits transition frames (and a reduced-motion
    // jump is echo-guarded in the sink), so the rebuild must come from the
    // toggle's own scheduleSysRefresh.
    await waitFor(() => {
      const last = sysChart.setSpec.mock.calls.at(-1)?.[0] as
        | { window: { visible: { from: number; to: number } } }
        | undefined;
      expect(last?.window.visible).toEqual(target);
    });
  });
});

describe('Then cursor-rule mirror', () => {
  it('mirrors a rule gesture into the peer chart while linked, both ways', async () => {
    await renderThen();
    chart.setRuleTs.mockClear();
    sysChart.setRuleTs.mockClear();
    const ts = Date.now() - HOUR;
    chart.ruleChange!(ts);
    expect(sysChart.setRuleTs).toHaveBeenCalledWith(ts);
    sysChart.ruleChange!(ts);
    expect(chart.setRuleTs).toHaveBeenCalledWith(ts);
    // A cleared rule clears the peer too (they clear together).
    chart.ruleChange!(null);
    expect(sysChart.setRuleTs).toHaveBeenLastCalledWith(null);
  });

  it('keeps each chart rule to itself while unlinked', async () => {
    await renderThen();
    const toggle = screen.getByRole('checkbox') as HTMLInputElement;
    fireEvent.click(toggle); // unlink — each chart keeps its own rule
    chart.setRuleTs.mockClear();
    sysChart.setRuleTs.mockClear();
    chart.ruleChange!(Date.now() - HOUR);
    sysChart.ruleChange!(Date.now() - HOUR);
    expect(chart.setRuleTs).not.toHaveBeenCalled();
    expect(sysChart.setRuleTs).not.toHaveBeenCalled();
  });
});
