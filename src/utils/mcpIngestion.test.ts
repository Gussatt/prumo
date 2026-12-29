import { describe, expect, it } from 'vitest';
import type { CreditCard, Tag, Transaction } from '../db/db';
import {
  parseMcpBankStatement,
  parseMcpQuickText,
  parseMcpReceiptText,
  queryMcpTransactions,
  type McpIngestionContext,
} from './mcpIngestion';

const TAGS: Tag[] = [
  {
    id: 'tag-food',
    name: 'Alimentação',
    color: '#F59E0B',
    calcSaldos: true,
    calcPerformance: true,
    calcEconomizado: false,
    calcCustoVida: true,
    calcDiarioMedio: true,
  },
  {
    id: 'tag-trans',
    name: 'Transporte',
    color: '#3B82F6',
    calcSaldos: true,
    calcPerformance: true,
    calcEconomizado: false,
    calcCustoVida: true,
    calcDiarioMedio: true,
  },
  {
    id: 'tag-stream',
    name: 'Assinaturas',
    color: '#8B5CF6',
    calcSaldos: true,
    calcPerformance: true,
    calcEconomizado: false,
    calcCustoVida: true,
    calcDiarioMedio: false,
  },
  {
    id: 'tag-deleted',
    name: 'Tag Deletada',
    color: '#EF4444',
    calcSaldos: true,
    calcPerformance: true,
    calcEconomizado: false,
    calcCustoVida: true,
    calcDiarioMedio: false,
    deletedAt: '2026-12-01T00:00:00.000Z',
  },
];

const TAG_KEYWORDS = [
  { tagId: 'tag-food', keyword: 'cafe' },
  { tagId: 'tag-food', keyword: 'padaria' },
  { tagId: 'tag-food', keyword: 'pizza' },
  { tagId: 'tag-trans', keyword: 'uber' },
  { tagId: 'tag-stream', keyword: 'netflix' },
  { tagId: 'tag-deleted', keyword: 'deletado' },
];

const CARDS: CreditCard[] = [
  { id: 'card-nu', name: 'Nubank', closingDay: 5, dueDay: 12, color: '#8A05BE' },
  { id: 'card-inter', name: 'Inter', closingDay: 10, dueDay: 17, color: '#FF7A00' },
  {
    id: 'card-deleted',
    name: 'CardDeletado',
    closingDay: 1,
    dueDay: 10,
    color: '#999999',
    deletedAt: '2026-12-01T00:00:00.000Z',
  },
];

function makeTx(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 'tx-1',
    amount: 50,
    type: 'daily',
    date: '2026-12-15T12:00:00.000Z',
    tagId: '',
    isRecurring: false,
    description: 'Compra',
    ...overrides,
  };
}

function makeCtx(overrides: Partial<McpIngestionContext> = {}): McpIngestionContext {
  return {
    todayYmd: '2026-12-29',
    defaultType: 'daily',
    tags: TAGS,
    tagKeywords: TAG_KEYWORDS,
    creditCards: CARDS,
    existingTransactions: [],
    ...overrides,
  };
}

