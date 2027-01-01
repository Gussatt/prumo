import { describe, expect, it } from 'vitest';
import { translations } from '../context/translations';
import {
  DEFAULT_INVESTMENTS_GOAL_NAME,
  MAX_PORTFOLIO_INVESTMENTS,
  MAX_PORTFOLIO_LOANS,
  PLUGGY_PORTFOLIO_SNAPSHOT_CONFIG_KEY,
  applyInvestedTotalToSavingsGoal,
  buildPluggyPortfolioSnapshot,
  centsToReais,
  computeLoanProgressRatio,
  countLinkedSavingsTransactions,
  dedupePluggyInvestments,
  dedupePluggyLoans,
  formatInvestmentYieldLabel,
  formatIsoYmdDisplay,
  groupInvestmentsByInstitution,
  groupInvestmentsByType,
  parsePluggyPortfolioSnapshot,
  serializePluggyPortfolioSnapshot,
  type PluggyInvestmentSnapshotV1,
  type PluggyLoanSnapshotV1,
} from './pluggyPortfolio';
import type { SavingsGoal, SavingsGoalTransactionInput } from './savingsGoals';

const ITEM_1 = '11111111-1111-4111-8111-111111111111';
const ITEM_2 = '22222222-2222-4222-8222-222222222222';

