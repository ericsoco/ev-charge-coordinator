import { describe, expect, it } from 'vitest';
import { panMsFor } from '../src/pages/bsocChart';
import {
  inertiaStep,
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