import { describe, expect, it, vi } from 'vitest';

vi.mock('../context/ThemeContext', () => ({ useTheme: vi.fn() }));

import { COLOR_SCHEME_LIST, COLOR_SCHEMES } from './theme';

interface RgbColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseColor(color: string): RgbColor {
  const trimmed = color.trim();
  if (trimmed.startsWith('#')) {
    let hex = trimmed.slice(1);
    if (hex.length === 3) {
      hex = hex
        .split('')
        .map((ch) => ch + ch)
        .join('');
    }
    if (hex.length !== 6) {
      throw new Error(`Unsupported hex color: ${color}`);
    }
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
      a: 1,
    };
  }

  const rgbaMatch = trimmed.match(
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i,
  );
  if (rgbaMatch) {
    return {
      r: Number(rgbaMatch[1]),
      g: Number(rgbaMatch[2]),
      b: Number(rgbaMatch[3]),
      a: rgbaMatch[4] !== undefined ? Number(rgbaMatch[4]) : 1,
    };
  }

  throw new Error(`Unsupported color format: ${color}`);
}

function compositeOver(fg: string, bg: string): RgbColor {
  const f = parseColor(fg);
  const b = parseColor(bg);
  const alpha = f.a;
  return {
    r: f.r * alpha + b.r * (1 - alpha),
    g: f.g * alpha + b.g * (1 - alpha),
    b: f.b * alpha + b.b * (1 - alpha),
    a: 1,
  };
}

function relativeLuminance(color: string | RgbColor): number {
  const rgb = typeof color === 'string' ? parseColor(color) : color;
  const linearize = (channel: number): number => {
    const srgb = channel / 255;
    // WCAG 2.1 / IEC 61966-2-1 exact sRGB transfer threshold
    return srgb <= 0.04045 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
  };

  return (
    0.2126 * linearize(rgb.r) +
    0.7152 * linearize(rgb.g) +
    0.0722 * linearize(rgb.b)
  );
}

