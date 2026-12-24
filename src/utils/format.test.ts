import { describe, it, expect } from 'vitest';
import {
  formatCurrency,
  formatAmountDigits,
  formatCompactBalance,
  formatMonthShort,
  formatMonthLong,
  maskMoneyText,
  MASKED_CURRENCY,
} from './format';

describe('format', () => {
  it('never renders -R$ 0,00 for tiny negative floats', () => {
    expect(formatCurrency(-0.0001, 'pt')).toBe('R$ 0,00');
    expect(formatCurrency(-0.0049, 'pt')).toBe('R$ 0,00');
    expect(formatCurrency(-0.0001, 'en')).toBe('R$ 0.00');
    expect(formatCurrency(-0, 'pt')).toBe('R$ 0,00');
    expect(formatAmountDigits(-0.0001, 'pt')).toBe('0,00');
    expect(formatCompactBalance(-0.0001, 'pt')).toBe('0,00');
  });

  it('formats genuine negative and positive values properly', () => {
    expect(formatCurrency(-0.01, 'pt')).toBe('-R$ 0,01');
    expect(formatCurrency(-1234.5, 'pt')).toBe('-R$ 1.234,50');
    expect(formatCurrency(1234.5, 'en')).toBe('R$ 1,234.50');
  });

  it('guards NaN and Infinity safely', () => {
    expect(formatCurrency(Number.NaN, 'pt')).toBe('R$ 0,00');
    expect(formatCurrency(Number.POSITIVE_INFINITY, 'pt')).toBe('R$ 0,00');
    expect(formatCompactBalance(Number.NaN, 'pt')).toBe('0,00');
  });

  it('formats compact balances and month names', () => {
    expect(formatCompactBalance(1500, 'pt')).toBe('1,5K');
    expect(formatCompactBalance(-2500, 'en')).toBe('-2.5K');
    const mar = new Date(2026, 2, 15, 12, 0, 0);
    expect(formatMonthShort(mar, 'en')).toBe('Mar/26');
    expect(formatMonthLong(mar, 'en')).toBe('March');
  });

  it('masks formatted currency when privacy mode is active', () => {
    expect(maskMoneyText('R$ 1.234,50', false)).toBe('R$ 1.234,50');
    expect(maskMoneyText('R$ 1.234,50', true)).toBe(MASKED_CURRENCY);
  });
});
