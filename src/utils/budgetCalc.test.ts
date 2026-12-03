import { describe, it, expect } from 'vitest';
import { calculateDailyBudget } from './budgetCalc';
import type { BudgetCategory } from '../db/db';

describe('calculateDailyBudget', () => {
  it('returns zeros for empty categories', () => {
    expect(calculateDailyBudget([], 30)).toEqual({ total: 0, daily: 0 });
  });

  it('calculates total and rounded daily budget accurately', () => {
    const cats: BudgetCategory[] = [
      { id: '1', userId: '', name: 'Comida', monthlyAmount: 900 },
      { id: '2', userId: '', name: 'Lazer', monthlyAmount: 300 },
    ];
    expect(calculateDailyBudget(cats, 30)).toEqual({ total: 1200, daily: 40 });
    expect(calculateDailyBudget(cats, 28)).toEqual({ total: 1200, daily: 42.86 });
  });

  it('guards against zero or negative days', () => {
    const cats: BudgetCategory[] = [{ id: '1', userId: '', name: 'Test', monthlyAmount: 300 }];
    expect(calculateDailyBudget(cats, 0)).toEqual({ total: 300, daily: 0 });
  });

  it('uses integer-cent precision and guards non-finite amounts/days', () => {
    const cats: BudgetCategory[] = [
      { id: '1', userId: '', name: 'A', monthlyAmount: 0.1 },
      { id: '2', userId: '', name: 'B', monthlyAmount: 0.2 },
      { id: '3', userId: '', name: 'Bad', monthlyAmount: Number.NaN },
    ];
    expect(calculateDailyBudget(cats, 3)).toEqual({ total: 0.3, daily: 0.1 });
    expect(calculateDailyBudget(cats, Number.NaN)).toEqual({ total: 0.3, daily: 0 });
  });
});
