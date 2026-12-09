import { describe, expect, it } from 'vitest';
import {
  formatQuickAddToastMessage,
  parseCommandPaletteQuickAdd,
} from './commandPaletteQuickAdd';

const TODAY = '2026-12-09';

const TAGS = [
  { id: 'tag-food', name: 'Alimentação', color: '#F59E0B' },
  { id: 'tag-transport', name: 'Transporte', color: '#3B82F6' },
  { id: 'tag-home', name: 'Moradia', color: '#10B981' },
];

const KEYWORDS = [
  { tagId: 'tag-food', keyword: 'cafe' },
  { tagId: 'tag-transport', keyword: 'uber' },
  { tagId: 'tag-transport', keyword: '99 pop' },
  { tagId: 'tag-home', keyword: 'aluguel' },
];

const CARDS = [
  { id: 'card-nu', name: 'Nubank', color: '#8B5CF6' },
  { id: 'card-inter', name: 'Inter', color: '#F97316' },
];

describe('parseCommandPaletteQuickAdd', () => {
  it('parses a simple daily purchase with auto-tag and tagColor', () => {
    const preview = parseCommandPaletteQuickAdd({
      query: 'café 18,50',
      todayYmd: TODAY,
      tags: TAGS,
      tagKeywords: KEYWORDS,
      creditCards: CARDS,
    });

    expect(preview).toEqual({
      amount: 18.5,
      description: 'Café',
      dateYmd: TODAY,
      type: 'daily',
      tagId: 'tag-food',
      tagName: 'Alimentação',
      tagColor: '#F59E0B',
      cardId: null,
      cardName: null,
      cardColor: null,
      installments: null,
      perInstallmentAmount: null,
    });
  });

  it('parses credit purchase without card name as credit with cardId null', () => {
    const preview = parseCommandPaletteQuickAdd({
      query: 'uber 32 cartao',
      todayYmd: TODAY,
      tags: TAGS,
      tagKeywords: KEYWORDS,
      creditCards: CARDS,
    });

    expect(preview).toEqual({
      amount: 32,
      description: 'Uber',
      dateYmd: TODAY,
      type: 'credit',
      tagId: 'tag-transport',
      tagName: 'Transporte',
      tagColor: '#3B82F6',
      cardId: null,
      cardName: null,
      cardColor: null,
      installments: null,
      perInstallmentAmount: null,
    });
  });

  it('matches credit card name and color when mentioned alongside credit hint', () => {
    const preview = parseCommandPaletteQuickAdd({
      query: 'uber 32 cartao nubank',
      todayYmd: TODAY,
      tags: TAGS,
      tagKeywords: KEYWORDS,
      creditCards: CARDS,
    });

    expect(preview).toEqual({
      amount: 32,
      description: 'Uber nubank',
      dateYmd: TODAY,
      type: 'credit',
      tagId: 'tag-transport',
      tagName: 'Transporte',
      tagColor: '#3B82F6',
      cardId: 'card-nu',
      cardName: 'Nubank',
      cardColor: '#8B5CF6',
      installments: null,
      perInstallmentAmount: null,
    });
  });

  it('parses installments and computes perInstallmentAmount', () => {
    const even = parseCommandPaletteQuickAdd({
      query: 'tenis nike 300 3x cartao',
      todayYmd: TODAY,
      tags: TAGS,
      tagKeywords: KEYWORDS,
      creditCards: CARDS,
    });

    expect(even).toMatchObject({
      amount: 300,
      description: 'Tenis nike',
      dateYmd: TODAY,
      type: 'credit',
      installments: 3,
      perInstallmentAmount: 100,
    });

    const uneven = parseCommandPaletteQuickAdd({
      query: 'fone 100 3x',
      todayYmd: TODAY,
      tags: TAGS,
      tagKeywords: KEYWORDS,
      creditCards: CARDS,
    });

    expect(uneven).toMatchObject({
      amount: 100,
      description: 'Fone',
      dateYmd: TODAY,
      type: 'credit',
      installments: 3,
      perInstallmentAmount: 33.33,
    });
  });

  it('parses R$ currency, expense, income, savings, and merchant numbers', () => {
    const rent = parseCommandPaletteQuickAdd({
      query: 'R$ 1.250,00 aluguel saída',
      todayYmd: TODAY,
      tags: TAGS,
      tagKeywords: KEYWORDS,
      creditCards: CARDS,
    });
    expect(rent).toMatchObject({
      amount: 1250,
      description: 'Aluguel',
      type: 'expense',
      tagId: 'tag-home',
      tagName: 'Moradia',
      tagColor: '#10B981',
    });

    const freelance = parseCommandPaletteQuickAdd({
      query: 'pix freela 850 entrada',
      todayYmd: TODAY,
      tags: TAGS,
      tagKeywords: KEYWORDS,
      creditCards: CARDS,
    });
    expect(freelance).toMatchObject({
      amount: 850,
      description: 'Pix freela',
      type: 'income',
    });

    const savings = parseCommandPaletteQuickAdd({
      query: 'reserva 500 economia',
      todayYmd: TODAY,
      tags: TAGS,
      tagKeywords: KEYWORDS,
      creditCards: CARDS,
    });
    expect(savings).toMatchObject({
      amount: 500,
      description: 'Reserva',
      type: 'savings',
    });

    const ride = parseCommandPaletteQuickAdd({
      query: '99 pop 24,50',
      todayYmd: TODAY,
      tags: TAGS,
      tagKeywords: KEYWORDS,
      creditCards: CARDS,
    });
    expect(ride).toMatchObject({
      amount: 24.5,
      description: '99 pop',
      type: 'daily',
      tagId: 'tag-transport',
      tagName: 'Transporte',
    });
  });

  it('returns null for non-quick-add queries or empty todayYmd', () => {
    const invalidQueries = ['', '   ', 'cafe', '18,50', '150', '/status', 'cafe 0', 'cafe -5'];
    for (const query of invalidQueries) {
      expect(
        parseCommandPaletteQuickAdd({
          query,
          todayYmd: TODAY,
          tags: TAGS,
          tagKeywords: KEYWORDS,
          creditCards: CARDS,
        }),
      ).toBeNull();
    }

    expect(
      parseCommandPaletteQuickAdd({
        query: 'café 18,50',
        todayYmd: '',
        tags: TAGS,
        tagKeywords: KEYWORDS,
        creditCards: CARDS,
      }),
    ).toBeNull();
  });
});