function contrastRatio(fg: string | RgbColor, bg: string | RgbColor): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function hexWithAlpha(hex: string, alpha: number): string {
  const { r, g, b } = parseColor(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function hueDegrees(hex: string): number {
  const { r, g, b } = parseColor(hex);
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  if (delta === 0) return 0;
  let hue: number;
  if (max === rn) hue = ((gn - bn) / delta) % 6;
  else if (max === gn) hue = (bn - rn) / delta + 2;
  else hue = (rn - gn) / delta + 4;
  return (hue * 60 + 360) % 360;
}

function hueDistance(a: string, b: string): number {
  const diff = Math.abs(hueDegrees(a) - hueDegrees(b)) % 360;
  return Math.min(diff, 360 - diff);
}

const WCAG_AA_MIN = 4.5;
const ERROR_BANNER_ALPHA = 0x14 / 255;

describe('COLOR_SCHEMES WCAG 2.1 AA contrast', () => {
  it('preserves vibrant Mango & Cafe brand fill and accessible dark ink on brand', () => {
    expect(COLOR_SCHEMES.mango.light.brand).toBe('#F59E0B');
    expect(COLOR_SCHEMES.mango.light.brandOn).toBe('#1C1612');
    expect(
      contrastRatio(COLOR_SCHEMES.mango.light.brandOn, COLOR_SCHEMES.mango.light.brand),
    ).toBeGreaterThanOrEqual(WCAG_AA_MIN);
  });

  it('keeps pure white light backgrounds and distinct brand, surface, and dark bg tokens', () => {
    for (const scheme of COLOR_SCHEME_LIST) {
      expect(scheme.light.bg).toBe('#FFFFFF');
      expect(scheme.light.cardBg).toBe('#FFFFFF');
    }
    expect(new Set(COLOR_SCHEME_LIST.map((s) => s.light.brand)).size).toBe(5);
    expect(new Set(COLOR_SCHEME_LIST.map((s) => s.dark.brand)).size).toBe(5);
    expect(new Set(COLOR_SCHEME_LIST.map((s) => s.light.surface)).size).toBe(5);
    expect(new Set(COLOR_SCHEME_LIST.map((s) => s.dark.bg)).size).toBe(5);
  });

  for (const scheme of COLOR_SCHEME_LIST) {
    for (const mode of ['light', 'dark'] as const) {
      const tokens = scheme[mode];

      describe(`${scheme.id}.${mode}`, () => {
        const textSurfaces: Array<{ name: string; color: string | RgbColor }> = [
          { name: 'bg', color: tokens.bg },
          { name: 'surface', color: tokens.surface },
          { name: 'cardBg', color: tokens.cardBg },
          { name: 'weekendBg', color: tokens.weekendBg },
          { name: 'brandSoft over bg', color: compositeOver(tokens.brandSoft, tokens.bg) },
          {
            name: 'brandSoft over surface',
            color: compositeOver(tokens.brandSoft, tokens.surface),
          },
          {
            name: 'brandSoft over cardBg',
            color: compositeOver(tokens.brandSoft, tokens.cardBg),
          },
          {
            name: 'brandSoft over weekendBg',
            color: compositeOver(tokens.brandSoft, tokens.weekendBg),
          },
        ];

        it.each(['textPrimary', 'textSecondary', 'textMuted', 'brandText'] as const)(
          '%s passes >= 4.5:1 across all surfaces and composited brandSoft',
          (fgKey) => {
            for (const surf of textSurfaces) {
              const ratio = contrastRatio(tokens[fgKey], surf.color);
              expect(
                ratio,
                `${scheme.id}.${mode}.${fgKey} (${tokens[fgKey]}) on ${surf.name} = ${ratio.toFixed(2)}`,
              ).toBeGreaterThanOrEqual(WCAG_AA_MIN);
            }
          },
        );

        it('brandOn passes >= 4.5:1 on brand', () => {
          const ratio = contrastRatio(tokens.brandOn, tokens.brand);
          expect(
            ratio,
            `${scheme.id}.${mode}.brandOn on brand = ${ratio.toFixed(2)}`,
          ).toBeGreaterThanOrEqual(WCAG_AA_MIN);
        });

        it('primary passes >= 4.5:1 on bg, surface, cardBg, and weekendBg with accessible inverse ink', () => {
          for (const bgKey of ['bg', 'surface', 'cardBg', 'weekendBg'] as const) {
            const ratio = contrastRatio(tokens.primary, tokens[bgKey]);
            expect(
              ratio,
              `${scheme.id}.${mode}.primary on ${bgKey} = ${ratio.toFixed(2)}`,
            ).toBeGreaterThanOrEqual(WCAG_AA_MIN);
          }

          const inverseInk = mode === 'light' ? '#FFFFFF' : tokens.bg;
          const inverseRatio = contrastRatio(inverseInk, tokens.primary);
          expect(
            inverseRatio,
            `${scheme.id}.${mode} inverse ink (${inverseInk}) on primary (${tokens.primary}) = ${inverseRatio.toFixed(2)}`,
          ).toBeGreaterThanOrEqual(WCAG_AA_MIN);
        });

        it('status semantic text/icon tokens pass >= 4.5:1 on bg, surface, cardBg, and weekendBg', () => {
          const statusKeys =
            mode === 'light'
              ? (['green', 'lightGreen', 'red', 'pink', 'purple'] as const)
              : (['greenDark', 'lightGreenDark', 'redDark', 'pinkDark', 'purpleDark'] as const);

          for (const statusKey of statusKeys) {
            for (const bgKey of ['bg', 'surface', 'cardBg', 'weekendBg'] as const) {
              const ratio = contrastRatio(scheme.status[statusKey], tokens[bgKey]);
              expect(
                ratio,
                `${scheme.id}.status.${statusKey} (${scheme.status[statusKey]}) on ${mode}.${bgKey} (${tokens[bgKey]}) = ${ratio.toFixed(2)}`,
              ).toBeGreaterThanOrEqual(WCAG_AA_MIN);
            }
          }
        });

        it('danger error banner tint passes >= 4.5:1 on cardBg and bg', () => {
          const danger = mode === 'light' ? scheme.status.red : scheme.status.redDark;
          for (const bgKey of ['cardBg', 'bg'] as const) {
            const tintedBg = compositeOver(hexWithAlpha(danger, ERROR_BANNER_ALPHA), tokens[bgKey]);
            const ratio = contrastRatio(danger, tintedBg);
            expect(
              ratio,
              `${scheme.id}.${mode} danger (${danger}) on 0x14 tint over ${bgKey} = ${ratio.toFixed(2)}`,
            ).toBeGreaterThanOrEqual(WCAG_AA_MIN);
          }
        });

        // Self-tinted 0.13 (light) / 0.18 (dark) green/red/pink/purple pills drop below 4.5:1 on
        // `surface`, so UI badges should use neutral `surface`/`cardBg` or `getBalanceSemaphore` instead.
        it('quiet-chrome neutral pill semantic tokens (green, red, pink, purple) pass >= 4.5:1 on bg, surface, and cardBg', () => {
          const pillKeys =
            mode === 'light'
              ? (['green', 'red', 'pink', 'purple'] as const)
              : (['greenDark', 'redDark', 'pinkDark', 'purpleDark'] as const);

          for (const pillKey of pillKeys) {
            for (const bgKey of ['bg', 'surface', 'cardBg'] as const) {
              const ratio = contrastRatio(scheme.status[pillKey], tokens[bgKey]);
              expect(
                ratio,
                `${scheme.id}.status.${pillKey} (${scheme.status[pillKey]}) on ${mode}.${bgKey} (${tokens[bgKey]}) = ${ratio.toFixed(2)}`,
              ).toBeGreaterThanOrEqual(WCAG_AA_MIN);
            }
          }
        });

        it('brandText passes >= 4.5:1 on 0.13/0.18 amber and brand tinted pills over bg, surface, and cardBg', () => {
          const pillAlpha = mode === 'light' ? 0.13 : 0.18;
          const tintSources = [
            { name: 'amber', color: scheme.status.amber },
            { name: 'brand', color: tokens.brand },
          ] as const;

          for (const tint of tintSources) {
            for (const bgKey of ['bg', 'surface', 'cardBg'] as const) {
              const tintedBg = compositeOver(hexWithAlpha(tint.color, pillAlpha), tokens[bgKey]);
              const ratio = contrastRatio(tokens.brandText, tintedBg);
              expect(
                ratio,
                `${scheme.id}.${mode}.brandText (${tokens.brandText}) on ${pillAlpha} ${tint.name} over ${bgKey} = ${ratio.toFixed(2)}`,
              ).toBeGreaterThanOrEqual(WCAG_AA_MIN);
            }
          }
        });
      });
    }

    it(`${scheme.id} white ink passes >= 4.5:1 on light status fill tokens`, () => {
      for (const fillKey of ['green', 'lightGreen', 'red', 'pink', 'purple'] as const) {
        const ratio = contrastRatio('#FFFFFF', scheme.status[fillKey]);
        expect(
          ratio,
          `${scheme.id} #FFFFFF on status.${fillKey} (${scheme.status[fillKey]}) = ${ratio.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(WCAG_AA_MIN);
      }
    });

    it(`${scheme.id} dark ink (#111111 and dark.bg) passes >= 4.5:1 on dark status fill tokens`, () => {
      for (const fillKey of [
        'greenDark',
        'lightGreenDark',
        'redDark',
        'pinkDark',
        'purpleDark',
      ] as const) {
        const bgHex = scheme.status[fillKey];
        const ratioBlack = contrastRatio('#111111', bgHex);
        const ratioDarkBg = contrastRatio(scheme.dark.bg, bgHex);
        expect(
          ratioBlack,
          `${scheme.id} #111111 on status.${fillKey} (${bgHex}) = ${ratioBlack.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(WCAG_AA_MIN);
        expect(
          ratioDarkBg,
          `${scheme.id} dark.bg (${scheme.dark.bg}) on status.${fillKey} (${bgHex}) = ${ratioDarkBg.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(WCAG_AA_MIN);
      }
    });

    it(`${scheme.id} ToastHost and AppAlertHost button/message pairs pass >= 4.5:1 in light and dark modes`, () => {
      for (const mode of ['light', 'dark'] as const) {
        const t = scheme[mode];
        const toastBg = mode === 'dark' ? t.surface : t.primary;
        const toastFg = mode === 'dark' ? t.textPrimary : '#FFFFFF';
        const toastMsgRatio = contrastRatio(toastFg, toastBg);
        expect(
          toastMsgRatio,
          `${scheme.id}.${mode} ToastHost message = ${toastMsgRatio.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(WCAG_AA_MIN);

        const alertPrimaryFg = mode === 'dark' ? t.bg : '#FFFFFF';
        expect(
          contrastRatio(alertPrimaryFg, t.primary),
          `${scheme.id}.${mode} AppAlertHost primary`,
        ).toBeGreaterThanOrEqual(WCAG_AA_MIN);
        expect(
          contrastRatio(t.textPrimary, t.surface),
          `${scheme.id}.${mode} AppAlertHost cancel`,
        ).toBeGreaterThanOrEqual(WCAG_AA_MIN);
        expect(
          contrastRatio('#FFFFFF', scheme.status.red),
          `${scheme.id}.${mode} AppAlertHost destructive`,
        ).toBeGreaterThanOrEqual(WCAG_AA_MIN);
      }
    });

    it(`${scheme.id} keeps semantic hue separation between green/lightGreen and red/pink`, () => {
      expect(hueDistance(scheme.status.green, scheme.status.lightGreen)).toBeGreaterThanOrEqual(10);
      expect(
        hueDistance(scheme.status.greenDark, scheme.status.lightGreenDark),
      ).toBeGreaterThanOrEqual(10);
      expect(hueDistance(scheme.status.red, scheme.status.pink)).toBeGreaterThanOrEqual(15);
      expect(hueDistance(scheme.status.redDark, scheme.status.pinkDark)).toBeGreaterThanOrEqual(15);
    });

    it(`${scheme.id} balanceText passes >= 4.5:1 on all 5 balance backgrounds`, () => {
      const balanceKeys = [
        'balanceCritical',
        'balanceNegative',
        'balanceWarning',
        'balanceGood',
        'balanceHealthy',
      ] as const;

      for (const bgKey of balanceKeys) {
        const ratio = contrastRatio(scheme.status.balanceText, scheme.status[bgKey]);
        expect(
          ratio,
          `${scheme.id}.status.balanceText on ${bgKey} = ${ratio.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(WCAG_AA_MIN);
      }
    });
  }
});
