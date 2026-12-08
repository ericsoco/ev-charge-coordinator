import { describe, expect, it } from 'vitest';
import { panBy, panMsFor, spanOf, type TimeWindow } from '../src/pages/bsocChart';
import {
  BOUNCE_FALLOFF_PX,
  BOUNCE_RESIST,
  bounceStretchMs,
  inertiaStep,
  overshootMs,
  panByBounce,
  TOUCH_INERTIA_DECAY,
  TOUCH_INERTIA_STOP_PX,
  TOUCH_PAN_RATE,
  touchPanMsFor,
} from '../src/pages/chartViewCore';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe('touchPanMsFor (grab-the-chart pan)', () => {
  it('drags the window opposite the finger: drag left = forward, right = backward', () => {
    expect(touchPanMsFor(-30, 600, DAY)).toBeGreaterThan(0);
    expect(touchPanMsFor(30, 600, DAY)).toBeLessThan(0);
    // Exact opposite of the mouse drag-scrub mapping (panMsFor keeps its sign).
    expect(touchPanMsFor(-30, 600, DAY)).toBeCloseTo(-panMsFor(-30, 600, DAY) * TOUCH_PAN_RATE, 10);
    expect(touchPanMsFor(30, 600, DAY)).toBeCloseTo(-panMsFor(30, 600, DAY) * TOUCH_PAN_RATE, 10);
  });

  it('pans at TOUCH_PAN_RATE× the finger travel (faster than the touch)', () => {
    expect(touchPanMsFor(-60, 600, DAY)).toBeCloseTo((TOUCH_PAN_RATE * 60 * DAY) / 600, 10);
    expect(touchPanMsFor(0, 600, DAY)).toBeCloseTo(0, 10);
    expect(touchPanMsFor(-30, 0, DAY)).toBeCloseTo(0, 10); // unusable width → no pan
  });
});

describe('inertiaStep (touch-pan inertia)', () => {
  it('decays the per-frame velocity by TOUCH_INERTIA_DECAY, sign preserved', () => {
    expect(inertiaStep(-12)).toBeCloseTo(-12 * TOUCH_INERTIA_DECAY, 10);
    expect(inertiaStep(3)).toBeCloseTo(3 * TOUCH_INERTIA_DECAY, 10);
  });

  it('comes to rest (null) once the decayed glide drops below the floor', () => {
    // A velocity whose very next frame lands below TOUCH_INERTIA_STOP_PX
    // stops at once (no perceptible glide).
    expect(inertiaStep(TOUCH_INERTIA_STOP_PX)).toBeNull();
    expect(inertiaStep(0)).toBeNull();
    // A real flick glides over many frames before resting.
    let v = inertiaStep(10);
    let frames = 1;
    while (v !== null) {
      v = inertiaStep(v);
      frames += 1;
    }
    expect(frames).toBeGreaterThan(10);
  });
});

