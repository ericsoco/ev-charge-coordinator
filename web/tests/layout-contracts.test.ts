/**
 * Source-level pins for layout/gesture CSS contracts that jsdom cannot
 * evaluate (media queries, touch-action): the bar↔rail swap must stay in
 * lockstep across App + Nav, the wide sys-readout must not re-enter the
 * landscape-rail content-box zone, and every chart container must opt into
 * vertical page scrolling (chartViewCore no longer cancels touchstart).
 */
import { describe, expect, it } from 'vitest';
import appSource from '../src/App.svelte?raw';
import navSource from '../src/components/Nav.svelte?raw';
import thenSource from '../src/pages/Then.svelte?raw';

/** The component's `<style>` source (jsdom applies no styles from it). */
function styleOf(source: string): string {
  return /<style>([\s\S]*?)<\/style>/.exec(source)?.[1] ?? '';
}

/** The declarations of `selector`'s rule inside `css` (first match). */
function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const body = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1];
  expect(body, `no rule for \`${selector}\``).toBeTruthy();
  return body as string;
}

/** The rail appears at ≥840px anywhere, or ≥600px wide in landscape. */
const RAIL_PRELUDE = '(min-width: 840px), (min-width: 600px) and (orientation: landscape)';

describe('landscape navigation rail', () => {
  it('App.svelte and Nav.svelte swap bar↔rail on the same media query', () => {
    // The rail and the .panel margin must appear together — drift between
    // the two files either covers content or leaves a phantom 96px gutter.
    expect(styleOf(appSource)).toContain(`@media ${RAIL_PRELUDE}`);
    expect(styleOf(navSource)).toContain(`@media ${RAIL_PRELUDE}`);
  });

  it('the wide sys-readout waits for portrait (bottom bar) or the ≥840px rail', () => {
    // Landscape ≥600px carries the rail before 840px, so a bare
    // `min-width: 768px` would grant the wide split to a content box the
    // rail margin already shrank below its measured need (~705px).
    expect(styleOf(thenSource)).toContain(
      '@media (min-width: 768px) and (orientation: portrait), (min-width: 840px)'
    );
  });
});

describe('chart container touch contract', () => {
  it('every chart container lets vertical drags scroll the page', () => {
    // chartViewCore no longer cancels touchstart, so the browser must be
    // allowed to pan vertically (and only vertically) over the chart —
    // without this, vertical drags would neither scroll nor do anything.
    const chart = ruleBody(styleOf(thenSource), '.chart');
    expect(chart).toMatch(/touch-action:\s*pan-y/);
    // Long-press must not select tick-label text (the old touchstart
    // cancel used to suppress the selection callout).
    expect(chart).toMatch(/user-select:\s*none/);
  });
});
