/**
 * Source-level pins for layout/gesture CSS contracts that jsdom cannot
 * evaluate (media queries, touch-action): the bar↔rail swap must stay in
 * lockstep across App + Nav, the wide sys-readout must not re-enter the
 * landscape-rail content-box zone, every chart container must opt into
 * vertical page scrolling (chartViewCore no longer cancels touchstart), and
 * the panel must fill the viewport with Messages sizing against it rather
 * than viewport-unit arithmetic.
 */
import { describe, expect, it } from 'vitest';
import appSource from '../src/App.svelte?raw';
import navSource from '../src/components/Nav.svelte?raw';
import messagesSource from '../src/pages/Messages.svelte?raw';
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

describe('panel fill contract', () => {
  it('App shell and panel are flex columns so the panel fills the viewport', () => {
    // The panel used to be a content-sized block that stopped short of the
    // bottom, and Messages compensated with a 168px viewport-unit fudge that
    // drifted per nav mode (footer bar vs side rail).
    const shell = ruleBody(styleOf(appSource), '.shell');
    expect(shell).toMatch(/display:\s*flex/);
    expect(shell).toMatch(/flex-direction:\s*column/);
    // The shell height must be DEFINITE (100dvh, not min-height): virtua's
    // scroller carries an inline height:100%, and an auto/min-height chain
    // resolves it against an indefinite ancestor — 0px, zero rows rendered.
    // ([^-\s] guards the match against `min-height: 100dvh`.)
    expect(shell).toMatch(/(?:^|[\s;{])height:\s*100dvh/);
    const panel = ruleBody(styleOf(appSource), '.panel');
    expect(panel).toMatch(/flex:\s*1/);
    expect(panel).toMatch(/display:\s*flex/);
    expect(panel).toMatch(/flex-direction:\s*column/);
  });

  it('Messages sizes against the panel, never against viewport units', () => {
    const messages = ruleBody(styleOf(messagesSource), '.messages');
    expect(messages).toMatch(/flex:\s*1/);
    expect(messages).not.toMatch(/100d?vh/);
    expect(messages).not.toMatch(/calc\(/);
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
