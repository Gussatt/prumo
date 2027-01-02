import { describe, expect, it } from 'vitest';
import type { CreditCard, Tag, Transaction } from '../db/db';
import { transactionsToCsv } from './dataExport';
import {
  BankImportError,
  buildBankImportPreview,
  decodeBankStatementBytes,
  formatBankImportSourceLabel,
  mergeImportedStatementRefs,
  parseBankStatement,
  parseImportedStatementRefs,
  parseSignedStatementAmount,
  parseStatementDateYmd,
  summarizeBankImportPreview,
} from './bankImport';

const SAMPLE_TAGS: Tag[] = [
  {
    id: 'tag-food',
    name: 'Alimentação',
    color: '#FFB74D',
    calcSaldos: true,
    calcPerformance: true,
    calcEconomizado: true,
    calcCustoVida: true,
    calcDiarioMedio: true,
  },
  {
    id: 'tag-transport',
    name: 'Transporte',
    color: '#64B5F6',
    calcSaldos: true,
    calcPerformance: true,
    calcEconomizado: true,
    calcCustoVida: true,
    calcDiarioMedio: true,
  },
  {
    id: 'tag-health',
    name: 'Saúde',
    color: '#81C784',
    calcSaldos: true,
    calcPerformance: true,
    calcEconomizado: true,
    calcCustoVida: true,
    calcDiarioMedio: true,
  },
  {
    id: 'tag-streaming',
    name: 'Assinaturas',
    color: '#BA68C8',
    calcSaldos: true,
    calcPerformance: true,
    calcEconomizado: true,
    calcCustoVida: true,
    calcDiarioMedio: true,
  },
];

const SAMPLE_KEYWORDS = [
  { tagId: 'tag-food', keyword: 'padaria' },
  { tagId: 'tag-food', keyword: 'ifood' },
  { tagId: 'tag-food', keyword: 'açaí' },
  { tagId: 'tag-transport', keyword: 'uber' },
  { tagId: 'tag-transport', keyword: 'uber trip' },
  { tagId: 'tag-health', keyword: 'farmácia' },
  { tagId: 'tag-streaming', keyword: 'netflix' },
];

const SAMPLE_CARDS: CreditCard[] = [
  { id: 'card-nu', name: 'Nubank Ultravioleta', closingDay: 3, dueDay: 10, color: '#8A05BE' },
  { id: 'card-itau', name: 'Itaú Personnalité', closingDay: 5, dueDay: 12, color: '#EC7000' },
];

function encodeWindows1252(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    out[i] = code <= 0xff ? code : 0x3f;
  }
  return out;
}

describe('decodeBankStatementBytes', () => {
  it('strips UTF-8 BOM and decodes UTF-8 accented characters', () => {
    const text = 'Data;Descrição;Valor\n10/05/2026;Farmácia São José;-45,90';
    const utf8 = new TextEncoder().encode(text);
    const withBom = new Uint8Array(3 + utf8.length);
    withBom.set([0xef, 0xbb, 0xbf], 0);
    withBom.set(utf8, 3);

    const decoded = decodeBankStatementBytes(withBom);
    expect(decoded.startsWith('Data;Descrição;Valor')).toBe(true);
    expect(decoded).toContain('Farmácia São José');
  });

  it('decodes Windows-1252 / ISO-8859-1 CSV bytes without mojibake', () => {
    const text = 'Data;Lançamento;Débito;Crédito\n12/05/2026;Açaí da Praça;24,50;';
    const winBytes = encodeWindows1252(text);

    const decoded = decodeBankStatementBytes(winBytes);
    expect(decoded).toBe(text);
    expect(decoded).not.toContain('\uFFFD');
  });

  it('respects OFX CHARSET:1252 header when decoding legacy Brazilian OFX', () => {
    const ofx = [
      'OFXHEADER:100',
      'DATA:OFXSGML',
      'VERSION:102',
      'ENCODING:USASCII',
      'CHARSET:1252',
      '',
      '<OFX><STMTTRN><MEMO>Farmácia Central — Cartão</MEMO></STMTTRN></OFX>',
    ].join('\r\n');
    // Encode with CP1252 byte 0x97 for em-dash and Latin-1 bytes for accents
    const bytes = new Uint8Array(ofx.length);
    for (let i = 0; i < ofx.length; i += 1) {
      const code = ofx.charCodeAt(i);
      bytes[i] = code === 0x2014 ? 0x97 : code;
    }

    const decoded = decodeBankStatementBytes(bytes.buffer);
    expect(decoded).toContain('Farmácia Central — Cartão');
  });
});

