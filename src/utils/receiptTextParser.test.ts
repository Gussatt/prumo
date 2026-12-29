import { describe, expect, it } from 'vitest';
import { parsePastedReceiptText } from './receiptTextParser';

describe('parsePastedReceiptText', () => {
  const ctx = {
    todayYmd: '2026-12-09',
    defaultType: 'daily' as const,
    tags: [
      { id: 't-food', name: 'Alimentação' },
      { id: 't-trans', name: 'Transporte' },
    ],
    tagKeywords: [
      { tagId: 't-food', keyword: 'padaria' },
      { tagId: 't-trans', keyword: 'uber' },
    ],
    creditCards: [
      { id: 'c-nu', name: 'Nubank' },
      { id: 'c-inter', name: 'Inter' },
    ],
  };

  it('parses Brazilian credit card push notification with date, merchant, card & auto-tag', () => {
    const res = parsePastedReceiptText(
      'Compra aprovada no cartão Nubank de R$ 47,90 em PADARIA ESTRELA em 08/12/2026',
      ctx,
    );
    expect(res).toMatchObject({
      amount: 47.9,
      type: 'credit',
      dateYmd: '2026-12-08',
      tagId: 't-food',
      cardId: 'c-nu',
    });
    expect(res!.description.toLowerCase()).toContain('padaria');
  });

  it('parses received Pix notification as income', () => {
    const res = parsePastedReceiptText(
      'Você recebeu um Pix de R$ 500,00 de Maria Souza',
      ctx,
    );
    expect(res).toMatchObject({
      amount: 500,
      description: 'Maria Souza',
      type: 'income',
      dateYmd: '2026-12-09',
      cardId: null,
    });
  });

  it('extracts Pix counterparty instead of trailing date in "em DD/MM/YYYY"', () => {
    const res = parsePastedReceiptText(
      'Você recebeu um Pix de R$ 850,00 de Ana Beatriz Costa em 15/12/2026',
      ctx,
    );
    expect(res).toMatchObject({
      amount: 850,
      description: 'Ana Beatriz Costa',
      type: 'income',
      dateYmd: '2026-12-15',
      cardId: null,
    });
  });

  it('parses quick text shorthand like "uber 32,90 cartao"', () => {
    const res = parsePastedReceiptText('uber 32,90 cartao', ctx);
    expect(res).toMatchObject({
      amount: 32.9,
      type: 'credit',
      tagId: 't-trans',
    });
  });

  it('parses pasted JSON from AI receipt output', () => {
    const res = parsePastedReceiptText(
      '{"items":[{"amount":89.5,"description":"Mercado Central","date":"2026-12-07","type":"daily"}]}',
      ctx,
    );
    expect(res).toMatchObject({
      amount: 89.5,
      description: 'Mercado Central',
      dateYmd: '2026-12-07',
      type: 'daily',
    });
  });

  it('returns null for empty or non-monetary text', () => {
    expect(parsePastedReceiptText('', ctx)).toBeNull();
    expect(parsePastedReceiptText('olá, tudo bem?', ctx)).toBeNull();
  });
});
