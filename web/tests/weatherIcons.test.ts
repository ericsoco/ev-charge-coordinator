/**
 * Weather-bar presentation helpers: the WMO → weather-icons icon-name
 * mapping (every mapped code, day + night), the font-glyph table, the
 * irradiance ramp, the glyph ink, and the icon stride. Table-driven.
 */
import { describe, expect, it } from 'vitest';
import {
  iconColor,
  iconGlyph,
  iconStride,
  irradianceColor,
  MIN_ICON_SPACING_PX,
  wmoIcon,
} from '../src/pages/weatherIcons';

/**
 * The mapping to pin — every code in the Open-Meteo Web mapping
 * (open-meteo/open-meteo-website PR #1144): [code, day icon, night icon].
 */
const MAPPING: ReadonlyArray<readonly [number, string, string]> = [
  [0, 'wi-day-clear', 'wi-night-clear'],
  [1, 'wi-day-clear', 'wi-night-clear'],
  [2, 'wi-day-cloudy', 'wi-night-cloudy'],
  [3, 'wi-day-cloudy', 'wi-night-cloudy'],
  [4, 'wi-day-fog', 'wi-night-fog'],
  [5, 'wi-day-fog', 'wi-night-fog'],
  [10, 'wi-day-fog', 'wi-night-fog'],
  [11, 'wi-day-fog', 'wi-night-fog'],
  [12, 'wi-day-lightning', 'wi-night-lightning'],
  [18, 'wi-strong-wind', 'wi-strong-wind'],
  [20, 'wi-day-fog', 'wi-night-fog'],
  [21, 'wi-day-rain-mix', 'wi-night-rain-mix'],
  [22, 'wi-day-rain-mix', 'wi-night-rain-mix'],
  [23, 'wi-day-rain', 'wi-night-rain'],
  [24, 'wi-day-snow', 'wi-night-snow'],
  [25, 'wi-day-hail', 'wi-night-hail'],
  [26, 'wi-day-thunderstorm', 'wi-night-thunderstorm'],
  [27, 'wi-dust', 'wi-dust'],
  [28, 'wi-dust', 'wi-dust'],
  [29, 'wi-dust', 'wi-dust'],
  [30, 'wi-day-fog', 'wi-night-fog'],
  [31, 'wi-day-fog', 'wi-night-fog'],
  [32, 'wi-day-fog', 'wi-night-fog'],
  [33, 'wi-day-fog', 'wi-night-fog'],
  [34, 'wi-day-fog', 'wi-night-fog'],
  [35, 'wi-day-fog', 'wi-night-fog'],
  [40, 'wi-day-rain-mix', 'wi-night-rain-mix'],
  [41, 'wi-day-sprinkle', 'wi-night-sprinkle'],
  [42, 'wi-day-rain', 'wi-night-rain'],
  [43, 'wi-day-sprinkle', 'wi-night-sprinkle'],
  [44, 'wi-day-rain', 'wi-night-rain'],
  [45, 'wi-day-hail', 'wi-night-hail'],
  [46, 'wi-day-hail', 'wi-night-hail'],
  [47, 'wi-day-snow', 'wi-night-snow'],
  [48, 'wi-day-snow', 'wi-night-snow'],
  [50, 'wi-day-sprinkle', 'wi-night-sprinkle'],
  [51, 'wi-day-sprinkle', 'wi-night-sprinkle'],
  [52, 'wi-day-rain', 'wi-night-rain'],
  [53, 'wi-day-rain', 'wi-night-rain'],

  [54, 'wi-snowflake-cold', 'wi-snowflake-cold'],
  [55, 'wi-snowflake-cold', 'wi-snowflake-cold'],
  [56, 'wi-snowflake-cold', 'wi-snowflake-cold'],
  [57, 'wi-day-sprinkle', 'wi-night-sprinkle'],
  [58, 'wi-day-rain', 'wi-night-rain'],
  [60, 'wi-day-sprinkle', 'wi-night-sprinkle'],
  [61, 'wi-day-sprinkle', 'wi-night-sprinkle'],
  [62, 'wi-day-rain', 'wi-night-rain'],
  [63, 'wi-day-rain', 'wi-night-rain'],
  [64, 'wi-day-hail', 'wi-night-hail'],
  [65, 'wi-day-hail', 'wi-night-hail'],
  [66, 'wi-day-hail', 'wi-night-hail'],
  [67, 'wi-day-rain-mix', 'wi-night-rain-mix'],
  [68, 'wi-day-rain-mix', 'wi-night-rain-mix'],
  [70, 'wi-day-snow', 'wi-night-snow'],
  [71, 'wi-day-snow', 'wi-night-snow'],
  [72, 'wi-day-snow', 'wi-night-snow'],
  [73, 'wi-day-snow', 'wi-night-snow'],
  [74, 'wi-snowflake-cold', 'wi-snowflake-cold'],
  [75, 'wi-snowflake-cold', 'wi-snowflake-cold'],
  [76, 'wi-snowflake-cold', 'wi-snowflake-cold'],
  [77, 'wi-day-snow', 'wi-night-snow'],
  [78, 'wi-snowflake-cold', 'wi-snowflake-cold'],
  [80, 'wi-day-rain', 'wi-night-rain'],
  [81, 'wi-day-sprinkle', 'wi-night-sprinkle'],
  [82, 'wi-day-rain', 'wi-night-rain'],
  [83, 'wi-day-rain', 'wi-night-rain'],
  [84, 'wi-day-storm-showers', 'wi-night-storm-showers'],
  [85, 'wi-day-rain-mix', 'wi-night-rain-mix'],
  [86, 'wi-day-rain-mix', 'wi-night-rain-mix'],
  [87, 'wi-day-rain-mix', 'wi-night-rain-mix'],
  [89, 'wi-day-hail', 'wi-night-hail'],
  [90, 'wi-day-lightning', 'wi-night-lightning'],
  [91, 'wi-day-storm-showers', 'wi-night-storm-showers'],
  [92, 'wi-day-thunderstorm', 'wi-night-thunderstorm'],
  [93, 'wi-day-thunderstorm', 'wi-night-thunderstorm'],
  [94, 'wi-day-lightning', 'wi-night-lightning'],
  [95, 'wi-day-thunderstorm', 'wi-night-thunderstorm'],
  [96, 'wi-day-thunderstorm', 'wi-night-thunderstorm'],
  [99, 'wi-tornado', 'wi-tornado'],
];