describe('parseStatementDateYmd', () => {
  it('parses OFX timestamps, ISO dates, and Brazilian DD/MM/YYYY or DD/MM/YY without UTC shift', () => {
    expect(parseStatementDateYmd('20260510120000[-3:BRT]')).toBe('2026-05-10');
    expect(parseStatementDateYmd('20260510000000.000[-3:EST]')).toBe('2026-05-10');
    expect(parseStatementDateYmd('20260510')).toBe('2026-05-10');
    expect(parseStatementDateYmd('2026-05-10')).toBe('2026-05-10');
    expect(parseStatementDateYmd('2026-05-10T00:00:00.000Z')).toBe('2026-05-10');
    expect(parseStatementDateYmd('10/05/2026')).toBe('2026-05-10');
    expect(parseStatementDateYmd('1/5/26')).toBe('2026-05-01');
    expect(parseStatementDateYmd('10/05/2026 14:32:00')).toBe('2026-05-10');
    expect(parseStatementDateYmd('10-05-2026')).toBe('2026-05-10');
    expect(parseStatementDateYmd('10.05.2026')).toBe('2026-05-10');
  });

  it('rejects impossible calendar dates and malformed strings', () => {
    expect(parseStatementDateYmd('30/02/2026')).toBeNull();
    expect(parseStatementDateYmd('2026-13-01')).toBeNull();
    expect(parseStatementDateYmd('20260229')).toBeNull(); // 2026 is not a leap year
    expect(parseStatementDateYmd('20240229')).toBe('2024-02-29'); // 2024 is a leap year
    expect(parseStatementDateYmd('Saldo Anterior')).toBeNull();
    expect(parseStatementDateYmd('')).toBeNull();
  });
});

describe('parseSignedStatementAmount', () => {
  it('parses BRL and US signed amounts, accounting parentheses, trailing minus, and D/C suffixes', () => {
    expect(parseSignedStatementAmount('-1.234,56')).toBe(-1234.56);
    expect(parseSignedStatementAmount('+1.234,56')).toBe(1234.56);
    expect(parseSignedStatementAmount('R$ 150,00')).toBe(150);
    expect(parseSignedStatementAmount('-R$ 150,00')).toBe(-150);
    expect(parseSignedStatementAmount('R$ -150,00')).toBe(-150);
    expect(parseSignedStatementAmount('(150,00)')).toBe(-150);
    expect(parseSignedStatementAmount('150,00-')).toBe(-150);
    expect(parseSignedStatementAmount('150,00 D')).toBe(-150);
    expect(parseSignedStatementAmount('150,00 C')).toBe(150);
    expect(parseSignedStatementAmount('-1,234.56')).toBe(-1234.56);
    expect(parseSignedStatementAmount('-150,50')).toBe(-150.5);
    expect(parseSignedStatementAmount('1.250')).toBe(1250);
    expect(parseSignedStatementAmount('0,00')).toBe(0);
    expect(parseSignedStatementAmount('-0.00')).toBe(0);
  });

  it('rejects invalid and out-of-range strings', () => {
    expect(parseSignedStatementAmount('')).toBeNull();
    expect(parseSignedStatementAmount('abc')).toBeNull();
    expect(parseSignedStatementAmount('99999999999.99')).toBeNull();
  });
});

