import { describe, expect, it, vi } from 'vitest';

vi.mock('../context/ThemeContext', () => ({ useTheme: vi.fn() }));

import { COLOR_SCHEME_LIST } from '../styles/theme';
import {
  compositeHex,
  darkenHex,
  ensureBadgeTextTone,
  getContrastOnHex,
  getContrastRatio,
  getSwatchIconColor,
  hexToRgba,
} from './color';

const MOVEMENT_TOKEN_KEYS = [
  'green',
  'greenDark',
  'red',
  'redDark',
  'pink',
  'pinkDark',
  'lightGreen',
  'lightGreenDark',
  'purple',
  'purpleDark',
  'amber',
] as const;

describe('hexToRgba', () => {
  it('converts #RRGGBB and #RGB shorthand to rgba()', () => {
    expect(hexToRgba('#F59E0B', 0.5)).toBe('rgba(245, 158, 11, 0.5)');
    expect(hexToRgba('#fff', 0.25)).toBe('rgba(255, 255, 255, 0.25)');
    expect(hexToRgba('  #0aF  ', 1)).toBe('rgba(0, 170, 255, 1)');
  });

  it('clamps out-of-range and non-finite alpha values', () => {
    expect(hexToRgba('#000000', -0.4)).toBe('rgba(0, 0, 0, 0)');
    expect(hexToRgba('#000000', 1.8)).toBe('rgba(0, 0, 0, 1)');
    expect(hexToRgba('#000000', Number.NaN)).toBe('rgba(0, 0, 0, 0)');
    expect(hexToRgba('#000000', Number.POSITIVE_INFINITY)).toBe('rgba(0, 0, 0, 0)');
  });

  it('falls back to neutral rgba(128, 128, 128, alpha) for invalid hex inputs', () => {
    expect(hexToRgba('invalid', 0.3)).toBe('rgba(128, 128, 128, 0.3)');
    expect(hexToRgba('#12345', 2)).toBe('rgba(128, 128, 128, 1)');
    expect(hexToRgba('#GGGGGG', -1)).toBe('rgba(128, 128, 128, 0)');
    expect(hexToRgba('', Number.NaN)).toBe('rgba(128, 128, 128, 0)');
  });
});

describe('darkenHex', () => {
  it('darkens #RRGGBB and #RGB shorthand values accurately', () => {
    expect(darkenHex('#FFFFFF', 0.5)).toBe('#808080');
    expect(darkenHex('#f00', 0.5)).toBe('#800000');
    expect(darkenHex('#102030', 0.5)).toBe('#081018');
  });

  it('clamps factor to [0, 1] and preserves invalid inputs', () => {
    expect(darkenHex('#ABCDEF', -0.5)).toBe('#000000');
    expect(darkenHex('#ABCDEF', 2.5)).toBe('#ABCDEF');
    expect(darkenHex('#abcdef', Number.NaN)).toBe('#ABCDEF');
    expect(darkenHex('not-a-hex', 0.5)).toBe('not-a-hex');
  });
});

