import { describe, expect, it } from 'vitest';
import type { CreditCard, Transaction } from '../db/db';
import {
  OPENING_BALANCE_ANCHOR_DESC,
  computeBankParityAudit,
  planPluggyCreditCardSync,
} from './pluggyParity';
import type {
  PluggyAccountsSnapshotAccountV1,
  PluggyAccountsSnapshotV1,
} from './pluggySmart';

function makeTx(overrides: Partial<Transaction>): Transaction {
  return {
    id: overrides.id ?? 'tx-1',
    userId: overrides.userId ?? 'u1',
    amount: overrides.amount ?? 100,
    type: overrides.type ?? 'daily',
    date: overrides.date ?? '2026-12-01T12:00:00.000Z',
    description: overrides.description ?? 'Test',
    tagId: overrides.tagId ?? '',
    cardId: overrides.cardId ?? null,
    isRecurring: overrides.isRecurring ?? false,
    recurringFrequency: overrides.recurringFrequency,
    recurringIndefinite: overrides.recurringIndefinite,
    recurringCount: overrides.recurringCount,
    installmentGroupId: overrides.installmentGroupId ?? null,
    installmentIndex: overrides.installmentIndex ?? null,
    installmentTotal: overrides.installmentTotal ?? null,
    updatedAt: overrides.updatedAt ?? '2026-12-01T12:00:00.000Z',
    deletedAt: overrides.deletedAt ?? null,
  };
}

const sampleAccounts: PluggyAccountsSnapshotAccountV1[] = [
  {
    id: 'acc-mp-bank',
    itemId: 'item-mp',
    inferredBankName: 'Mercado Pago',
    type: 'BANK',
    number: '7530717891-6',
    name: 'Mercado Pago',
    balance: 12.09,
    currencyCode: 'BRL',
  },
  {
    id: 'acc-mp-cc-active',
    itemId: 'item-mp',
    inferredBankName: 'Mercado Pago',
    type: 'CREDIT',
    number: '5833',
    name: 'Mercado Pago',
    balance: 2100,
    currencyCode: 'BRL',
    creditData: {
      brand: 'VISA',
      balanceDueDate: '2026-12-04',
      creditLimit: 2100,
    },
  },
  {
    id: 'acc-mp-cc-inactive',
    itemId: 'item-mp',
    inferredBankName: 'Mercado Pago',
    type: 'CREDIT',
    number: '5833',
    name: 'Mercado Pago',
    balance: 0,
    currencyCode: 'BRL',
    creditData: {
      brand: 'VISA',
      balanceDueDate: '2026-03-09',
      creditLimit: 700,
    },
  },
  {
    id: 'acc-nu-bank',
    itemId: 'item-nu',
    inferredBankName: 'Nubank',
    type: 'BANK',
    number: '07941744-0',
    name: 'Nu Pagamentos S.A.',
    balance: 8501.6,
    currencyCode: 'BRL',
  },
  {
    id: 'acc-nu-cc',
    itemId: 'item-nu',
    inferredBankName: 'Nubank',
    type: 'CREDIT',
    number: '5053',
    name: 'croma-platinum',
    balance: 3095.64,
    currencyCode: 'BRL',
    creditData: {
      level: 'PLATINUM',
      brand: 'MASTERCARD',
      balanceDueDate: '2026-12-28',
      creditLimit: 5950,
    },
  },
  {
    id: 'acc-st-bank',
    itemId: 'item-st',
    inferredBankName: 'Santander',
    type: 'BANK',
    number: '00001091898-7',
    name: 'Banco Santander',
    balance: 0,
    currencyCode: 'BRL',
  },
  {
    id: 'acc-st-cc',
    itemId: 'item-st',
    inferredBankName: 'Santander',
    type: 'CREDIT',
    number: '4587',
    name: 'SANTANDER SX VISA',
    balance: 3049.01,
    currencyCode: 'BRL',
    creditData: {
      level: 'GOLD',
      brand: 'VISA',
      balanceDueDate: '2027-01-01',
      creditLimit: 9150,
    },
  },
];

const snapshot: PluggyAccountsSnapshotV1 = {
  version: 1,
  syncedAt: '2027-01-02T01:50:45.168Z',
  items: [],
  accounts: sampleAccounts,
  duplicateItemIds: [],
  totalBankBalance: 8513.69,
  totalCreditBalance: 8244.65,
  totalCreditLimit: 17900,
  totalAvailableCreditLimit: 7925.35,
};