describe('parseBankStatement — Brazilian CSV dialects', () => {
  it('parses Nubank Conta CSV with DD/MM/YYYY, signed dot-decimals, and UUID Identificador', () => {
    const csv = [
      'Data,Valor,Identificador,Descrição',
      '05/05/2026,5500.00,nu-uuid-1,Transferência recebida pelo Pix - Empresa LTDA',
      '06/05/2026,-45.90,nu-uuid-2,Compra no débito - Padaria Pão Quente',
      '07/05/2026,0.00,nu-uuid-3,Ajuste zerado',
    ].join('\n');

    const result = parseBankStatement(csv);
    expect(result.format).toBe('csv');
    expect(result.statementKind).toBe('bank');
    expect(result.bankHint).toBe('Nubank');
    expect(result.rows).toHaveLength(2);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].reason).toBe('zero_amount');

    expect(result.rows[0]).toMatchObject({
      dateYmd: '2026-05-05',
      amount: 5500,
      direction: 'inflow',
      externalId: 'nu-uuid-1',
      description: 'Transferência recebida pelo Pix - Empresa LTDA',
    });
    expect(result.rows[1]).toMatchObject({
      dateYmd: '2026-05-06',
      amount: 45.9,
      direction: 'outflow',
      externalId: 'nu-uuid-2',
      description: 'Compra no débito - Padaria Pão Quente',
    });
  });

  it('parses Nubank Cartão CSV with inverted signs, bill payment flag, and Estorno as inflow', () => {
    const csv = [
      'date,category,title,amount',
      '2026-05-02,transporte,Uber *Trip,32.40',
      '2026-05-04,servicos,Netflix.com,55.90',
      '2026-05-05,pagamento,Pagamento recebido,-1850.00',
      '2026-05-06,restaurante,Estorno iFood,-29.90',
    ].join('\n');

    const result = parseBankStatement(csv);
    expect(result.format).toBe('csv');
    expect(result.statementKind).toBe('credit_card');
    expect(result.bankHint).toBe('Nubank Cartão');
    expect(result.rows).toHaveLength(4);

    expect(result.rows[0]).toMatchObject({
      dateYmd: '2026-05-02',
      amount: 32.4,
      direction: 'outflow',
      categoryHint: 'transporte',
      isBillPayment: false,
    });
    expect(result.rows[2]).toMatchObject({
      dateYmd: '2026-05-05',
      amount: 1850,
      direction: 'inflow',
      isBillPayment: true,
    });
    expect(result.rows[3]).toMatchObject({
      dateYmd: '2026-05-06',
      amount: 29.9,
      direction: 'inflow',
      isBillPayment: false,
    });
  });

  it('parses Banco Inter CSV with metadata preamble, semicolon delimiter, and Histórico + Descrição composition', () => {
    const csv = [
      'Extrato Conta Corrente',
      'Conta ;1234567-8',
      'Período ;01/05/2026 a 31/05/2026',
      'Saldo ;3.210,45',
      '',
      'Data Lançamento;Histórico;Descrição;Valor;Saldo',
      '08/05/2026;Pix enviado;Farmácia Droga Raia;-89,90;3.120,55',
      '09/05/2026;Pix recebido;Cliente ABC;1.250,00;4.370,55',
      '10/05/2026;Compra débito;Compra débito Padaria Central;-18,50;4.352,05',
    ].join('\r\n');

    const result = parseBankStatement(csv);
    expect(result.format).toBe('csv');
    expect(result.statementKind).toBe('bank');
    expect(result.bankHint).toBe('Banco Inter');
    expect(result.rows).toHaveLength(3);

    expect(result.rows[0]).toMatchObject({
      dateYmd: '2026-05-08',
      amount: 89.9,
      direction: 'outflow',
      description: 'Pix enviado — Farmácia Droga Raia',
    });
    expect(result.rows[1]).toMatchObject({
      dateYmd: '2026-05-09',
      amount: 1250,
      direction: 'inflow',
      description: 'Pix recebido — Cliente ABC',
    });
    // When Descrição already contains Histórico, avoid duplicating it
    expect(result.rows[2].description).toBe('Compra débito Padaria Central');
  });

  it('parses Bradesco CSV with split Crédito/Débito columns and filters Saldo Anterior / Total rows', () => {
    const csv = [
      'Bradesco Internet Banking',
      'Agência: 1234 | Conta: 56789-0',
      'Data;Histórico;Docto.;Crédito (R$);Débito (R$);Saldo (R$)',
      '01/05/2026;Saldo Anterior;;; ;1.000,00',
      '02/05/2026;Salário Empresa;000123;4.500,00;;5.500,00',
      '03/05/2026;Compra Cartão Débito iFood;000456;;72,30;5.427,70',
      ';Total;;4.500,00;72,30;5.427,70',
    ].join('\n');

    const result = parseBankStatement(csv);
    expect(result.bankHint).toBe('Bradesco');
    expect(result.rows).toHaveLength(2);
    expect(result.skipped.filter((s) => s.reason === 'balance_row')).toHaveLength(2);

    expect(result.rows[0]).toMatchObject({
      dateYmd: '2026-05-02',
      amount: 4500,
      direction: 'inflow',
      externalId: null, // Docto. is intentionally not treated as unique externalId
    });
    expect(result.rows[1]).toMatchObject({
      dateYmd: '2026-05-03',
      amount: 72.3,
      direction: 'outflow',
    });
  });

  it('parses Itaú tab-delimited statement with D/C column', () => {
    const tsv = [
      'Data\tLançamento\tD/C\tValor\tSaldo',
      '11/05/2026\tPAG BOLETO LUZ\tD\t210,45\t2.000,00',
      '12/05/2026\tTED RECEBIDA\tC\t800,00\t2.800,00',
    ].join('\n');

    const result = parseBankStatement(tsv);
    expect(result.bankHint).toBe('Itaú');
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({ amount: 210.45, direction: 'outflow' });
    expect(result.rows[1]).toMatchObject({ amount: 800, direction: 'inflow' });
  });

  it('handles RFC-4180 quoted fields with embedded delimiters, escaped quotes, newlines, trailing minus & accounting parens', () => {
    const csv = [
      'Banco do Brasil - Extrato',
      'Data;Descrição;Valor (R$)',
      '14/05/26;"Restaurante ""Sabor; Caseiro""\nUnidade Centro";(64,80)',
      '15/05/26;"Açaí Express";19,50-',
    ].join('\n');

    const result = parseBankStatement(csv);
    expect(result.bankHint).toBe('Banco do Brasil');
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({
      dateYmd: '2026-05-14',
      amount: 64.8,
      direction: 'outflow',
      description: 'Restaurante "Sabor; Caseiro" Unidade Centro',
    });
    expect(result.rows[1]).toMatchObject({
      dateYmd: '2026-05-15',
      amount: 19.5,
      direction: 'outflow',
    });
  });

  it('round-trips Prumo CSV export preserving type, tag hint, cardId, and id for dedup', () => {
    const original: Transaction[] = [
      {
        id: 'tx-prumo-1',
        amount: 199.9,
        type: 'credit',
        date: '2026-05-20T12:00:00.000Z',
        tagId: 'tag-streaming',
        cardId: 'card-nu',
        isRecurring: false,
        description: 'Plano Anual App',
      },
      {
        id: 'tx-prumo-2',
        amount: 1000,
        type: 'savings',
        date: '2026-05-21T12:00:00.000Z',
        tagId: '',
        cardId: null,
        isRecurring: false,
        description: 'Reserva Tesouro',
      },
    ];

    const exportedCsv = transactionsToCsv(original, SAMPLE_TAGS);
    const parsed = parseBankStatement(exportedCsv);

    expect(parsed.statementKind).toBe('prumo_csv');
    expect(parsed.bankHint).toBe('Prumo CSV');
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toMatchObject({
      dateYmd: '2026-05-20',
      amount: 199.9,
      explicitType: 'credit',
      categoryHint: 'Assinaturas',
      explicitCardId: 'card-nu',
      externalId: 'tx-prumo-1',
    });
    expect(parsed.rows[1]).toMatchObject({
      explicitType: 'savings',
      externalId: 'tx-prumo-2',
    });

    const preview = buildBankImportPreview(parsed, {
      existingTransactions: [original[0]],
      tags: SAMPLE_TAGS,
      tagKeywords: [],
      creditCards: SAMPLE_CARDS,
    });

    expect(preview.items[0].isDuplicate).toBe(true);
    expect(preview.items[0].duplicateReason).toBe('external_id');
    expect(preview.items[0].tagId).toBe('tag-streaming');
    expect(preview.items[0].autoTagSource).toBe('category');
    expect(preview.items[0].cardId).toBe('card-nu');

    expect(preview.items[1].isDuplicate).toBe(false);
    expect(preview.items[1].type).toBe('savings');
    expect(preview.items[1].selected).toBe(true);
  });
});

