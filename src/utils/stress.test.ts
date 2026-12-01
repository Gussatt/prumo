import { describe, it, expect } from 'vitest';
import { expandRecurringTransactions, calculateOpeningBalance } from './recurrence';
import { calculateProjection } from './projection';
import { serializeBackup, parseBackup, transactionsToCsv } from './dataExport';
import { calculateInstallmentPreview, generateInstallmentTransactions } from './installments';
import { findMatchingTagId } from './autoTag';
import { computeHorizontalMonthStep } from './motionConfig';
import type { Transaction, Tag } from '../db/db';

describe('High-Volume Domain Stress Tests', () => {
  it('handles 10,000 transactions + 12-month projection quickly and accurately', () => {
    const txs: Transaction[] = [];
    for (let i = 0; i < 9950; i++) {
      const month = i % 12;
      const day = (i % 28) + 1;
      txs.push({
        id: `tx-${i}`,
        amount: 10,
        type: i % 2 === 0 ? 'income' : 'expense',
        date: new Date(2025, month, day, 12, 0, 0).toISOString(),
        tagId: '',
        isRecurring: false,
        description: `Entry ${i}`,
      });
    }
    // Add 50 monthly recurring bills starting Jan 2025
    for (let r = 0; r < 50; r++) {
      txs.push({
        id: `rec-${r}`,
        amount: 20,
        type: 'expense',
        date: new Date(2025, 0, (r % 28) + 1, 12, 0, 0).toISOString(),
        tagId: '',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
        description: `Subscription ${r}`,
      });
    }

    const t0 = performance.now();
    const opening = calculateOpeningBalance(txs, new Date(2026, 0, 1));
    const expandedJan = expandRecurringTransactions(
      txs,
      new Date(2026, 0, 1),
      new Date(2026, 0, 31)
    );
    const proj = calculateProjection(
      new Date(2026, 0, 1),
      opening,
      50,
      txs,
      12,
      'pt',
      new Date(2026, 0, 1)
    );
    const elapsedMs = performance.now() - t0;

    // 9950 paired income/expense net 0; 50 monthly recurring * 12 months * -20 = -12,000
    expect(opening).toBe(-12000);
    expect(expandedJan).toHaveLength(50);
    expect(proj).toHaveLength(12);
    expect(elapsedMs).toBeLessThan(1500);
  });

  it('round-trips 1,000 tricky Unicode/CSV/SQL-injection-like transactions safely', () => {
    const tags: Tag[] = [
      {
        id: 't1',
        name: 'Café, "Padaria"',
        color: '#B9F6CA',
        calcSaldos: true,
        calcPerformance: true,
        calcEconomizado: true,
        calcCustoVida: true,
        calcDiarioMedio: true,
      },
    ];
    const txs: Transaction[] = Array.from({ length: 1000 }, (_, i) => ({
      id: `tx-${i}`,
      amount: 12.34,
      type: 'daily',
      date: '2026-06-15T12:00:00.000Z',
      tagId: 't1',
      isRecurring: false,
      description: i % 2 === 0 ? `Robert'); DROP TABLE transactions;--` : `Line1\n"Quoted", café ☕ #${i}`,
    }));

    const json = serializeBackup({
      transactions: txs,
      budgetCategories: [],
      tags,
      tagKeywords: [],
      dailyStatus: [],
      config: [],
    });
    const parsed = parseBackup(json);
    expect(parsed.transactions).toHaveLength(1000);
    expect(parsed.transactions[0].description).toBe(`Robert'); DROP TABLE transactions;--`);

    const csv = transactionsToCsv(txs, tags);
    expect(csv).toContain('"Café, ""Padaria"""');
    expect(csv).toContain('DROP TABLE transactions');
  });

  it('handles 10-year daily recurrence and IEEE-754 decimal precision without truncation', () => {
    const txs: Transaction[] = [
      {
        id: 'long-daily',
        amount: 10,
        type: 'daily',
        date: '2018-01-01T12:00:00.000Z',
        tagId: '',
        isRecurring: true,
        recurringFrequency: 'daily',
        recurringIndefinite: true,
        description: 'Coffee',
      },
      ...Array.from({ length: 1000 }, (_, i) => ({
        id: `float-${i}`,
        amount: i % 2 === 0 ? 0.1 : 0.2,
        type: 'income' as const,
        date: '2026-05-01T12:00:00.000Z',
        tagId: '',
        isRecurring: false,
        description: 'Decimal check',
      })),
    ];

    const expandedJune2026 = expandRecurringTransactions(
      txs,
      new Date(2026, 5, 1),
      new Date(2026, 5, 30)
    );
    expect(expandedJune2026).toHaveLength(30);

    // 2018-01-01 .. 2026-05-31: 2020 and 2024 are leap years -> 3073 days * -10 + 500*(0.1+0.2) = -30730 + 150 = -30580
    const opening = calculateOpeningBalance(txs, new Date(2026, 5, 1));
    expect(opening).toBe(-30580);
  });

  it('maintains exact cent totals and leap-year clamping across extreme installments', () => {
    const cases: [number, number][] = [
      [100, 7],
      [1000, 13],
      [0.01, 3],
      [999999.99, 36],
    ];
    for (const [amount, count] of cases) {
      const preview = calculateInstallmentPreview(amount, count, 'total');
      const reconstructed = Number(
        (preview.firstInstallment + preview.perInstallment * (count - 1)).toFixed(2)
      );
      expect(reconstructed).toBe(amount);
    }

    const plan24 = generateInstallmentTransactions({
      amount: 2400,
      count: 26,
      mode: 'total',
      startDate: '2026-01-31T12:00:00.000Z',
      type: 'credit',
      description: 'Leap Test',
      groupId: 'grp-leap',
      idGenerator: (i) => `leap-${i}`,
    });
    expect(plan24).toHaveLength(26);
    expect(new Date(plan24[1].date).getDate()).toBe(28); // Feb 2026
    expect(new Date(plan24[13].date).getDate()).toBe(28); // Feb 2027
    expect(new Date(plan24[25].date).getDate()).toBe(29); // Feb 2028 (leap year!)
  });

  it('survives malformed/extreme inputs without NaN or throwing', () => {
    expect(calculateInstallmentPreview(Number.NaN, Number.POSITIVE_INFINITY, 'total')).toEqual({
      perInstallment: 0,
      firstInstallment: 0,
      totalAmount: 0,
      count: 2,
    });
    expect(calculateInstallmentPreview(-500, 999999, 'per_installment')).toEqual({
      perInstallment: 0,
      firstInstallment: 0,
      totalAmount: 0,
      count: 360,
    });

    expect(
      findMatchingTagId('Uber trip', [
        { tagId: 'blank', keyword: '   ' },
        { tagId: 'transport', keyword: 'uber' },
      ])
    ).toBe('transport');

    expect(computeHorizontalMonthStep(-50, 0, 0, -1)).toEqual({
      action: 'shift-and-scroll',
      monthDelta: -1,
      instantX: 1,
      targetX: 0,
    });

    const csv = transactionsToCsv(
      [
        {
          id: 'bad-1',
          amount: Number.NaN,
          type: 'expense',
          date: '2026-06-01T12:00:00.000Z',
          tagId: '',
          isRecurring: false,
          description: 'Malformed amount',
        },
      ],
      []
    );
    expect(csv).toContain(',0.00,');
  });

  it('computes 24-month Horizonte projection with 5,000 transactions and virtual daily override', () => {
    const today = new Date(2026, 5, 15, 12, 0, 0);
    const txs: Transaction[] = Array.from({ length: 5000 }, (_, i) => ({
      id: `h-${i}`,
      amount: 10,
      type: i % 2 === 0 ? 'income' : 'expense',
      date: new Date(2026, 5 + (i % 12), (i % 28) + 1, 12, 0, 0).toISOString(),
      tagId: '',
      isRecurring: false,
      description: `Tx ${i}`,
    }));
    // Add real daily entry on a future day (2026-06-20) to verify virtual daily is skipped there
    txs.push({
      id: 'real-daily-future',
      amount: 40,
      type: 'daily',
      date: new Date(2026, 5, 20, 12, 0, 0).toISOString(),
      tagId: '',
      isRecurring: false,
      description: 'Real daily',
    });

    const t0 = performance.now();
    const proj = calculateProjection(new Date(2026, 5, 1), 1000, 100, txs, 24, 'pt', today);
    const elapsedMs = performance.now() - t0;

    expect(proj).toHaveLength(24);
    expect(proj[0].days[14].isVirtualDaily).toBe(false); // June 15 = today -> no virtual daily
    expect(proj[0].days[15].isVirtualDaily).toBe(true); // June 16 = future without real daily
    expect(proj[0].days[19].isVirtualDaily).toBe(false); // June 20 = real daily overrides virtual
    expect(elapsedMs).toBeLessThan(1000);
  });
});
