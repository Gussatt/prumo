import { describe, expect, it } from 'vitest';
import {
  computeSavingsGoalsProgress,
  parseSavingsGoals,
  serializeSavingsGoals,
  type SavingsGoal,
} from './savingsGoals';

describe('savingsGoals', () => {
  it('round-trips valid goals and drops malformed entries safely', () => {
    const goals: SavingsGoal[] = [
      {
        id: 'g-1',
        name: 'Reserva de emergência',
        targetAmount: 15000,
        tagId: null,
        initialSaved: 2000,
        color: '#22C55E',
        createdAt: '2026-01-01T12:00:00.000Z',
      },
    ];
    expect(parseSavingsGoals(serializeSavingsGoals(goals))).toEqual(goals);
    expect(parseSavingsGoals('not-json')).toEqual([]);
    expect(parseSavingsGoals(JSON.stringify([{ id: 'bad', name: '', targetAmount: -5 }]))).toEqual(
      [],
    );
  });

  it('computes progress, 3-month pace, tag filtering, and projected completion month', () => {
    const goals: SavingsGoal[] = [
      {
        id: 'g-all',
        name: 'Reserva',
        targetAmount: 6000,
        initialSaved: 1500,
        createdAt: '2026-01-01T12:00:00.000Z',
      },
      {
        id: 'g-trip',
        name: 'Viagem',
        targetAmount: 1000,
        tagId: 'tag-trip',
        initialSaved: 0,
        createdAt: '2026-01-01T12:00:00.000Z',
      },
    ];

    const transactions = [
      { id: '1', amount: 1000, type: 'savings' as const, date: '2026-10-10T12:00:00.000Z', tagId: undefined },
      { id: '2', amount: 1000, type: 'savings' as const, date: '2026-11-10T12:00:00.000Z', tagId: 'tag-trip' },
      { id: '3', amount: 1000, type: 'savings' as const, date: '2026-12-05T12:00:00.000Z', tagId: undefined },
      { id: '4', amount: 500, type: 'expense' as const, date: '2026-12-05T12:00:00.000Z', tagId: 'tag-trip' },
      { id: 'virtual-1', amount: 9999, type: 'savings' as const, date: '2026-12-05T12:00:00.000Z' },
    ];

    const results = computeSavingsGoalsProgress({
      goals,
      transactions,
      todayYmd: '2026-12-09',
    });

    // Goal 1: 1500 initial + 3000 saved = 4500 / 6000 (75%), pace = 3000/3 = 1000/mo -> 2 months -> 2027-02
    expect(results[0]).toMatchObject({
      savedAmount: 4500,
      remainingAmount: 1500,
      progressPercent: 75,
      monthlyPace: 1000,
      projectedMonthsRemaining: 2,
      projectedCompletionMonth: '2027-02',
      completed: false,
    });

    // Goal 2 (tag-trip): 1000 / 1000 -> completed!
    expect(results[1]).toMatchObject({
      savedAmount: 1000,
      remainingAmount: 0,
      progressPercent: 100,
      projectedMonthsRemaining: 0,
      completed: true,
    });
  });
});
