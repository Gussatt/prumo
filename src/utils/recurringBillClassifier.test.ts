import { describe, expect, it } from 'vitest';
import type { Transaction } from '../db/db';
import {
  classifyRecurringBill,
  detectSmartRecurringBills,
} from './recurringBillClassifier';

describe('recurringBillClassifier', () => {
  it('classifies Brazilian water, electricity, gas, telecom, housing, health, and subscription bills', () => {
    expect(classifyRecurringBill('SABESP AGUA E ESGOTO')?.category).toBe('water');
    expect(classifyRecurringBill('SABESP AGUA E ESGOTO')?.isVariableUtility).toBe(true);
    expect(classifyRecurringBill('ENEL DISTRIBUICAO SP')?.category).toBe('electricity');
    expect(classifyRecurringBill('CPFL PAULISTA')?.category).toBe('electricity');
    expect(classifyRecurringBill('COMGAS FATURA MENSAL')?.category).toBe('gas');
    expect(classifyRecurringBill('VIVO FIBRA 300MB')?.category).toBe('telecom');
    expect(classifyRecurringBill('CONDOMINIO EDIFICIO SOLAR')?.category).toBe('housing');
    expect(classifyRecurringBill('UNIMED PAULISTANA')?.category).toBe('health');
    expect(classifyRecurringBill('NETFLIX.COM')?.category).toBe('subscription');
    expect(classifyRecurringBill('PADARIA DO ZE')).toBeNull();
  });

  it('detects variable-amount water and electricity bills even across wide monthly swings', () => {
    const bills = detectSmartRecurringBills(
      [
        {
          dateYmd: '2026-10-10',
          amount: 112.4,
          description: 'ENEL DISTRIBUICAO SP',
          type: 'daily',
        },
        {
          dateYmd: '2026-11-10',
          amount: 248.9,
          description: 'ENEL DISTRIBUICAO SP',
          type: 'daily',
        },
        {
          dateYmd: '2026-12-12',
          amount: 94.5,
          description: 'SABESP',
          type: 'daily',
        },
      ],
      [],
    );

    const enel = bills.find((b) => b.category === 'electricity');
    const sabesp = bills.find((b) => b.category === 'water');
    expect(enel).toBeDefined();
    expect(enel?.distinctMonths).toBe(2);
    expect(enel?.alreadyRecurring).toBe(false);
    expect(sabesp).toBeDefined();
    expect(sabesp?.latestAmount).toBe(94.5);
  });

  it('detects unknown custom recurring bills across 2+ months and skips non-recurring variable spend', () => {
    const bills = detectSmartRecurringBills(
      [
        {
          dateYmd: '2026-11-05',
          amount: 450,
          description: 'ESCOLA DO PEDRO',
          type: 'expense',
        },
        {
          dateYmd: '2026-12-05',
          amount: 450,
          description: 'ESCOLA DO PEDRO',
          type: 'expense',
        },
        {
          dateYmd: '2026-11-08',
          amount: 35,
          description: 'MERCADO CENTRAL',
          type: 'daily',
        },
        {
          dateYmd: '2026-12-08',
          amount: 290,
          description: 'MERCADO CENTRAL',
          type: 'daily',
        },
      ],
      [],
    );

    expect(bills.some((b) => b.label.includes('ESCOLA DO PEDRO') && b.category === 'recurring_other')).toBe(
      true,
    );
    expect(bills.some((b) => b.label.includes('MERCADO CENTRAL'))).toBe(false);
  });

  it('marks already-recurring local rules as alreadyRecurring so imports never duplicate rules', () => {
    const existing: Transaction[] = [
      {
        id: 'tx-existing-enel',
        amount: 180,
        type: 'expense',
        date: '2026-11-10T12:00:00.000Z',
        description: 'ENEL DISTRIBUICAO SP',
        tagId: '',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      },
    ];

    const bills = detectSmartRecurringBills(
      [
        {
          dateYmd: '2026-12-10',
          amount: 195,
          description: 'ENEL DISTRIBUICAO SP',
          type: 'daily',
        },
      ],
      existing,
    );

    const enel = bills.find((b) => b.category === 'electricity');
    expect(enel?.alreadyRecurring).toBe(true);
  });
});