describe('parseMcpQuickText', () => {
  it('parses natural language Portuguese and English quick text with auto-tag and card', () => {
    const ctx = makeCtx();

    const cafe = parseMcpQuickText('café 18,50', ctx);
    expect(cafe).toEqual({
      amount: 18.5,
      description: 'Café',
      dateYmd: '2026-12-29',
      type: 'daily',
      tagId: 'tag-food',
      tagName: 'Alimentação',
      cardId: null,
      cardName: null,
      installments: null,
      recurring: null,
      split: null,
      rawText: 'café 18,50',
    });

    const uber = parseMcpQuickText('uber 32 cartão nubank', ctx);
    expect(uber).toMatchObject({
      amount: 32,
      type: 'credit',
      tagId: 'tag-trans',
      tagName: 'Transporte',
      cardId: 'card-nu',
      cardName: 'Nubank',
      installments: null,
      recurring: null,
      split: null,
    });

    const coffeeEn = parseMcpQuickText('coffee shop 12.50 credit inter', ctx);
    expect(coffeeEn).toMatchObject({
      amount: 12.5,
      type: 'credit',
      cardId: 'card-inter',
      cardName: 'Inter',
    });
  });

  it('parses installments without triggering recurring or split', () => {
    const res = parseMcpQuickText('tv 2400 12x', makeCtx());
    expect(res).toMatchObject({
      amount: 2400,
      description: 'Tv',
      type: 'credit',
      installments: 12,
      recurring: null,
      split: null,
    });
  });

  it('extracts recurring cues across Portuguese/English keywords and optional Nx count', () => {
    const ctx = makeCtx();

    const netflix = parseMcpQuickText('netflix 55,90 mensal', ctx);
    expect(netflix).toMatchObject({
      amount: 55.9,
      description: 'Netflix',
      tagId: 'tag-stream',
      installments: null,
      recurring: { frequency: 'monthly', indefinite: true, count: null },
      split: null,
    });

    const rent = parseMcpQuickText('aluguel 2500 monthly 12x', ctx);
    expect(rent).toMatchObject({
      amount: 2500,
      description: 'Aluguel',
      type: 'daily',
      installments: null,
      recurring: { frequency: 'monthly', indefinite: false, count: 12 },
      split: null,
    });

    const gym = parseMcpQuickText('academia 120 semanal', ctx);
    expect(gym).toMatchObject({
      amount: 120,
      description: 'Academia',
      recurring: { frequency: 'weekly', indefinite: true, count: null },
    });

    const weeklyEn = parseMcpQuickText('groceries 200 toda semana', ctx);
    expect(weeklyEn?.recurring).toEqual({ frequency: 'weekly', indefinite: true, count: null });

    const monthlyPt = parseMcpQuickText('internet 99,90 todo mês', ctx);
    expect(monthlyPt?.recurring).toEqual({ frequency: 'monthly', indefinite: true, count: null });

    const yearly = parseMcpQuickText('seguro 1800 anual', ctx);
    expect(yearly?.recurring).toEqual({ frequency: 'yearly', indefinite: true, count: null });

    const yearlyEn = parseMcpQuickText('domain 90 annual', ctx);
    expect(yearlyEn?.recurring).toEqual({ frequency: 'yearly', indefinite: true, count: null });

    const dailyPt = parseMcpQuickText('lanche 15 todo dia', ctx);
    expect(dailyPt).toMatchObject({
      amount: 15,
      description: 'Lanche',
      recurring: { frequency: 'daily', indefinite: true, count: null },
    });

    const dailyShort = parseMcpQuickText('passagem 10 diario', ctx);
    expect(dailyShort?.recurring).toEqual({ frequency: 'daily', indefinite: true, count: null });
  });

  it('extracts split cues while keeping gross amount and ignoring dates or installments', () => {
    const ctx = makeCtx();

    const dinner = parseMcpQuickText('jantar 180 dividir 3', ctx);
    expect(dinner).toMatchObject({
      amount: 180,
      description: 'Jantar',
      split: { mode: 'equal', peopleCount: 3 },
      installments: null,
    });

    const pizza = parseMcpQuickText('pizza 90 /3', ctx);
    expect(pizza).toMatchObject({
      amount: 90,
      description: 'Pizza',
      tagId: 'tag-food',
      split: { mode: 'equal', peopleCount: 3 },
    });

    const divShort = parseMcpQuickText('lanche 44 div 2', ctx);
    expect(divShort).toMatchObject({
      amount: 44,
      description: 'Lanche',
      split: { mode: 'equal', peopleCount: 2 },
    });

    const splitEn = parseMcpQuickText('uber 80 split 4', ctx);
    expect(splitEn).toMatchObject({
      amount: 80,
      description: 'Uber',
      tagId: 'tag-trans',
      split: { mode: 'equal', peopleCount: 4 },
    });

    // Dates must NOT trigger split
    const withShortDate = parseMcpQuickText('jantar 180 28/12', ctx);
    expect(withShortDate).not.toBeNull();
    expect(withShortDate?.amount).toBe(180);
    expect(withShortDate?.split).toBeNull();

    const withFullDate = parseMcpQuickText('almoço 65 12/01/2026', ctx);
    expect(withFullDate).not.toBeNull();
    expect(withFullDate?.amount).toBe(65);
    expect(withFullDate?.split).toBeNull();

    // Installments must NOT trigger split
    const withInstallment = parseMcpQuickText('tenis 300 3x', ctx);
    expect(withInstallment).toMatchObject({
      amount: 300,
      installments: 3,
      split: null,
      type: 'credit',
    });
  });

  it('ignores deleted tags and deleted cards and rejects empty, invalid, or non-finite inputs', () => {
    const ctx = makeCtx();

    const deletedTagRes = parseMcpQuickText('item deletado 50 cartão carddeletado', ctx);
    expect(deletedTagRes).toMatchObject({
      amount: 50,
      type: 'credit',
      tagId: null,
      tagName: null,
      cardId: null,
      cardName: null,
    });

    expect(parseMcpQuickText('', ctx)).toBeNull();
    expect(parseMcpQuickText('   ', ctx)).toBeNull();
    expect(parseMcpQuickText('/start', ctx)).toBeNull();
    expect(parseMcpQuickText('sem valor aqui', ctx)).toBeNull();
    expect(parseMcpQuickText('cafe 0', ctx)).toBeNull();
    expect(parseMcpQuickText('cafe -15', ctx)).toBeNull();
    expect(parseMcpQuickText('cafe NaN', ctx)).toBeNull();
    expect(parseMcpQuickText('cafe Infinity', ctx)).toBeNull();
    expect(parseMcpQuickText('cafe 99999999999999', ctx)).toBeNull();
    expect(parseMcpQuickText('cafe 18,50', makeCtx({ todayYmd: '2026-02-30' }))).toBeNull();
  });
});