describe('parseBankStatement — OFX 1.x SGML & OFX 2.x XML', () => {
  it('parses OFX 1.x SGML with unclosed leaf tags, BRT timezone, comma decimals, and XML entities', () => {
    const ofx = `
OFXHEADER:100
DATA:OFXSGML
VERSION:102
SECURITY:NONE
ENCODING:USASCII
CHARSET:1252

<OFX>
<SIGNONMSGSRSV1>
  <SONRS>
    <FI>
      <ORG>Banco Itau S/A
      <FID>0341
    </FI>
  </SONRS>
</SIGNONMSGSRSV1>
<BANKMSGSRSV1>
  <STMTTRNRS>
    <STMTRS>
      <BANKACCTFROM>
        <BANKID>0341
        <ACCTID>12345-6
      </BANKACCTFROM>
      <BANKTRANLIST>
        <STMTTRN>
          <TRNTYPE>DEBIT
          <DTPOSTED>20260510120000[-3:BRT]
          <TRNAMT>-150,50
          <FITID>20260510001
          <NAME>P&amp;G Mercado
          <MEMO>Compra D&#233;bito
        </STMTTRN>
        <STMTTRN>
          <TRNTYPE>CREDIT
          <DTPOSTED>20260511093000[-3:BRT]
          <TRNAMT>3200.00
          <FITID>20260511002
          <MEMO>PIX RECEBIDO FREELANCE
        </STMTTRN>
      </BANKTRANLIST>
    </STMTRS>
  </STMTTRNRS>
</BANKMSGSRSV1>
</OFX>`;

    const result = parseBankStatement(ofx);
    expect(result.format).toBe('ofx');
    expect(result.statementKind).toBe('bank');
    expect(result.bankHint).toBe('Itaú');
    expect(result.rows).toHaveLength(2);

    expect(result.rows[0]).toMatchObject({
      dateYmd: '2026-05-10',
      amount: 150.5,
      direction: 'outflow',
      externalId: '20260510001',
      description: 'P&G Mercado — Compra Débito',
    });
    expect(result.rows[1]).toMatchObject({
      dateYmd: '2026-05-11',
      amount: 3200,
      direction: 'inflow',
      externalId: '20260511002',
      description: 'PIX RECEBIDO FREELANCE',
    });
  });

  it('parses OFX 2.x XML credit card statements (<CREDITCARDMSGSRSV1>/<CCSTMTRS>) and flags bill payments', () => {
    const ofx2 = `<?xml version="1.0" encoding="UTF-8"?>
<?OFX OFXHEADER="200" VERSION="220"?>
<OFX>
  <SIGNONMSGSRSV1><SONRS><FI><ORG>Nu Pagamentos S.A.</ORG><FID>0260</FID></FI></SONRS></SIGNONMSGSRSV1>
  <CREDITCARDMSGSRSV1>
    <CCSTMTTRNRS>
      <CCSTMTRS>
        <CCACCTFROM><ACCTID>9999</ACCTID></CCACCTFROM>
        <BANKTRANLIST>
          <STMTTRN>
            <TRNTYPE>DEBIT</TRNTYPE>
            <DTPOSTED>20260514120000[-3:BRT]</DTPOSTED>
            <TRNAMT>-84.90</TRNAMT>
            <FITID>cc-fit-1</FITID>
            <MEMO>iFood *Restaurante</MEMO>
          </STMTTRN>
          <STMTTRN>
            <TRNTYPE>CREDIT</TRNTYPE>
            <DTPOSTED>20260515120000[-3:BRT]</DTPOSTED>
            <TRNAMT>1200.00</TRNAMT>
            <FITID>cc-fit-2</FITID>
            <MEMO>Pagamento de fatura</MEMO>
          </STMTTRN>
        </BANKTRANLIST>
      </CCSTMTRS>
    </CCSTMTTRNRS>
  </CREDITCARDMSGSRSV1>
</OFX>`;

    const parsed = parseBankStatement(ofx2);
    expect(parsed.format).toBe('ofx');
    expect(parsed.statementKind).toBe('credit_card');
    expect(parsed.bankHint).toBe('Nubank Cartão');
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0].isBillPayment).toBe(false);
    expect(parsed.rows[1].isBillPayment).toBe(true);

    const { items, suggestedCardId } = buildBankImportPreview(parsed, {
      existingTransactions: [],
      tags: SAMPLE_TAGS,
      tagKeywords: SAMPLE_KEYWORDS,
      creditCards: SAMPLE_CARDS,
    });

    expect(suggestedCardId).toBe('card-nu');
    expect(items[0]).toMatchObject({
      type: 'credit',
      cardId: 'card-nu',
      tagId: 'tag-food',
      autoTagSource: 'keyword',
      selected: true,
    });
    expect(items[1]).toMatchObject({
      type: 'income',
      cardId: null,
      isBillPayment: true,
      selected: false,
    });
  });
});

