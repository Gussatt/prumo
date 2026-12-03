import { describe, it, expect } from 'vitest';
import type { ColorSchemeId } from '../context/ThemeContext';
import { getBalanceTier, getBalanceColor, getBalanceSemaphore } from './balanceStatus';

describe('balanceStatus', () => {
  const palette = {
    balanceCritical: '#F8D7DA',
    balanceNegative: '#FBE4D2',
    balanceWarning: '#FAF0CA',
    balanceGood: '#EAF2DF',
    balanceHealthy: '#DFF0E3',
    red: '#red',
    yellow: '#yellow',
    green: '#green',
  };

  it('classifies balances across all 5 semaphore tiers accurately', () => {
    expect(getBalanceTier(-1549.15)).toBe('critical');
    expect(getBalanceColor(-1549.15, palette)).toBe('#F8D7DA');

    expect(getBalanceTier(-325.77)).toBe('negative');
    expect(getBalanceColor(-325.77, palette)).toBe('#FBE4D2');

    expect(getBalanceTier(0)).toBe('warning');
    expect(getBalanceTier(475.85)).toBe('warning');
    expect(getBalanceColor(475.85, palette)).toBe('#FAF0CA');

    expect(getBalanceTier(1000)).toBe('good');
    expect(getBalanceTier(1859.2)).toBe('good');
    expect(getBalanceColor(1859.2, palette)).toBe('#EAF2DF');

    expect(getBalanceTier(2000)).toBe('healthy');
    expect(getBalanceColor(5214.19, palette)).toBe('#DFF0E3');
  });

  it('returns soft non-neon light and dark semaphore bg + text + accent sets', () => {
    expect(getBalanceSemaphore(-800, false, 'mango')).toEqual({
      tier: 'critical',
      bg: '#F8D7DA',
      text: '#8B2635',
      accent: '#D6455D',
    });
    expect(getBalanceSemaphore(-800, true, 'mango')).toEqual({
      tier: 'critical',
      bg: '#331D20',
      text: '#F2A9B2',
      accent: '#E06C7D',
    });
    expect(getBalanceSemaphore(500, true, 'mango')).toEqual({
      tier: 'warning',
      bg: '#332B19',
      text: '#F2D994',
      accent: '#E0B248',
    });
    expect(getBalanceSemaphore(3500, true, 'mango')).toEqual({
      tier: 'healthy',
      bg: '#1D3025',
      text: '#A3D9B5',
      accent: '#68A67D',
    });
  });

  it('provides valid bg, text, and accent tuples for all 5 color schemes', () => {
    const schemes: ColorSchemeId[] = ['mango', 'berry', 'terracotta', 'cobalt', 'matcha'];
    const samples = [-800, -100, 300, 1400, 3200];
    for (const scheme of schemes) {
      for (const isDark of [false, true]) {
        for (const bal of samples) {
          const sem = getBalanceSemaphore(bal, isDark, scheme);
          expect(sem.bg).toMatch(/^#[0-9A-F]{6}$/i);
          expect(sem.text).toMatch(/^#[0-9A-F]{6}$/i);
          expect(sem.accent).toMatch(/^#[0-9A-F]{6}$/i);
        }
      }
    }
  });

  it('guards non-finite balances in getBalanceTier and never returns healthy for NaN', () => {
    expect(getBalanceTier(Number.NaN)).toBe('critical');
    expect(getBalanceTier(Number.POSITIVE_INFINITY)).toBe('critical');
    expect(getBalanceTier(Number.NEGATIVE_INFINITY)).toBe('critical');
  });
});
