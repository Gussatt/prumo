import { describe, expect, it, vi } from 'vitest';

vi.mock('../context/ThemeContext', () => ({ useTheme: vi.fn() }));

import { COLOR_SCHEME_LIST } from '../styles/theme';
import { resolveAgentCardTone } from './agentCardDisplay';
import { getContrastRatio } from './color';

const DEFAULT_STATE = {
  isUndone: false,
  hasPendingConfirmations: false,
  hasError: false,
};

describe('resolveAgentCardTone', () => {
  it('guarantees WCAG AA (>= 4.5:1) confirm button and tonal surface contrast across all 10 palettes', () => {
    for (const scheme of COLOR_SCHEME_LIST) {
      for (const mode of ['light', 'dark'] as const) {
        const isDark = mode === 'dark';
        const merged = { ...scheme[mode], ...scheme.status };
        const tone = resolveAgentCardTone(merged, isDark, {
          ...DEFAULT_STATE,
          hasPendingConfirmations: true,
        });

        expect(
          getContrastRatio(tone.confirmText, tone.accentWarn),
          `${scheme.id}/${mode}: confirmText (${tone.confirmText}) on accentWarn (${tone.accentWarn})`,
        ).toBeGreaterThanOrEqual(4.5);

        expect(tone.confirmBg).toBe(tone.accentWarn);
        expect(
          getContrastRatio(tone.confirmText, tone.confirmBg),
          `${scheme.id}/${mode}: confirmText on confirmBg`,
        ).toBeGreaterThanOrEqual(4.5);

        expect(
          getContrastRatio(merged.textPrimary, tone.cardSurface),
          `${scheme.id}/${mode}: textPrimary on cardSurface`,
        ).toBeGreaterThanOrEqual(4.5);

        expect(
          getContrastRatio(merged.textMuted, tone.cardSurface),
          `${scheme.id}/${mode}: textMuted on cardSurface`,
        ).toBeGreaterThanOrEqual(4.5);

        expect(
          getContrastRatio(merged.textPrimary, tone.confirmSurface),
          `${scheme.id}/${mode}: textPrimary on confirmSurface`,
        ).toBeGreaterThanOrEqual(4.5);

        expect(
          getContrastRatio(merged.textMuted, tone.confirmSurface),
          `${scheme.id}/${mode}: textMuted on confirmSurface`,
        ).toBeGreaterThanOrEqual(4.5);

        expect(
          getContrastRatio(merged.textPrimary, tone.cancelSurface),
          `${scheme.id}/${mode}: textPrimary on cancelSurface`,
        ).toBeGreaterThanOrEqual(4.5);

        expect(
          getContrastRatio(merged.textPrimary, tone.secondaryBtnSurface),
          `${scheme.id}/${mode}: textPrimary on secondaryBtnSurface`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('uses distinct cardSurface from screen bg across all 10 palettes', () => {
    for (const scheme of COLOR_SCHEME_LIST) {
      for (const mode of ['light', 'dark'] as const) {
        const isDark = mode === 'dark';
        const merged = { ...scheme[mode], ...scheme.status };
        const tone = resolveAgentCardTone(merged, isDark, DEFAULT_STATE);
        expect(tone.cardSurface, `${scheme.id}/${mode}`).not.toBe(merged.bg);
      }
    }
  });

  it('selects dark ink on light redDark in dark mode where #FFFFFF fails WCAG AA', () => {
    for (const scheme of COLOR_SCHEME_LIST) {
      const merged = { ...scheme.dark, ...scheme.status };
      const tone = resolveAgentCardTone(merged, true, {
        ...DEFAULT_STATE,
        hasPendingConfirmations: true,
      });

      expect(getContrastRatio('#FFFFFF', merged.redDark)).toBeLessThan(4.5);
      expect(tone.confirmText).toBe('#1C1612');
      expect(getContrastRatio(tone.confirmText, tone.accentWarn)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('resolves dotColor with precedence: undone > pending confirmation > error > success', () => {
    const scheme = COLOR_SCHEME_LIST[0];
    const light = { ...scheme.light, ...scheme.status };
    const dark = { ...scheme.dark, ...scheme.status };

    expect(
      resolveAgentCardTone(light, false, {
        isUndone: false,
        hasPendingConfirmations: false,
        hasError: false,
      }).dotColor,
    ).toBe(light.green);

    expect(
      resolveAgentCardTone(dark, true, {
        isUndone: false,
        hasPendingConfirmations: false,
        hasError: false,
      }).dotColor,
    ).toBe(dark.greenDark);

    expect(
      resolveAgentCardTone(light, false, {
        isUndone: false,
        hasPendingConfirmations: false,
        hasError: true,
      }).dotColor,
    ).toBe(light.red);

    expect(
      resolveAgentCardTone(dark, true, {
        isUndone: false,
        hasPendingConfirmations: true,
        hasError: false,
      }).dotColor,
    ).toBe(dark.redDark);

    expect(
      resolveAgentCardTone(light, false, {
        isUndone: true,
        hasPendingConfirmations: true,
        hasError: true,
      }).dotColor,
    ).toBe(light.textMuted);

    expect(
      resolveAgentCardTone(dark, true, {
        isUndone: true,
        hasPendingConfirmations: true,
        hasError: true,
      }).dotColor,
    ).toBe(dark.textMuted);
  });

  it('returns rgba string for headerPressedBg', () => {
    const scheme = COLOR_SCHEME_LIST[0];
    const light = resolveAgentCardTone(
      { ...scheme.light, ...scheme.status },
      false,
      DEFAULT_STATE,
    );
    const dark = resolveAgentCardTone(
      { ...scheme.dark, ...scheme.status },
      true,
      DEFAULT_STATE,
    );
    expect(light.headerPressedBg).toMatch(/^rgba\(\d+, \d+, \d+, 0\.04\)$/);
    expect(dark.headerPressedBg).toMatch(/^rgba\(\d+, \d+, \d+, 0\.06\)$/);
  });
});
