/**
 * Pure presentation helpers for the system monitor's weather bar: the WMO
 * weather-code → emoji table (day/night variants for the sky-condition
 * codes, mirroring the Open-Meteo icon mapping's structure), the
 * irradiance → color ramp for the background gradient, and the
 * icon-thinning stride. No DOM — unit-tested table-driven.
 */

/** Minimum on-screen spacing between weather icons (px). */
export const MIN_ICON_SPACING_PX = 40;

/**
 * Emoji for a WMO weather code at day/night; null → no icon (unknown or
 * missing code). Night variants exist only where the sky icon changes —
 * precipitation icons read the same after dark.
 */
export function wmoIcon(weatherCode: number | null, isDay: number | null): string | null {
  if (weatherCode === null) return null;
  const night = isDay === 0;
  switch (weatherCode) {
    case 0:
      return night ? '🌙' : '☀️';
    case 1:
      return night ? '🌙' : '🌤️';
    case 2:
      return night ? '🌙' : '⛅';
    case 3:
      return '☁️';
    case 45:
    case 48:
      return '🌫️';
    case 51:
    case 53:
    case 55:
    case 56:
    case 57:
      return '🌦️';
    case 61:
    case 63:
    case 65:
    case 66:
    case 67:
      return '🌧️';
    case 71:
    case 73:
    case 85:
      return '🌨️';
    case 75:
    case 77:
    case 86:
      return '❄️';
    case 80:
      return '🌦️';
    case 81:
    case 82:
      return '🌧️';
    case 95:
    case 96:
    case 97:
    case 99:
      return '⛈️';
    default:
      return null;
  }
}

/** Irradiance ramp stops (W/m² → RGB): night → twilight → full sun. */
const RAMP: ReadonlyArray<readonly [wm2: number, rgb: readonly [number, number, number]]> = [
  [0, [11, 16, 32]], // #0b1020
  [300, [65, 86, 122]], // #41567a
  [800, [255, 233, 168]], // #ffe9a8
];

/**
 * Background fill for an irradiance reading: linear RGB interpolation
 * between the ramp stops, clamped to [0, 800] W/m². null → no fill (the
 * hour renders as a gap, honestly marking missing data).
 */
export function irradianceColor(wm2: number | null): string | null {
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
  const hex = (n: number): string => n.toString(16).padStart(2, '0');
  return `#${hex(channel(0))}${hex(channel(1))}${hex(channel(2))}`;
}

/**
 * Hours between icons for an on-screen hour width: keeps neighbors at
 * least MIN_ICON_SPACING_PX apart, never thinner than one icon per hour.
 */
export function iconStride(hourWidthPx: number): number {
  if (!(hourWidthPx > 0)) return 1;
  return Math.max(1, Math.ceil(MIN_ICON_SPACING_PX / hourWidthPx));
}
