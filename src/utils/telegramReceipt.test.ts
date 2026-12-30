import { describe, expect, it } from 'vitest';
import {
  buildInstallmentPayloads,
  buildReceiptExtractionPrompt,
  buildTelegramConfirmationMessage,
  buildTelegramDeepLink,
  buildTelegramInlineKeyboard,
  extractTelegramImportPreview,
  isTelegramSchemaMissingError,
  parseAiReceiptResponse,
  parseFlexibleAmount,
  parsePairingCommand,
  parseQuickTextPurchase,
  parseTelegramCallbackData,
  resolveTagAndCard,
} from './telegramReceipt';

describe('parseAiReceiptResponse', () => {
  const fallback = { todayYmd: '2026-12-09', defaultType: 'daily' as const };

  it('parses fenced JSON with Brazilian currency strings and multiple items', () => {
    const raw = `Here is the extracted data:
\`\`\`json
{
  "items": [
    {
      "amount": "R$ 28,90",
      "description": "Padaria Estrela",
      "date": "2026-12-09",
      "type": "daily",
      "suggestedTagName": "Alimentação",
      "confidence": "high"
    },
    {
      "amount": "1.250,00",
      "description": "Tênis Loja X",
      "date": "invalid-date",
      "type": "credit",
      "suggestedCardName": "Nubank",
      "installments": 3,
      "confidence": "medium"
    },
    {
      "amount": 0,
      "description": "Ignored zero"
    }
  ],
  "notes": "Cupom fiscal legível"
}
\`\`\``;

    const result = parseAiReceiptResponse(raw, fallback);
    expect(result.items).toHaveLength(2);
    expect(result.items[0]).toMatchObject({
      amount: 28.9,
      description: 'Padaria Estrela',
      date: '2026-12-09',
      type: 'daily',
      suggestedTagName: 'Alimentação',
      confidence: 'high',
    });
    expect(result.items[1]).toMatchObject({
      amount: 1250,
      description: 'Tênis Loja X',
      date: '2026-12-09', // fell back from invalid date
      type: 'credit',
      suggestedCardName: 'Nubank',
      installments: 3,
      confidence: 'medium',
    });
    expect(result.notes).toBe('Cupom fiscal legível');
  });

  it('returns empty items safely on unparseable model output', () => {
    const result = parseAiReceiptResponse('Não consegui ler a imagem.', fallback);
    expect(result.items).toEqual([]);
  });
});

describe('parseQuickTextPurchase', () => {
  const fallback = { todayYmd: '2026-12-09', defaultType: 'daily' as const };

  it('parses simple description + Brazilian comma amount', () => {
    expect(parseQuickTextPurchase('café 18,50', fallback)).toMatchObject({
      amount: 18.5,
      description: 'Café',
      date: '2026-12-09',
      type: 'daily',
    });
  });

  it('detects type keywords and installments from quick text', () => {
    expect(parseQuickTextPurchase('tenis nike 300 3x cartao', fallback)).toMatchObject({
      amount: 300,
      description: 'Tenis nike',
      type: 'credit',
      installments: 3,
    });

    expect(parseQuickTextPurchase('R$ 1.250,00 aluguel saída', fallback)).toMatchObject({
      amount: 1250,
      description: 'Aluguel',
      type: 'expense',
    });

    expect(parseQuickTextPurchase('pix freela 850 entrada', fallback)).toMatchObject({
      amount: 850,
      description: 'Pix freela',
      type: 'income',
    });

    expect(parseQuickTextPurchase('99 pop 24,50', fallback)).toMatchObject({
      amount: 24.5,
      description: '99 pop',
      type: 'daily',
    });

    expect(parseQuickTextPurchase('iPhone 15 4500 cartao', fallback)).toMatchObject({
      amount: 4500,
      description: 'IPhone 15',
      type: 'credit',
    });
  });

  it('returns null for commands or conversational text without an amount', () => {
    expect(parseQuickTextPurchase('/status', fallback)).toBeNull();
    expect(parseQuickTextPurchase('oi tudo bem?', fallback)).toBeNull();
  });
});