describe('buildBankImportPreview — Auto-Tag & 3-Layer Deduplication', () => {
  it('applies findMatchingTagId (accent-insensitive, longest keyword) and falls back to CSV category', () => {
    const csv = [
      'date,category,title,amount',
      '2026-05-01,outros,Acai da Barra,22.00',
      '2026-05-02,saude,Clinica Medica XYZ,250.00',
      '2026-05-03,outros,Loja Desconhecida,99.00',
    ].join('\n');

    const parsed = parseBankStatement(csv);
    const { items } = buildBankImportPreview(parsed, {
      existingTransactions: [],
      tags: SAMPLE_TAGS,
      tagKeywords: SAMPLE_KEYWORDS,
      creditCards: SAMPLE_CARDS,
    });

    expect(items[0]).toMatchObject({
      tagId: 'tag-food',
      tagName: 'Alimentação',
      autoTagSource: 'keyword',
    });
    expect(items[1]).toMatchObject({
      tagId: 'tag-health',
      tagName: 'Saúde',
      autoTagSource: 'category',
    });
    expect(items[2]).toMatchObject({
      tagId: null,
      autoTagSource: 'none',
    });

    const summary = summarizeBankImportPreview(items, parsed.skipped.length);
    expect(summary.autoTaggedCount).toBe(2);
    expect(summary.selectedCount).toBe(3);
    expect(summary.selectedOutflowTotal).toBe(371);
  });

  it('Layer 1: flags active known externalId refs as duplicates, but allows re-import if referenced tx was deleted', () => {
    const csv = [
      'Data,Valor,Identificador,Descrição',
      '10/05/2026,-50.00,fit-active,Compra Loja A',
      '11/05/2026,-75.00,fit-deleted,Compra Loja B',
    ].join('\n');

    const parsed = parseBankStatement(csv);
    const existing: Transaction[] = [
      {
        id: 'tx-active-1',
        amount: 50,
        type: 'daily',
        date: '2026-05-10T12:00:00.000Z',
        tagId: '',
        isRecurring: false,
        description: 'Nome editado pelo usuário',
      },
      {
        id: 'tx-deleted-2',
        amount: 75,
        type: 'daily',
        date: '2026-05-11T12:00:00.000Z',
        tagId: '',
        isRecurring: false,
        description: 'Compra Loja B',
        deletedAt: '2026-05-12T00:00:00.000Z',
      },
    ];

    const { items } = buildBankImportPreview(parsed, {
      existingTransactions: existing,
      tags: SAMPLE_TAGS,
      tagKeywords: SAMPLE_KEYWORDS,
      knownExternalIdToTxId: {
        'fit-active': 'tx-active-1',
        'fit-deleted': 'tx-deleted-2',
      },
    });

    // Matched even though user renamed the description in Prumo!
    expect(items[0]).toMatchObject({
      isDuplicate: true,
      duplicateReason: 'external_id',
      matchedTransactionId: 'tx-active-1',
      selected: false,
    });
    // Deleted tx no longer blocks re-import
    expect(items[1]).toMatchObject({
      isDuplicate: false,
      duplicateReason: null,
      selected: true,
    });
  });

  it('Layer 2: uses consumptive multiset matching for identical same-day purchases (0, 1, 2 existing)', () => {
    const csv = [
      'Data;Descrição;Valor',
      '10/05/2026;Café Expresso;-12,00',
      '10/05/2026;Café Expresso;-12,00',
    ].join('\n');
    const parsed = parseBankStatement(csv);

    // Case A: 0 existing in DB -> 0 duplicates
    const res0 = buildBankImportPreview(parsed, {
      existingTransactions: [],
      tags: [],
      tagKeywords: [],
    });
    expect(res0.items.map((i) => i.isDuplicate)).toEqual([false, false]);

    // Case B: 1 existing in DB -> 1st duplicate, 2nd new
    const existing1: Transaction[] = [
      {
        id: 'tx-cafe-1',
        amount: 12,
        type: 'daily',
        date: '2026-05-10T12:00:00.000Z',
        tagId: '',
        isRecurring: false,
        description: 'Cafe Expresso',
      },
    ];
    const res1 = buildBankImportPreview(parsed, {
      existingTransactions: existing1,
      tags: [],
      tagKeywords: [],
    });
    expect(res1.items.map((i) => i.isDuplicate)).toEqual([true, false]);
    expect(res1.items[0].duplicateReason).toBe('existing_match');
    expect(res1.items[0].matchedTransactionId).toBe('tx-cafe-1');

    // Case C: 2 existing in DB -> both duplicates
    const existing2: Transaction[] = [
      ...existing1,
      {
        id: 'tx-cafe-2',
        amount: 12,
        type: 'daily',
        date: '2026-05-10T12:00:00.000Z',
        tagId: '',
        isRecurring: false,
        description: 'Café Expresso',
      },
    ];
    const res2 = buildBankImportPreview(parsed, {
      existingTransactions: existing2,
      tags: [],
      tagKeywords: [],
    });
    expect(res2.items.map((i) => i.isDuplicate)).toEqual([true, true]);
  });

  it('Layer 2 does not flag opposite-direction entries on the same day with the same amount', () => {
    const csv = ['Data;Descrição;Valor', '10/05/2026;Pix João;100,00'].join('\n');
    const parsed = parseBankStatement(csv);
    const existing: Transaction[] = [
      {
        id: 'tx-out-1',
        amount: 100,
        type: 'expense',
        date: '2026-05-10T12:00:00.000Z',
        tagId: '',
        isRecurring: false,
        description: 'Pix João',
      },
    ];

    const { items } = buildBankImportPreview(parsed, {
      existingTransactions: existing,
      tags: [],
      tagKeywords: [],
    });
    expect(items[0].isDuplicate).toBe(false);
    expect(items[0].selected).toBe(true);
  });

  it('Layer 3: flags intra-file duplicate externalId on the second occurrence', () => {
    const csv = [
      'Data,Valor,Identificador,Descrição',
      '10/05/2026,-40.00,dup-id-1,Mercado Local',
      '10/05/2026,-40.00,dup-id-1,Mercado Local',
    ].join('\n');

    const parsed = parseBankStatement(csv);
    const { items } = buildBankImportPreview(parsed, {
      existingTransactions: [],
      tags: [],
      tagKeywords: [],
    });

    expect(items[0].isDuplicate).toBe(false);
    expect(items[1].isDuplicate).toBe(true);
    expect(items[1].duplicateReason).toBe('intra_file');
    expect(items[1].selected).toBe(false);
  });
});

