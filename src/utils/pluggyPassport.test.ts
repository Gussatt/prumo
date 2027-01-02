import { describe, expect, it } from 'vitest';
import {
  buildPluggyExternalIds,
  computePluggyDateRange,
  extractPluggyTransactionDateYmd,
  getConsentDaysRemaining,
  isPluggyBillPayment,
  isValidPluggyUuid,
  mapPluggyTransactionsToStatementResult,
  normalizePluggyItemIds,
  parseStoredPluggyItems,
  serializeStoredPluggyItems,
  suggestCreditCardForPluggyAccount,
} from './pluggyPassport';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';
const UUID_4 = '44444444-4444-4444-8444-444444444444';
const UUID_5 = '55555555-5555-4555-8555-555555555555';
const UUID_6 = '66666666-6666-4666-8666-666666666666';

describe('pluggyPassport validators and storage helpers', () => {
  it('validates Pluggy UUIDs strictly', () => {
    expect(isValidPluggyUuid(UUID_1)).toBe(true);
    expect(isValidPluggyUuid(`  ${UUID_2.toUpperCase()}  `)).toBe(true);
    expect(isValidPluggyUuid('not-a-uuid')).toBe(false);
    expect(isValidPluggyUuid('')).toBe(false);
  });

  it('dedupes, lowercases, and caps itemIds at 5', () => {
    const out = normalizePluggyItemIds([
      UUID_1.toUpperCase(),
      'invalid',
      UUID_1,
      UUID_2,
      UUID_3,
      UUID_4,
      UUID_5,
      UUID_6,
    ]);
    expect(out).toEqual([UUID_1, UUID_2, UUID_3, UUID_4, UUID_5]);
  });

  it('round-trips stored Pluggy items safely and drops invalid JSON', () => {
    expect(parseStoredPluggyItems('{broken')).toEqual([]);
    const raw = serializeStoredPluggyItems([
      { itemId: UUID_1.toUpperCase(), nickname: '  Nubank  ' },
      { itemId: UUID_1, nickname: 'dup' },
      { itemId: 'bad' },
      { itemId: UUID_2 },
    ]);
    expect(parseStoredPluggyItems(raw)).toEqual([
      { itemId: UUID_1, nickname: 'Nubank' },
      { itemId: UUID_2 },
    ]);
  });
});

describe('pluggyPassport date helpers', () => {
  it('computes inclusive date range in local time', () => {
    const ref = new Date(2027, 0, 10, 12, 0, 0);
    expect(computePluggyDateRange(7, ref)).toEqual({
      dateFrom: '2027-01-04',
      dateTo: '2027-01-10',
    });
    expect(computePluggyDateRange(30, ref)).toEqual({
      dateFrom: '2026-12-12',
      dateTo: '2027-01-10',
    });
  });

  it('keeps midnight-UTC and date-only strings intact while shifting non-midnight UTC to BRT', () => {
    expect(extractPluggyTransactionDateYmd('2026-12-29')).toBe('2026-12-29');
    expect(extractPluggyTransactionDateYmd('2026-12-29T00:00:00.000Z')).toBe('2026-12-29');
    expect(extractPluggyTransactionDateYmd('2027-01-01T01:30:00.000Z')).toBe('2026-12-31');
    expect(extractPluggyTransactionDateYmd('2027-01-01T14:00:00.000Z')).toBe('2027-01-01');
    expect(extractPluggyTransactionDateYmd('invalid')).toBe('');
  });

  it('computes consent days remaining', () => {
    const ref = new Date('2027-01-01T12:00:00.000Z');
    expect(getConsentDaysRemaining('2027-01-11T12:00:00.000Z', ref)).toBe(10);
    expect(getConsentDaysRemaining('2026-12-30T12:00:00.000Z', ref)).toBe(-2);
    expect(getConsentDaysRemaining(null, ref)).toBeNull();
  });
});