describe('resolveTagAndCard', () => {
  const ctx = {
    tags: [
      { id: 't-food', name: 'Alimentação' },
      { id: 't-trans', name: 'Transporte' },
    ],
    tagKeywords: [
      { tagId: 't-trans', keyword: 'uber' },
      { tagId: 't-food', keyword: 'padaria' },
    ],
    creditCards: [
      { id: 'c-nu', name: 'Nubank Ultravioleta' },
      { id: 'c-inter', name: 'Inter Black' },
    ],
  };

  it('prefers user tagKeywords over AI suggestedTagName', () => {
    const resolved = resolveTagAndCard(
      {
        amount: 34.5,
        description: 'Uber *Trip',
        date: '2026-12-09',
        type: 'daily',
        suggestedTagName: 'Alimentação',
        confidence: 'high',
      },
      ctx,
    );
    expect(resolved.tagId).toBe('t-trans');
    expect(resolved.tagName).toBe('Transporte');
  });

  it('falls back to accent-insensitive suggestedTagName and matches credit card', () => {
    const resolved = resolveTagAndCard(
      {
        amount: 89.9,
        description: 'Restaurante Sabor',
        date: '2026-12-09',
        type: 'daily',
        suggestedTagName: 'alimentacao',
        suggestedCardName: 'nubank',
        confidence: 'high',
      },
      ctx,
    );
    expect(resolved.tagId).toBe('t-food');
    expect(resolved.cardId).toBe('c-nu');
    expect(resolved.cardName).toBe('Nubank Ultravioleta');
    expect(resolved.resolvedType).toBe('credit');
  });
});

describe('parsePairingCommand', () => {
  it('extracts 8-character pairing code from /start, /link, or bare text', () => {
    expect(parsePairingCommand('/start K7M9P2X4')).toBe('K7M9P2X4');
    expect(parsePairingCommand('/link k7m9p2x4')).toBe('K7M9P2X4');
    expect(parsePairingCommand('  K7M9P2X4  ')).toBe('K7M9P2X4');
    expect(parsePairingCommand('/start')).toBeNull();
    expect(parsePairingCommand('hello world')).toBeNull();
  });
});

describe('inline keyboard & callback_data', () => {
  it('stays within Telegram 64-byte callback_data limit and round-trips cleanly', () => {
    const txId = '11111111-2222-3333-4444-555555555555';
    const importId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const keyboard = buildTelegramInlineKeyboard({
      singleTxId: txId,
      currentType: 'daily',
      importId,
    });

    const buttons = keyboard.inline_keyboard.flat();
    expect(buttons.length).toBeGreaterThanOrEqual(3);
    for (const btn of buttons) {
      expect(new TextEncoder().encode(btn.callback_data).length).toBeLessThanOrEqual(64);
    }

    const switchBtn = buttons.find((b) => b.callback_data.startsWith('t:'));
    expect(switchBtn).toBeDefined();
    expect(parseTelegramCallbackData(switchBtn!.callback_data)).toMatchObject({
      kind: 'switch_type',
      txId,
    });

    const undoBtn = buttons.find((b) => b.callback_data.startsWith('u:'));
    expect(undoBtn).toBeDefined();
    expect(parseTelegramCallbackData(undoBtn!.callback_data)).toEqual({
      kind: 'undo_import',
      importId,
    });
  });
});