describe('Malformed inputs & local ref helpers', () => {
  it('throws typed BankImportError on empty, PDF binary, or headerless CSV', () => {
    expect(() => parseBankStatement('   ')).toThrowError(BankImportError);
    try {
      parseBankStatement('%PDF-1.7\n%binary content');
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(BankImportError);
      expect((err as BankImportError).code).toBe('binary_file');
    }

    try {
      parseBankStatement('foo;bar;baz\n1;2;3');
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(BankImportError);
      expect((err as BankImportError).code).toBe('no_header');
    }
  });

  it('returns empty rows for header-only CSV or OFX without STMTTRN blocks', () => {
    const headerOnly = parseBankStatement('Data;Descrição;Valor\n');
    expect(headerOnly.rows).toHaveLength(0);

    const emptyOfx = parseBankStatement('<OFX><BANKMSGSRSV1></BANKMSGSRSV1></OFX>');
    expect(emptyOfx.format).toBe('ofx');
    expect(emptyOfx.rows).toHaveLength(0);
  });

  it('parses and merges bounded imported statement refs', () => {
    expect(parseImportedStatementRefs(null)).toEqual({});
    expect(parseImportedStatementRefs('{invalid')).toEqual({});
    expect(parseImportedStatementRefs('{"a":"tx-1","b":123}')).toEqual({ a: 'tx-1' });

    const merged = mergeImportedStatementRefs(
      { a: 'tx-1', b: 'tx-2', c: 'tx-3' },
      { a: 'tx-1-new', d: 'tx-4' },
      3
    );
    expect(Object.keys(merged)).toEqual(['c', 'a', 'd']);
    expect(merged.a).toBe('tx-1-new');
  });
});

