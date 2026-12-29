import { describe, expect, it } from 'vitest';
import {
  computeSavingsGoalsProgress,
  normalizeSavingsGoalTargetDate,
  parseSavingsGoals,
  serializeSavingsGoals,
  type SavingsGoal,
  type SavingsGoalTransactionInput,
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

  it('omits null/empty/invalid targetDate on serialization and round-trips valid targetDate', () => {
    const withoutDate: SavingsGoal = {
      id: 'g-no-date',
      name: 'Sem prazo',
      targetAmount: 5000,
      tagId: null,
      initialSaved: 0,
      color: null,
      targetDate: null,
      createdAt: '2026-01-01T12:00:00.000Z',
    };
    const serializedNoDate = serializeSavingsGoals([withoutDate]);
    expect(serializedNoDate).not.toContain('targetDate');
    expect(parseSavingsGoals(serializedNoDate)[0]).not.toHaveProperty('targetDate');

    const withEmptyDate: SavingsGoal = {
      ...withoutDate,
      id: 'g-empty-date',
      targetDate: '   ',
    };
    expect(serializeSavingsGoals([withEmptyDate])).not.toContain('targetDate');

    const withInvalidDate: SavingsGoal = {
      ...withoutDate,
      id: 'g-bad-date',
      targetDate: '2026-02-30',
    };
    expect(serializeSavingsGoals([withInvalidDate])).not.toContain('targetDate');

    const withLeapDay: SavingsGoal = {
      id: 'g-leap',
      name: 'Casa própria',
      targetAmount: 100000,
      tagId: 'tag-house',
      initialSaved: 10000,
      color: '#2563EB',
      targetDate: '2028-02-29',
      createdAt: '2026-01-01T12:00:00.000Z',
    };
    const parsedLeap = parseSavingsGoals(serializeSavingsGoals([withLeapDay]));
    expect(parsedLeap).toEqual([withLeapDay]);

    expect(normalizeSavingsGoalTargetDate('2028-02-29')).toBe('2028-02-29');
    expect(normalizeSavingsGoalTargetDate('2027-02-29')).toBeNull();
    expect(normalizeSavingsGoalTargetDate('2026-02-30')).toBeNull();
    expect(normalizeSavingsGoalTargetDate('bad')).toBeNull();
  });

  it('guards parseSavingsGoals against prototype-polluting IDs, unsafe targetAmount, negative initialSaved, and invalid hex colors', () => {
    const raw = JSON.stringify([
      { id: '__proto__', name: 'Evil 1', targetAmount: 1000, createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'constructor', name: 'Evil 2', targetAmount: 1000, createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'prototype', name: 'Evil 3', targetAmount: 1000, createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'g-huge', name: 'Overflow', targetAmount: Number.MAX_SAFE_INTEGER, createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'g-inf', name: 'Inf', targetAmount: 1e20, createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'g-zero', name: 'Zero', targetAmount: 0.001, createdAt: '2026-01-01T00:00:00.000Z' },
      {
        id: 'g-sanitized',
        name: 'Valid Goal',
        targetAmount: 1500.5,
        initialSaved: -250,
        tagId: '__proto__',
        color: 'javascript:alert(1)',
        targetDate: '2026-02-30',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'g-short-hex',
        name: 'Short Hex',
        targetAmount: 500,
        initialSaved: 1e20,
        color: '#abc',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'g-bad-hex',
        name: 'Bad Hex',
        targetAmount: 500,
        color: '#GGGGGG',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ]);

    const parsed = parseSavingsGoals(raw);
    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toEqual({
      id: 'g-sanitized',
      name: 'Valid Goal',
      targetAmount: 1500.5,
      tagId: null,
      initialSaved: 0,
      color: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(parsed[1]).toMatchObject({
      id: 'g-short-hex',
      initialSaved: 0,
      color: '#abc',
    });
    expect(parsed[2]).toMatchObject({
      id: 'g-bad-hex',
      color: null,
    });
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
      reachedMilestone: 75,
      monthlyPace: 1000,
      projectedMonthsRemaining: 2,
      projectedCompletionMonth: '2027-02',
      monthsUntilTarget: null,
      requiredMonthlyPace: null,
      isTargetOverdue: false,
      completed: false,
    });

    // Goal 2 (tag-trip): 1000 / 1000 -> completed!
    expect(results[1]).toMatchObject({
      savedAmount: 1000,
      remainingAmount: 0,
      progressPercent: 100,
      reachedMilestone: 100,
      projectedMonthsRemaining: 0,
      monthsUntilTarget: null,
      requiredMonthlyPace: null,
      isTargetOverdue: false,
      completed: true,
    });
  });

  it('filters out invalid dates, deletedAt, isOccurrence, virtual- IDs, future dates, and unsafe amounts', () => {
    const goal: SavingsGoal = {
      id: 'g-clean',
      name: 'Clean',
      targetAmount: 1000,
      initialSaved: 100,
      createdAt: '2026-01-01T12:00:00.000Z',
    };

    const transactions: SavingsGoalTransactionInput[] = [
      { id: 'empty-date', amount: 500, type: 'savings', date: '' },
      { id: 'bad-date', amount: 500, type: 'savings', date: 'bad' },
      { id: 'impossible-date', amount: 500, type: 'savings', date: '2026-02-30' },
      { id: 'invalid-date-obj', amount: 500, type: 'savings', date: new Date('invalid') },
      { id: 'deleted-tx', amount: 500, type: 'savings', date: '2026-12-01', deletedAt: '2026-12-02T00:00:00.000Z' },
      { id: 'occ-tx', amount: 500, type: 'savings', date: '2026-12-01', isOccurrence: true },
      { id: 'virtual-occ', amount: 500, type: 'savings', date: '2026-12-01' },
      { id: 'future-tx', amount: 500, type: 'savings', date: '2026-12-10' },
      { id: 'nan-amt', amount: Number.NaN, type: 'savings', date: '2026-12-01' },
      { id: 'inf-amt', amount: Number.POSITIVE_INFINITY, type: 'savings', date: '2026-12-01' },
      { id: 'neg-amt', amount: -50, type: 'savings', date: '2026-12-01' },
      { id: 'zero-amt', amount: 0, type: 'savings', date: '2026-12-01' },
      { id: 'unsafe-amt', amount: 1e16, type: 'savings', date: '2026-12-01' },
      // Valid entries, including midnight UTC ISO string (must stay Dec 5 in America/Sao_Paulo)
      { id: 'valid-midnight', amount: 150, type: 'savings', date: '2026-12-05T00:00:00.000Z', deletedAt: null, isOccurrence: false },
      { id: 'valid-today', amount: 50, type: 'savings', date: '2026-12-09T23:59:59.000Z' },
    ];

    const [progress] = computeSavingsGoalsProgress({
      goals: [goal],
      transactions,
      todayYmd: '2026-12-09',
    });

    expect(progress.savedAmount).toBe(300); // 100 initial + 150 + 50
    expect(progress.remainingAmount).toBe(700);
    expect(progress.progressPercent).toBe(30);
    expect(progress.reachedMilestone).toBe(25);
  });

  it('computes exact unrounded milestone boundaries (24.9 -> 0, 25 -> 25, 49.9 -> 25, 50 -> 50, 75 -> 75, 100+ -> 100)', () => {
    const cases: Array<{ saved: number; expectedPercent: number; expectedMilestone: 0 | 25 | 50 | 75 | 100 }> = [
      { saved: 249, expectedPercent: 25, expectedMilestone: 0 },
      { saved: 250, expectedPercent: 25, expectedMilestone: 25 },
      { saved: 499, expectedPercent: 50, expectedMilestone: 25 },
      { saved: 500, expectedPercent: 50, expectedMilestone: 50 },
      { saved: 749, expectedPercent: 75, expectedMilestone: 50 },
      { saved: 750, expectedPercent: 75, expectedMilestone: 75 },
      { saved: 999, expectedPercent: 100, expectedMilestone: 75 },
      { saved: 1000, expectedPercent: 100, expectedMilestone: 100 },
      { saved: 1250, expectedPercent: 100, expectedMilestone: 100 },
    ];

    for (const c of cases) {
      const [result] = computeSavingsGoalsProgress({
        goals: [
          {
            id: `g-${c.saved}`,
            name: 'Boundary',
            targetAmount: 1000,
            initialSaved: c.saved,
            createdAt: '2026-01-01T12:00:00.000Z',
          },
        ],
        transactions: [],
        todayYmd: '2026-12-09',
      });
      expect(result.progressPercent).toBe(c.expectedPercent);
      expect(result.reachedMilestone).toBe(c.expectedMilestone);
    }
  });

  it('computes monthsUntilTarget, requiredMonthlyPace, and isTargetOverdue across same-month, future, leap-day, overdue, and malformed targetDate', () => {
    const goals: SavingsGoal[] = [
      // Same-month, not overdue (remaining 1500 -> pace 1500)
      {
        id: 'same-month',
        name: 'Same month',
        targetAmount: 2000,
        initialSaved: 500,
        targetDate: '2026-12-31',
        createdAt: '2026-01-01T12:00:00.000Z',
      },
      // 3 months out, uneven division: 100 / 3 -> 33.34
      {
        id: 'three-months',
        name: 'Three months',
        targetAmount: 100,
        initialSaved: 0,
        targetDate: '2027-03-01',
        createdAt: '2026-01-01T12:00:00.000Z',
      },
      // Leap day 2028-02-29: 14 months from 2026-12 -> 1400 / 14 = 100
      {
        id: 'leap-day',
        name: 'Leap day',
        targetAmount: 1400,
        initialSaved: 0,
        targetDate: '2028-02-29',
        createdAt: '2026-01-01T12:00:00.000Z',
      },
      // Overdue (yesterday in same month)
      {
        id: 'overdue',
        name: 'Overdue',
        targetAmount: 1000,
        initialSaved: 200,
        targetDate: '2026-12-08',
        createdAt: '2026-01-01T12:00:00.000Z',
      },
      // Past target date but already completed -> not overdue, required pace null
      {
        id: 'completed-past',
        name: 'Done',
        targetAmount: 1000,
        initialSaved: 1000,
        targetDate: '2026-11-01',
        createdAt: '2026-01-01T12:00:00.000Z',
      },
      // Malformed targetDate -> treated as absent
      {
        id: 'malformed',
        name: 'Malformed',
        targetAmount: 1000,
        initialSaved: 100,
        targetDate: '2026-02-30',
        createdAt: '2026-01-01T12:00:00.000Z',
      },
    ];

    const results = computeSavingsGoalsProgress({
      goals,
      transactions: [],
      todayYmd: '2026-12-09',
    });

    expect(results[0]).toMatchObject({
      monthsUntilTarget: 0,
      requiredMonthlyPace: 1500,
      isTargetOverdue: false,
    });
    expect(results[1]).toMatchObject({
      monthsUntilTarget: 3,
      requiredMonthlyPace: 33.34,
      isTargetOverdue: false,
    });
    expect(results[2]).toMatchObject({
      monthsUntilTarget: 14,
      requiredMonthlyPace: 100,
      isTargetOverdue: false,
    });
    expect(results[3]).toMatchObject({
      monthsUntilTarget: 0,
      requiredMonthlyPace: null,
      isTargetOverdue: true,
    });
    expect(results[4]).toMatchObject({
      monthsUntilTarget: 0,
      requiredMonthlyPace: null,
      isTargetOverdue: false,
      completed: true,
    });
    expect(results[5]).toMatchObject({
      monthsUntilTarget: null,
      requiredMonthlyPace: null,
      isTargetOverdue: false,
    });
  });

  it('guards against huge cent overflow when summing large valid transactions', () => {
    const hugeAmount = 50_000_000_000_000; // 5e15 cents (safe integer)
    const goal: SavingsGoal = {
      id: 'g-overflow',
      name: 'Overflow test',
      targetAmount: hugeAmount,
      initialSaved: hugeAmount,
      createdAt: '2026-01-01T12:00:00.000Z',
    };
    const transactions: SavingsGoalTransactionInput[] = [
      { id: 't1', amount: hugeAmount, type: 'savings', date: '2026-12-01' },
      { id: 't2', amount: hugeAmount, type: 'savings', date: '2026-12-02' },
    ];

    const [result] = computeSavingsGoalsProgress({
      goals: [goal],
      transactions,
      todayYmd: '2026-12-09',
    });

    expect(Number.isFinite(result.savedAmount)).toBe(true);
    expect(result.savedAmount).toBe(Number.MAX_SAFE_INTEGER / 100);
    expect(result.completed).toBe(true);
    expect(result.progressPercent).toBe(100);
    expect(result.reachedMilestone).toBe(100);
  });

  it('validates leap/non-leap, century rules, invalid months/days, whitespace, and rejects implausible years < 1900', () => {
    expect(normalizeSavingsGoalTargetDate('2026-02-29')).toBeNull();
    expect(normalizeSavingsGoalTargetDate('2028-02-29')).toBe('2028-02-29');
    expect(normalizeSavingsGoalTargetDate('1900-02-29')).toBeNull();
    expect(normalizeSavingsGoalTargetDate('2000-02-29')).toBe('2000-02-29');
    expect(normalizeSavingsGoalTargetDate('2026-13-01')).toBeNull();
    expect(normalizeSavingsGoalTargetDate('2026-00-10')).toBeNull();
    expect(normalizeSavingsGoalTargetDate('2026-04-31')).toBeNull();
    expect(normalizeSavingsGoalTargetDate('  2027-06-15  ')).toBe('2027-06-15');
    expect(normalizeSavingsGoalTargetDate('0027-12-31')).toBeNull();
    expect(normalizeSavingsGoalTargetDate('0000-01-01')).toBeNull();
    expect(normalizeSavingsGoalTargetDate('2027-06-15T12:00:00Z')).toBeNull();
  });

  it('deduplicates IDs, ignores non-array JSON, blocks __proto__ injection, and rejects 1e308 overflow in parseSavingsGoals', () => {
    expect(parseSavingsGoals('{}')).toEqual([]);
    expect(parseSavingsGoals('null')).toEqual([]);
    expect(parseSavingsGoals('42')).toEqual([]);

    const raw =
      '[{"id":"dup","name":"First","targetAmount":1000,"targetDate":"  2027-08-01  ","__proto__":{"polluted":true}},' +
      '{"id":"dup","name":"Second","targetAmount":2000},' +
      '{"id":"g-big","name":"Huge","targetAmount":1e308},' +
      '{"id":"g-big-init","name":"HugeInit","targetAmount":500,"initialSaved":1e308,"tagId":"constructor"},' +
      '{"id":"g-proto-tag","name":"ProtoTag","targetAmount":500,"tagId":"prototype"}]';

    const parsed = parseSavingsGoals(raw);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toMatchObject({
      id: 'dup',
      name: 'First',
      targetAmount: 1000,
      targetDate: '2027-08-01',
    });
    expect(parsed[1]).toMatchObject({
      id: 'g-big-init',
      initialSaved: 0,
      tagId: null,
    });
    expect(parsed[2]).toMatchObject({
      id: 'g-proto-tag',
      tagId: null,
    });
  });

  it('handles monthsUntilTarget month-end vs next-month-start boundaries, trimmed todayYmd, and exact ceil rounding', () => {
    // Last day of month vs 1st of next month -> 1 month remaining
    const [nextMonth] = computeSavingsGoalsProgress({
      goals: [
        {
          id: 'dec31-to-jan01',
          name: 'Year rollover',
          targetAmount: 1000,
          initialSaved: 250,
          targetDate: '2027-01-01',
          createdAt: '2026-01-01T12:00:00.000Z',
        },
      ],
      transactions: [],
      todayYmd: '  2026-12-31  ',
    });
    expect(nextMonth.monthsUntilTarget).toBe(1);
    expect(nextMonth.requiredMonthlyPace).toBe(750);
    expect(nextMonth.isTargetOverdue).toBe(false);

    // Same day -> 0 months remaining, not overdue, pace equals full remaining
    const [dueToday] = computeSavingsGoalsProgress({
      goals: [
        {
          id: 'due-today',
          name: 'Today',
          targetAmount: 500,
          initialSaved: 100,
          targetDate: '2026-12-31',
          createdAt: '2026-01-01T12:00:00.000Z',
        },
      ],
      transactions: [],
      todayYmd: '2026-12-31',
    });
    expect(dueToday.monthsUntilTarget).toBe(0);
    expect(dueToday.requiredMonthlyPace).toBe(400);
    expect(dueToday.isTargetOverdue).toBe(false);

    // Exact vs rounded Math.ceil requiredMonthlyPace across 3 months
    const rounding = computeSavingsGoalsProgress({
      goals: [
        { id: 'r1', name: 'Exact', targetAmount: 99.99, targetDate: '2027-03-01', createdAt: '2026-01-01T00:00:00.000Z' },
        { id: 'r2', name: 'One cent', targetAmount: 0.01, targetDate: '2027-03-01', createdAt: '2026-01-01T00:00:00.000Z' },
        { id: 'r3', name: 'Ceil up', targetAmount: 100.01, targetDate: '2027-03-01', createdAt: '2026-01-01T00:00:00.000Z' },
      ],
      transactions: [],
      todayYmd: '2026-12-01',
    });
    expect(rounding[0].requiredMonthlyPace).toBe(33.33);
    expect(rounding[1].requiredMonthlyPace).toBe(0.01);
    expect(rounding[2].requiredMonthlyPace).toBe(33.34);

    // Same month (1st to 31st) -> 0 months until target, not overdue
    const [sameMonthSpan] = computeSavingsGoalsProgress({
      goals: [
        { id: 's1', name: 'Dec span', targetAmount: 300, targetDate: '2026-12-31', createdAt: '2026-01-01T00:00:00.000Z' },
      ],
      transactions: [],
      todayYmd: '2026-12-01',
    });
    expect(sameMonthSpan.monthsUntilTarget).toBe(0);
    expect(sameMonthSpan.requiredMonthlyPace).toBe(300);
    expect(sameMonthSpan.isTargetOverdue).toBe(false);
  });

  it('counts logged recurring base rows once without expanding occurrences and includes tagged deposits in untagged goals', () => {
    const goals: SavingsGoal[] = [
      { id: 'g-untagged', name: 'All savings', targetAmount: 1000, createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'g-tagged', name: 'Trip', targetAmount: 500, tagId: 'tag-trip', createdAt: '2026-01-01T00:00:00.000Z' },
    ];
    const transactions: SavingsGoalTransactionInput[] = [
      // Base recurring savings row counts once (not expanded across months)
      { id: 'rec-base-1', amount: 200, type: 'savings', date: '2026-09-05T00:00:00.000Z', tagId: 'tag-trip' },
      // Expanded occurrence / virtual rows are ignored
      { id: 'rec-base-1__occ_2026-10-05', amount: 200, type: 'savings', date: '2026-10-05', tagId: 'tag-trip', isOccurrence: true },
      { id: 'virtual-rec-base-1-2026-11-05', amount: 200, type: 'savings', date: '2026-11-05', tagId: 'tag-trip' },
      // Overflowing 1e308 deposit is safely ignored
      { id: 'huge-tx', amount: 1e308, type: 'savings', date: '2026-12-01' },
    ];

    const [untagged, tagged] = computeSavingsGoalsProgress({
      goals,
      transactions,
      todayYmd: '2026-12-09',
    });

    expect(untagged.savedAmount).toBe(200);
    expect(tagged.savedAmount).toBe(200);
  });

  it('uses exact integer milestone checks and guards direct 1e308 goal inputs', () => {
    const results = computeSavingsGoalsProgress({
      goals: [
        { id: 'm-below-25', name: 'Below 25', targetAmount: 116, initialSaved: 28.99, createdAt: '2026-01-01T00:00:00.000Z' },
        { id: 'm-25', name: 'Exact 25', targetAmount: 116, initialSaved: 29, createdAt: '2026-01-01T00:00:00.000Z' },
        { id: 'm-50', name: 'Exact 50', targetAmount: 116, initialSaved: 58, createdAt: '2026-01-01T00:00:00.000Z' },
        { id: 'm-75', name: 'Exact 75', targetAmount: 116, initialSaved: 87, createdAt: '2026-01-01T00:00:00.000Z' },
        { id: 'm-100', name: 'Exact 100', targetAmount: 116, initialSaved: 116, createdAt: '2026-01-01T00:00:00.000Z' },
        { id: 'm-overflow', name: 'Inf target', targetAmount: 1e308, initialSaved: 1e308, createdAt: '2026-01-01T00:00:00.000Z' },
      ],
      transactions: [],
      todayYmd: '2026-12-09',
    });

    expect(results.map((r) => r.reachedMilestone)).toEqual([0, 25, 50, 75, 100, 0]);
    expect(results[5]).toMatchObject({
      savedAmount: 0,
      remainingAmount: 0,
      progressRatio: 0,
      progressPercent: 0,
      completed: false,
    });
  });
});
