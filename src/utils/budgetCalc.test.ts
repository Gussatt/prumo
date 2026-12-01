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
});