describe('parseMcpReceiptText', () => {
  it('parses Nubank, Pix, and SMS bank notifications', () => {
    const ctx = makeCtx();

    const nubank = parseMcpReceiptText(
      'Compra aprovada no cartão Nubank de R$ 47,90 em PADARIA ESTRELA em 08/12/2026',
      ctx,
    );
    expect(nubank.source).toBe('single_receipt');
    expect(nubank.truncated).toBe(false);
    expect(nubank.items).toHaveLength(1);
    expect(nubank.items[0]).toMatchObject({
      amount: 47.9,
      type: 'credit',
      dateYmd: '2026-12-08',
      tagId: 'tag-food',
      cardId: 'card-nu',
      cardName: 'Nubank',
    });

    const pix = parseMcpReceiptText('Você recebeu um Pix de R$ 500,00 de Maria Souza', ctx);
    expect(pix.source).toBe('single_receipt');
    expect(pix.items[0]).toMatchObject({
      amount: 500,
      type: 'income',
      dateYmd: '2026-12-29',
      cardId: null,
      cardName: null,
    });

    const sms = parseMcpReceiptText(
      'Itau: Compra aprovada no cartao Nubank R$ 120,00 em UBER TRIP em 10/12/2026',
      ctx,
    );
    expect(sms.source).toBe('single_receipt');
    expect(sms.items[0]).toMatchObject({
      amount: 120,
      type: 'credit',
      dateYmd: '2026-12-10',
      tagId: 'tag-trans',
      cardId: 'card-nu',
    });

    const multilineNotification = parseMcpReceiptText(
      'Compra aprovada no cartão Nubank\nR$ 65,00 em PADARIA REAL\nem 11/12/2026',
      ctx,
    );
    expect(multilineNotification.source).toBe('single_receipt');
    expect(multilineNotification.items).toHaveLength(1);
    expect(multilineNotification.items[0]).toMatchObject({
      amount: 65,
      type: 'credit',
      dateYmd: '2026-12-11',
      cardId: 'card-nu',
      tagId: 'tag-food',
    });
  });

  it('parses multi-item AI JSON payloads and enforces cardId=null when type !== credit', () => {
    const jsonText = JSON.stringify({
      items: [
        {
          amount: 18.5,
          description: 'Café',
          date: '2026-12-28',
          type: 'daily',
          suggestedCardName: null,
        },
        {
          amount: 89.9,
          description: 'Netflix',
          date: '2026-12-27',
          type: 'credit',
          suggestedCardName: 'Nubank',
          installments: 2,
        },
        {
          amount: 200,
          description: 'Reembolso',
          date: '2026-12-26',
          type: 'income',
        },
        {
          amount: -10,
          description: 'Invalid negative',
          date: '2026-12-26',
          type: 'daily',
        },
        {
          amount: Number.NaN,
          description: 'Invalid NaN',
          date: '2026-12-26',
          type: 'daily',
        },
      ],
    });

    const res = parseMcpReceiptText(jsonText, makeCtx());
    expect(res.source).toBe('json');
    expect(res.truncated).toBe(false);
    expect(res.items).toHaveLength(3);
    expect(res.items[0]).toMatchObject({
      amount: 18.5,
      type: 'daily',
      tagId: 'tag-food',
      cardId: null,
    });
    expect(res.items[1]).toMatchObject({
      amount: 89.9,
      type: 'credit',
      tagId: 'tag-stream',
      cardId: 'card-nu',
      installments: 2,
    });
    expect(res.items[2]).toMatchObject({
      amount: 200,
      type: 'income',
      cardId: null,
    });
  });

  it('parses multi-line plain receipts while skipping headers and summary lines', () => {
    const receipt = [
      'Padaria Estrela LTDA',
      'Café 18,50',
      'Pão de queijo 12,00',
      'Uber 24,90 cartao nubank',
      'Subtotal 55,40',
      'Desconto 5,40',
      'Total 50,00',
      'Troco 10,00',
      'Saldo 100,00',
    ].join('\n');

    const res = parseMcpReceiptText(receipt, makeCtx());
    expect(res.source).toBe('multiline_text');
    expect(res.truncated).toBe(false);
    expect(res.skippedLines).toBe(6);
    expect(res.items).toHaveLength(3);
    expect(res.items[0]).toMatchObject({ amount: 18.5, description: 'Café', tagId: 'tag-food' });
    expect(res.items[1]).toMatchObject({ amount: 12, description: 'Pão de queijo' });
    expect(res.items[2]).toMatchObject({
      amount: 24.9,
      type: 'credit',
      tagId: 'tag-trans',
      cardId: 'card-nu',
    });

    // Single summary line by itself is NOT skipped
    const singleSummary = parseMcpReceiptText('Total 50,00', makeCtx());
    expect(singleSummary.source).toBe('single_receipt');
    expect(singleSummary.items).toHaveLength(1);
    expect(singleSummary.items[0].amount).toBe(50);
  });

  it('caps output at 25 items and sets truncated=true for both JSON and multiline text', () => {
    const json30 = JSON.stringify({
      items: Array.from({ length: 30 }, (_, idx) => ({
        amount: 10 + idx,
        description: `Item ${idx + 1}`,
        date: '2026-12-28',
        type: 'daily',
      })),
    });

    const jsonRes = parseMcpReceiptText(json30, makeCtx());
    expect(jsonRes.source).toBe('json');
    expect(jsonRes.items).toHaveLength(25);
    expect(jsonRes.truncated).toBe(true);

    const multiline30 = Array.from({ length: 30 }, (_, idx) => `Café ${idx + 1} ${10 + idx},00`).join(
      '\n',
    );
    const multiRes = parseMcpReceiptText(multiline30, makeCtx());
    expect(multiRes.source).toBe('multiline_text');
    expect(multiRes.items).toHaveLength(25);
    expect(multiRes.truncated).toBe(true);
  });

  it('returns empty items for empty or non-monetary inputs', () => {
    expect(parseMcpReceiptText('', makeCtx()).items).toEqual([]);
    expect(parseMcpReceiptText('   \n  ', makeCtx()).items).toEqual([]);
    expect(parseMcpReceiptText('olá mundo', makeCtx()).items).toEqual([]);
  });
});

