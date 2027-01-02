import { describe, expect, it } from 'vitest';
import { applyCreditCardCycles } from './creditCardCycle';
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

  it('prevents third-party mirror collisions, defaults RDB outflows to savings, and keeps Cofrinho reserve moves unshielded', () => {
    const preview = buildPluggyBatchPreview({
      bundles: [
        {
          account: { id: 'acc-st', itemId: 'it-st', type: 'BANK', name: 'Santander', balance: 0 },
          bankName: 'Santander',
          cardId: null,
          truncated: false,
          transactions: [
            {
              id: 'tx-care-plus',
              accountId: 'acc-st',
              description: 'PIX RECEBIDO CARE PLUS',
              amount: 1400,
              date: '2026-11-23T12:00:00.000Z',
              type: 'CREDIT',
              status: 'POSTED',
              category: 'Transfer - PIX',
              operationType: 'PIX',
            },
          ],
        },
        {
          account: { id: 'acc-nu', itemId: 'it-nu', type: 'BANK', name: 'Nubank', balance: 8500 },
          bankName: 'Nubank',
          cardId: null,
          truncated: false,
          transactions: [
            {
              id: 'tx-rdb-app',
              accountId: 'acc-nu',
              description: 'Aplicação RDB',
              amount: -3198,
              date: '2026-12-14T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
              category: 'Investments',
              operationType: 'APLICACAO_FINANCEIRA',
            },
            {
              id: 'tx-other-out',
              accountId: 'acc-nu',
              description: 'Transferência enviada pelo Pix|OUTRO BENEFICIARIO',
              amount: -1400,
              date: '2026-11-23T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
              category: 'Transfers',
              operationType: 'PIX',
            },
          ],
        },
        {
          account: { id: 'acc-mp', itemId: 'it-mp', type: 'BANK', name: 'Mercado Pago', balance: 12 },
          bankName: 'Mercado Pago',
          cardId: null,
          truncated: false,
          transactions: [
            {
              id: 'tx-mp-res',
              accountId: 'acc-mp',
              description: 'Dinheiro retirado Emergências',
              amount: 500,
              date: '2026-11-14T12:00:00.000Z',
              type: 'CREDIT',
              status: 'POSTED',
              category: 'Same person transfer',
              operationType: 'TRANSFERENCIA_SALDO_RESERVADO',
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

    const carePlus = preview.items.find((r) => r.externalId === 'pluggy:tx-care-plus');
    const otherOut = preview.items.find((r) => r.externalId === 'pluggy:tx-other-out');
    const rdbApp = preview.items.find((r) => r.externalId === 'pluggy:tx-rdb-app');
    const mpRes = preview.items.find((r) => r.externalId === 'pluggy:tx-mp-res');

    expect(carePlus?.isShielded).toBe(false);
    expect(carePlus?.selected).toBe(true);
    expect(otherOut?.isShielded).toBe(false);
    expect(rdbApp?.type).toBe('savings');
    expect(mpRes?.classification.isSamePersonTransfer).toBe(false);
    expect(mpRes?.classification.isYieldOrRedemption).toBe(true);
    expect(mpRes?.isShielded).toBe(false);
    expect(mpRes?.selected).toBe(true);
  });

  it('keeps credit card purchase dateYmd for applyCreditCardCycles (single shift, never double-shift), computes dueDateYmd, forces credit type, and skips bank-side bill payments', () => {
    const cards = [
      { id: 'card-nu', name: 'Nubank', color: '#820AD1', closingDay: 10, dueDay: 20 },
    ];
    const preview = buildPluggyBatchPreview({
      bundles: [
        {
          account: bankAccount,
          bankName: 'Nubank',
          cardId: null,
          truncated: false,
          transactions: [
            {
              id: 'tx-bank-today',
              accountId: bankAccount.id,
              description: 'Cafe Padaria',
              amount: -18,
              date: '2027-01-02T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
            },
            {
              id: 'tx-bank-cc-pay-cat',
              accountId: bankAccount.id,
              description: 'Pagamento efetuado',
              amount: -1500,
              date: '2027-01-20T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
              category: 'Credit card payment',
            },
            {
              id: 'tx-bank-cc-pay-desc',
              accountId: bankAccount.id,
              description: 'Fatura Nubank',
              amount: -800,
              date: '2027-01-20T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
            },
            {
              id: 'tx-bank-cc-pay-card',
              accountId: bankAccount.id,
              description: 'Pagamento de cartão de crédito',
              amount: -400,
              date: '2027-01-20T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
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
              id: 'tx-cc-before-close',
              accountId: creditAccount.id,
              description: 'Restaurante Antes',
              amount: 120,
              date: '2027-01-02T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
            },
            {
              id: 'tx-cc-on-close',
              accountId: creditAccount.id,
              description: 'Mercado No Fechamento',
              amount: 90,
              date: '2027-01-10T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
            },
            {
              id: 'tx-cc-after-close',
              accountId: creditAccount.id,
              description: 'Farmacia Depois',
              amount: 60,
              date: '2027-01-11T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
            },
            {
              id: 'tx-cc-bill-pay',
              accountId: creditAccount.id,
              description: 'Pagamento recebido',
              amount: -500,
              date: '2027-01-05T12:00:00.000Z',
              type: 'CREDIT',
              status: 'POSTED',
              operationType: 'PAGAMENTO_FATURA',
            },
          ],
        },
      ],
      existingTransactions: [],
      tags: [],
      tagKeywords: [],
      creditCards: cards,
      knownRefs: {},
      includePending: true,
      defaultOutflowType: 'daily',
    });

    const bankTx = preview.items.find((r) => r.externalId === 'pluggy:tx-bank-today');
    const bankPayCat = preview.items.find((r) => r.externalId === 'pluggy:tx-bank-cc-pay-cat');
    const bankPayDesc = preview.items.find((r) => r.externalId === 'pluggy:tx-bank-cc-pay-desc');
    const bankPayCard = preview.items.find((r) => r.externalId === 'pluggy:tx-bank-cc-pay-card');
    const beforeClose = preview.items.find((r) => r.externalId === 'pluggy:tx-cc-before-close');
    const onClose = preview.items.find((r) => r.externalId === 'pluggy:tx-cc-on-close');
    const afterClose = preview.items.find((r) => r.externalId === 'pluggy:tx-cc-after-close');
    const billPay = preview.items.find((r) => r.externalId === 'pluggy:tx-cc-bill-pay');

    // Bank debit stays daily on purchase date
    expect(bankTx?.type).toBe('daily');
    expect(bankTx?.dateYmd).toBe('2027-01-02');
    expect(bankTx?.dueDateYmd).toBeUndefined();

    // Bank-side credit card bill payments are flagged & deselected so they NEVER double-subtract
    for (const pay of [bankPayCat, bankPayDesc, bankPayCard, billPay]) {
      expect(pay?.isBillPayment).toBe(true);
      expect(pay?.selected).toBe(false);
    }

    // Credit card purchases stay type='credit' with purchase dateYmd and preview dueDateYmd
    expect(beforeClose?.type).toBe('credit');
    expect(beforeClose?.dateYmd).toBe('2027-01-02');
    expect(beforeClose?.dueDateYmd).toBe('2027-01-20');

    expect(onClose?.type).toBe('credit');
    expect(onClose?.dateYmd).toBe('2027-01-10');
    expect(onClose?.dueDateYmd).toBe('2027-01-20');

    expect(afterClose?.type).toBe('credit');
    expect(afterClose?.dateYmd).toBe('2027-01-11');
    expect(afterClose?.dueDateYmd).toBe('2027-02-20');

    // Verify applyCreditCardCycles shifts each purchase EXACTLY ONCE onto its due date
    const payload = buildPluggyCommitPayload(
      [beforeClose!, onClose!, afterClose!],
      [],
    );
    const ledgerTxs = payload.map((row, idx) => ({
      id: `imported-${idx}`,
      amount: row.amount,
      type: row.type,
      date: `${row.dateYmd}T12:00:00.000Z`,
      description: row.description,
      tagId: row.tagId ?? '',
      cardId: row.cardId,
      isRecurring: false,
    }));
    const shifted = applyCreditCardCycles(ledgerTxs, cards);
    expect(shifted.map((t) => t.date.slice(0, 10))).toEqual([
      '2027-01-20',
      '2027-01-20',
      '2027-02-20',
    ]);
  });

  it('computes dueDateYmd fallback from creditData and shifts dueDay=31 installments once via applyCreditCardCycles', () => {
    const wrapPreview = buildPluggyBatchPreview({
      bundles: [
        {
          account: {
            ...creditAccount,
            creditData: {
              balanceCloseDate: '2027-01-25',
              balanceDueDate: '2027-02-05',
            },
          },
          bankName: 'Nubank',
          cardId: 'card-wrap',
          truncated: false,
          transactions: [
            {
              id: 'tx-wrap-before',
              accountId: creditAccount.id,
              description: 'Streaming',
              amount: 45,
              date: '2027-01-15T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
            },
            {
              id: 'tx-wrap-after',
              accountId: creditAccount.id,
              description: 'Livro',
              amount: 80,
              date: '2027-01-26T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
            },
          ],
        },
      ],
      existingTransactions: [],
      tags: [],
      tagKeywords: [],
      creditCards: [{ id: 'card-wrap', name: 'Nubank', color: '#820AD1' }],
      knownRefs: {},
      includePending: true,
      defaultOutflowType: 'daily',
    });

    expect(
      wrapPreview.items.find((r) => r.externalId === 'pluggy:tx-wrap-before')?.dueDateYmd,
    ).toBe('2027-02-05');
    expect(
      wrapPreview.items.find((r) => r.externalId === 'pluggy:tx-wrap-after')?.dueDateYmd,
    ).toBe('2027-03-05');

    const day31Card = { id: 'card-31', name: 'Nubank', color: '#820AD1', closingDay: 20, dueDay: 31 };
    const day31Preview = buildPluggyBatchPreview({
      bundles: [
        {
          account: creditAccount,
          bankName: 'Nubank',
          cardId: 'card-31',
          truncated: false,
          transactions: [
            {
              id: 'tx-31-inst',
              accountId: creditAccount.id,
              description: 'Monitor Gamer',
              amount: 300,
              date: '2027-02-10T12:00:00.000Z',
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
      creditCards: [day31Card],
      knownRefs: {},
      includePending: true,
      defaultOutflowType: 'daily',
    });

    const payload31 = buildPluggyCommitPayload(day31Preview.items, []);
    const allInstallmentTxs = [
      {
        id: 'p1',
        amount: payload31[0].amount,
        type: payload31[0].type,
        date: `${payload31[0].dateYmd}T12:00:00.000Z`,
        description: payload31[0].description,
        tagId: '',
        cardId: payload31[0].cardId,
        isRecurring: false,
      },
      ...(payload31[0].projectedFutureRows ?? []).map((p, idx) => ({
        id: `p${idx + 2}`,
        amount: p.amount,
        type: 'credit' as const,
        date: `${p.dateYmd}T12:00:00.000Z`,
        description: p.description,
        tagId: '',
        cardId: payload31[0].cardId,
        isRecurring: false,
      })),
    ];

    const shiftedInstallments = applyCreditCardCycles(allInstallmentTxs, [day31Card]);
    expect(shiftedInstallments.map((t) => t.date.slice(0, 10))).toEqual([
      '2027-02-28',
      '2027-03-31',
      '2027-04-30',
      '2027-05-31',
    ]);
  });

  it('excludes bank-side corporate card-issuer bill payments while keeping Drive Itaquaquecetuba as selected daily', () => {
    const preview = buildPluggyBatchPreview({
      bundles: [
        {
          account: bankAccount,
          bankName: 'Nubank',
          cardId: null,
          truncated: false,
          transactions: [
            {
              id: 'tx-mp-bill',
              accountId: bankAccount.id,
              description: 'Mercado Pago Instituicao de Paga...',
              amount: -229.2,
              date: '2027-01-02T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
            },
            {
              id: 'tx-nu-bill',
              accountId: bankAccount.id,
              description: 'Nu Pagamentos Sa Instituicao de...',
              amount: -72.74,
              date: '2027-01-02T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
            },
            {
              id: 'tx-santander-bill',
              accountId: bankAccount.id,
              description: 'Banco Santander (Brasil)',
              amount: -1287.86,
              date: '2027-01-02T12:00:00.000Z',
              type: 'DEBIT',
              status: 'POSTED',
            },
            {
              id: 'tx-drive-itaqua',
              accountId: bankAccount.id,
              description: 'Drive Itaquaquecetuba',
              amount: -75.5,
              date: '2027-01-02T12:00:00.000Z',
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

    const byId = new Map(preview.items.map((item) => [item.externalId, item]));
    expect(byId.get('pluggy:tx-mp-bill')).toMatchObject({ isBillPayment: true, selected: false });
    expect(byId.get('pluggy:tx-nu-bill')).toMatchObject({ isBillPayment: true, selected: false });
    expect(byId.get('pluggy:tx-santander-bill')).toMatchObject({
      isBillPayment: true,
      selected: false,
    });
    expect(byId.get('pluggy:tx-drive-itaqua')).toMatchObject({
      isBillPayment: false,
      type: 'daily',
      selected: true,
    });
  });
});

