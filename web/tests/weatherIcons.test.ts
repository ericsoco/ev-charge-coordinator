/**
 * Weather-bar presentation helpers: the WMO → weather-icons icon-name
 * mapping (every mapped code, day + night), the font-glyph table, the
 * irradiance ramp, the glyph ink, and the icon stride. Table-driven.
 */
import { describe, expect, it } from 'vitest';
import {
  iconColor,
  iconFitsInRect,
  iconGlyph,
  iconStride,
  ICON_WIDTH_PX,
  IRRADIANCE_FILL_ALPHA,
  irradianceColor,
  MIN_ICON_SPACING_PX,
  SURFACE_DARK,
  SURFACE_LIGHT,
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
    expect(irradianceColor(100)).toBe('#41567a');
    expect(irradianceColor(500)).toBe('#ffefc1');
    expect(irradianceColor(800)).toBe('#fff9e6');
    expect(irradianceColor(-50)).toBe('#0b1020');
    expect(irradianceColor(5_000)).toBe('#fff9e6');
  });

  it('interpolates linearly between stops', () => {
    expect(irradianceColor(150)).toBe('#596983'); // t = 0.125 across the 100→500 stop
    expect(irradianceColor(600)).toBe('#fff2cd'); // t = 1/3 across the 500→800 stop
  });

  it('null → no fill (the hour renders as a gap)', () => {
    expect(irradianceColor(null)).toBeNull();
  });
});

describe('iconColor', () => {
  it('keeps the theme color over a gap hour (no ramp fill behind the glyph)', () => {
    expect(iconColor(null)).toBeNull();
  });

  it('picks ink per scheme: black on the light surface, white on the dark', () => {
    // At IRRADIANCE_FILL_ALPHA the surface dominates each scheme's
    // composite, so the ink is stable across the whole ramp — but it is
    // still recomputed against each scheme's own composite (the contrast
    // sweep below pins exactly that).
    expect(iconColor(0)).toBe('light-dark(#000000, #ffffff)'); // night
    expect(iconColor(400)).toBe('light-dark(#000000, #ffffff)');
    expect(iconColor(800)).toBe('light-dark(#000000, #ffffff)'); // full sun
  });

  it('clamps with the ramp (extremes map to the end fills)', () => {
    expect(iconColor(-50)).toBe(iconColor(0));
    expect(iconColor(5_000)).toBe(iconColor(800));
  });

  it('keeps ≥ 4.5:1 contrast against the alpha composite in both schemes', () => {
    const hexToRgb = (hex: string): [number, number, number] => [
      parseInt(hex.slice(1, 3), 16),
      parseInt(hex.slice(3, 5), 16),
      parseInt(hex.slice(5, 7), 16),
    ];
    const luminance = ([r, g, b]: [number, number, number]): number => {
      const channel = (value: number): number => {
        const s = value / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const contrast = (a: number, b: number): number =>
      (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const pattern = /^light-dark\((#\w{6}), (#\w{6})\)$/;

    for (let wm2 = 0; wm2 <= 800; wm2 += 25) {
      const match = pattern.exec(iconColor(wm2)!);
      expect(match, `wm2 ${wm2}`).not.toBeNull();
      const ramp = hexToRgb(irradianceColor(wm2)!);
      const composite = (surface: readonly number[]): [number, number, number] =>
        ramp.map((channel, i) =>
          IRRADIANCE_FILL_ALPHA * channel + (1 - IRRADIANCE_FILL_ALPHA) * surface[i]
        ) as [number, number, number];
      // What actually paints behind the glyph = the ramp fill at the shared
      // alpha over the theme's surface, per scheme.
      expect(
        contrast(luminance(hexToRgb(match![1])), luminance(composite(SURFACE_LIGHT))),
        `light ${wm2} W/m²`
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast(luminance(hexToRgb(match![2])), luminance(composite(SURFACE_DARK))),
        `dark ${wm2} W/m²`
      ).toBeGreaterThanOrEqual(4.5);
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

describe('iconFitsInRect', () => {
  it('pins the glyph width to the vendored font’s widest advance at the render size', () => {
    // 3132/2048 em (the subset’s largest advance) × 12 px = 18.35 px.
    expect(ICON_WIDTH_PX).toBeCloseTo(18.35, 2);
  });

  it('fits at the glyph width and overhangs below it', () => {
    expect(iconFitsInRect(ICON_WIDTH_PX)).toBe(true);
    expect(iconFitsInRect(ICON_WIDTH_PX + 0.1)).toBe(true);
    expect(iconFitsInRect(ICON_WIDTH_PX - 0.1)).toBe(false);
    expect(iconFitsInRect(25)).toBe(true); // 24 h across the 600 px fallback width
    expect(iconFitsInRect(12.5)).toBe(false); // 48 h across it — rects only
    expect(iconFitsInRect(0)).toBe(false);
  });
});