describe('panByBounce (edge bounce)', () => {
  const BOUNDS: TimeWindow = { from: 0, to: DAY };
  /** 12 h view: room to pan inside a 1-day domain. */
  const WIN: TimeWindow = { from: 6 * HOUR, to: 18 * HOUR };
  const WIDTH = 600;
  /** The give falloff in ms at this span/width. */
  const FALL = (spanOf(WIN) / WIDTH) * BOUNCE_FALLOFF_PX;

  it('pans at full speed inside the domain (panBy parity)', () => {
    expect(panByBounce(WIN, BOUNDS, HOUR, WIDTH)).toEqual(panBy(WIN, BOUNDS, HOUR));
    expect(panByBounce(WIN, BOUNDS, -HOUR, WIDTH)).toEqual(panBy(WIN, BOUNDS, -HOUR));
  });

  it('stretches past a crossed edge with the decaying give (bounceStretchMs)', () => {
    // Parked at the left edge: a 1 h push past it lands on the closed-form
    // hang — just under BOUNCE_RESIST × travel, already softened by the falloff.
    const edge: TimeWindow = { from: BOUNDS.from, to: BOUNDS.from + 12 * HOUR };
    const next = panByBounce(edge, BOUNDS, -HOUR, WIDTH);
    expect(overshootMs(next, BOUNDS)).toBeCloseTo(bounceStretchMs(0, HOUR, FALL), 6);
    expect(overshootMs(next, BOUNDS)).toBeLessThan(BOUNCE_RESIST * HOUR);
    expect(spanOf(next)).toBe(spanOf(edge));
    // Symmetric at the right edge.
    const right: TimeWindow = { from: BOUNDS.to - 12 * HOUR, to: BOUNDS.to };
    expect(overshootMs(panByBounce(right, BOUNDS, HOUR, WIDTH), BOUNDS)).toBeCloseTo(
      bounceStretchMs(0, HOUR, FALL),
      6
    );
    // At first contact the give IS BOUNCE_RESIST — a hair of travel past
    // the edge converts at ~35%, the linear feel the falloff eases off from.
    expect(bounceStretchMs(0, 1, FALL)).toBeCloseTo(BOUNCE_RESIST, 6);
  });

  it('pressing on keeps stretching with a decaying give — no cap', () => {
    const edge: TimeWindow = { from: BOUNDS.from, to: BOUNDS.from + 12 * HOUR };
    let win = panByBounce(edge, BOUNDS, -HOUR, WIDTH);
    const first = overshootMs(win, BOUNDS);
    win = panByBounce(win, BOUNDS, -HOUR, WIDTH);
    const second = overshootMs(win, BOUNDS);
    // The resumed push lands on the same curve, from the existing hang.
    expect(second).toBeCloseTo(bounceStretchMs(first, HOUR, FALL), 6);
    // Each push yields less stretch than the last — the give decays…
    expect(second - first).toBeLessThan(first);
    // …but never stops: an absurd drag stretches well past the falloff
    // scale itself, and a worse drag stretches further still.
    const slammed = overshootMs(panByBounce(edge, BOUNDS, -DAY, WIDTH), BOUNDS);
    expect(slammed).toBeGreaterThan(FALL);
    const harder = overshootMs(panByBounce(edge, BOUNDS, -10 * DAY, WIDTH), BOUNDS);
    expect(harder).toBeGreaterThan(slammed);
  });

  it('slides back toward the domain at full speed, crossing into it', () => {
    const edge: TimeWindow = { from: BOUNDS.from, to: BOUNDS.from + 12 * HOUR };
    const stretched = panByBounce(edge, BOUNDS, -HOUR, WIDTH);
    // A partial return: full speed (no resistance on the way back).
    const partial = panByBounce(stretched, BOUNDS, 0.2 * HOUR, WIDTH);
    expect(partial.from).toBeCloseTo(stretched.from + 0.2 * HOUR, 6);
    // Enough to reach the edge: carries through into the domain.
    const through = panByBounce(stretched, BOUNDS, HOUR, WIDTH);
    expect(through.from).toBeCloseTo(stretched.from + HOUR, 6);
  });

  it('never moves a window spanning the whole domain', () => {
    const full: TimeWindow = { from: BOUNDS.from, to: BOUNDS.to };
    expect(panByBounce(full, BOUNDS, HOUR, WIDTH)).toEqual(full);
    expect(panByBounce(full, BOUNDS, -HOUR, WIDTH)).toEqual(full);
  });

  it('has no stretch without usable width (jsdom guard)', () => {
    const edge: TimeWindow = { from: BOUNDS.from, to: BOUNDS.from + 12 * HOUR };
    expect(panByBounce(edge, BOUNDS, -HOUR, 0)).toEqual(edge);
  });
});

describe('overshootMs', () => {
  const BOUNDS: TimeWindow = { from: 0, to: DAY };

  it('is 0 inside the domain and the hang past either edge outside it', () => {
    expect(overshootMs({ from: HOUR, to: 2 * HOUR }, BOUNDS)).toBe(0);
    expect(overshootMs({ from: -HOUR, to: HOUR }, BOUNDS)).toBe(HOUR);
    expect(overshootMs({ from: DAY - HOUR, to: DAY + HOUR }, BOUNDS)).toBe(HOUR);
  });
});