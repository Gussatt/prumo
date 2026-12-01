import { describe, it, expect } from 'vitest';
import { getBalanceTier, getBalanceColor } from './balanceStatus';

describe('balanceStatus', () => {
  const palette = {
    balanceCritical: '#F26D70',
    balanceNegative: '#F8BEBF',
    balanceWarning: '#FCE9B5',
    balanceGood: '#95FDB8',
    balanceHealthy: '#96D87D',
    red: '#red',
    yellow: '#yellow',
    green: '#green',
  };

  it('classifies balances across all 5 App do Breno tiers accurately', () => {
    expect(getBalanceTier(-1549.15)).toBe('critical');
    expect(getBalanceColor(-1549.15, palette)).toBe('#F26D70');

    expect(getBalanceTier(-325.77)).toBe('negative');
    expect(getBalanceColor(-325.77, palette)).toBe('#F8BEBF');

    expect(getBalanceTier(0)).toBe('warning');
    expect(getBalanceTier(475.85)).toBe('warning');
    expect(getBalanceColor(475.85, palette)).toBe('#FCE9B5');

    expect(getBalanceTier(1000)).toBe('good');
    expect(getBalanceTier(1859.2)).toBe('good');
    expect(getBalanceColor(1859.2, palette)).toBe('#95FDB8');

    expect(getBalanceTier(2000)).toBe('healthy');
    expect(getBalanceColor(5214.19, palette)).toBe('#96D87D');
  });
});
