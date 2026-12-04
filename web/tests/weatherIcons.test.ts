/**
 * Weather-bar presentation helpers: the WMO emoji table (day/night
 * behavior), the irradiance ramp, and the icon stride. Table-driven.
 */
import { describe, expect, it } from 'vitest';
import {
  iconStride,
  irradianceColor,
  MIN_ICON_SPACING_PX,
  wmoIcon,
} from '../src/pages/weatherIcons';

describe('wmoIcon', () => {
  it('flips day/night only for the sky-condition codes', () => {
    expect(wmoIcon(0, 1)).toBe('☀️');
    expect(wmoIcon(0, 0)).toBe('🌙');
    expect(wmoIcon(1, 1)).toBe('🌤️');
    expect(wmoIcon(1, 0)).toBe('🌙');
    expect(wmoIcon(2, 1)).toBe('⛅');
    expect(wmoIcon(2, 0)).toBe('🌙');
    expect(wmoIcon(3, 1)).toBe('☁️');
    expect(wmoIcon(3, 0)).toBe('☁️');
    expect(wmoIcon(0, null)).toBe('☀️'); // unknown day/night → day variant
  });

  it('covers the documented WMO precipitation and fog codes', () => {
    for (const code of [51, 53, 55, 56, 57]) expect(wmoIcon(code, 1)).toBe('🌦️');
    for (const code of [61, 63, 65, 66, 67]) expect(wmoIcon(code, 1)).toBe('🌧️');
    for (const code of [71, 73, 85]) expect(wmoIcon(code, 1)).toBe('🌨️');
    for (const code of [75, 77, 86]) expect(wmoIcon(code, 1)).toBe('❄️');
    expect(wmoIcon(80, 1)).toBe('🌦️');
    for (const code of [81, 82]) expect(wmoIcon(code, 1)).toBe('🌧️');
    for (const code of [95, 96, 97, 99]) expect(wmoIcon(code, 1)).toBe('⛈️');
    for (const code of [45, 48]) expect(wmoIcon(code, 1)).toBe('🌫️');
    // Precipitation/fog icons read the same after dark.
    expect(wmoIcon(61, 0)).toBe('🌧️');
    expect(wmoIcon(45, 0)).toBe('🌫️');
    expect(wmoIcon(95, 0)).toBe('⛈️');
  });

  it('returns null for missing or undocumented codes (icon skipped)', () => {
    expect(wmoIcon(null, 1)).toBeNull();
    expect(wmoIcon(null, 0)).toBeNull();
    expect(wmoIcon(4, 1)).toBeNull(); // not an Open-Meteo WMO code
    expect(wmoIcon(100, 0)).toBeNull();
  });
});

describe('irradianceColor', () => {
  it('hits the ramp stops and clamps beyond them', () => {
    expect(irradianceColor(0)).toBe('#0b1020');
    expect(irradianceColor(300)).toBe('#41567a');
    expect(irradianceColor(800)).toBe('#ffe9a8');
    expect(irradianceColor(-50)).toBe('#0b1020');
    expect(irradianceColor(5_000)).toBe('#ffe9a8');
  });

  it('interpolates linearly between stops', () => {
    expect(irradianceColor(150)).toBe('#26334d'); // midpoint of stop 0→1
    expect(irradianceColor(600)).toBe('#b3ae96'); // t = 0.6 across stop 1→2
  });

  it('null → no fill (the hour renders as a gap)', () => {
    expect(irradianceColor(null)).toBeNull();
  });
});

describe('iconStride', () => {
  it('keeps icons at least MIN_ICON_SPACING_PX apart, never below 1', () => {
    expect(iconStride(MIN_ICON_SPACING_PX)).toBe(1);
    expect(iconStride(41)).toBe(1);
    expect(iconStride(39)).toBe(2);
    expect(iconStride(20)).toBe(2);
    expect(iconStride(5)).toBe(8);
    expect(iconStride(0)).toBe(1);
    expect(iconStride(-3)).toBe(1);
  });
});
