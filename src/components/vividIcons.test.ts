import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
  AccessibilityInfo: { isReduceMotionEnabled: vi.fn(), addEventListener: vi.fn() },
  Animated: { View: 'AnimatedView' },
  Easing: { inOut: vi.fn(), sin: vi.fn() },
  Platform: { OS: 'web' },
  View: 'View',
}));
vi.mock('react-native-svg', () => ({
  default: 'Svg',
  Circle: 'Circle',
  Path: 'Path',
  Rect: 'Rect',
}));
vi.mock('../context/ThemeContext', () => ({ useTheme: vi.fn() }));

import { COLOR_SCHEME_LIST } from '../styles/theme';
import { getContrastOnHex, getContrastRatio } from '../utils/color';
import { VIVID_FEATURE_PALETTE, type VividFeatureIconName } from './ui/VividFeatureIcon';

const WCAG_AA_MIN = 4.5;

describe('Vivid iconography WCAG AA contrast', () => {
  it('ensures every VividFeatureIcon squircle passes >= 4.5:1 in light and dark modes', () => {
    const names = Object.keys(VIVID_FEATURE_PALETTE) as VividFeatureIconName[];
    expect(names.length).toBeGreaterThanOrEqual(27);

    for (const name of names) {
      const entry = VIVID_FEATURE_PALETTE[name];
      for (const mode of ['light', 'dark'] as const) {
        const bg = entry[mode];
        const fg = getContrastOnHex(bg);
        const ratio = getContrastRatio(fg, bg);
        expect(
          ratio,
          `VividFeatureIcon.${name}.${mode}: ${fg} on ${bg} = ${ratio.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(WCAG_AA_MIN);
      }
    }
  });

  it('ensures all 5 circular movement badge fills pass >= 4.5:1 across all 10 palettes', () => {
    for (const scheme of COLOR_SCHEME_LIST) {
      const lightKeys = ['green', 'red', 'pink', 'lightGreen', 'purple'] as const;
      const darkKeys = ['greenDark', 'redDark', 'pinkDark', 'lightGreenDark', 'purpleDark'] as const;

      for (const key of lightKeys) {
        const bg = scheme.status[key];
        const fg = getContrastOnHex(bg);
        const ratio = getContrastRatio(fg, bg);
        expect(
          ratio,
          `${scheme.id}.light.${key}: ${fg} on ${bg} = ${ratio.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(WCAG_AA_MIN);
      }

      for (const key of darkKeys) {
        const bg = scheme.status[key];
        const fg = getContrastOnHex(bg);
        const ratio = getContrastRatio(fg, bg);
        expect(
          ratio,
          `${scheme.id}.dark.${key}: ${fg} on ${bg} = ${ratio.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(WCAG_AA_MIN);
      }
    }
  });

  it('selects accessible contrast ink on common TagTrapezoid swatches', () => {
    const swatches = [
      '#16A34A',
      '#EA580C',
      '#D97706',
      '#2563EB',
      '#0D9488',
      '#DB2777',
      '#7C3AED',
      '#0369A1',
      '#FDE047',
      '#1F2937',
    ];

    for (const swatch of swatches) {
      const fg = getContrastOnHex(swatch);
      const ratio = getContrastRatio(fg, swatch);
      expect(
        ratio,
        `TagTrapezoid swatch ${swatch}: ${fg} = ${ratio.toFixed(2)}`,
      ).toBeGreaterThanOrEqual(WCAG_AA_MIN);
    }
  });
});
