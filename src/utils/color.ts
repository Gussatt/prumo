interface Rgb {
  r: number;
  g: number;
  b: number;
}

const DEFAULT_DARK_INK = '#1C1612';
const DEFAULT_LIGHT_INK = '#FFFFFF';
const DEFAULT_MIN_CONTRAST_RATIO = 4.5;
const FALLBACK_RGBA_RGB = '128, 128, 128';

function clampUnit(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

function parseHexRgb(hex: string): Rgb | null {
  if (typeof hex !== 'string') return null;
  const trimmed = hex.trim();
  const shortMatch = /^#([0-9a-fA-F]{3})$/.exec(trimmed);
  if (shortMatch) {
    const [r, g, b] = shortMatch[1].split('').map((ch) => parseInt(ch + ch, 16));
    return { r, g, b };
  }
  const longMatch = /^#([0-9a-fA-F]{6})$/.exec(trimmed);
  if (longMatch) {
    const raw = longMatch[1];
    return {
      r: parseInt(raw.slice(0, 2), 16),
      g: parseInt(raw.slice(2, 4), 16),
      b: parseInt(raw.slice(4, 6), 16),
    };
  }
  return null;
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (channel: number) =>
    Math.max(0, Math.min(255, Math.round(channel)))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * WCAG 2.1 relative luminance for an RGB triple in [0, 255].
 */
function getLuminanceFromRgb({ r, g, b }: Rgb): number {
  const linearize = (channel: number) => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

/**
 * Convert a `#RGB` or `#RRGGBB` hex string to `rgba(r, g, b, alpha)`.
 * Alpha is clamped to `[0, 1]` (non-finite values default to `0`).
 * Invalid hex inputs fall back to neutral `rgba(128, 128, 128, alpha)`.
 */
export function hexToRgba(hex: string, alpha: number): string {
  const safeAlpha = clampUnit(alpha, 0);
  const rgb = parseHexRgb(hex);
  if (!rgb) {
    return `rgba(${FALLBACK_RGBA_RGB}, ${safeAlpha})`;
  }
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${safeAlpha})`;
}

/**
 * Compute the WCAG 2.1 contrast ratio between two `#RGB` or `#RRGGBB` hex colors.
 * Returns `1` if either input cannot be parsed.
 */
export function getContrastRatio(hexA: string, hexB: string): number {
  const rgbA = parseHexRgb(hexA);
  const rgbB = parseHexRgb(hexB);
  if (!rgbA || !rgbB) return 1;
  const lumA = getLuminanceFromRgb(rgbA);
  const lumB = getLuminanceFromRgb(rgbB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Pick whichever of `darkInk` or `lightInk` yields the higher WCAG 2.1 contrast ratio
 * against `hex`. Falls back to `lightInk` for invalid hex inputs.
 */
export function getContrastOnHex(
  hex: string,
  darkInk: string = DEFAULT_DARK_INK,
  lightInk: string = DEFAULT_LIGHT_INK,
): string {
  const bgRgb = parseHexRgb(hex);
  if (!bgRgb) return lightInk;
  const darkContrast = getContrastRatio(hex, darkInk);
  const lightContrast = getContrastRatio(hex, lightInk);
  return darkContrast > lightContrast ? darkInk : lightInk;
}

/**
 * Thin alias over `getContrastOnHex` for selecting readable icon ink on color swatches.
 */
export function getSwatchIconColor(swatchHex: string): string {
  return getContrastOnHex(swatchHex);
}

/**
 * Multiply each RGB channel of a `#RGB` or `#RRGGBB` hex color by `factor` (clamped to `[0, 1]`).
 * Returns the original string if it cannot be parsed.
 */
export function darkenHex(hex: string, factor: number): string {
  const rgb = parseHexRgb(hex);
  if (!rgb) return hex;
  const safeFactor = clampUnit(factor, 1);
  return rgbToHex(rgb.r * safeFactor, rgb.g * safeFactor, rgb.b * safeFactor);
}

/**
 * Alpha-composite `fgHex` over `bgHex` in sRGB space using `alpha` clamped to `[0, 1]`.
 */
export function compositeHex(fgHex: string, bgHex: string, alpha: number): string {
  const fg = parseHexRgb(fgHex);
  const bg = parseHexRgb(bgHex);
  if (!bg) return fgHex;
  if (!fg) return rgbToHex(bg.r, bg.g, bg.b);
  const safeAlpha = clampUnit(alpha, 0);
  const r = fg.r * safeAlpha + bg.r * (1 - safeAlpha);
  const g = fg.g * safeAlpha + bg.g * (1 - safeAlpha);
  const b = fg.b * safeAlpha + bg.b * (1 - safeAlpha);
  return rgbToHex(r, g, b);
}

/**
 * Iteratively darken (in light mode) or lighten (in dark mode) `textHex` only as much as
 * needed until `getContrastRatio(candidate, pillBgHex) >= minRatio`.
 */
export function ensureBadgeTextTone(
  textHex: string,
  pillBgHex: string,
  isDark: boolean,
  minRatio: number = DEFAULT_MIN_CONTRAST_RATIO,
): string {
  const rgb = parseHexRgb(textHex);
  const bgRgb = parseHexRgb(pillBgHex);
  if (!rgb || !bgRgb) return textHex;

  const safeMinRatio =
    Number.isFinite(minRatio) && minRatio > 1 ? minRatio : DEFAULT_MIN_CONTRAST_RATIO;
  const normalized = rgbToHex(rgb.r, rgb.g, rgb.b);
  const initialRatio = getContrastRatio(normalized, pillBgHex);
  if (initialRatio >= safeMinRatio) {
    return normalized;
  }

  const target = isDark ? 255 : 0;
  let bestHex = normalized;
  let bestRatio = initialRatio;

  for (let step = 1; step <= 100; step += 1) {
    const t = step / 100;
    const candidate = rgbToHex(
      rgb.r + (target - rgb.r) * t,
      rgb.g + (target - rgb.g) * t,
      rgb.b + (target - rgb.b) * t,
    );
    const ratio = getContrastRatio(candidate, pillBgHex);
    if (ratio >= safeMinRatio) {
      return candidate;
    }
    if (ratio > bestRatio) {
      bestRatio = ratio;
      bestHex = candidate;
    }
  }

  return bestHex;
}