describe('wmoIcon', () => {
  it('maps every documented code to its day and night icon', () => {
    for (const [code, day, night] of MAPPING) {
      expect(wmoIcon(code, 1), `code ${code} day`).toBe(day);
      expect(wmoIcon(code, 0), `code ${code} night`).toBe(night);
    }
  });

  it('flips day/night except for the day/night-agnostic icons', () => {
    const agnostic = new Set(['wi-strong-wind', 'wi-dust', 'wi-snowflake-cold', 'wi-tornado']);
    for (const [, day, night] of MAPPING) {
      if (agnostic.has(day)) expect(night).toBe(day);
      else expect(night).not.toBe(day);
    }
  });

  it('reads an unknown isDay as day', () => {
    expect(wmoIcon(0, null)).toBe('wi-day-clear');
    expect(wmoIcon(0, 2)).toBe('wi-day-clear');
  });

  it('returns null for a missing code or one absent from the mapping (icon skipped)', () => {
    expect(wmoIcon(null, 1)).toBeNull();
    expect(wmoIcon(null, 0)).toBeNull();
    for (const code of [6, 7, 8, 9, 13, 19, 88, 97, 98, 100, -1]) {
      // 97 is a documented WMO code the upstream table omits — no icon.
      expect(wmoIcon(code, 1), `code ${code}`).toBeNull();
    }
  });
});

describe('iconGlyph', () => {
  it('resolves a one-character font glyph for every icon name the mapping produces', () => {
    for (const [, day, night] of MAPPING) {
      for (const name of [day, night]) {
        const glyph = iconGlyph(name);
        expect(glyph, name).not.toBeNull();
        expect(glyph, name).toHaveLength(1);
      }
    }
  });

  it('pins the font codepoints (Weather Icons 2.0.10 class map)', () => {
    expect(iconGlyph('wi-day-clear')).toBe('\uf00d'); // the font's wi-day-sunny glyph
    expect(iconGlyph('wi-night-clear')).toBe('\uf02e');
    expect(iconGlyph('wi-day-thunderstorm')).toBe('\uf010');
    expect(iconGlyph('wi-night-rain')).toBe('\uf036');
    expect(iconGlyph('wi-strong-wind')).toBe('\uf050');
    expect(iconGlyph('wi-tornado')).toBe('\uf056');
  });

  it('returns null for an unknown icon name', () => {
    expect(iconGlyph('wi-day-sunny')).toBeNull(); // a font class the mapping never names
    expect(iconGlyph('')).toBeNull();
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

describe('iconColor', () => {
  it('keeps the theme color over a gap hour (no ramp fill behind the glyph)', () => {
    expect(iconColor(null)).toBeNull();
  });

  it('white on darker backgrounds, black on lighter ones — per scheme', () => {
    // Both schemes agree at the extremes; in between they flip at different
    // irradiance because the 60% ramp composites over different surfaces.
    expect(iconColor(0)).toBe('light-dark(#ffffff, #ffffff)'); // night
    expect(iconColor(300)).toBe('light-dark(#000000, #ffffff)'); // mid: light bg only under the light scheme
    expect(iconColor(600)).toBe('light-dark(#000000, #ffffff)'); // dark scheme still dark-ish
    expect(iconColor(800)).toBe('light-dark(#000000, #000000)'); // full sun
  });

  it('clamps with the ramp (extremes map to the end fills)', () => {
    expect(iconColor(-50)).toBe(iconColor(0));
    expect(iconColor(5_000)).toBe(iconColor(800));
  });

  it('flips exactly once per scheme, white then black, as irradiance rises', () => {
    const pattern = /^light-dark\((#\w+), (#\w+)\)$/;
    for (const scheme of [1, 2] as const) {
      const inks = Array.from({ length: 161 }, (_, i) => {
        const match = pattern.exec(iconColor(i * 5)!);
        expect(match, `wm2 ${i * 5}`).not.toBeNull();
        return match![scheme];
      });
      const firstBlack = inks.indexOf('#000000');
      expect(firstBlack, `scheme ${scheme}`).toBeGreaterThan(0);
      expect(inks.slice(0, firstBlack).every((ink) => ink === '#ffffff')).toBe(true);
      expect(inks.slice(firstBlack).every((ink) => ink === '#000000')).toBe(true);
    }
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