describe('pluggyPassport transaction mapper', () => {
  it('prefers Open Finance providerId for stable dedupe', () => {
    expect(buildPluggyExternalIds({ id: 'tx-1', providerId: 'of-abc' })).toEqual({
      primaryExternalId: 'pluggy:of-abc',
      fallbackExternalId: 'pluggy:tx-1',
    });
    expect(buildPluggyExternalIds({ id: 'tx-2', providerId: null })).toEqual({
      primaryExternalId: 'pluggy:tx-2',
      fallbackExternalId: 'pluggy:tx-2',
    });
  });

  it('detects bill payments via operationType and description', () => {
    expect(
      isPluggyBillPayment({
        id: '1',
        accountId: 'a1',
        description: 'Transf',
        amount: 100,
        date: '2026-12-20',
        operationType: 'PAGAMENTO_FATURA',
      }),
    ).toBe(true);
    expect(
      isPluggyBillPayment({
        id: '2',
        accountId: 'a1',
        description: 'Pagamento de fatura Nubank',
        amount: 100,
        date: '2026-12-20',
      }),
    ).toBe(true);
  });

  it('maps BANK account transactions, respects includePending, and skips zero amounts', () => {
    const mapped = mapPluggyTransactionsToStatementResult(
      { id: 'acc-1', type: 'BANK', name: 'Conta Corrente', marketingName: 'Nubank' },
      [
        {
          id: 'tx-1',
          accountId: 'acc-1',
          description: 'Uber Viagem',
          amount: -32.456,
          date: '2026-12-28T00:00:00.000Z',
          type: 'DEBIT',
          status: 'POSTED',
          providerId: 'prov-1',
        },
        {
          id: 'tx-2',
          accountId: 'acc-1',
          description: 'Salário',
          amount: 5000,
          date: '2026-12-29T00:00:00.000Z',
          type: 'CREDIT',
          status: 'POSTED',
        },
        {
          id: 'tx-3',
          accountId: 'acc-1',
          description: 'Agendado',
          amount: -120,
          date: '2027-01-05',
          type: 'DEBIT',
          status: 'PENDING',
        },
        {
          id: 'tx-4',
          accountId: 'acc-1',
          description: 'Zero',
          amount: 0,
          date: '2026-12-29',
          type: 'DEBIT',
          status: 'POSTED',
        },
      ],
      { includePending: false, defaultOutflowType: 'daily' },
    );

    expect(mapped.result.statementKind).toBe('bank');
    expect(mapped.result.bankHint).toBe('Nubank');
    expect(mapped.pendingSkippedCount).toBe(1);
    expect(mapped.result.skipped).toHaveLength(1);
    expect(mapped.result.rows).toHaveLength(2);
    expect(mapped.result.rows[0]).toMatchObject({
      dateYmd: '2026-12-28',
      amount: 32.46,
      direction: 'outflow',
      externalId: 'pluggy:prov-1',
      explicitType: 'daily',
    });
    expect(mapped.fallbackExternalIds['pluggy:prov-1']).toBe('pluggy:tx-1');
    expect(mapped.result.rows[1]).toMatchObject({
      dateYmd: '2026-12-29',
      amount: 5000,
      direction: 'inflow',
      externalId: 'pluggy:tx-2',
    });
  });

  it('maps CREDIT card charges, refunds, bill payments, and installment suffixes', () => {
    const mapped = mapPluggyTransactionsToStatementResult(
      { id: 'cc-1', type: 'CREDIT', name: 'Cartão Ultravioleta', marketingName: 'Nubank Card' },
      [
        {
          id: 'c-1',
          accountId: 'cc-1',
          description: 'Loja Exemplo',
          amount: 199.9,
          date: '2026-12-27T00:00:00.000Z',
          type: 'DEBIT',
          status: 'POSTED',
          creditCardMetadata: { installmentNumber: 2, totalInstallments: 6 },
        },
        {
          id: 'c-2',
          accountId: 'cc-1',
          description: 'Estorno Loja',
          amount: -40,
          date: '2026-12-28T00:00:00.000Z',
          type: 'CREDIT',
          status: 'POSTED',
        },
        {
          id: 'c-3',
          accountId: 'cc-1',
          description: 'PAGAMENTO RECEBIDO',
          amount: -1500,
          date: '2026-12-29T00:00:00.000Z',
          type: 'CREDIT',
          status: 'POSTED',
          operationType: 'PAGAMENTO_FATURA',
        },
      ],
      { includePending: true, creditCardId: 'card-nu' },
    );

    expect(mapped.result.statementKind).toBe('credit_card');
    expect(mapped.result.rows[0]).toMatchObject({
      description: 'Loja Exemplo (2/6)',
      direction: 'outflow',
      explicitType: 'credit',
      explicitCardId: 'card-nu',
      isBillPayment: false,
    });
    expect(mapped.result.rows[1]).toMatchObject({
      direction: 'inflow',
      isBillPayment: false,
    });
    expect(mapped.result.rows[2]).toMatchObject({
      direction: 'inflow',
      isBillPayment: true,
    });
  });

  it('suggests matching Prumo credit card by brand/name or last4', () => {
    const cards = [
      { id: 'c-inter', name: 'Inter Black' },
      { id: 'c-nu', name: 'Nubank Ultravioleta 4321' },
    ];
    expect(
      suggestCreditCardForPluggyAccount(
        { type: 'CREDIT', name: 'Cartão', marketingName: 'Nubank', number: '**** 4321' },
        cards,
      ),
    ).toBe('c-nu');
    expect(
      suggestCreditCardForPluggyAccount(
        { type: 'CREDIT', name: 'Inter Mastercard', marketingName: 'Inter', number: '1234' },
        cards,
      ),
    ).toBe('c-inter');
    expect(
      suggestCreditCardForPluggyAccount(
        { type: 'BANK', name: 'Nubank', marketingName: 'Nubank', number: '4321' },
        cards,
      ),
    ).toBeNull();
  });

  it('populates installment fields on credit card outflows and reconciles projected slots in buildBankImportPreview', async () => {
    const { buildBankImportPreview } = await import('./bankImport');
    const groupUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const mapped = mapPluggyTransactionsToStatementResult(
      { id: 'cc-1', type: 'CREDIT', name: 'Cartão Nu', marketingName: 'Nubank Card' },
      [
        {
          id: 'c-inst-2',
          accountId: 'cc-1',
          description: 'Loja Exemplo',
          amount: 199.92,
          date: '2026-12-27T00:00:00.000Z',
          type: 'DEBIT',
          status: 'POSTED',
          providerId: 'prov-inst-2',
          creditCardMetadata: {
            installmentNumber: 2,
            totalInstallments: 6,
            purchaseDate: '2026-11-27T00:00:00.000Z',
          },
        },
        {
          id: 'c-date-desc',
          accountId: 'cc-1',
          description: 'COMPRA 02/10',
          amount: 50,
          date: '2026-10-02T00:00:00.000Z',
          type: 'DEBIT',
          status: 'POSTED',
        },
      ],
      { includePending: true, creditCardId: 'card-nu' },
    );

    expect(mapped.result.rows[0]).toMatchObject({
      description: 'Loja Exemplo (2/6)',
      installmentNumber: 2,
      totalInstallments: 6,
      installmentPurchaseDateYmd: '2026-11-27',
      installmentGroupKey: 'pluggy_grp:cc-1:loja-exemplo:2026-11-27:6',
    });
    expect(mapped.result.rows[1].installmentNumber).toBeUndefined();

    const preview = buildBankImportPreview(mapped.result, {
      existingTransactions: [
        {
          id: 'proj-slot-2',
          amount: 199.9, // within ±5 cents
          type: 'credit',
          date: '2026-12-27T12:00:00.000Z',
          description: 'Loja Exemplo (2/6)',
          tagId: '',
          cardId: 'card-nu',
          isRecurring: false,
          installmentGroupId: groupUuid,
          installmentIndex: 2,
          installmentTotal: 6,
        },
      ],
      tags: [],
      tagKeywords: [],
      creditCards: [{ id: 'card-nu', name: 'Nubank', color: '#8A05BE' }],
    });

    expect(preview.items[0]).toMatchObject({
      reconcileTargetId: 'proj-slot-2',
      reconcileGroupId: groupUuid,
      isDuplicate: false,
      selected: true,
      expandFutureInstallments: true,
    });
  });

  it('flags bank-side card-issuer corporate bill payments without affecting Drive Itaquaquecetuba, merchants, or CREDIT purchases', () => {
    const bankMapped = mapPluggyTransactionsToStatementResult(
      { id: 'acc-bank', type: 'BANK', name: 'Conta', marketingName: 'Nubank' },
      [
        {
          id: 'tx-mp',
          accountId: 'acc-bank',
          description: 'Mercado Pago Instituicao de Paga...',
          amount: -229.2,
          date: '2027-01-02T12:00:00.000Z',
          type: 'DEBIT',
          status: 'POSTED',
        },
        {
          id: 'tx-nu',
          accountId: 'acc-bank',
          description: 'Nu Pagamentos Sa Instituicao de...',
          amount: -72.74,
          date: '2027-01-02T12:00:00.000Z',
          type: 'DEBIT',
          status: 'POSTED',
        },
        {
          id: 'tx-santander',
          accountId: 'acc-bank',
          description: 'Banco Santander (Brasil)',
          amount: -1287.86,
          date: '2027-01-02T12:00:00.000Z',
          type: 'DEBIT',
          status: 'POSTED',
        },
        {
          id: 'tx-drive',
          accountId: 'acc-bank',
          description: 'Drive Itaquaquecetuba',
          amount: -75.5,
          date: '2027-01-02T12:00:00.000Z',
          type: 'DEBIT',
          status: 'POSTED',
        },
        {
          id: 'tx-mp-merchant',
          accountId: 'acc-bank',
          description: 'MP *Padaria',
          amount: -18.0,
          date: '2027-01-02T12:00:00.000Z',
          type: 'DEBIT',
          status: 'POSTED',
        },
        {
          id: 'tx-meli',
          accountId: 'acc-bank',
          description: 'Mercado Livre',
          amount: -120.0,
          date: '2027-01-02T12:00:00.000Z',
          type: 'DEBIT',
          status: 'POSTED',
        },
        {
          id: 'tx-pix-nu-receiver',
          accountId: 'acc-bank',
          description: 'Transferência enviada pelo Pix',
          paymentData: { receiver: { name: 'Nu Pagamentos S.A.' } },
          amount: -450.0,
          date: '2027-01-02T12:00:00.000Z',
          type: 'DEBIT',
          status: 'POSTED',
        },
      ],
      { defaultOutflowType: 'daily' },
    );

    expect(bankMapped.result.rows.map((r) => r.isBillPayment)).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
      true,
    ]);

    const creditMapped = mapPluggyTransactionsToStatementResult(
      { id: 'acc-cc', type: 'CREDIT', name: 'Cartão', marketingName: 'Santander' },
      [
        {
          id: 'tx-cc-1',
          accountId: 'acc-cc',
          description: 'Banco Santander (Brasil) Seguro',
          amount: 49.9,
          date: '2027-01-02T12:00:00.000Z',
          type: 'DEBIT',
          status: 'POSTED',
        },
      ],
    );
    expect(creditMapped.result.rows[0].isBillPayment).toBe(false);
    expect(creditMapped.result.rows[0].explicitType).toBe('credit');
  });
});