describe('pluggyPortfolio pure domain logic', () => {
  it('uses the shared config key pluggy_portfolio_snapshot_v1', () => {
    expect(PLUGGY_PORTFOLIO_SNAPSHOT_CONFIG_KEY).toBe('pluggy_portfolio_snapshot_v1');
  });

  it('deduplicates mirror investments by id and composite key (RecargaPay #1/#2 scenario)', () => {
    const snapshot = buildPluggyPortfolioSnapshot({
      investments: [
        {
          id: 'inv-1',
          itemId: ITEM_1,
          institutionName: 'RecargaPay',
          name: 'CDB Pós-Fixado 110%',
          type: 'FIXED_INCOME',
          subtype: 'CDB',
          issuer: 'Banco XPTO',
          balance: 1500.1,
          dueDate: '2027-06-15T00:00:00.000Z',
          issueDate: '2026-01-10T00:00:00.000Z',
          rate: 110,
          rateType: 'CDI',
        },
        // Exact same ID repeated
        {
          id: 'inv-1',
          itemId: ITEM_1,
          institutionName: 'RecargaPay',
          name: 'CDB Pós-Fixado 110%',
          type: 'FIXED_INCOME',
          issuer: 'Banco XPTO',
          balance: 1500.1,
          dueDate: '2027-06-15T00:00:00.000Z',
        },
        // Mirror investment across duplicate connection with different accent/case/spacing
        {
          id: 'inv-2-mirror',
          itemId: ITEM_2,
          institutionName: 'RecargaPay #2',
          name: '  cdb  pos-fixado 110% ',
          type: 'FIXED_INCOME',
          issuer: 'banco xpto',
          balance: 1500.1,
          dueDate: '2027-06-15',
        },
        // Distinct investment (different balance)
        {
          id: 'inv-3',
          itemId: ITEM_1,
          institutionName: 'Nubank',
          name: 'Tesouro Selic 2029',
          type: 'FIXED_INCOME',
          subtype: 'TREASURY',
          issuer: 'Tesouro Nacional',
          balance: 2000.2,
          dueDate: '2029-03-01T00:00:00.000Z',
        },
      ],
      loans: [],
      syncedItemCount: 2,
      failedItemIds: [],
      syncedAt: '2027-01-01T12:00:00.000Z',
    });

    expect(snapshot.investments).toHaveLength(2);
    expect(snapshot.duplicateInvestmentsSkipped).toBe(2);
    // Persisted reais rounded to 2 decimals via integer-cent arithmetic (zero float drift)
    expect(snapshot.investments[0].balance).toBe(1500.1);
    expect(snapshot.investments[1].balance).toBe(2000.2);
    expect(snapshot.totalInvestedBalance).toBe(3500.3);
    expect(snapshot.netWorthDelta).toBe(3500.3);
    // Midnight-UTC date stays on exact calendar date in BRT
    expect(snapshot.investments[0].dueDate).toBe('2027-06-15');
    expect(snapshot.investments[0].issueDate).toBe('2026-01-10');
    expect(snapshot.investments[1].dueDate).toBe('2029-03-01');
  });

  it('deduplicates mirror loans and computes reais netWorthDelta via integer-cent math', () => {
    const snapshot = buildPluggyPortfolioSnapshot({
      investments: [
        {
          id: 'inv-a',
          itemId: ITEM_1,
          institutionName: 'Nubank',
          name: 'RDB Resgate Diário',
          type: 'FIXED_INCOME',
          balance: 1000.1,
        },
      ],
      loans: [
        {
          id: 'loan-1',
          itemId: ITEM_1,
          institutionName: 'Itaú',
          contractName: 'Crédito Pessoal',
          contractAmount: 10000,
          outstandingBalance: 4200.2,
          paidInstallments: 6,
          totalInstallments: 24,
          dueDate: '2028-06-10T00:00:00.000Z',
          nextDueDate: '2027-02-10T00:00:00.000Z',
          nextInstallmentAmount: 512.35,
          interestRatePercent: 1.99,
        },
        {
          id: 'loan-2-mirror',
          itemId: ITEM_2,
          institutionName: 'Itaú #2',
          contractName: '  credito   pessoal ',
          outstandingBalance: 4200.2,
          paidInstallments: 6,
          totalInstallments: 24,
          dueDate: '2028-06-10',
        },
      ],
      syncedItemCount: 2,
      failedItemIds: [ITEM_2.toUpperCase()],
      syncedAt: '2027-01-01T15:00:00.000Z',
    });

    expect(snapshot.loans).toHaveLength(1);
    expect(snapshot.duplicateLoansSkipped).toBe(1);
    expect(snapshot.loans[0].dueDate).toBe('2028-06-10');
    expect(snapshot.loans[0].nextDueDate).toBe('2027-02-10');
    expect(snapshot.loans[0].contractAmount).toBe(10000);
    expect(snapshot.loans[0].nextInstallmentAmount).toBe(512.35);
    expect(snapshot.totalLoanOutstanding).toBe(4200.2);
    expect(snapshot.totalInvestedBalance).toBe(1000.1);
    expect(snapshot.netWorthDelta).toBe(-3200.1);
    expect(snapshot.failedItemIds).toEqual([ITEM_2]);
  });

  it('prevents float drift and handles NaN, Infinity, -0, 1e16, and MAX_SAFE_INTEGER safely', () => {
    const snapshot = buildPluggyPortfolioSnapshot({
      investments: [
        {
          id: 'inv-d1',
          itemId: ITEM_1,
          name: 'Asset 0.1',
          balance: 0.1,
        },
        {
          id: 'inv-d2',
          itemId: ITEM_1,
          name: 'Asset 0.2',
          balance: 0.2,
        },
        {
          id: 'inv-neg-zero',
          itemId: ITEM_1,
          name: 'Zero Asset',
          balance: -0,
          amountOriginal: -0,
          amountWithdrawal: -0,
          annualRate: -0,
        },
        {
          id: 'inv-bad-nums',
          itemId: ITEM_1,
          name: 'Corrupt Numbers',
          balance: 1e16,
          amountOriginal: Number.MAX_SAFE_INTEGER,
          amountWithdrawal: Infinity,
          rate: NaN,
          fixedAnnualRate: -Infinity,
        },
        {
          id: 'inv-nan',
          itemId: ITEM_1,
          name: 'NaN Balance',
          balance: NaN,
          amount: 12.345,
        },
        null as unknown as { id: string; itemId: string },
      ],
      loans: [
        {
          id: 'loan-bad',
          itemId: ITEM_1,
          contractName: 'Overflow Loan',
          outstandingBalance: Number.MAX_SAFE_INTEGER,
          contractAmount: 1e16,
          nextInstallmentAmount: -0,
          paidInstallments: 1e20,
          totalInstallments: -2,
        },
        undefined as unknown as { id: string; itemId: string },
      ],
      syncedItemCount: Number.NaN,
      syncedAt: '2027-01-01T12:00:00.000Z',
    });

    expect(snapshot.totalInvestedBalance).toBe(12.65);
    expect(snapshot.totalLoanOutstanding).toBe(0);
    expect(snapshot.netWorthDelta).toBe(12.65);
    expect(snapshot.syncedItemCount).toBe(0);

    const zeroAsset = snapshot.investments.find((inv) => inv.id === 'inv-neg-zero');
    expect(Object.is(zeroAsset?.balance, 0)).toBe(true);
    expect(Object.is(zeroAsset?.amountOriginal, 0)).toBe(true);
    expect(Object.is(zeroAsset?.amountWithdrawal, 0)).toBe(true);
    expect(Object.is(zeroAsset?.annualRate, 0)).toBe(true);

    const corruptAsset = snapshot.investments.find((inv) => inv.id === 'inv-bad-nums');
    expect(corruptAsset?.balance).toBe(0);
    expect(corruptAsset?.amountOriginal).toBeNull();
    expect(corruptAsset?.amountWithdrawal).toBeNull();
    expect(corruptAsset?.rate).toBeNull();
    expect(corruptAsset?.fixedAnnualRate).toBeNull();

    const badLoan = snapshot.loans[0];
    expect(badLoan.outstandingBalance).toBe(0);
    expect(badLoan.contractAmount).toBeNull();
    expect(Object.is(badLoan.nextInstallmentAmount, 0)).toBe(true);
    expect(badLoan.paidInstallments).toBeNull();
    expect(badLoan.totalInstallments).toBeNull();

    expect(buildPluggyPortfolioSnapshot({ investments: [], loans: [], syncedItemCount: Infinity }).syncedItemCount).toBe(0);
    expect(buildPluggyPortfolioSnapshot({ investments: [], loans: [], syncedItemCount: -5 }).syncedItemCount).toBe(0);
    expect(buildPluggyPortfolioSnapshot({ investments: [], loans: [], syncedItemCount: 1e20 }).syncedItemCount).toBe(0);
  });

  it('rejects prototype-pollution keys and does not read Object.prototype overrides', () => {
    const snapshot = buildPluggyPortfolioSnapshot({
      investments: [
        { id: '__proto__', itemId: ITEM_1, name: 'Bad 1', balance: 10 },
        { id: 'constructor', itemId: ITEM_1, name: 'Bad 2', balance: 20 },
        { id: 'prototype', itemId: ITEM_1, name: 'Bad 3', balance: 30 },
        { id: 'ok-1', itemId: 'constructor', name: 'Bad itemId', balance: 40 },
        { id: 'ok-2', itemId: 'toString', name: 'Proto lookup', balance: 50 },
      ],
      loans: [
        { id: '__proto__', itemId: ITEM_1, contractName: 'Bad Loan', outstandingBalance: 99 },
      ],
      failedItemIds: ['__proto__', 'constructor', 'prototype', ITEM_2],
      institutionNamesByItemId: { [ITEM_1]: 'My Bank' },
      syncedItemCount: 1,
    });

    expect(snapshot.investments.map((i) => i.id)).toEqual(['ok-2']);
    expect(snapshot.investments[0].institutionName).toBe('Open Finance');
    expect(snapshot.loans).toHaveLength(0);
    expect(snapshot.failedItemIds).toEqual([ITEM_2]);

    const poisonedJson = JSON.stringify({
      version: 1,
      syncedAt: '2027-01-01T10:00:00.000Z',
      investments: [
        { id: '__proto__', itemId: ITEM_1, name: 'Evil', balance: 100 },
        { id: 'inv-safe', itemId: ITEM_1.toUpperCase(), name: 'Safe', type: 'fixed_income', balance: 50.25 },
      ],
      loans: [
        { id: 'constructor', itemId: ITEM_1, contractName: 'Evil Loan', outstandingBalance: 100 },
      ],
      totalInvestedBalance: 1e16,
      totalLoanOutstanding: Number.MAX_SAFE_INTEGER,
      netWorthDelta: Infinity,
      failedItemIds: ['__proto__', ITEM_1.toUpperCase()],
    });
    const parsed = parsePluggyPortfolioSnapshot(poisonedJson);
    expect(parsed).not.toBeNull();
    expect(parsed?.investments).toHaveLength(1);
    expect(parsed?.investments[0].itemId).toBe(ITEM_1);
    expect(parsed?.investments[0].type).toBe('FIXED_INCOME');
    expect(parsed?.loans).toHaveLength(0);
    // Out-of-range stored totals fall back cleanly to recomputed safe values
    expect(parsed?.totalInvestedBalance).toBe(50.25);
    expect(parsed?.totalLoanOutstanding).toBe(0);
    expect(parsed?.netWorthDelta).toBe(50.25);
    expect(parsed?.failedItemIds).toEqual([ITEM_1]);
  });

  it('preserves calendar dates for midnight UTC and converts non-midnight UTC in America/Sao_Paulo', () => {
    const snapshot = buildPluggyPortfolioSnapshot({
      investments: [
        {
          id: 'inv-tz',
          itemId: ITEM_1,
          name: 'CDB TZ',
          balance: 100,
          dueDate: '2027-06-15T00:00:00.000Z',
          issueDate: '2027-06-15T01:00:00.000Z',
        },
      ],
      loans: [
        {
          id: 'loan-tz',
          itemId: ITEM_1,
          contractName: 'Loan TZ',
          outstandingBalance: 200,
          dueDate: '2028-01-01T00:00:00.000Z',
          nextDueDate: '2027-02-01T02:00:00.000Z',
        },
      ],
      syncedItemCount: 1,
    });

    expect(snapshot.investments[0].dueDate).toBe('2027-06-15');
    expect(snapshot.investments[0].issueDate).toBe('2027-06-14');
    expect(snapshot.loans[0].dueDate).toBe('2028-01-01');
    expect(snapshot.loans[0].nextDueDate).toBe('2027-01-31');
  });

  it('caps investments at 200 and loans at 50', () => {
    const manyInvs: PluggyInvestmentSnapshotV1[] = Array.from({ length: 225 }, (_, i) => ({
      id: `inv-${i}`,
      itemId: ITEM_1,
      institutionName: 'Bank',
      name: `Asset ${i}`,
      type: 'FIXED_INCOME',
      balance: 100 + i,
      currencyCode: 'BRL',
    }));
    const manyLoans: PluggyLoanSnapshotV1[] = Array.from({ length: 65 }, (_, i) => ({
      id: `loan-${i}`,
      itemId: ITEM_1,
      institutionName: 'Bank',
      contractName: `Loan ${i}`,
      outstandingBalance: 500 + i,
      currencyCode: 'BRL',
    }));

    expect(dedupePluggyInvestments(manyInvs).investments).toHaveLength(MAX_PORTFOLIO_INVESTMENTS);
    expect(dedupePluggyLoans(manyLoans).loans).toHaveLength(MAX_PORTFOLIO_LOANS);
  });

  it('groups investments by institution and by type with exact reais subtotals (zero float drift)', () => {
    const items: PluggyInvestmentSnapshotV1[] = [
      {
        id: '1',
        itemId: ITEM_1,
        institutionName: 'Nubank',
        name: 'RDB 1',
        type: 'FIXED_INCOME',
        subtype: 'CDB',
        balance: 0.1,
        currencyCode: 'BRL',
      },
      {
        id: '2',
        itemId: ITEM_1,
        institutionName: 'Nubank',
        name: 'Tesouro',
        type: 'FIXED_INCOME',
        subtype: 'TREASURY',
        balance: 0.2,
        currencyCode: 'BRL',
      },
      {
        id: '3',
        itemId: ITEM_2,
        institutionName: 'XP',
        name: 'CDB XP',
        type: 'FIXED_INCOME',
        subtype: 'CDB',
        balance: 5000,
        currencyCode: 'BRL',
      },
    ];

    const byInst = groupInvestmentsByInstitution(items);
    expect(byInst.map((g) => [g.label, g.subtotal])).toEqual([
      ['XP', 5000],
      ['Nubank', 0.3],
    ]);

    const byType = groupInvestmentsByType(items);
    expect(byType.map((g) => [g.label, g.subtotal])).toEqual([
      ['CDB', 5000.1],
      ['TREASURY', 0.2],
    ]);
  });

  it('syncs invested total into an existing savings goal or creates Investimentos (Open Finance)', () => {
    const existing: SavingsGoal[] = [
      {
        id: 'goal-1',
        name: 'Reserva',
        targetAmount: 10000,
        initialSaved: 500,
        tagId: 'tag-res',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ];

    const updated = applyInvestedTotalToSavingsGoal(existing, 'goal-1', 4321.567, {
      nowIso: '2027-01-01T00:00:00.000Z',
    });
    expect(updated.created).toBe(false);
    expect(updated.updatedGoal.initialSaved).toBe(4321.57);
    expect(updated.updatedGoal.targetAmount).toBe(10000);
    expect(updated.updatedGoal.tagId).toBe('tag-res');

    const created = applyInvestedTotalToSavingsGoal(existing, null, 2500.5, {
      newGoalId: 'goal-new',
      nowIso: '2027-01-01T00:00:00.000Z',
    });
    expect(created.created).toBe(true);
    expect(created.goals).toHaveLength(2);
    expect(created.updatedGoal).toEqual({
      id: 'goal-new',
      name: DEFAULT_INVESTMENTS_GOAL_NAME,
      targetAmount: 2500.5,
      initialSaved: 2500.5,
      tagId: null,
      color: null,
      createdAt: '2027-01-01T00:00:00.000Z',
    });

    const createdZero = applyInvestedTotalToSavingsGoal([], null, 0, {
      newGoalId: 'goal-zero',
      nowIso: '2027-01-01T00:00:00.000Z',
    });
    expect(createdZero.updatedGoal.targetAmount).toBe(1);
    expect(createdZero.updatedGoal.initialSaved).toBe(0);

    const createdOverflow = applyInvestedTotalToSavingsGoal([], null, 1e16, {
      newGoalId: 'goal-overflow',
      nowIso: '2027-01-01T00:00:00.000Z',
    });
    expect(createdOverflow.updatedGoal.targetAmount).toBe(1);
    expect(createdOverflow.updatedGoal.initialSaved).toBe(0);

    const createdNaN = applyInvestedTotalToSavingsGoal([], null, NaN, {
      newGoalId: 'goal-nan',
      nowIso: '2027-01-01T00:00:00.000Z',
    });
    expect(createdNaN.updatedGoal.initialSaved).toBe(0);
  });

  it('counts linked active savings transactions accurately', () => {
    const txs: SavingsGoalTransactionInput[] = [
      { id: 't1', amount: 100, type: 'savings', date: '2026-12-01', tagId: 'tag-res' },
      { id: 't2', amount: 50, type: 'savings', date: '2026-12-02', tagId: 'other' },
      { id: 't3', amount: 75, type: 'savings', date: '2026-12-03', tagId: 'tag-res', deletedAt: '2026-12-04' },
      { id: 'virtual-1', amount: 100, type: 'savings', date: '2026-12-05', tagId: 'tag-res' },
      { id: 't4', amount: 100, type: 'savings', date: '2026-12-06', tagId: 'tag-res', isOccurrence: true },
      { id: 't5', amount: 200, type: 'expense', date: '2026-12-07', tagId: 'tag-res' },
    ];
    expect(countLinkedSavingsTransactions({ tagId: 'tag-res' }, txs)).toBe(1);
    expect(countLinkedSavingsTransactions({ tagId: null }, txs)).toBe(2);
  });

  it('defensively parses and round-trips reais snapshots', () => {
    expect(parsePluggyPortfolioSnapshot(null)).toBeNull();
    expect(parsePluggyPortfolioSnapshot('')).toBeNull();
    expect(parsePluggyPortfolioSnapshot('{bad json')).toBeNull();
    expect(parsePluggyPortfolioSnapshot(JSON.stringify({ version: 2 }))).toBeNull();
    expect(
      parsePluggyPortfolioSnapshot(JSON.stringify({ version: 1, syncedAt: '', investments: [], loans: [] })),
    ).toBeNull();

    const snap = buildPluggyPortfolioSnapshot({
      investments: [
        {
          id: 'inv-1',
          itemId: ITEM_1,
          institutionName: 'Nubank',
          name: 'CDB',
          type: 'FIXED_INCOME',
          balance: 1234.56,
          dueDate: '2027-12-20T00:00:00.000Z',
        },
      ],
      loans: [],
      syncedItemCount: 1,
      syncedAt: '2027-01-01T10:00:00.000Z',
    });

    const parsed = parsePluggyPortfolioSnapshot(serializePluggyPortfolioSnapshot(snap));
    expect(parsed).toEqual(snap);
    expect(parsed?.investments[0].balance).toBe(1234.56);
    expect(parsed?.totalInvestedBalance).toBe(1234.56);
    expect(centsToReais(123456)).toBe(1234.56);
    expect(Object.is(centsToReais(-0), 0)).toBe(true);
    expect(centsToReais(Infinity)).toBe(0);
  });

  it('formats dates, yields, and loan progress safely', () => {
    expect(formatIsoYmdDisplay('2027-06-15')).toBe('15/06/2027');
    expect(formatIsoYmdDisplay(null)).toBe('');
    expect(formatInvestmentYieldLabel({ rate: 110, rateType: 'CDI' }, 'pt')).toBe('110% CDI');
    expect(formatInvestmentYieldLabel({ rate: 100, rateType: 'IPCA', fixedAnnualRate: 6.25 }, 'pt')).toBe(
      'IPCA + 6.25% a.a.',
    );
    expect(formatInvestmentYieldLabel({ annualRate: 12.5 }, 'en')).toBe('12.5% p.a.');
    expect(computeLoanProgressRatio({ paidInstallments: 6, totalInstallments: 24 })).toBe(0.25);
    expect(computeLoanProgressRatio({ paidInstallments: 30, totalInstallments: 24 })).toBe(1);
    expect(computeLoanProgressRatio({ paidInstallments: 2, totalInstallments: null })).toBeNull();
  });

  it('maintains full PT-BR and EN translation parity for pluggy_port.* with zero em dashes', () => {
    const ptKeys = Object.keys(translations.pt).filter((k) => k.startsWith('pluggy_port.')).sort();
    const enKeys = Object.keys(translations.en).filter((k) => k.startsWith('pluggy_port.')).sort();

    expect(ptKeys.length).toBeGreaterThan(20);
    expect(enKeys).toEqual(ptKeys);

    for (const key of ptKeys) {
      const ptVal = (translations.pt as Record<string, string>)[key];
      const enVal = (translations.en as Record<string, string>)[key];
      expect(ptVal.trim().length).toBeGreaterThan(0);
      expect(enVal.trim().length).toBeGreaterThan(0);
      expect(ptVal).not.toContain('—');
      expect(enVal).not.toContain('—');
    }
  });
});