describe('parseMcpBankStatement', () => {
  const NUBANK_CSV = [
    'Data,Valor,Identificador,Descrição',
    '05/12/2026,-18.50,ref-1,Padaria Estrela',
    '10/12/2026,-32.00,ref-2,Uber Trip',
    '15/12/2026,2500.00,ref-3,Salário Empresa',
    '20/12/2026,-55.90,ref-4,Netflix.com',
  ].join('\n');

  const SAMPLE_OFX = `OFXHEADER:100
DATA:OFXSGML
<OFX>
<CREDITCARDMSGSRSV1>
<CCSTMTRS>
<BANKTRANLIST>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20261205120000[-3:BRT]
<TRNAMT>-45.90
<FITID>ofx-1
<MEMO>PADARIA REAL
</STMTTRN>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20261212120000[-3:BRT]
<TRNAMT>-55.90
<FITID>ofx-2
<MEMO>NETFLIX
</STMTTRN>
</BANKTRANLIST>
</CCSTMTRS>
</CREDITCARDMSGSRSV1>
</OFX>`;

  it('parses CSV and OFX fixtures with auto-tagging and statement kinds', () => {
    const csvRes = parseMcpBankStatement(NUBANK_CSV, makeCtx());
    expect(csvRes.ok).toBe(true);
    if (!csvRes.ok) return;

    expect(csvRes.format).toBe('csv');
    expect(csvRes.totalParsed).toBe(4);
    expect(csvRes.duplicateCount).toBe(0);
    expect(csvRes.items).toHaveLength(4);
    expect(csvRes.items[0]).toMatchObject({
      externalRef: 'ref-1',
      dateYmd: '2026-12-05',
      amount: 18.5,
      type: 'daily',
      tagId: 'tag-food',
      cardId: null,
      isDuplicate: false,
    });
    expect(csvRes.items[2]).toMatchObject({
      externalRef: 'ref-3',
      amount: 2500,
      type: 'income',
      cardId: null,
    });

    const ofxRes = parseMcpBankStatement(SAMPLE_OFX, makeCtx());
    expect(ofxRes.ok).toBe(true);
    if (!ofxRes.ok) return;

    expect(ofxRes.format).toBe('ofx');
    expect(ofxRes.statementKind).toBe('credit_card');
    expect(ofxRes.items).toHaveLength(2);
    expect(ofxRes.items[0]).toMatchObject({
      externalRef: 'ofx-1',
      dateYmd: '2026-12-05',
      amount: 45.9,
      type: 'credit',
      tagId: 'tag-food',
    });
  });

  it('detects duplicates via existingTransactions and importedRefs', () => {
    const ctx = makeCtx({
      existingTransactions: [
        makeTx({
          id: 'tx-existing',
          date: '2026-12-10',
          amount: 32,
          type: 'daily',
          description: 'Uber Trip',
        }),
        makeTx({
          id: 'tx-deleted',
          date: '2026-12-05',
          amount: 18.5,
          type: 'daily',
          description: 'Padaria Estrela',
          deletedAt: '2026-12-06T00:00:00.000Z',
        }),
      ],
      importedRefs: new Set(['ref-4']),
    });

    const excluded = parseMcpBankStatement(NUBANK_CSV, ctx);
    expect(excluded.ok).toBe(true);
    if (!excluded.ok) return;

    expect(excluded.duplicateCount).toBe(2);
    expect(excluded.items.map((i) => i.externalRef)).toEqual(['ref-1', 'ref-3']);

    const included = parseMcpBankStatement(NUBANK_CSV, ctx, { includeDuplicates: true });
    expect(included.ok).toBe(true);
    if (!included.ok) return;

    expect(included.duplicateCount).toBe(2);
    expect(included.items).toHaveLength(4);
    expect(included.items.find((i) => i.externalRef === 'ref-2')).toMatchObject({
      isDuplicate: true,
      duplicateReason: 'existing_match',
    });
    expect(included.items.find((i) => i.externalRef === 'ref-4')).toMatchObject({
      isDuplicate: true,
      duplicateReason: 'external_id',
    });
  });

  it('filters by fromDate/toDate and returns invalid_date error for malformed dates', () => {
    const ranged = parseMcpBankStatement(NUBANK_CSV, makeCtx(), {
      fromDate: '2026-12-08',
      toDate: '2026-12-16',
    });
    expect(ranged.ok).toBe(true);
    if (!ranged.ok) return;

    expect(ranged.skippedByDate).toBe(2);
    expect(ranged.items.map((i) => i.externalRef)).toEqual(['ref-2', 'ref-3']);

    const badFrom = parseMcpBankStatement(NUBANK_CSV, makeCtx(), { fromDate: '2026-02-30' });
    expect(badFrom).toMatchObject({ ok: false, code: 'invalid_date' });

    const badTo = parseMcpBankStatement(NUBANK_CSV, makeCtx(), { toDate: '12/12/2026' });
    expect(badTo).toMatchObject({ ok: false, code: 'invalid_date' });
  });

  it('returns structured BankImportError codes for empty, no_header, and binary inputs', () => {
    expect(parseMcpBankStatement('', makeCtx())).toMatchObject({ ok: false, code: 'empty' });
    expect(parseMcpBankStatement('foo,bar\n1,2', makeCtx())).toMatchObject({
      ok: false,
      code: 'no_header',
    });
    expect(parseMcpBankStatement('%PDF-1.4 binary', makeCtx())).toMatchObject({
      ok: false,
      code: 'binary_file',
    });
  });

  it('supports card override while keeping income cardId=null and ignoring deleted cards', () => {
    const res = parseMcpBankStatement(NUBANK_CSV, makeCtx(), { cardId: 'card-inter' });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.items[0]).toMatchObject({ type: 'credit', cardId: 'card-inter' });
    expect(res.items[2]).toMatchObject({ type: 'income', cardId: null });

    const cleared = parseMcpBankStatement(SAMPLE_OFX, makeCtx(), { cardId: null });
    expect(cleared.ok).toBe(true);
    if (!cleared.ok) return;
    expect(cleared.items[0]).toMatchObject({ type: 'credit', cardId: null });

    const deletedCard = parseMcpBankStatement(SAMPLE_OFX, makeCtx(), { cardId: 'card-deleted' });
    expect(deletedCard.ok).toBe(true);
    if (!deletedCard.ok) return;
    expect(deletedCard.items[0].cardId).toBeNull();
  });

  it('caps items at 200 and reports truncated=true', () => {
    const rows = ['Data,Valor,Identificador,Descrição'];
    for (let i = 1; i <= 210; i++) {
      rows.push(`01/12/2026,-${(10 + i / 100).toFixed(2)},id-${i},Compra ${i}`);
    }
    const res = parseMcpBankStatement(rows.join('\n'), makeCtx(), { limit: 500 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.totalParsed).toBe(210);
    expect(res.items).toHaveLength(200);
    expect(res.truncated).toBe(true);
  });
});

