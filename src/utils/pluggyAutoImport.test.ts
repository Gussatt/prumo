import { describe, expect, it } from 'vitest';
import { buildPluggyBatchPreview, buildPluggyCommitPayload } from './pluggyAutoImport';
import type { PluggyAccountSummary } from './pluggyPassport';

const bankAccount: PluggyAccountSummary = {
  id: 'acc-bank-1',
  itemId: '11111111-1111-4111-8111-111111111111',
  type: 'BANK',
  name: 'Nubank Conta',
  balance: 1500,
};

const creditAccount: PluggyAccountSummary = {
  id: 'acc-credit-1',
  itemId: '11111111-1111-4111-8111-111111111111',
  type: 'CREDIT',
  name: 'Nubank Cartão',
  balance: 800,
};

describe('pluggyAutoImport', () => {
  it('selects new debit, pending, and credit installment transactions while shielding bill payments', () => {
    const preview = buildPluggyBatchPreview({
      bundles: [
        {
          account: bankAccount,
          bankName: 'Nubank',
          cardId: null,
          truncated: false,
          transactions: [
            {
              id: 'tx-debit-1',
              accountId: bankAccount.id,
              description: 'Padaria Central',
              amount: -28.5,
              date: '2026-12-20T12:00:00.000Z',
              type: 'DEBIT',
              status: 'PENDING',
            },
            {
              id: 'tx-bill-1',
              accountId: bankAccount.id,
              description: 'Pagamento de fatura Nubank',
              amount: -800,
              date: '2026-12-21T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
              operationType: 'PAGAMENTO_FATURA',
            },
          ],
        },
        {
          account: creditAccount,
          bankName: 'Nubank',
          cardId: 'card-nu',
          truncated: false,
          transactions: [
            {
              id: 'tx-inst-1',
              accountId: creditAccount.id,
              description: 'Notebook Loja X',
              amount: 250,
              date: '2026-12-22T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
              creditCardMetadata: {
                installmentNumber: 1,
                totalInstallments: 4,
              },
            },
          ],
        },
      ],
      existingTransactions: [],
      tags: [],
      tagKeywords: [],
      creditCards: [{ id: 'card-nu', name: 'Nubank', color: '#820AD1' }],
      knownRefs: {},
      includePending: true,
      defaultOutflowType: 'daily',
    });

    const selected = preview.items.filter((row) => row.selected);
    expect(selected).toHaveLength(2);
    expect(preview.items.find((r) => r.isBillPayment)?.selected).toBe(false);

    const payload = buildPluggyCommitPayload(selected, []);
    const debitRow = payload.find((r) => r.type === 'daily');
    const creditRow = payload.find((r) => r.type === 'credit');
    expect(debitRow?.amount).toBe(28.5);
    expect(creditRow?.cardId).toBe('card-nu');
    expect(creditRow?.installmentIndex).toBe(1);
    expect(creditRow?.installmentTotal).toBe(4);
    expect(creditRow?.projectedFutureRows).toHaveLength(3);
  });

  it('produces zero selected rows when all external IDs are already imported', () => {
    const preview = buildPluggyBatchPreview({
      bundles: [
        {
          account: bankAccount,
          bankName: 'Nubank',
          cardId: null,
          truncated: false,
          transactions: [
            {
              id: 'tx-debit-1',
              accountId: bankAccount.id,
              description: 'Padaria Central',
              amount: -28.5,
              date: '2026-12-20T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
            },
          ],
        },
      ],
      existingTransactions: [
        {
          id: 'existing-local-id',
          amount: 28.5,
          type: 'daily',
          date: '2026-12-20T12:00:00.000Z',
          description: 'Padaria Central',
          tagId: '',
          isRecurring: false,
        },
      ],
      tags: [],
      tagKeywords: [],
      creditCards: [],
      knownRefs: { 'pluggy:tx-debit-1': 'existing-local-id' },
      includePending: true,
      defaultOutflowType: 'daily',
    });

    expect(preview.items).toHaveLength(1);
    expect(preview.items[0]?.isDuplicate).toBe(true);
    expect(preview.items.filter((row) => row.selected)).toHaveLength(0);
  });

  it('auto-promotes water/electricity bills to expense and flags only the newest occurrence as recurring', () => {
    const preview = buildPluggyBatchPreview({
      bundles: [
        {
          account: bankAccount,
          bankName: 'Nubank',
          cardId: null,
          truncated: false,
          transactions: [
            {
              id: 'sabesp-oct',
              accountId: bankAccount.id,
              description: 'DEB AUT SABESP 10/2026',
              amount: -84.2,
              date: '2026-10-15T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
            },
            {
              id: 'sabesp-nov',
              accountId: bankAccount.id,
              description: 'PAGTO BOLETO SABESP 11/2026',
              amount: -112.5,
              date: '2026-11-15T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
            },
            {
              id: 'gym-oct',
              accountId: bankAccount.id,
              description: 'Academia Bairro',
              amount: -139.9,
              date: '2026-10-05T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
            },
            {
              id: 'gym-nov',
              accountId: bankAccount.id,
              description: 'Academia Bairro',
              amount: -139.9,
              date: '2026-11-05T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
            },
          ],
        },
      ],
      existingTransactions: [],
      tags: [],
      tagKeywords: [],
      creditCards: [],
      knownRefs: {},
      includePending: true,
      defaultOutflowType: 'daily',
    });

    const sabespRows = preview.items.filter((r) => r.detectedBillMerchantKey === 'sabesp');
    expect(sabespRows).toHaveLength(2);
    expect(sabespRows.every((r) => r.type === 'expense')).toBe(true);
    expect(sabespRows.every((r) => r.detectedBillCategory === 'water')).toBe(true);
    // Only the newest row gets autoMarkRecurring = true
    expect(sabespRows.find((r) => r.dateYmd === '2026-11-15')?.autoMarkRecurring).toBe(true);
    expect(sabespRows.find((r) => r.dateYmd === '2026-10-15')?.autoMarkRecurring).toBe(false);

    const gymRows = preview.items.filter((r) => r.detectedBillMerchantKey === 'academia bairro');
    expect(gymRows.find((r) => r.dateYmd === '2026-11-05')?.autoMarkRecurring).toBe(true);
    expect(gymRows.find((r) => r.dateYmd === '2026-10-05')?.autoMarkRecurring).toBe(false);

    const payload = buildPluggyCommitPayload(preview.items.filter((r) => r.selected), []);
    expect(payload.filter((r) => r.isRecurring)).toHaveLength(2);
  });

  it('sets rollover cap and inherits tagId when a newer real utility bill arrives', () => {
    const preview = buildPluggyBatchPreview({
      bundles: [
        {
          account: bankAccount,
          bankName: 'Nubank',
          cardId: null,
          truncated: false,
          transactions: [
            {
              id: 'enel-nov',
              accountId: bankAccount.id,
              description: 'DEB AUT ENEL SP 11/2026',
              amount: -210.4,
              date: '2026-11-12T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
            },
          ],
        },
      ],
      existingTransactions: [
        {
          id: 'old-enel-rule',
          userId: 'u1',
          amount: 175.0,
          type: 'expense',
          date: '2026-09-12T12:00:00.000Z',
          description: 'Enel Energia',
          tagId: 'tag-utilities',
          cardId: null,
          isRecurring: true,
          recurringFrequency: 'monthly',
          recurringIndefinite: true,
          updatedAt: '2026-09-12T12:00:00.000Z',
          deletedAt: null,
        },
      ],
      tags: [{ id: 'tag-utilities', name: 'Casa', color: '#0284C7' }],
      tagKeywords: [],
      creditCards: [],
      knownRefs: {},
      includePending: true,
      defaultOutflowType: 'daily',
    });

    expect(preview.items).toHaveLength(1);
    expect(preview.items[0]).toMatchObject({
      detectedBillCategory: 'electricity',
      autoMarkRecurring: true,
      rolloverSourceId: 'old-enel-rule',
      rolloverCapCount: 2,
    });

    const payload = buildPluggyCommitPayload(preview.items, [
      {
        id: 'old-enel-rule',
        userId: 'u1',
        amount: 175.0,
        type: 'expense',
        date: '2026-09-12T12:00:00.000Z',
        description: 'Enel Energia',
        tagId: 'tag-utilities',
        cardId: null,
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
        updatedAt: '2026-09-12T12:00:00.000Z',
        deletedAt: null,
      },
    ]);
    expect(payload[0]).toMatchObject({
      isRecurring: true,
      recurringFrequency: 'monthly',
      recurringIndefinite: true,
      tagId: 'tag-utilities',
      rolloverRecurringSourceId: 'old-enel-rule',
      rolloverRecurringCapCount: 2,
    });
  });
});