describe('formatBankImportSourceLabel', () => {
  it('deduplicates redundant format tokens when bankHint falls back to CSV or OFX', () => {
    expect(formatBankImportSourceLabel('csv', 'CSV', 'Conta')).toBe('CSV · Conta');
    expect(formatBankImportSourceLabel('csv', 'csv', 'Conta')).toBe('CSV · Conta');
    expect(formatBankImportSourceLabel('ofx', 'OFX', 'Conta')).toBe('OFX · Conta');
    expect(formatBankImportSourceLabel('csv', '', 'Conta')).toBe('CSV · Conta');
  });

  it('preserves named banks and distinct dialect hints', () => {
    expect(formatBankImportSourceLabel('csv', 'Nubank', 'Conta')).toBe('CSV · Nubank · Conta');
    expect(formatBankImportSourceLabel('csv', 'Prumo CSV', 'Exportação Prumo')).toBe(
      'CSV · Prumo CSV · Exportação Prumo',
    );
    expect(formatBankImportSourceLabel('ofx', 'Itaú Cartão', 'Cartão de crédito')).toBe(
      'OFX · Itaú Cartão · Cartão de crédito',
    );
  });

  it('never renders "CSV · CSV · Conta" for generic split-column or fallback CSV statements', () => {
    const genericSplit = [
      'Data;Historico;Debito;Credito',
      '10/05/2026;Padaria;25,00;',
    ].join('\n');
    const parsedSplit = parseBankStatement(genericSplit);
    expect(parsedSplit.bankHint).toBe('CSV');
    expect(formatBankImportSourceLabel(parsedSplit.format, parsedSplit.bankHint, 'Conta')).toBe(
      'CSV · Conta',
    );

    const genericOfx = [
      '<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>',
      '<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260510<TRNAMT>-25.00<FITID>1<MEMO>Cafe</STMTTRN>',
      '</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>',
    ].join('\n');
    const parsedOfx = parseBankStatement(genericOfx);
    expect(parsedOfx.bankHint).toBe('OFX');
    expect(formatBankImportSourceLabel(parsedOfx.format, parsedOfx.bankHint, 'Conta')).toBe(
      'OFX · Conta',
    );
  });

  it('flags bank-side OFX and CSV outflows to card-issuer corporate names as bill payments', () => {
    const csv = [
      'Data;Descrição;Valor',
      '02/01/2027;Mercado Pago Instituicao de Paga...;-229,20',
      '02/01/2027;Nu Pagamentos Sa Instituicao de...;-72,74',
      '02/01/2027;Banco Santander (Brasil);-1287,86',
      '02/01/2027;Drive Itaquaquecetuba;-75,50',
    ].join('\n');
    const parsedCsv = parseBankStatement(csv);
    expect(parsedCsv.statementKind).toBe('bank');
    expect(parsedCsv.rows.map((r) => r.isBillPayment)).toEqual([true, true, true, false]);

    const ofx = [
      '<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>',
      '<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20270102<TRNAMT>-1287.86<FITID>1<MEMO>Banco Santander (Brasil)</STMTTRN>',
      '<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20270102<TRNAMT>-75.50<FITID>2<MEMO>Drive Itaquaquecetuba</STMTTRN>',
      '</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>',
    ].join('\n');
    const parsedOfx = parseBankStatement(ofx);
    expect(parsedOfx.rows.map((r) => r.isBillPayment)).toEqual([true, false]);
  });
});