describe('pluggyParity', () => {
  it('plans only active unique credit cards and skips zero-balance duplicate last4 card', () => {
    const missing = planPluggyCreditCardSync(sampleAccounts, []);
    expect(missing).toHaveLength(3);
    expect(missing.map((m) => m.name)).toEqual([
      'Mercado Pago Visa ••••5833',
      'Nubank Platinum ••••5053',
      'Santander SX Visa ••••4587',
    ]);
    expect(missing.find((m) => m.last4 === '5053')).toMatchObject({
      dueDay: 28,
      closingDay: 21,
      color: '#8A05BE',
      creditLimit: 5950,
    });
    expect(missing.find((m) => m.last4 === '4587')).toMatchObject({
      dueDay: 1,
      closingDay: 22,
      color: '#EC0000',
      creditLimit: 9150,
    });

    const existingCards: CreditCard[] = [
      { id: 'c-nu', name: 'Nubank Platinum ••••5053', closingDay: 21, dueDay: 28, color: '#8A05BE' },
    ];
    const remaining = planPluggyCreditCardSync(sampleAccounts, existingCards);
    expect(remaining).toHaveLength(2);
    expect(remaining.some((m) => m.last4 === '5053')).toBe(false);
  });

  it('audits real bank cash vs Prumo ledger, detects raw Pix labels, false-positive recurring, and exact anchor', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'tx-salary',
        type: 'income',
        amount: 5000,
        date: '2026-11-25T12:00:00.000Z',
        description: 'Salário',
      }),
      makeTx({
        id: 'tx-enel',
        type: 'expense',
        amount: 308.15,
        date: '2026-11-30T12:00:00.000Z',
        description:
          'Transferência enviada pelo Pix|ELETROPAULO METROPOLITANA ELETRICIDADE DE SAO PAULO S A',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
      makeTx({
        id: 'tx-atacadao',
        type: 'daily',
        amount: 9.4,
        date: '2026-12-31T12:00:00.000Z',
        description: 'Compra no débito|ATACADAO 656 AS',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
      makeTx({
        id: 'tx-cc',
        type: 'credit',
        amount: 100,
        date: '2026-12-15T12:00:00.000Z',
        description: 'Uber *One Membership U',
        cardId: null,
      }),
    ];

    const audit = computeBankParityAudit({
      snapshot,
      transactions: txs,
      creditCards: [],
      todayKey: '2027-01-01',
    });

    expect(audit).not.toBeNull();
    expect(audit!.bankCashCents).toBe(851369);
    expect(audit!.creditOwedCents).toBe(824465);
    expect(audit!.netLiquidCents).toBe(26904);
    expect(audit!.descriptionCleanups.find((d) => d.id === 'tx-enel')?.after).toBe(
      'Enel (Eletropaulo)',
    );
    expect(audit!.falsePositiveRecurring.map((fp) => fp.id)).toEqual(['tx-atacadao']);
    expect(audit!.missingCreditCards).toHaveLength(3);
    expect(audit!.unlinkedCreditTxCount).toBe(1);
    expect(audit!.isAligned).toBe(false);
    expect(audit!.openingBalanceAnchor).toMatchObject({
      existingAnchorId: null,
      anchorDateYmd: '2026-11-24',
      description: OPENING_BALANCE_ANCHOR_DESC,
    });

    // Apply anchor + remove false-positive recurring -> verify exact R$ 0,00 parity
    const anchor = audit!.openingBalanceAnchor!;
    const reconciledTxs: Transaction[] = [
      ...txs.map((t) =>
        t.id === 'tx-atacadao'
          ? { ...t, isRecurring: false, recurringFrequency: undefined, recurringCount: undefined }
          : t,
      ),
      makeTx({
        id: 'anchor-1',
        type: anchor.type,
        amount: anchor.amountCents / 100,
        date: `${anchor.anchorDateYmd}T12:00:00.000Z`,
        description: anchor.description,
      }),
    ];

    const afterAudit = computeBankParityAudit({
      snapshot,
      transactions: reconciledTxs,
      creditCards: [],
      todayKey: '2027-01-01',
    });
    expect(afterAudit!.driftCents).toBe(0);
    expect(afterAudit!.isAligned).toBe(true);
    expect(afterAudit!.falsePositiveRecurring).toHaveLength(0);
  });

  it('flags already-imported daily/expense credit card bill payments as duplicateBillPayments and excludes them from parity anchor', () => {
    const snapshot: PluggyAccountsSnapshotV1 = {
      version: 1,
      syncedAt: '2027-01-02T12:00:00.000Z',
      duplicateItemIds: [],
      items: [],
      totalBankBalance: 1000,
      totalCreditBalance: 0,
      totalCreditLimit: 0,
      totalAvailableCreditLimit: 0,
      accounts: [
        {
          id: 'acc-bank',
          itemId: 'item-nu',
          inferredBankName: 'Nubank',
          name: 'Conta Nu',
          type: 'BANK',
          balance: 1000,
          currencyCode: 'BRL',
        },
      ],
    };
    const txs: Transaction[] = [
      makeTx({
        id: 'tx-cc-purchase',
        type: 'credit',
        amount: 600,
        date: '2026-12-05T12:00:00.000Z',
        description: 'Supermercado',
        cardId: 'card-nu',
      }),
      makeTx({
        id: 'tx-dup-bill',
        type: 'daily',
        amount: 600,
        date: '2026-12-28T12:00:00.000Z',
        description: 'Pagamento de fatura Nubank',
      }),
    ];

    const audit = computeBankParityAudit({
      snapshot,
      transactions: txs,
      creditCards: [{ id: 'card-nu', name: 'Nubank', closingDay: 10, dueDay: 20, color: '#820AD1' }],
      todayKey: '2027-01-02',
    });

    expect(audit!.duplicateBillPayments).toHaveLength(1);
    expect(audit!.duplicateBillPayments[0]?.id).toBe('tx-dup-bill');
    // Removing tx-dup-bill leaves only tx-cc-purchase (-600), so anchor needs +1600 (not +2200!) to reach +1000
    expect(audit!.openingBalanceAnchor?.amountCents).toBe(160000);
    expect(audit!.hasAnyAction).toBe(true);
  });

  it('flags corporate card-issuer daily rows as duplicateBillPayments while leaving Drive Itaquaquecetuba alone', () => {
    const snapshot: PluggyAccountsSnapshotV1 = {
      version: 1,
      syncedAt: '2027-01-02T12:00:00.000Z',
      duplicateItemIds: [],
      items: [],
      totalBankBalance: 2000,
      totalCreditBalance: 0,
      totalCreditLimit: 0,
      totalAvailableCreditLimit: 0,
      accounts: [
        {
          id: 'bank-1',
          itemId: 'item-1',
          inferredBankName: 'Nubank',
          name: 'Conta Principal',
          type: 'BANK',
          balance: 2000,
          currencyCode: 'BRL',
        },
      ],
    };

    const txs: Transaction[] = [
      makeTx({
        id: 'tx-mp',
        type: 'daily',
        amount: 229.2,
        date: '2027-01-02T12:00:00.000Z',
        description: 'Mercado Pago Instituicao de Paga...',
      }),
      makeTx({
        id: 'tx-nu',
        type: 'daily',
        amount: 72.74,
        date: '2027-01-02T12:00:00.000Z',
        description: 'Nu Pagamentos Sa Instituicao de...',
      }),
      makeTx({
        id: 'tx-santander',
        type: 'daily',
        amount: 1287.86,
        date: '2027-01-02T12:00:00.000Z',
        description: 'Banco Santander (Brasil)',
      }),
      makeTx({
        id: 'tx-drive',
        type: 'daily',
        amount: 75.5,
        date: '2027-01-02T12:00:00.000Z',
        description: 'Drive Itaquaquecetuba',
      }),
    ];

    const audit = computeBankParityAudit({
      snapshot,
      transactions: txs,
      creditCards: [],
      todayKey: '2027-01-02',
    });

    expect(audit!.duplicateBillPayments.map((d) => d.id)).toEqual([
      'tx-mp',
      'tx-nu',
      'tx-santander',
    ]);
    // Only Drive Itaquaquecetuba (-75.50) remains, so anchor needs +2075.50 to reach +2000.00
    expect(audit!.openingBalanceAnchor?.amountCents).toBe(207550);
    expect(audit!.hasAnyAction).toBe(true);
  });
});