describe('compositeHex and getContrastRatio', () => {
  it('alpha-composites foreground over background in sRGB', () => {
    expect(compositeHex('#000000', '#FFFFFF', 0)).toBe('#FFFFFF');
    expect(compositeHex('#000000', '#FFFFFF', 1)).toBe('#000000');
    expect(compositeHex('#000000', '#FFFFFF', 0.5)).toBe('#808080');
    expect(compositeHex('#f00', '#00f', 0.5)).toBe('#800080');
    expect(compositeHex('#FF0000', '#FFFFFF', Number.NaN)).toBe('#FFFFFF');
    expect(compositeHex('bad', '#abc', 0.5)).toBe('#AABBCC');
    expect(compositeHex('#123456', 'bad', 0.5)).toBe('#123456');
  });

  it('computes exact WCAG 2.1 contrast ratios', () => {
    expect(getContrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(getContrastRatio('#FFFFFF', '#000000')).toBeCloseTo(21, 5);
    expect(getContrastRatio('#777777', '#777777')).toBeCloseTo(1, 5);
    expect(getContrastRatio('invalid', '#FFFFFF')).toBe(1);
    expect(getContrastRatio('#FFFFFF', 'invalid')).toBe(1);
  });
});

describe('getContrastOnHex & getSwatchIconColor', () => {
  it('selects dark ink on bright fills and light ink on dark fills', () => {
    expect(getContrastOnHex('#FFFFFF')).toBe('#1C1612');
    expect(getContrastOnHex('#FBBF24')).toBe('#1C1612');
    expect(getContrastOnHex('#000000')).toBe('#FFFFFF');
    expect(getContrastOnHex('#7A45F5')).toBe('#FFFFFF');
    expect(getContrastOnHex('#fff', '#111111', '#EEEEEE')).toBe('#111111');
    expect(getContrastOnHex('invalid')).toBe('#FFFFFF');
    expect(getSwatchIconColor('#FBBF24')).toBe(getContrastOnHex('#FBBF24'));
    expect(getSwatchIconColor('#1F1A17')).toBe(getContrastOnHex('#1F1A17'));
  });

  it('achieves >= 4.5:1 for every movement badge token across all 5 color schemes', () => {
    for (const scheme of COLOR_SCHEME_LIST) {
      for (const key of MOVEMENT_TOKEN_KEYS) {
        const tokenHex = scheme.status[key];
        const ink = getContrastOnHex(tokenHex);
        const ratio = getContrastRatio(tokenHex, ink);
        expect(ratio, `${scheme.id}.${key} (${tokenHex}) with ${ink}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe('ensureBadgeTextTone', () => {
  it('returns the normalized original hex when contrast already passes minRatio', () => {
    expect(ensureBadgeTextTone('#1c1612', '#FFFFFF', false, 4.5)).toBe('#1C1612');
    expect(ensureBadgeTextTone('#fff', '#000000', true, 4.5)).toBe('#FFFFFF');
    expect(ensureBadgeTextTone('invalid', '#FFFFFF', false)).toBe('invalid');
    expect(ensureBadgeTextTone('#FFFFFF', 'invalid', true)).toBe('#FFFFFF');
  });

  it('only adjusts cobalt and terracotta light amber as much as needed to reach >= 4.5:1', () => {
    const cobalt = COLOR_SCHEME_LIST.find((s) => s.id === 'cobalt')!;
    const terracotta = COLOR_SCHEME_LIST.find((s) => s.id === 'terracotta')!;

    for (const scheme of [cobalt, terracotta]) {
      const amber = scheme.status.amber;
      for (const alpha of [0.12, 0.18]) {
        const pillBg = compositeHex(amber, scheme.light.cardBg, alpha);
        const rawRatio = getContrastRatio(amber, pillBg);
        expect(rawRatio).toBeLessThan(4.5);

        const adjusted = ensureBadgeTextTone(amber, pillBg, false, 4.5);
        expect(getContrastRatio(adjusted, pillBg)).toBeGreaterThanOrEqual(4.5);
        // Should not collapse all the way to pure black
        expect(adjusted).not.toBe('#000000');
      }
    }
  });

  it('achieves >= 4.5:1 across all 10 palettes for movement tokens on 0.12/0.18 tinted surfaces', () => {
    const surfaceKeys = ['bg', 'surface', 'cardBg'] as const;
    const alphas = [0.12, 0.18] as const;

    for (const scheme of COLOR_SCHEME_LIST) {
      for (const isDark of [false, true]) {
        const surfaceTokens = isDark ? scheme.dark : scheme.light;
        const badgeKeys = isDark
          ? (['greenDark', 'redDark', 'pinkDark', 'lightGreenDark', 'purpleDark', 'amber'] as const)
          : (['green', 'red', 'pink', 'lightGreen', 'purple', 'amber'] as const);

        for (const badgeKey of badgeKeys) {
          const textHex = scheme.status[badgeKey];
          for (const surfaceKey of surfaceKeys) {
            const baseBg = surfaceTokens[surfaceKey];
            for (const alpha of alphas) {
              const pillBg = compositeHex(textHex, baseBg, alpha);
              const adjusted = ensureBadgeTextTone(textHex, pillBg, isDark, 4.5);
              const ratio = getContrastRatio(adjusted, pillBg);
              expect(
                ratio,
                `${scheme.id} ${isDark ? 'dark' : 'light'} ${badgeKey} (${textHex}) on ${alpha} over ${surfaceKey} (${baseBg}) => ${pillBg} -> ${adjusted}`,
              ).toBeGreaterThanOrEqual(4.5);
            }
          }
        }
      }
    }
  });

  it('preserves high contrast on DuplicateCleanupModal undo banner and surface badges across all 10 palettes', () => {
    for (const scheme of COLOR_SCHEME_LIST) {
      for (const isDark of [false, true]) {
        const surfaces = isDark ? scheme.dark : scheme.light;
        const undoBg = isDark ? surfaces.surface : surfaces.primary;
        const undoText = isDark ? surfaces.textPrimary : surfaces.bg;
        expect(getContrastRatio(undoText, undoBg)).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(surfaces.brandOn, surfaces.brand)).toBeGreaterThanOrEqual(4.5);

        const danger = ensureBadgeTextTone(
          isDark ? scheme.status.redDark : scheme.status.red,
          surfaces.surface,
          isDark,
        );
        const safeGreen = ensureBadgeTextTone(
          isDark ? scheme.status.greenDark : scheme.status.green,
          surfaces.surface,
          isDark,
        );

        expect(getContrastRatio(danger, surfaces.surface)).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(danger, surfaces.cardBg)).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(safeGreen, surfaces.surface)).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(safeGreen, surfaces.cardBg)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