describe('queryMcpTransactions', () => {
  const TXS: Transaction[] = [
    makeTx({
      id: 'tx-b',
      amount: 150,
      type: 'credit',
      date: '2026-12-20T12:00:00.000Z',
      tagId: 'tag-food',
      cardId: 'card-nu',
      description: 'Jantar especial',
    }),
    makeTx({
      id: 'tx-a',
      amount: 40,
      type: 'daily',
      date: '2026-12-20T12:00:00.000Z',
      tagId: 'tag-trans',
      description: 'Uber centro',
    }),
    makeTx({
      id: 'tx-old',
      amount: 300,
      type: 'credit',
      date: '2026-11-15T12:00:00.000Z',
      tagId: 'tag-stream',
      cardId: 'card-inter',
      description: 'Assinatura anual',
    }),
    makeTx({
      id: 'tx-deleted',
      amount: 999,
      type: 'credit',
      date: '2026-12-22T12:00:00.000Z',
      tagId: 'tag-food',
      cardId: 'card-nu',
      description: 'Deletado',
      deletedAt: '2026-12-23T00:00:00.000Z',
    }),
    makeTx({
      id: 'virtual-occ-1',
      amount: 500,
      type: 'credit',
      date: '2026-12-25T12:00:00.000Z',
      description: 'Ocorrencia virtual',
    }),
  ];

  it('lists active transactions newest-first (dateKey desc, id asc) on empty query and excludes deleted/virtual', () => {
    const res = queryMcpTransactions({}, makeCtx({ existingTransactions: TXS }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.totalMatched).toBe(3);
    expect(res.truncated).toBe(false);
    expect(res.hits.map((h) => h.transaction.id)).toEqual(['tx-a', 'tx-b', 'tx-old']);
    expect(res.hits[1]).toMatchObject({
      tagName: 'Alimentação',
      cardName: 'Nubank',
    });
  });

  it('supports operator queries and additional structural filters', () => {
    const res = queryMcpTransactions(
      { query: 'type:credit >100', fromDate: '2026-12-01', toDate: '2026-12-31' },
      makeCtx({ existingTransactions: TXS }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.totalMatched).toBe(1);
    expect(res.hits[0].transaction.id).toBe('tx-b');

    const byCard = queryMcpTransactions(
      { query: '   ', cardId: 'card-inter' },
      makeCtx({ existingTransactions: TXS }),
    );
    expect(byCard.ok).toBe(true);
    if (!byCard.ok) return;
    expect(byCard.hits.map((h) => h.transaction.id)).toEqual(['tx-old']);
  });

  it('returns invalid filter error and invalid date errors cleanly', () => {
    const invalidFilter = queryMcpTransactions(
      { query: 'type:invalido' },
      makeCtx({ existingTransactions: TXS }),
    );
    expect(invalidFilter).toEqual({
      ok: false,
      error: 'Invalid search filter syntax',
      hits: [],
      totalMatched: 0,
      truncated: false,
    });

    const invalidDate = queryMcpTransactions(
      { fromDate: '2026-99-01' },
      makeCtx({ existingTransactions: TXS }),
    );
    expect(invalidDate.ok).toBe(false);
    expect(invalidDate.hits).toEqual([]);
  });

  it('caps query results at 100 and reports truncated=true', () => {
    const manyTxs = Array.from({ length: 120 }, (_, i) =>
      makeTx({
        id: `tx-${String(i).padStart(3, '0')}`,
        date: '2026-12-20T12:00:00.000Z',
        description: `Compra ${i}`,
      }),
    );

    const res = queryMcpTransactions(
      { limit: 500 },
      makeCtx({ existingTransactions: manyTxs }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.totalMatched).toBe(120);
    expect(res.hits).toHaveLength(100);
    expect(res.truncated).toBe(true);
  });
});

describe('Cross-cutting safety: prototype keys, non-finite amounts, and TZ stability', () => {
  it('guards maps against prototype keys like __proto__, constructor, and toString', () => {
    const txs = [
      makeTx({
        id: 'tx-proto',
        tagId: 'toString',
        cardId: 'constructor',
        description: 'Café prototipo',
        date: '2026-12-29',
      }),
    ];

    const ctx = makeCtx({
      tags: [
        ...TAGS,
        {
          id: '__proto__',
          name: 'Polluted',
          color: '#000000',
          calcSaldos: true,
          calcPerformance: true,
          calcEconomizado: false,
          calcCustoVida: true,
          calcDiarioMedio: true,
        },
      ],
      tagKeywords: [...TAG_KEYWORDS, { tagId: '__proto__', keyword: 'prototipo' }],
      creditCards: [
        ...CARDS,
        { id: 'constructor', name: 'EvilCard', closingDay: 1, dueDay: 10 },
      ],
      existingTransactions: txs,
      importedRefs: new Set(['__proto__', 'constructor']),
    });

    const quick = parseMcpQuickText('prototipo 25', ctx);
    expect(quick).not.toBeNull();
    expect(quick?.tagId).toBeNull();

    const queried = queryMcpTransactions({}, ctx);
    expect(queried.ok).toBe(true);
    if (queried.ok) {
      expect(queried.hits).toHaveLength(1);
      expect(queried.hits[0].tagName).toBe('');
      expect(queried.hits[0].cardName).toBe('');
    }
  });

  it('handles non-finite amounts in existingTransactions without crashing and preserves calendar dates across timezones', () => {
    const txs = [
      makeTx({
        id: 'tx-nan',
        amount: Number.NaN,
        date: '2026-12-01T00:00:00.000Z',
        description: 'Corrupted NaN',
      }),
      makeTx({
        id: 'tx-inf',
        amount: Number.POSITIVE_INFINITY,
        date: '2026-12-01T23:59:59.000Z',
        description: 'Corrupted Inf',
      }),
    ];

    const res = queryMcpTransactions(
      { fromDate: '2026-12-01', toDate: '2026-12-01' },
      makeCtx({ existingTransactions: txs }),
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.hits).toHaveLength(2);
    }

    const stmt = parseMcpBankStatement(
      'Data,Valor,Identificador,Descrição\n01/12/2026,-25.00,tz-1,Padaria',
      makeCtx(),
    );
    expect(stmt.ok).toBe(true);
    if (stmt.ok) {
      expect(stmt.items[0].dateYmd).toBe('2026-12-01');
    }
  });
});
