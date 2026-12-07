/**
 * Then-level cursor-rule sync over the REAL D3 views (jsdom mounts them —
 * SVG + HTML overlays only): while the charts are synced, a press/drag in
 * either chart shows the rule + dots in both at the same x (the x-scales
 * pixel-align via the shared MARGIN), the rules persist together after
 * release, and a press outside the charts clears both. Unlinked, each
 * chart keeps its own rule.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Then from '../src/pages/Then.svelte';
import { session } from '../src/lib/apiSession.svelte';
import { resetDataCaches } from '../src/lib/dataCache';

/** Minimal Response stand-in — jsdom need not implement the real class. */
const ok = (data: unknown): Response =>
  ({ ok: true, status: 200, json: async () => data }) as unknown as Response;

function seriesPayload(metric: string): unknown {
  return {
    metric,
    unit: 'percent',
    aggregation: 'avg',
    from: 1,
    to: 2,
    bucketMs: 300_000,
    points: [
      [1, 60],
      [2, 62],
    ],
  };
}

beforeEach(() => {
  window.localStorage.clear();
  session.needsToken = false;
  resetDataCaches(); // module-level session caches: cold start per test
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation((url: string) => {
      if (url.startsWith('/api/series')) {
        return Promise.resolve(ok(seriesPayload('ev_soc')));
      }
      if (url.startsWith('/api/sessions')) {
        return Promise.resolve(ok({ total: 0, limit: 200, offset: 0, sessions: [] }));
      }
      return Promise.resolve(ok({}));
    })
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Both charts mounted and drawn (scales live → the rule can anchor). */
async function renderThenCharts(): Promise<[HTMLDivElement, HTMLDivElement]> {
  render(Then);
  await waitFor(() => {
    const charts = document.querySelectorAll<HTMLDivElement>('.chart');
    expect(charts.length).toBe(2);
    expect(charts[0]!.querySelector('svg')).not.toBeNull();
    expect(charts[1]!.querySelector('svg')).not.toBeNull();
  });
  const charts = document.querySelectorAll<HTMLDivElement>('.chart');
  return [charts[0]!, charts[1]!];
}

/** First aria-hidden overlay = the cursor rule (dots + spinner follow). */
function ruleOf(chart: HTMLElement): HTMLDivElement {
  return chart.querySelector<HTMLDivElement>('div[aria-hidden]')!;
}

/** Rule x position in px (the ts→px mirror round-trips with float noise). */
function ruleX(chart: HTMLElement): number {
  return Number.parseFloat(ruleOf(chart).style.left);
}

function press(chart: HTMLElement, clientX: number): void {
  chart.dispatchEvent(
    new MouseEvent('mousedown', { clientX, button: 0, buttons: 1, bubbles: true })
  );
}

describe('Then cursor rule sync (real views)', () => {
  it('shows the rule in both charts at the same x while linked, persists, clears together', async () => {
    const [bsoc, sys] = await renderThenCharts();
    press(bsoc, 300);
    expect(ruleOf(bsoc).style.display).toBe('block');
    expect(ruleOf(sys).style.display).toBe('block');
    // Pixel-aligned x-scales: the mirrored rule lands at the same px.
    expect(ruleX(bsoc)).toBeCloseTo(300, 3);
    expect(ruleX(sys)).toBeCloseTo(ruleX(bsoc), 3);

    // Release keeps both rules at their last anchor.
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    expect(ruleOf(bsoc).style.display).toBe('block');
    expect(ruleOf(sys).style.display).toBe('block');

    // A press in the sys chart re-anchors both.
    press(sys, 150);
    expect(ruleX(sys)).toBeCloseTo(150, 3);
    expect(ruleX(bsoc)).toBeCloseTo(ruleX(sys), 3);
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));

    // A press outside the charts clears both together.
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(ruleOf(bsoc).style.display).toBe('none');
    expect(ruleOf(sys).style.display).toBe('none');
  });

  it('keeps each chart rule to itself while unlinked', async () => {
    const [bsoc, sys] = await renderThenCharts();
    const toggle = screen.getByRole('checkbox') as HTMLInputElement;
    fireEvent.click(toggle); // unlink
    expect(toggle.checked).toBe(false);

    press(bsoc, 300);
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    expect(ruleOf(bsoc).style.display).toBe('block');
    expect(ruleOf(sys).style.display).toBe('none');

    // A press in the other chart does not touch the first chart's rule.
    press(sys, 150);
    expect(ruleOf(sys).style.display).toBe('block');
    expect(ruleOf(bsoc).style.left).toBe('300px');
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));

    // A press outside the charts clears both regardless of link state.
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(ruleOf(bsoc).style.display).toBe('none');
    expect(ruleOf(sys).style.display).toBe('none');
  });
});