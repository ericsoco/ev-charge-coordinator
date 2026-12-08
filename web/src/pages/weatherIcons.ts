/**
 * Pure presentation helpers for the system monitor's weather bar: the WMO
 * weather-code → icon-name table (day/night variants) and the icon-name →
 * weather-icons font-glyph table, the irradiance → color ramp for the
 * background gradient, the glyph ink (white/black by background brightness),
 * and the icon-thinning stride. No DOM — unit-tested table-driven.
 *
 * The code → name mapping replicates Open-Meteo Web's weather-icons mapping
 * (open-meteo/open-meteo-website PR #1144, `src/lib/utils/weather-codes.ts`)
 * exactly, including its day/night handling.
 */

/** Minimum on-screen spacing between weather icons (px). */
export const MIN_ICON_SPACING_PX = 40;

/** Weather glyph render size (px) — the view's text `font-size`. */
export const ICON_FONT_PX = 12;

/**
 * Widest glyph advance at ICON_FONT_PX (px) — the vendored font's largest
 * advance (3132/2048 em), so every glyph fits an irradiance rect at least
 * this wide and none can overhang a narrower one.
 */
export const ICON_WIDTH_PX = (3132 / 2048) * ICON_FONT_PX;

/**
 * Whether a weather glyph fits inside its hour's irradiance rect
 * (`hourWidthPx` wide) — zoomed out past that width only the rects render.
 */
export function iconFitsInRect(hourWidthPx: number): boolean {
  return hourWidthPx >= ICON_WIDTH_PX;
}

/**
 * Weather code → weather-icons icon name — the Open-Meteo Web mapping's
 * `weatherCodes` table verbatim.
 */
const WMO_ICON_NAMES: Readonly<Record<number, string | undefined>> = {
  0: 'clear',
  1: 'clear',
  2: 'cloudy',
  3: 'cloudy',
  4: 'fog',
  5: 'fog',
  10: 'fog',
  11: 'fog',
  12: 'lightning',
  18: 'strong-wind',
  20: 'fog',
  21: 'rain-mix',
  22: 'rain-mix',
  23: 'rain',
  24: 'snow',
  25: 'hail',
  26: 'thunderstorm',
  27: 'dust',
  28: 'dust',
  29: 'dust',
  30: 'fog',
  31: 'fog',
  32: 'fog',
  33: 'fog',
  34: 'fog',
  35: 'fog',
  40: 'rain-mix',
  41: 'sprinkle',
  42: 'rain',
  43: 'sprinkle',
  44: 'rain',
  45: 'hail',
  46: 'hail',
  47: 'snow',
  48: 'snow',
  50: 'sprinkle',
  51: 'sprinkle',
  52: 'rain',
  53: 'rain',
  54: 'snowflake-cold',
  55: 'snowflake-cold',
  56: 'snowflake-cold',
  57: 'sprinkle',
  58: 'rain',
  60: 'sprinkle',
  61: 'sprinkle',
  62: 'rain',
  63: 'rain',
  64: 'hail',
  65: 'hail',
  66: 'hail',
  67: 'rain-mix',
  68: 'rain-mix',
  70: 'snow',
  71: 'snow',
  72: 'snow',
  73: 'snow',
  74: 'snowflake-cold',
  75: 'snowflake-cold',
  76: 'snowflake-cold',
  77: 'snow',
  78: 'snowflake-cold',
  80: 'rain',
  81: 'sprinkle',
  82: 'rain',
  83: 'rain',
  84: 'storm-showers',
  85: 'rain-mix',
  86: 'rain-mix',
  87: 'rain-mix',
  89: 'hail',
  90: 'lightning',
  91: 'storm-showers',
  92: 'thunderstorm',
  93: 'thunderstorm',
  94: 'lightning',
  95: 'thunderstorm',
  96: 'thunderstorm',
  99: 'tornado',
};

/** Icon names with no day/night variant — the mapping's `dayNightAgnostic`. */
const DAY_NIGHT_AGNOSTIC: ReadonlySet<string> = new Set([
  'strong-wind',
  'dust',
  'snowflake-cold',
  'tornado',
]);

/**
 * Icon name for a weather code at day/night — the mapping's
 * `getWeatherIconName`. Night = `isDay` 0 (unknown `isDay` reads as day);
 * null → no icon — code missing or absent from the mapping (nothing renders
 * where the mapping falls back to its `clear` icon).
 */
export function wmoIcon(weatherCode: number | null, isDay: number | null): string | null {
  if (weatherCode === null) return null;
  const name = WMO_ICON_NAMES[weatherCode];
  if (name === undefined) return null;
  if (DAY_NIGHT_AGNOSTIC.has(name)) return `wi-${name}`;
  return `wi-${isDay === 0 ? 'night' : 'day'}-${name}`;
}

/**
 * Weather Icons font glyph (private-use codepoint) for an icon name — the
 * font's CSS class map (Weather Icons 2.0.10). `wi-day-clear`, the mapping's
 * name for the day-clear icon, draws the font's `wi-day-sunny` glyph (the
 * font has no day-clear class). null → unknown name.
 */
