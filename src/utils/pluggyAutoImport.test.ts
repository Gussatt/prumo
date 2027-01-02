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

  it('promotes water and electricity bills to expense and marks only the latest occurrence as monthly recurring', () => {
    const preview = buildPluggyBatchPreview({
      bundles: [
        {
          account: bankAccount,
          bankName: 'Nubank',
          cardId: null,
          truncated: false,
          transactions: [
            {
              id: 'tx-enel-nov',
              accountId: bankAccount.id,
              description: 'ENEL DISTRIBUICAO SP',
              amount: -145.2,
              date: '2026-11-10T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
            },
            {
              id: 'tx-enel-dec',
              accountId: bankAccount.id,
              description: 'ENEL DISTRIBUICAO SP',
              amount: -198.4,
              date: '2026-12-10T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
            },
            {
              id: 'tx-sabesp-dec',
              accountId: bankAccount.id,
              description: 'SABESP AGUA',
              amount: -89.9,
              date: '2026-12-15T12:00:00.000Z',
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

    const selected = preview.items.filter((r) => r.selected);
    expect(selected).toHaveLength(3);
    expect(selected.every((r) => r.type === 'expense')).toBe(true);

    const payload = buildPluggyCommitPayload(selected, []);
    const decEnel = payload.find((r) => r.externalId === 'pluggy:tx-enel-dec');
    const novEnel = payload.find((r) => r.externalId === 'pluggy:tx-enel-nov');
    const decSabesp = payload.find((r) => r.externalId === 'pluggy:tx-sabesp-dec');

    expect(decEnel?.isRecurring).toBe(true);
    expect(decEnel?.recurringFrequency).toBe('monthly');
    expect(novEnel?.isRecurring).toBe(false);
    expect(decSabesp?.isRecurring).toBe(true);
    expect(preview.detectedRecurringBills.some((b) => b.category === 'electricity')).toBe(true);
    expect(preview.detectedRecurringBills.some((b) => b.category === 'water')).toBe(true);
  });
});