describe('buildInstallmentPayloads & prompt/confirmation helpers', () => {
  it('splits total amount across N months with exact cent sum', () => {
    const rows = buildInstallmentPayloads({
      totalAmount: 100,
      installments: 3,
      startDateYmd: '2026-12-09',
      description: 'Fone Bluetooth',
      groupId: 'grp-1',
    });
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.amount)).toEqual([33.34, 33.33, 33.33]);
    expect(rows.map((r) => r.dateYmd)).toEqual(['2026-12-09', '2027-01-09', '2027-02-09']);
    expect(rows.map((r) => r.description)).toEqual([
      'Fone Bluetooth (1/3)',
      'Fone Bluetooth (2/3)',
      'Fone Bluetooth (3/3)',
    ]);
  });

  it('builds a prompt including user tags, cards, and caption', () => {
    const prompt = buildReceiptExtractionPrompt({
      todayYmd: '2026-12-09',
      defaultType: 'daily',
      tags: [{ name: 'Alimentação' }],
      creditCards: [{ name: 'Nubank' }],
      caption: 'parcelado em 2x',
    });
    expect(prompt).toContain('2026-12-09');
    expect(prompt).toContain('Alimentação');
    expect(prompt).toContain('Nubank');
    expect(prompt).toContain('parcelado em 2x');
  });

  it('formats a readable confirmation summary', () => {
    const msg = buildTelegramConfirmationMessage([
      {
        amount: 25.5,
        description: 'Café da manhã',
        dateYmd: '2026-12-09',
        type: 'daily',
        tagName: 'Alimentação',
        cardName: null,
        installments: null,
      },
    ]);
    expect(msg).toContain('Café da manhã');
    expect(msg).toContain('25,50');
    expect(msg).toContain('09/12/2026');
    expect(msg).toContain('Alimentação');
  });

  it('builds deep links, detects missing schema errors, and extracts import previews', () => {
    expect(buildTelegramDeepLink('K7M9P2X4', '@PrumoFinanceBot')).toBe(
      'https://t.me/PrumoFinanceBot?start=K7M9P2X4',
    );
    expect(buildTelegramDeepLink('K7M9P2X4', '')).toBeNull();
    expect(
      isTelegramSchemaMissingError({ code: 'PGRST205', message: 'Could not find the table' }),
    ).toBe(true);
    expect(isTelegramSchemaMissingError({ code: '42501', message: 'permission denied' })).toBe(
      false,
    );
    expect(
      extractTelegramImportPreview({
        items: [
          { amount: 25.5, description: 'Padaria', date: '2026-12-09', type: 'daily' },
          { amount: 0, description: 'Invalid' },
        ],
      }),
    ).toEqual([{ amount: 25.5, description: 'Padaria', date: '2026-12-09', type: 'daily' }]);
  });
});

describe('parseFlexibleAmount', () => {
  it('handles sub-cent decimals without misreading them as thousands and preserves valid thousands separators', () => {
    expect(parseFlexibleAmount('0.004')).toBeNull();
    expect(parseFlexibleAmount('0,004')).toBeNull();
    expect(parseFlexibleAmount('-0.004')).toBeNull();
    expect(parseFlexibleAmount('-0,004')).toBeNull();
    expect(parseFlexibleAmount('0.500')).toBe(0.5);
    expect(parseFlexibleAmount('0,500')).toBe(0.5);
    expect(parseFlexibleAmount('1000,004')).toBe(1000);
    expect(parseFlexibleAmount('1000.004')).toBe(1000);
    expect(parseFlexibleAmount('01,004')).toBe(1);
    expect(parseFlexibleAmount('10,004')).toBe(10004);
    expect(parseFlexibleAmount('1.250')).toBe(1250);
    expect(parseFlexibleAmount('1.234.567')).toBe(1234567);
    expect(parseFlexibleAmount('BRL 1.250,50')).toBe(1250.5);
    expect(parseFlexibleAmount(NaN)).toBeNull();
    expect(parseFlexibleAmount(Infinity)).toBeNull();
    expect(parseFlexibleAmount(-Infinity)).toBeNull();
    expect(parseFlexibleAmount(1e16)).toBeNull();
    expect(parseFlexibleAmount('NaN')).toBeNull();
    expect(parseFlexibleAmount('Infinity')).toBeNull();
    expect(parseFlexibleAmount('1e16')).toBeNull();
  });
});