describe('formatQuickAddToastMessage', () => {
  const PT_SINGLE = 'Lançado: {description} · {amount}';
  const PT_INST = 'Lançado ({count}x): {description} · {amount}';
  const EN_SINGLE = 'Added: {description} · {amount}';
  const EN_INST = 'Added ({count}x): {description} · {amount}';

  it('formats single entries with and without tag in PT and EN', () => {
    expect(
      formatQuickAddToastMessage({
        templateSingle: PT_SINGLE,
        templateInstallments: PT_INST,
        description: 'Café',
        formattedAmount: 'R$ 18,50',
        installments: null,
        tagName: 'Alimentação',
      }),
    ).toBe('Lançado: Café · R$ 18,50 · Alimentação');

    expect(
      formatQuickAddToastMessage({
        templateSingle: EN_SINGLE,
        templateInstallments: EN_INST,
        description: 'Uber',
        formattedAmount: 'R$ 32.00',
        installments: null,
        tagName: null,
      }),
    ).toBe('Added: Uber · R$ 32.00');
  });

  it('formats installment entries with and without tag in PT and EN', () => {
    expect(
      formatQuickAddToastMessage({
        templateSingle: PT_SINGLE,
        templateInstallments: PT_INST,
        description: 'Tenis nike',
        formattedAmount: 'R$ 300,00',
        installments: 3,
        tagName: null,
      }),
    ).toBe('Lançado (3x): Tenis nike · R$ 300,00');

    expect(
      formatQuickAddToastMessage({
        templateSingle: EN_SINGLE,
        templateInstallments: EN_INST,
        description: 'Headphones',
        formattedAmount: 'R$ 100.00',
        installments: 3,
        tagName: 'Tech',
      }),
    ).toBe('Added (3x): Headphones · R$ 100.00 · Tech');
  });
});