const WEATHER_GLYPHS: Readonly<Record<string, string | undefined>> = {
  'wi-day-clear': '\uf00d', // the font's wi-day-sunny glyph
  'wi-night-clear': '\uf02e',
  'wi-day-cloudy': '\uf002',
  'wi-night-cloudy': '\uf031',
  'wi-day-fog': '\uf003',
  'wi-night-fog': '\uf04a',
  'wi-day-lightning': '\uf005',
  'wi-night-lightning': '\uf033',
  'wi-day-rain-mix': '\uf006',
  'wi-night-rain-mix': '\uf034',
  'wi-day-rain': '\uf008',
  'wi-night-rain': '\uf036',
  'wi-day-snow': '\uf00a',
  'wi-night-snow': '\uf038',
  'wi-day-hail': '\uf004',
  'wi-night-hail': '\uf032',
  'wi-day-thunderstorm': '\uf010',
  'wi-night-thunderstorm': '\uf03b',
  'wi-day-sprinkle': '\uf00b',
  'wi-night-sprinkle': '\uf039',
  'wi-day-storm-showers': '\uf00e',
  'wi-night-storm-showers': '\uf03a',
  'wi-strong-wind': '\uf050',
  'wi-dust': '\uf063',
  'wi-snowflake-cold': '\uf076',
  'wi-tornado': '\uf056',
};

/** Font glyph for an icon name; null → unknown name. */
export function iconGlyph(iconName: string): string | null {
  return WEATHER_GLYPHS[iconName] ?? null;
}

/** An sRGB triple, 0–255 per channel. */
type Rgb = readonly [number, number, number];

/** Irradiance ramp stops (W/m² → RGB): night → twilight → full sun. */
const RAMP: ReadonlyArray<readonly [wm2: number, rgb: Rgb]> = [
  [0, [11, 16, 32]], // #0b1020
  [100, [65, 86, 122]], // #41567a
  [500, [255, 239, 193]], // #ffe9a8
  [800, [255, 249, 230]], // #fff9e6
];

/**
 * Alpha of the irradiance background rects over the theme surface — the
 * single source for both the rendered fill and `iconColor`'s composite,
 * so the glyph ink is always chosen against what actually paints.
 */
export const IRRADIANCE_FILL_ALPHA = 0.4;

/**
 * Ramp fill as RGB: linear interpolation between the stops, clamped to
 * [0, 800] W/m². null → no fill (the hour renders as a gap, honestly
 * marking missing data).
 */
function rampRgb(wm2: number | null): Rgb | null {
  if (wm2 === null) return null;
  const value = Math.min(800, Math.max(0, wm2));
  let fromV = 0;
  let fromC = RAMP[0][1];
  let toV = RAMP[RAMP.length - 1][0];
  let toC = RAMP[RAMP.length - 1][1];
  for (let i = 1; i < RAMP.length; i++) {
    if (value <= RAMP[i][0]) {
      fromV = RAMP[i - 1][0];
      fromC = RAMP[i - 1][1];
      toV = RAMP[i][0];
      toC = RAMP[i][1];
      break;
    }
  }
  const t = toV === fromV ? 0 : (value - fromV) / (toV - fromV);
  const channel = (i: number): number => Math.round(fromC[i] + (toC[i] - fromC[i]) * t);
  return [channel(0), channel(1), channel(2)];
}

/** Background fill for an irradiance reading; null → no fill (gap hour). */
export function irradianceColor(wm2: number | null): string | null {
  const rgb = rampRgb(wm2);
  if (rgb === null) return null;
  const hex = (n: number): string => n.toString(16).padStart(2, '0');
  return `#${hex(rgb[0])}${hex(rgb[1])}${hex(rgb[2])}`;
}

/**
 * Noph `--np-color-surface` (light/dark) — the backdrop the weather
 * strip's `IRRADIANCE_FILL_ALPHA`-alpha ramp fill composites over (the
 * body surface the chart sits on). Keep in sync with noph-ui's
 * defaultTheme.
 */
export const SURFACE_LIGHT: Rgb = [247, 250, 254]; // #f7fafe
export const SURFACE_DARK: Rgb = [11, 15, 18]; // #0b0f12

/** WCAG relative luminance of an sRGB triple. */
function relativeLuminance([r, g, b]: Rgb): number {
  const channel = (value: number): number => {
    const s = value / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** `#ffffff` or `#000000` — whichever contrasts more with the background. */
function contrastInk(background: Rgb): string {
  const l = relativeLuminance(background);
  return 1.05 / (l + 0.05) >= (l + 0.05) / 0.05 ? '#ffffff' : '#000000';
}

/**
 * CSS fill for a weather glyph over the hour's ramp background: white on
 * darker backgrounds, black on lighter ones. The rendered background is
 * the ramp fill at `IRRADIANCE_FILL_ALPHA` over the theme surface —
 * different under the light and dark schemes — so each scheme's ink is
 * picked against its own composite and both ride one `light-dark()` value
 * the browser resolves at paint time. null → no override: a gap hour puts
 * the glyph on the bare surface, where the CSS `currentColor` fallback
 * fits.
 */
export function iconColor(wm2: number | null): string | null {
  const ramp = rampRgb(wm2);
  if (ramp === null) return null;
  const a = IRRADIANCE_FILL_ALPHA;
  const ink = (surface: Rgb): string =>
    contrastInk([
      a * ramp[0] + (1 - a) * surface[0],
      a * ramp[1] + (1 - a) * surface[1],
      a * ramp[2] + (1 - a) * surface[2],
    ]);
  return `light-dark(${ink(SURFACE_LIGHT)}, ${ink(SURFACE_DARK)})`;
}

/**
 * Hours between icons for an on-screen hour width: keeps neighbors at
 * least MIN_ICON_SPACING_PX apart, never thinner than one icon per hour.
 */
export function iconStride(hourWidthPx: number): number {
  if (!(hourWidthPx > 0)) return 1;
  return Math.max(1, Math.ceil(MIN_ICON_SPACING_PX / hourWidthPx));
}
