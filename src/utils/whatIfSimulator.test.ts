import { describe, it, expect } from 'vitest';
import {
  DEFAULT_WHAT_IF_SCENARIO,
  isScenarioActive,
  simulateHorizonteScenario,
  type WhatIfScenario,
} from './whatIfSimulator';
import type { Transaction } from '../db/db';

const makeTx = (overrides: Partial<Transaction>): Transaction => ({
  id: 'tx-1',
  amount: 0,
  type: 'expense',
  date: '2026-03-01T12:00:00.000Z',
  tagId: '',
  isRecurring: false,
  description: '',
  ...overrides,
});

describe('whatIfSimulator', () => {
  const startDate = new Date(2026, 2, 1, 12, 0, 0); // March 1, 2026

  it('returns identical baseline and simulated results when scenario is inactive', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'salary',
        type: 'income',
        amount: 4000,
        date: '2026-03-05T12:00:00.000Z',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
    ];

    expect(isScenarioActive(DEFAULT_WHAT_IF_SCENARIO)).toBe(false);

    const result = simulateHorizonteScenario({
      startDate,
      initialBalance: 1000,
      dailyAllowance: 50,
      transactions: txs,
      monthsToProject: 4,
      language: 'pt',
      todayOverride: startDate,
      scenario: DEFAULT_WHAT_IF_SCENARIO,
    });

    expect(result.simulatedEndBalance).toBe(result.baselineEndBalance);
    expect(result.deltaEndBalance).toBe(0);
    expect(result.firstNegativeDateKey).toBe(result.baselineFirstNegativeDateKey);
    expect(result.firstNegativeDateKey).toBeNull();
    expect(result.simulatedProjections).toHaveLength(4);
  });

  it('applies a 1x hypothetical purchase without mutating original transactions', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'rent', type: 'expense', amount: 500, date: '2026-03-10T12:00:00.000Z' }),
    ];
    const snapshotLength = txs.length;

    const scenario: WhatIfScenario = {
      ...DEFAULT_WHAT_IF_SCENARIO,
      oneOffPurchaseAmount: 750,
      installments: 1,
    };

    expect(isScenarioActive(scenario)).toBe(true);

    const result = simulateHorizonteScenario({
      startDate,
      initialBalance: 2000,
      dailyAllowance: 0,
      transactions: txs,
      monthsToProject: 2,
      language: 'pt',
      todayOverride: startDate,
      scenario,
    });

    expect(txs).toHaveLength(snapshotLength);
    expect(result.baselineEndBalance).toBe(1500);
    expect(result.simulatedEndBalance).toBe(750);
    expect(result.deltaEndBalance).toBe(-750);
    expect(result.simulatedProjections[0].days[0].balance).toBe(1250);
  });

  it('splits a 6x hypothetical purchase evenly across 6 monthly installments', () => {
    const scenario: WhatIfScenario = {
      ...DEFAULT_WHAT_IF_SCENARIO,
      oneOffPurchaseAmount: 1200,
      installments: 6,
    };

    // Over 4 months, only 4 of the 6 installments fall inside the horizon (-800)
    const fourMonthResult = simulateHorizonteScenario({
      startDate,
      initialBalance: 2000,
      dailyAllowance: 0,
      transactions: [],
      monthsToProject: 4,
      language: 'pt',
      todayOverride: startDate,
      scenario,
    });

    expect(fourMonthResult.baselineEndBalance).toBe(2000);
    expect(fourMonthResult.simulatedEndBalance).toBe(1200);
    expect(fourMonthResult.deltaEndBalance).toBe(-800);
    expect(fourMonthResult.simulatedProjections[0].days[0].balance).toBe(1800);
    expect(fourMonthResult.simulatedProjections[1].days[0].balance).toBe(1600);
    expect(fourMonthResult.simulatedProjections[2].days[0].balance).toBe(1400);
    expect(fourMonthResult.simulatedProjections[3].days[0].balance).toBe(1200);

    // Over 6 months, all 6 installments fall inside the horizon (-1200)
    const sixMonthResult = simulateHorizonteScenario({
      startDate,
      initialBalance: 2000,
      dailyAllowance: 0,
      transactions: [],
      monthsToProject: 6,
      language: 'pt',
      todayOverride: startDate,
      scenario,
    });

    expect(sixMonthResult.simulatedEndBalance).toBe(800);
    expect(sixMonthResult.deltaEndBalance).toBe(-1200);
  });

  it('improves end balance when daily spend is cut and clamps daily allowance at zero', () => {
    // March 2026 has 31 days; today is Mar 1 so there are 30 future days (Mar 2..31)
    const cutScenario: WhatIfScenario = {
      ...DEFAULT_WHAT_IF_SCENARIO,
      dailyDelta: -15,
    };

    const result = simulateHorizonteScenario({
      startDate,
      initialBalance: 3000,
      dailyAllowance: 50,
      transactions: [],
      monthsToProject: 1,
      language: 'pt',
      todayOverride: startDate,
      scenario: cutScenario,
    });

    // Baseline: 3000 - 30 * 50 = 1500
    // Simulated: 3000 - 30 * 35 = 1950 (delta +450)
    expect(result.baselineEndBalance).toBe(1500);
    expect(result.simulatedEndBalance).toBe(1950);
    expect(result.deltaEndBalance).toBe(450);

    // Cutting more than dailyAllowance clamps at 0/day (never adds negative daily spend)
    const clampedResult = simulateHorizonteScenario({
      startDate,
      initialBalance: 3000,
      dailyAllowance: 20,
      transactions: [],
      monthsToProject: 1,
      language: 'pt',
      todayOverride: startDate,
      scenario: { ...DEFAULT_WHAT_IF_SCENARIO, dailyDelta: -100 },
    });

    expect(clampedResult.baselineEndBalance).toBe(2400);
    expect(clampedResult.simulatedEndBalance).toBe(3000);
    expect(clampedResult.deltaEndBalance).toBe(600);
  });

  it('applies monthly income boost and monthly income drop across all projected months', () => {
    const boostResult = simulateHorizonteScenario({
      startDate,
      initialBalance: 1000,
      dailyAllowance: 0,
      transactions: [],
      monthsToProject: 4,
      language: 'en',
      todayOverride: startDate,
      scenario: { ...DEFAULT_WHAT_IF_SCENARIO, monthlyIncomeDelta: 500 },
    });

    expect(boostResult.baselineEndBalance).toBe(1000);
    expect(boostResult.simulatedEndBalance).toBe(3000);
    expect(boostResult.deltaEndBalance).toBe(2000);

    const dropResult = simulateHorizonteScenario({
      startDate,
      initialBalance: 1000,
      dailyAllowance: 0,
      transactions: [],
      monthsToProject: 3,
      language: 'en',
      todayOverride: startDate,
      scenario: { ...DEFAULT_WHAT_IF_SCENARIO, monthlyIncomeDelta: -250 },
    });

    expect(dropResult.simulatedEndBalance).toBe(250);
    expect(dropResult.deltaEndBalance).toBe(-750);
  });

  it('detects firstNegativeDateKey when a big hypothetical purchase pushes balance below zero', () => {
    const result = simulateHorizonteScenario({
      startDate,
      initialBalance: 1000,
      dailyAllowance: 100,
      transactions: [],
      monthsToProject: 1,
      language: 'pt',
      todayOverride: startDate,
      scenario: {
        ...DEFAULT_WHAT_IF_SCENARIO,
        oneOffPurchaseAmount: 850,
        installments: 1,
      },
    });

    // Baseline: 1000 - 10*100 = 0 on Mar 11, then -100 on Mar 12 -> 2026-03-12
    expect(result.baselineFirstNegativeDateKey).toBe('2026-03-12');
    // Simulated: Mar 1 is 1000 - 850 = 150, Mar 2 is 50, Mar 3 is -50 -> 2026-03-03
    expect(result.firstNegativeDateKey).toBe('2026-03-03');
  });

  it('reports null baselineFirstNegativeDateKey and exact date when purchase alone triggers negative balance', () => {
    const result = simulateHorizonteScenario({
      startDate,
      initialBalance: 500,
      dailyAllowance: 0,
      transactions: [],
      monthsToProject: 2,
      language: 'pt',
      todayOverride: startDate,
      scenario: {
        ...DEFAULT_WHAT_IF_SCENARIO,
        oneOffPurchaseAmount: 600,
        installments: 2,
      },
    });

    // Month 1 (Mar 1): 500 - 300 = 200 (>= 0)
    // Month 2 (Apr 1): 200 - 300 = -100 (< 0)
    expect(result.baselineFirstNegativeDateKey).toBeNull();
    expect(result.firstNegativeDateKey).toBe('2026-04-01');
  });
});
