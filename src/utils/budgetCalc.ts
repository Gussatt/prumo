import type { BudgetCategory } from '../db/db';

export const calculateDailyBudget = (categories: BudgetCategory[], days: number) => {
  const totalCents = categories.reduce((sum, cat) => {
    const amt = Number(cat.monthlyAmount);
    return sum + (Number.isFinite(amt) ? Math.round(amt * 100) : 0);
  }, 0);
  const total = totalCents === 0 ? 0 : totalCents / 100;
  const safeDays = Number.isFinite(days) && days > 0 ? days : 0;
  const daily = safeDays > 0 ? Math.round(totalCents / safeDays) / 100 : 0;
  return { total, daily: daily === 0 ? 0 : daily };
};
