import { describe, expect, it } from 'vitest';
import type { CreditCard } from '../db/db';
import { translations } from '../context/translations';
import type { CreditCardStatementBreakdown } from './creditCardCycle';
import {
  PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY,
  buildCardReconciliationRows,
  buildCardSyncPayload,
  buildRefreshedAccountsSnapshot,
  extractPluggyDayOfMonth,
  parsePluggyAccountsSnapshot,
  type PluggyAccountsSnapshotV1,
} from './pluggyCardReconcile';

function makeCard(overrides: Partial<CreditCard> & { id: string; name: string }): CreditCard {
  return {
    closingDay: 5,
    dueDay: 12,
    color: '#9333EA',
    updatedAt: '2027-01-01T12:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

function makeBreakdown(
  card: CreditCard,
  activeBalance: number,
  creditLimit: number | null = null,
): CreditCardStatementBreakdown {
  return {
    card,
    todayKey: '2027-01-01',
    hasCycleConfig: Boolean(card.closingDay && card.dueDay),
    closedStatement: null,
    openStatement: {
      kind: 'open',
      periodStartKey: '2026-12-06',
      periodEndKey: '2027-01-05',
      closingDateKey: '2027-01-05',
      dueDateKey: '2027-01-12',
      daysUntilClose: 4,
      daysUntilDue: 11,
      closeUrgency: 'soon',
      dueUrgency: 'upcoming',
      total: activeBalance,
      transactionCount: activeBalance > 0 ? 1 : 0,
      transactions: [],
    },
    nextStatement: {
      kind: 'next',
      periodStartKey: '2027-01-06',
      periodEndKey: '2027-02-05',
      closingDateKey: '2027-02-05',
      dueDateKey: '2027-02-12',
      daysUntilClose: 35,
      daysUntilDue: 42,
      closeUrgency: 'upcoming',
      dueUrgency: 'upcoming',
      total: 0,
      transactionCount: 0,
      transactions: [],
    },
    closingCountdown: null,
    dueCountdown: null,
    cycleProgress: null,
    utilization: {
      mode: creditLimit != null ? 'limit' : 'unconfigured',
      creditLimit,
      activeBalance,
      openTotal: activeBalance,
      nextTotal: 0,
      utilizationPercent: creditLimit ? Math.round((activeBalance / creditLimit) * 1000) / 10 : null,
      availableAmount: creditLimit != null ? creditLimit - activeBalance : null,
      portfolioSharePercent: 100,
      status: creditLimit != null ? 'healthy' : 'unconfigured',
    },
  };
}

function makeSnapshot(
  overrides: Partial<PluggyAccountsSnapshotV1> = {},
): PluggyAccountsSnapshotV1 {
  return {
    version: 1,
    syncedAt: '2027-01-01T15:00:00.000Z',
    items: [
      {
        id: '11111111-1111-4111-8111-111111111111',
        nickname: 'Meu Nubank',
        inferredBankName: 'Nubank',
        connectorName: 'Nubank',
        status: 'UPDATED',
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        inferredBankName: 'Inter',
        connectorName: 'Inter',
        status: 'UPDATED',
      },
    ],
    accounts: [
      {
        id: 'acc-bank-1',
        itemId: '11111111-1111-4111-8111-111111111111',
        inferredBankName: 'Nubank',
        type: 'BANK',
        name: 'Conta Corrente',
        balance: 5000,
        currencyCode: 'BRL',
      },
      {
        id: 'acc-nu-card',
        itemId: '11111111-1111-4111-8111-111111111111',
        inferredBankName: 'Nubank',
        type: 'CREDIT',
        name: 'Cartão Nubank',
        marketingName: 'Nubank Ultravioleta',
        number: '1234',
        balance: 1450.25,
        currencyCode: 'BRL',
        creditData: {
          brand: 'Mastercard',
          level: 'Black',
          balanceCloseDate: '2027-01-03T00:00:00.000Z',
          balanceDueDate: '2027-01-10T00:00:00.000Z',
          creditLimit: 12000,
          availableCreditLimit: 9600,
          minimumPayment: 217.54,
        },
      },
    ],
    duplicateItemIds: [],
    totalBankBalance: 5000,
    totalCreditBalance: 1450.25,
    totalCreditLimit: 12000,
    totalAvailableCreditLimit: 9600,
    ...overrides,
  };
}

describe('pluggyCardReconcile', () => {
  it('exports the shared snapshot config key', () => {
    expect(PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY).toBe('pluggy_accounts_snapshot_v1');
  });

  describe('parsePluggyAccountsSnapshot', () => {
    it('returns null on empty, invalid JSON, non-objects, or wrong version', () => {
      expect(parsePluggyAccountsSnapshot(null)).toBeNull();
      expect(parsePluggyAccountsSnapshot('')).toBeNull();
      expect(parsePluggyAccountsSnapshot('{invalid')).toBeNull();
      expect(parsePluggyAccountsSnapshot('[]')).toBeNull();
      expect(parsePluggyAccountsSnapshot(JSON.stringify({ version: 2, syncedAt: '2027-01-01', items: [], accounts: [] }))).toBeNull();
      expect(parsePluggyAccountsSnapshot(JSON.stringify({ version: 1, syncedAt: '', items: [], accounts: [] }))).toBeNull();
    });

    it('parses valid snapshots, deduplicates duplicateItemIds, and computes fallback totals', () => {
      const raw = JSON.stringify({
        version: 1,
        syncedAt: '2027-01-01T15:00:00.000Z',
        items: [
          { id: 'item-1', connectorName: 'Nubank', status: 'UPDATED' },
          { id: '', status: 'UPDATED' },
        ],
        accounts: [
          {
            id: 'acc-1',
            itemId: 'item-1',
            type: 'CREDIT',
            name: 'Cartão Nu',
            balance: 300.5,
            creditData: {
              creditLimit: 5000,
              availableCreditLimit: 4200,
              balanceDueDate: '2027-01-10T00:00:00.000Z',
            },
          },
          {
            id: 'acc-bad',
            itemId: 'item-1',
            type: 'LOAN',
            name: 'Invalid',
            balance: 100,
          },
        ],
        duplicateItemIds: ['ITEM-dup', 'item-dup', ''],
      });

      const parsed = parsePluggyAccountsSnapshot(raw);
      expect(parsed).not.toBeNull();
      expect(parsed?.items).toHaveLength(1);
      expect(parsed?.items[0].inferredBankName).toBe('Nubank');
      expect(parsed?.accounts).toHaveLength(1);
      expect(parsed?.duplicateItemIds).toEqual(['ITEM-dup']);
      expect(parsed?.totalCreditBalance).toBe(300.5);
      expect(parsed?.totalCreditLimit).toBe(5000);
      expect(parsed?.totalAvailableCreditLimit).toBe(4200);
    });
  });

  describe('extractPluggyDayOfMonth', () => {
    it('extracts calendar day safely without shifting midnight UTC in America/Sao_Paulo', () => {
      expect(extractPluggyDayOfMonth('2027-01-10')).toBe(10);
      expect(extractPluggyDayOfMonth('2027-01-10T00:00:00.000Z')).toBe(10);
      expect(extractPluggyDayOfMonth('2027-01-10T00:00:00+00:00')).toBe(10);
      expect(extractPluggyDayOfMonth('2027-01-10T02:30:00.000Z')).toBe(9);
      expect(extractPluggyDayOfMonth('')).toBeNull();
      expect(extractPluggyDayOfMonth('not-a-date')).toBeNull();
    });
  });

  describe('buildCardReconciliationRows', () => {
    it('filters out BANK accounts and duplicateItemIds', () => {
      const nuCard = makeCard({ id: 'card-nu', name: 'Nubank' });
      const snapshot = makeSnapshot({
        duplicateItemIds: ['22222222-2222-4222-8222-222222222222'],
        accounts: [
          ...makeSnapshot().accounts,
          {
            id: 'acc-inter-dup',
            itemId: '22222222-2222-4222-8222-222222222222',
            inferredBankName: 'Inter',
            type: 'CREDIT',
            name: 'Cartão Inter Duplicado',
            balance: 999,
            currencyCode: 'BRL',
          },
        ],
      });

      const rows = buildCardReconciliationRows({
        snapshot,
        cardBreakdowns: [makeBreakdown(nuCard, 1450.25, 10000)],
        limitsByCardId: { 'card-nu': 10000 },
      });

      expect(rows).toHaveLength(1);
      expect(rows[0].account.id).toBe('acc-nu-card');
      expect(rows[0].matchedCard?.id).toBe('card-nu');
      expect(rows[0].hasDrift).toBe(false);
      expect(rows[0].drift).toBe(0);
      expect(rows[0].limitDiffers).toBe(true);
      expect(rows[0].dueDayDiffers).toBe(true);
      expect(rows[0].closingDayDiffers).toBe(true);
      expect(rows[0].canSyncConfig).toBe(true);
      expect(rows[0].pluggyClosingDay).toBe(3);
      expect(rows[0].pluggyDueDay).toBe(10);
      expect(rows[0].utilizationPercent).toBe(20);
      expect(rows[0].brandLevelLabel).toBe('Mastercard · Black');
    });

    it('prevents two Pluggy accounts from colliding onto the same Prumo card', () => {
      const nuCard = makeCard({ id: 'card-nu', name: 'Nubank' });
      const snapshot = makeSnapshot({
        accounts: [
          {
            id: 'acc-nu-1',
            itemId: '11111111-1111-4111-8111-111111111111',
            inferredBankName: 'Nubank',
            type: 'CREDIT',
            name: 'Nubank Gold',
            balance: 400,
            currencyCode: 'BRL',
          },
          {
            id: 'acc-nu-2',
            itemId: '11111111-1111-4111-8111-111111111111',
            inferredBankName: 'Nubank',
            type: 'CREDIT',
            name: 'Nubank Platinum',
            balance: 200,
            currencyCode: 'BRL',
          },
        ],
      });

      const rows = buildCardReconciliationRows({
        snapshot,
        cardBreakdowns: [makeBreakdown(nuCard, 400)],
        limitsByCardId: {},
      });

      expect(rows[0].matchedCard?.id).toBe('card-nu');
      expect(rows[1].matchedCard).toBeNull();
      expect(rows[1].drift).toBeNull();
      expect(rows[1].canSyncConfig).toBe(false);
    });

    it('does not falsely match an unrelated second Pluggy card onto another bank card', () => {
      const nuCard = makeCard({ id: 'card-nu', name: 'Nubank' });
      const interCard = makeCard({ id: 'card-inter', name: 'Inter' });
      const snapshot = makeSnapshot({
        accounts: [
          {
            id: 'acc-nu',
            itemId: '11111111-1111-4111-8111-111111111111',
            inferredBankName: 'Nubank',
            type: 'CREDIT',
            name: 'Nubank',
            balance: 100,
            currencyCode: 'BRL',
          },
          {
            id: 'acc-c6',
            itemId: '22222222-2222-4222-8222-222222222222',
            inferredBankName: 'C6 Bank',
            type: 'CREDIT',
            name: 'C6 Carbon',
            balance: 500,
            currencyCode: 'BRL',
          },
        ],
      });

      const rows = buildCardReconciliationRows({
        snapshot,
        cardBreakdowns: [makeBreakdown(nuCard, 100), makeBreakdown(interCard, 0)],
        limitsByCardId: {},
      });

      expect(rows[0].matchedCard?.id).toBe('card-nu');
      expect(rows[1].matchedCard).toBeNull();
    });

    it('computes integer-cent drift and overpaid state accurately', () => {
      const nuCard = makeCard({ id: 'card-nu', name: 'Nubank', closingDay: 3, dueDay: 10 });
      const snapshot = makeSnapshot({
        accounts: [
          {
            id: 'acc-nu',
            itemId: '11111111-1111-4111-8111-111111111111',
            inferredBankName: 'Nubank',
            type: 'CREDIT',
            name: 'Nubank',
            balance: -120.3,
            currencyCode: 'BRL',
          },
        ],
      });

      const rows = buildCardReconciliationRows({
        snapshot,
        cardBreakdowns: [makeBreakdown(nuCard, 0.1)],
        limitsByCardId: {},
      });

      expect(rows[0].isOverpaid).toBe(true);
      expect(rows[0].pluggyBalance).toBe(120.3);
      expect(rows[0].prumoBalance).toBe(0.1);
      expect(rows[0].drift).toBe(120.2);
      expect(rows[0].driftCents).toBe(12020);
      expect(rows[0].hasDrift).toBe(true);
    });
  });

  describe('buildCardSyncPayload', () => {
    it('builds updated card config without mutating input limits or other cards', () => {
      const nuCard = makeCard({ id: 'card-nu', name: 'Nubank', closingDay: 5, dueDay: 12 });
      const rows = buildCardReconciliationRows({
        snapshot: makeSnapshot(),
        cardBreakdowns: [makeBreakdown(nuCard, 1450.25, 10000)],
        limitsByCardId: { 'card-nu': 10000, 'card-other': 7500 },
      });
      const existingLimits = { 'card-nu': 10000, 'card-other': 7500 };

      const payload = buildCardSyncPayload(rows[0], existingLimits);

      expect(payload.changed).toBe(true);
      expect(payload.cardId).toBe('card-nu');
      expect(payload.nextClosingDay).toBe(3);
      expect(payload.nextDueDay).toBe(10);
      expect(payload.nextLimitsMap).toEqual({
        'card-nu': 12000,
        'card-other': 7500,
      });
      expect(existingLimits['card-nu']).toBe(10000);
    });

    it('returns changed false when card already matches Pluggy config', () => {
      const nuCard = makeCard({ id: 'card-nu', name: 'Nubank', closingDay: 3, dueDay: 10 });
      const rows = buildCardReconciliationRows({
        snapshot: makeSnapshot(),
        cardBreakdowns: [makeBreakdown(nuCard, 1450.25, 12000)],
        limitsByCardId: { 'card-nu': 12000 },
      });

      const payload = buildCardSyncPayload(rows[0], { 'card-nu': 12000 });
      expect(payload.changed).toBe(false);
    });
  });

  describe('buildRefreshedAccountsSnapshot', () => {
    it('preserves inferredBankName, nickname, and duplicateItemIds from previous snapshot', () => {
      const prev = makeSnapshot({
        duplicateItemIds: ['22222222-2222-4222-8222-222222222222'],
      });

      const refreshed = buildRefreshedAccountsSnapshot(
        {
          syncedAt: '2027-01-01T18:00:00.000Z',
          items: [
            {
              id: '11111111-1111-4111-8111-111111111111',
              status: 'UPDATED',
              connector: { id: 212, name: 'Nu Pagamentos' },
            },
            {
              id: '22222222-2222-4222-8222-222222222222',
              status: 'UPDATED',
              connector: { id: 601, name: 'Banco Inter' },
            },
            {
              id: '33333333-3333-4333-8333-333333333333',
              status: 'UPDATED',
              connector: { id: 341, name: 'Itaú' },
            },
          ],
          accounts: [
            {
              id: 'acc-nu-card',
              itemId: '11111111-1111-4111-8111-111111111111',
              type: 'CREDIT',
              name: 'Cartão Nu',
              balance: 2000,
              creditData: { creditLimit: 12000, availableCreditLimit: 10000 },
            },
            {
              id: 'acc-inter-dup',
              itemId: '22222222-2222-4222-8222-222222222222',
              type: 'CREDIT',
              name: 'Cartão Inter',
              balance: 5000,
              creditData: { creditLimit: 8000, availableCreditLimit: 3000 },
            },
            {
              id: 'acc-itau-bank',
              itemId: '33333333-3333-4333-8333-333333333333',
              type: 'BANK',
              name: 'Conta Itaú',
              balance: 1500.5,
            },
          ],
        },
        prev,
      );

      expect(refreshed.version).toBe(1);
      expect(refreshed.items[0].nickname).toBe('Meu Nubank');
      expect(refreshed.items[0].inferredBankName).toBe('Nubank');
      expect(refreshed.items[2].inferredBankName).toBe('Itaú');
      expect(refreshed.duplicateItemIds).toEqual(['22222222-2222-4222-8222-222222222222']);
      expect(refreshed.totalBankBalance).toBe(1500.5);
      expect(refreshed.totalCreditBalance).toBe(2000);
      expect(refreshed.totalCreditLimit).toBe(12000);
      expect(refreshed.totalAvailableCreditLimit).toBe(10000);
    });
  });

  describe('translations parity', () => {
    it('maintains PT/EN key parity for pluggy_card.* with no em dashes', () => {
      const ptKeys = Object.keys(translations.pt)
        .filter((k) => k.startsWith('pluggy_card.'))
        .sort();
      const enKeys = Object.keys(translations.en)
        .filter((k) => k.startsWith('pluggy_card.'))
        .sort();

      expect(ptKeys.length).toBeGreaterThan(20);
      expect(ptKeys).toEqual(enKeys);

      for (const key of ptKeys) {
        const ptVal = translations.pt[key as keyof typeof translations.pt];
        const enVal = translations.en[key as keyof typeof translations.en];
        expect(ptVal.trim().length).toBeGreaterThan(0);
        expect(enVal.trim().length).toBeGreaterThan(0);
        expect(ptVal).not.toContain('—');
        expect(enVal).not.toContain('—');
      }
    });
  });
});
