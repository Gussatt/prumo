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

        expect(
          getContrastRatio(merged.textMuted, tone.secondaryBtnSurface),
          `${scheme.id}/${mode}: textMuted on secondaryBtnSurface`,
        ).toBeGreaterThanOrEqual(4.5);

        expect(
          getContrastRatio(tone.accentOk, tone.cardSurface),
          `${scheme.id}/${mode}: accentOk UI contrast on cardSurface`,
        ).toBeGreaterThanOrEqual(3);

        expect(
          getContrastRatio(tone.accentWarn, tone.cardSurface),
          `${scheme.id}/${mode}: accentWarn UI contrast on cardSurface`,
        ).toBeGreaterThanOrEqual(3);

        expect(
          getContrastRatio(merged.textMuted, tone.cardSurface),
          `${scheme.id}/${mode}: textMuted dot UI contrast on cardSurface`,
        ).toBeGreaterThanOrEqual(3);

        expect(
          getContrastRatio(merged.brandOn, merged.brand),
          `${scheme.id}/${mode}: brandOn on brand footer CTA`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('separates cardSurface from the ai-chat.tsx canvas and layers nested surfaces cleanly across all 10 palettes', () => {
    for (const scheme of COLOR_SCHEME_LIST) {
      for (const mode of ['light', 'dark'] as const) {
        const isDark = mode === 'dark';
        const merged = { ...scheme[mode], ...scheme.status };
        const tone = resolveAgentCardTone(merged, isDark, {
          ...DEFAULT_STATE,
          hasPendingConfirmations: true,
        });
        // app/ai-chat.tsx renders the chat ScrollView/FlatList canvas as surface in light mode and bg in dark mode.
        const chatCanvas = isDark ? merged.bg : merged.surface;

        expect(tone.cardSurface, `${scheme.id}/${mode}: cardSurface matches cardBg`).toBe(
          merged.cardBg,
        );
        expect(
          tone.cardSurface.toUpperCase(),
          `${scheme.id}/${mode}: cardSurface must not blend into chat canvas (${chatCanvas})`,
        ).not.toBe(chatCanvas.toUpperCase());
        expect(
          tone.secondaryBtnSurface.toUpperCase(),
          `${scheme.id}/${mode}: secondaryBtnSurface must differ from cardSurface`,
        ).not.toBe(tone.cardSurface.toUpperCase());
        expect(
          tone.confirmSurface.toUpperCase(),
          `${scheme.id}/${mode}: confirmSurface must differ from cardSurface`,
        ).not.toBe(tone.cardSurface.toUpperCase());
        expect(
          tone.cancelSurface.toUpperCase(),
          `${scheme.id}/${mode}: cancelSurface must differ from confirmSurface`,
        ).not.toBe(tone.confirmSurface.toUpperCase());
        expect(tone.confirmSurface).toMatch(/^#[0-9A-F]{6}$/);
        expect(tone.cancelSurface).toMatch(/^#[0-9A-F]{6}$/);
      }
    }
  });

  it('selects white ink in light mode and dark ink on light redDark in dark mode', () => {
    for (const scheme of COLOR_SCHEME_LIST) {
      const light = { ...scheme.light, ...scheme.status };
      const lightTone = resolveAgentCardTone(light, false, {
        ...DEFAULT_STATE,
        hasPendingConfirmations: true,
      });
      expect(lightTone.confirmText).toBe('#FFFFFF');
      expect(getContrastRatio(lightTone.confirmText, lightTone.accentWarn)).toBeGreaterThanOrEqual(
        4.5,
      );

      const dark = { ...scheme.dark, ...scheme.status };
      const darkTone = resolveAgentCardTone(dark, true, {
        ...DEFAULT_STATE,
        hasPendingConfirmations: true,
      });
      expect(getContrastRatio('#FFFFFF', dark.redDark)).toBeLessThan(4.5);
      expect(darkTone.confirmText).toBe('#1C1612');
      expect(getContrastRatio(darkTone.confirmText, darkTone.accentWarn)).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  });

  it('resolves dotColor with precedence: undone > pending confirmation > error > success for all 8 states', () => {
    const scheme = COLOR_SCHEME_LIST[0];
    for (const isDark of [false, true]) {
      const palette = { ...(isDark ? scheme.dark : scheme.light), ...scheme.status };
      const ok = isDark ? palette.greenDark : palette.green;
      const warn = isDark ? palette.redDark : palette.red;
      const cases = [
        { isUndone: false, hasPendingConfirmations: false, hasError: false, expected: ok },
        { isUndone: false, hasPendingConfirmations: false, hasError: true, expected: warn },
        { isUndone: false, hasPendingConfirmations: true, hasError: false, expected: warn },
        { isUndone: false, hasPendingConfirmations: true, hasError: true, expected: warn },
        { isUndone: true, hasPendingConfirmations: false, hasError: false, expected: palette.textMuted },
        { isUndone: true, hasPendingConfirmations: false, hasError: true, expected: palette.textMuted },
        { isUndone: true, hasPendingConfirmations: true, hasError: false, expected: palette.textMuted },
        { isUndone: true, hasPendingConfirmations: true, hasError: true, expected: palette.textMuted },
      ];

      for (const { expected, ...state } of cases) {
        expect(
          resolveAgentCardTone(palette, isDark, state).dotColor,
          `isDark=${isDark} state=${JSON.stringify(state)}`,
        ).toBe(expected);
      }
    }
  });

  it('returns valid rgba strings for headerPressedBg across all 10 palettes', () => {
    for (const scheme of COLOR_SCHEME_LIST) {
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
    }
  });

  it('handles 3-digit hex and malformed hex inputs without throwing', () => {
    const shortTone = resolveAgentCardTone(
      {
        cardBg: '#fff',
        surface: '#eee',
        textPrimary: '#111',
        textMuted: '#555',
        green: '#060',
        greenDark: '#6f6',
        red: '#c00',
        redDark: '#f99',
      },
      true,
      { isUndone: false, hasPendingConfirmations: true, hasError: false },
    );
    expect(shortTone.confirmSurface).toMatch(/^#[0-9A-F]{6}$/);
    expect(shortTone.cancelSurface).toMatch(/^#[0-9A-F]{6}$/);
    expect(shortTone.headerPressedBg).toBe('rgba(17, 17, 17, 0.06)');

    const malformedTone = resolveAgentCardTone(
      {
        cardBg: 'not-a-hex',
        surface: '',
        textPrimary: 'invalid',
        textMuted: '#555',
        green: '#060',
        greenDark: '#6f6',
        red: 'bad',
        redDark: 'bad',
      },
      false,
      DEFAULT_STATE,
    );
    expect(malformedTone.confirmText).toBe('#FFFFFF');
    expect(malformedTone.headerPressedBg).toBe('rgba(128, 128, 128, 0.04)');
  });
});
