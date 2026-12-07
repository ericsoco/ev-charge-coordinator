import { describe, expect, it, vi } from 'vitest';
import { hapticTick } from '../src/lib/haptics';

describe('hapticTick', () => {
  it('uses navigator.vibrate with the requested duration when available', () => {
    const vibrate = vi.fn();
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: vibrate });
    const clickSpy = vi.spyOn(HTMLLabelElement.prototype, 'click');
    try {
      hapticTick(10);
      expect(vibrate).toHaveBeenCalledWith(10);
      expect(clickSpy).not.toHaveBeenCalled(); // no iOS fallback on the vibrate path
    } finally {
      clickSpy.mockRestore();
      delete (navigator as { vibrate?: unknown }).vibrate;
    }
  });

  it('falls back to the iOS switch-checkbox tick when vibrate is missing', () => {
    // jsdom has no navigator.vibrate — the WebKit path.
    let switchSeen = false;
    const clickSpy = vi
      .spyOn(HTMLLabelElement.prototype, 'click')
      .mockImplementation(function (this: HTMLLabelElement) {
        switchSeen = this.querySelector('input[type="checkbox"][switch]') !== null;
      });
    try {
      hapticTick(10);
      expect(switchSeen).toBe(true); // label wraps a switch input — the ticking element
      expect(document.head.querySelector('label')).toBeNull(); // cleaned up after the click
    } finally {
      clickSpy.mockRestore();
    }
  });
});
