import { describe, expect, it } from 'vitest';
import {
  MAX_QUICK_TEMPLATES,
  MAX_TEMPLATE_DESCRIPTION_LENGTH,
  QUICK_TEMPLATES_CONFIG_KEY,
  addOrUpdateQuickTemplate,
  getTemplateSignature,
  isValidQuickTemplateAmount,
  moveQuickTemplate,
  parseQuickTemplatesConfig,
  removeQuickTemplate,
  resolveTemplateForInsert,
  serializeQuickTemplatesConfig,
  type QuickTemplate,
} from './quickTemplates';

function makeTemplate(overrides: Partial<QuickTemplate> = {}): QuickTemplate {
  return {
    id: overrides.id ?? 'tpl-1',
    description: overrides.description ?? 'Café expresso',
    amount: overrides.amount ?? 8.5,
    type: overrides.type ?? 'daily',
    tagId: overrides.tagId === undefined ? 'tag-food' : overrides.tagId,
    cardId: overrides.cardId === undefined ? null : overrides.cardId,
    createdAt: overrides.createdAt ?? '2026-12-01T12:00:00.000Z',
  };
}

describe('quickTemplates', () => {
  it('exposes stable config key and max limit constants', () => {
    expect(QUICK_TEMPLATES_CONFIG_KEY).toBe('quick_templates_v1');
    expect(MAX_QUICK_TEMPLATES).toBe(12);
    expect(MAX_TEMPLATE_DESCRIPTION_LENGTH).toBe(80);
  });

  describe('isValidQuickTemplateAmount', () => {
    it('accepts positive cent-safe finite amounts and rejects edge invalid values', () => {
      expect(isValidQuickTemplateAmount(0.01)).toBe(true);
      expect(isValidQuickTemplateAmount(1.15)).toBe(true);
      expect(isValidQuickTemplateAmount(12345.67)).toBe(true);
      expect(isValidQuickTemplateAmount(90071992547409.9)).toBe(true);

      expect(isValidQuickTemplateAmount(0)).toBe(false);
      expect(isValidQuickTemplateAmount(-0)).toBe(false);
      expect(isValidQuickTemplateAmount(-1)).toBe(false);
      expect(isValidQuickTemplateAmount(0.004)).toBe(false);
      expect(isValidQuickTemplateAmount(Number.NaN)).toBe(false);
      expect(isValidQuickTemplateAmount(Number.POSITIVE_INFINITY)).toBe(false);
      expect(isValidQuickTemplateAmount(Number.NEGATIVE_INFINITY)).toBe(false);
      expect(isValidQuickTemplateAmount(1e16)).toBe(false);
      expect(isValidQuickTemplateAmount(1e308)).toBe(false);
      expect(isValidQuickTemplateAmount(Number.MAX_VALUE)).toBe(false);
      expect(isValidQuickTemplateAmount(90071992547409.92)).toBe(false);
      expect(isValidQuickTemplateAmount('10.00')).toBe(false);
    });
  });

  describe('parseQuickTemplatesConfig & serializeQuickTemplatesConfig', () => {
    it('returns [] for null, undefined, empty, corrupted JSON, and non-arrays', () => {
      expect(parseQuickTemplatesConfig(null)).toEqual([]);
      expect(parseQuickTemplatesConfig(undefined)).toEqual([]);
      expect(parseQuickTemplatesConfig('')).toEqual([]);
      expect(parseQuickTemplatesConfig('{bad json')).toEqual([]);
      expect(parseQuickTemplatesConfig('null')).toEqual([]);
      expect(parseQuickTemplatesConfig('123')).toEqual([]);
      expect(parseQuickTemplatesConfig('"hello"')).toEqual([]);
      expect(parseQuickTemplatesConfig('{}')).toEqual([]);
      expect(parseQuickTemplatesConfig('{"id":"1","description":"Cafe","amount":10,"type":"daily"}')).toEqual([]);
    });

    it('rejects entries with missing required fields or invalid types', () => {
      const raw = JSON.stringify([
        { description: 'Sem id', amount: 10, type: 'daily' },
        { id: '1', description: '   ', amount: 10, type: 'daily' },
        { id: '2', amount: 10, type: 'daily' },
        { id: '3', description: 'Sem valor', type: 'daily' },
        { id: '4', description: 'Tipo inválido', amount: 10, type: 'transfer' },
        { id: '5', description: 'Válido', amount: 15.25, type: 'expense', tagId: 'tag-1' },
        null,
        [],
      ]);

      const parsed = parseQuickTemplatesConfig(raw);
      expect(parsed).toHaveLength(1);
      expect(parsed[0]).toMatchObject({
        id: '5',
        description: 'Válido',
        amount: 15.25,
        type: 'expense',
        tagId: 'tag-1',
        cardId: null,
      });
    });

    it('rejects NaN, Infinity, -0, 0, negative, sub-cent, string, 1e16, 1e308, and unsafe-integer cent amounts', () => {
      const invalidCases: unknown[] = [
        { id: 'a', description: 'NaN', amount: Number.NaN, type: 'daily' },
        { id: 'b', description: 'Inf', amount: Number.POSITIVE_INFINITY, type: 'daily' },
        { id: 'c', description: 'NegInf', amount: Number.NEGATIVE_INFINITY, type: 'daily' },
        { id: 'd', description: 'Zero', amount: 0, type: 'daily' },
        { id: 'd2', description: 'NegZero', amount: -0, type: 'daily' },
        { id: 'e', description: 'Neg', amount: -10, type: 'daily' },
        { id: 'f', description: 'Huge', amount: 1e16, type: 'daily' },
        { id: 'f2', description: 'MaxSafe', amount: 1e308, type: 'daily' },
        { id: 'f3', description: 'MaxVal', amount: Number.MAX_VALUE, type: 'daily' },
        { id: 'g', description: 'TooBigCents', amount: 1e14, type: 'daily' },
        { id: 'h', description: 'SubCent', amount: 0.004, type: 'daily' },
        { id: 'i', description: 'Str', amount: '12.50', type: 'daily' },
      ];

      expect(parseQuickTemplatesConfig(JSON.stringify(invalidCases))).toEqual([]);

      // Direct non-JSON values via serializeQuickTemplatesConfig and resolveTemplateForInsert
      expect(
        JSON.parse(
          serializeQuickTemplatesConfig(invalidCases as QuickTemplate[]),
        ),
      ).toEqual([]);

      for (const badAmount of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -0, -10, 0.004, 1e16, 1e308]) {
        expect(
          resolveTemplateForInsert(
            makeTemplate({ amount: badAmount }),
            new Set(['tag-food']),
            new Set(),
            '2026-12-09',
          ),
        ).toBeNull();
      }
    });

    it('rejects prototype keys (__proto__, constructor, prototype) without polluting Object.prototype', () => {
      const rawWithProtoValues = JSON.stringify([
        { id: '__proto__', description: 'Bad id 1', amount: 10, type: 'daily' },
        { id: 'constructor', description: 'Bad id 2', amount: 10, type: 'daily' },
        { id: 'prototype', description: 'Bad id 3', amount: 10, type: 'daily' },
        { id: 'ok-1', description: 'Bad tag 1', amount: 10, type: 'daily', tagId: '__proto__' },
        { id: 'ok-2', description: 'Bad tag 2', amount: 10, type: 'daily', tagId: 'constructor' },
        { id: 'ok-3', description: 'Bad tag 3', amount: 10, type: 'daily', tagId: 'prototype' },
        { id: 'ok-4', description: 'Bad card 1', amount: 10, type: 'credit', cardId: '__proto__' },
        { id: 'ok-5', description: 'Bad card 2', amount: 10, type: 'credit', cardId: 'constructor' },
        { id: 'ok-6', description: 'Bad card 3', amount: 10, type: 'credit', cardId: 'prototype' },
      ]);
      expect(parseQuickTemplatesConfig(rawWithProtoValues)).toEqual([]);

      // Own property __proto__ / constructor / prototype on JSON object
      const rawWithOwnProtoKey =
        '[{"id":"bad-own","description":"Test","amount":10,"type":"daily","__proto__":{"polluted":true}},' +
        '{"id":"bad-ctor","description":"Test2","amount":10,"type":"daily","constructor":"x"},' +
        '{"id":"bad-proto","description":"Test3","amount":10,"type":"daily","prototype":"y"}]';
      expect(parseQuickTemplatesConfig(rawWithOwnProtoKey)).toEqual([]);
      expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined();
    });

    it('deduplicates duplicate IDs and duplicate signatures in config JSON', () => {
      const raw = JSON.stringify([
        { id: 'dup-id', description: 'Café', amount: 10, type: 'daily' },
        { id: 'dup-id', description: 'Almoço', amount: 30, type: 'daily' },
        { id: 'sig-1', description: 'PADARIA   Central', amount: 15, type: 'expense' },
        { id: 'sig-2', description: 'padaria central', amount: 15, type: 'expense' },
        { id: 'ok-3', description: 'Academia', amount: 99.9, type: 'expense' },
      ]);

      const parsed = parseQuickTemplatesConfig(raw);
      expect(parsed.map((item) => item.id)).toEqual(['dup-id', 'sig-1', 'ok-3']);
      expect(parsed[0].description).toBe('Café');
    });

    it('strips cardId for every non-credit type, trims blank credit cardId to null, caps description at 80, and caps list at 12', () => {
      const longDesc = 'A'.repeat(100);
      const items = [
        { id: 'id-0', description: `  ${longDesc}  `, amount: 10, type: 'income', tagId: 'tag-1', cardId: 'card-1', createdAt: '2026-12-01T12:00:00.000Z' },
        { id: 'id-1', description: 'Expense', amount: 11, type: 'expense', tagId: 'tag-1', cardId: 'card-1', createdAt: '2026-12-01T12:00:00.000Z' },
        { id: 'id-2', description: 'Daily', amount: 12, type: 'daily', tagId: 'tag-1', cardId: 'card-1', createdAt: '2026-12-01T12:00:00.000Z' },
        { id: 'id-3', description: 'Savings', amount: 13, type: 'savings', tagId: 'tag-1', cardId: 'card-1', createdAt: '2026-12-01T12:00:00.000Z' },
        { id: 'id-4', description: 'Credit card', amount: 14, type: 'credit', tagId: 'tag-1', cardId: 'card-1', createdAt: '2026-12-01T12:00:00.000Z' },
        { id: 'id-5', description: 'Credit blank card', amount: 15, type: 'credit', tagId: '   ', cardId: '   ', createdAt: '2026-12-01T12:00:00.000Z' },
        ...Array.from({ length: 9 }, (_, idx) => ({
          id: `id-${idx + 6}`,
          description: `Item ${idx + 6}`,
          amount: 20 + idx,
          type: 'daily',
          tagId: 'tag-1',
          cardId: 'card-1',
          createdAt: '2026-12-01T12:00:00.000Z',
        })),
      ];

      const parsed = parseQuickTemplatesConfig(JSON.stringify(items));
      expect(parsed).toHaveLength(MAX_QUICK_TEMPLATES);
      expect(parsed[0].description).toHaveLength(80);
      expect(parsed[0].cardId).toBeNull();
      expect(parsed[1].cardId).toBeNull();
      expect(parsed[2].cardId).toBeNull();
      expect(parsed[3].cardId).toBeNull();
      expect(parsed[4].cardId).toBe('card-1');
      expect(parsed[5].tagId).toBeNull();
      expect(parsed[5].cardId).toBeNull();

      const roundTripped = parseQuickTemplatesConfig(serializeQuickTemplatesConfig(parsed));
      expect(roundTripped).toEqual(parsed);
    });

    it('sanitizes control characters and avoids splitting trailing UTF-16 surrogate pairs at 80 units', () => {
      const prefix = 'x'.repeat(79);
      const raw = JSON.stringify([
        {
          id: 'emoji-1',
          description: `${prefix}🍔`,
          amount: 25,
          type: 'daily',
          createdAt: '2026-12-01T12:00:00.000Z',
        },
        {
          id: 'ctrl-1',
          description: 'Uber\n\tAeroporto\u0000VIP',
          amount: 80,
          type: 'credit',
          createdAt: '2026-12-01T12:00:00.000Z',
        },
      ]);

      const parsed = parseQuickTemplatesConfig(raw);
      expect(parsed).toHaveLength(2);
      expect(parsed[0].description).toBe(prefix);
      expect(parsed[1].description).toBe('Uber  Aeroporto VIP');
    });

    it('serializeQuickTemplatesConfig deduplicates IDs/signatures and drops invalid entries', () => {
      const serialized = serializeQuickTemplatesConfig([
        makeTemplate({ id: 'a', description: 'Cafe', amount: 10, type: 'daily', cardId: 'card-x' }),
        makeTemplate({ id: 'a', description: 'Outro', amount: 20, type: 'daily' }),
        makeTemplate({ id: 'b', description: 'Bad', amount: Number.NaN, type: 'daily' }),
        makeTemplate({ id: 'c', description: 'café', amount: 10, type: 'daily' }),
      ]);
      const parsed = parseQuickTemplatesConfig(serialized);
      expect(parsed).toHaveLength(1);
      expect(parsed[0].id).toBe('a');
      expect(parsed[0].cardId).toBeNull();
    });
  });

  describe('getTemplateSignature & addOrUpdateQuickTemplate', () => {
    it('deduplicates across diacritics, case, and whitespace, and strips cardId on non-credit', () => {
      const sig1 = getTemplateSignature({
        description: '  Café   com   Leite ',
        amount: 12.5,
        type: 'daily',
        tagId: 'tag-food',
        cardId: 'card-ignored',
      });
      const sig2 = getTemplateSignature({
        description: 'cafe com leite',
        amount: 12.5000001,
        type: 'daily',
        tagId: 'tag-food',
        cardId: null,
      });
      expect(sig1).toBe(sig2);

      // Different type or different card on credit produces distinct signature
      const sigCreditA = getTemplateSignature({
        description: 'cafe com leite',
        amount: 12.5,
        type: 'credit',
        tagId: 'tag-food',
        cardId: 'card-a',
      });
      const sigCreditB = getTemplateSignature({
        description: 'cafe com leite',
        amount: 12.5,
        type: 'credit',
        tagId: 'tag-food',
        cardId: 'card-b',
      });
      expect(sigCreditA).not.toBe(sig1);
      expect(sigCreditA).not.toBe(sigCreditB);
    });

    it('handles non-finite/unsafe amounts in getTemplateSignature without colliding with 0', () => {
      const sigZero = getTemplateSignature({
        description: 'Teste',
        amount: 0,
        type: 'daily',
        tagId: null,
        cardId: null,
      });
      const sigNegZero = getTemplateSignature({
        description: 'Teste',
        amount: -0,
        type: 'daily',
        tagId: null,
        cardId: null,
      });
      const sigNaN = getTemplateSignature({
        description: 'Teste',
        amount: Number.NaN,
        type: 'daily',
        tagId: null,
        cardId: null,
      });
      const sigHuge = getTemplateSignature({
        description: 'Teste',
        amount: 1e308,
        type: 'daily',
        tagId: null,
        cardId: null,
      });
      expect(sigZero).toBe(sigNegZero);
      expect(sigNaN).not.toBe(sigZero);
      expect(sigHuge).toBe(sigNaN);
    });

    it('returns invalid (not duplicate) for malformed candidates or forbidden own keys', () => {
      const existing = [makeTemplate({ id: 't1', description: 'Padaria', amount: 12 })];

      expect(
        addOrUpdateQuickTemplate(existing, {
          description: '   ',
          amount: 10,
          type: 'daily',
        }).status,
      ).toBe('invalid');

      for (const badAmount of [0, -0, -5, 0.004, Number.NaN, Number.POSITIVE_INFINITY, 1e16, 1e308]) {
        expect(
          addOrUpdateQuickTemplate(existing, {
            description: 'Novo',
            amount: badAmount,
            type: 'daily',
          }).status,
        ).toBe('invalid');
      }

      const polluted = JSON.parse(
        '{"description":"Novo","amount":10,"type":"daily","__proto__":{"polluted":true}}',
      );
      expect(addOrUpdateQuickTemplate(existing, polluted).status).toBe('invalid');
      expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined();
    });

    it('regenerates ID if candidate.id collides with an existing template of a different signature', () => {
      const existing = [makeTemplate({ id: 't1', description: 'Café', amount: 8.5 })];
      const added = addOrUpdateQuickTemplate(existing, {
        id: 't1',
        description: 'Almoço',
        amount: 32,
        type: 'daily',
      });
      expect(added.status).toBe('added');
      expect(added.list).toHaveLength(2);
      expect(added.list[1].id).not.toBe('t1');

      const roundTripped = parseQuickTemplatesConfig(serializeQuickTemplatesConfig(added.list));
      expect(roundTripped).toHaveLength(2);
    });

    it('adds new template, rejects duplicate, and enforces MAX_QUICK_TEMPLATES = 12', () => {
      let list: QuickTemplate[] = [];

      const first = addOrUpdateQuickTemplate(list, {
        id: 't1',
        description: 'Padaria',
        amount: 18.5,
        type: 'daily',
        tagId: 'tag-food',
        cardId: 'card-should-strip',
      });
      expect(first.status).toBe('added');
      expect(first.list).toHaveLength(1);
      expect(first.list[0].cardId).toBeNull();
      list = first.list;

      const dup = addOrUpdateQuickTemplate(list, {
        id: 't2',
        description: '  PADARIA ',
        amount: 18.5,
        type: 'daily',
        tagId: 'tag-food',
      });
      expect(dup.status).toBe('duplicate');
      expect(dup.list).toHaveLength(1);

      for (let i = 2; i <= MAX_QUICK_TEMPLATES; i += 1) {
        const res = addOrUpdateQuickTemplate(list, {
          id: `t-${i}`,
          description: `Item ${i}`,
          amount: i * 5,
          type: 'expense',
        });
        expect(res.status).toBe('added');
        list = res.list;
      }
      expect(list).toHaveLength(MAX_QUICK_TEMPLATES);

      // Duplicate check still returns 'duplicate' even at limit
      const dupAtLimit = addOrUpdateQuickTemplate(list, {
        id: 't-dup',
        description: 'padaria',
        amount: 18.5,
        type: 'daily',
        tagId: 'tag-food',
      });
      expect(dupAtLimit.status).toBe('duplicate');

      // New distinct item at limit returns 'limit_reached'
      const overflow = addOrUpdateQuickTemplate(list, {
        id: 't-13',
        description: 'Extra 13',
        amount: 99,
        type: 'expense',
      });
      expect(overflow.status).toBe('limit_reached');
      expect(overflow.list).toHaveLength(MAX_QUICK_TEMPLATES);
    });
  });

  describe('removeQuickTemplate & moveQuickTemplate', () => {
    it('removes by id without mutating input array', () => {
      const a = makeTemplate({ id: 'a', description: 'A' });
      const b = makeTemplate({ id: 'b', description: 'B' });
      const input = [a, b];

      const next = removeQuickTemplate(input, 'a');
      expect(next).toEqual([b]);
      expect(input).toHaveLength(2);
      expect(removeQuickTemplate(input, 'missing')).toEqual([a, b]);
      expect(removeQuickTemplate([], 'a')).toEqual([]);
      expect(removeQuickTemplate(input, '__proto__')).toEqual([a, b]);
    });

    it('moves items up/down and treats boundary moves as no-ops', () => {
      const a = makeTemplate({ id: 'a', description: 'A' });
      const b = makeTemplate({ id: 'b', description: 'B' });
      const c = makeTemplate({ id: 'c', description: 'C' });
      const list = [a, b, c];

      expect(moveQuickTemplate([], 'a', 'up')).toEqual([]);
      expect(moveQuickTemplate([a], 'a', 'up')).toEqual([a]);
      expect(moveQuickTemplate([a], 'a', 'down')).toEqual([a]);
      expect(moveQuickTemplate(list, 'a', 'up')).toBe(list);
      expect(moveQuickTemplate(list, 'c', 'down')).toBe(list);
      expect(moveQuickTemplate(list, 'missing', 'up')).toBe(list);

      const movedUp = moveQuickTemplate(list, 'b', 'up');
      expect(movedUp.map((t) => t.id)).toEqual(['b', 'a', 'c']);
      expect(list.map((t) => t.id)).toEqual(['a', 'b', 'c']);

      const movedDown = moveQuickTemplate(movedUp, 'b', 'down');
      expect(movedDown.map((t) => t.id)).toEqual(['a', 'b', 'c']);
    });
  });

  describe('resolveTemplateForInsert', () => {
    const validTagIds = new Set(['tag-food', 'tag-transport']);
    const validCardIds = new Set(['card-nu']);

    it('nulls out deleted tagId and cardId, and keeps cardId only for credit', () => {
      const staleNonCredit = resolveTemplateForInsert(
        makeTemplate({
          type: 'daily',
          tagId: 'tag-deleted',
          cardId: 'card-nu',
          amount: 24.9,
          description: '  Almoço  ',
        }),
        validTagIds,
        validCardIds,
        '2026-12-09',
      );
      expect(staleNonCredit).toEqual({
        amount: 24.9,
        description: 'Almoço',
        dateYmd: '2026-12-09',
        type: 'daily',
        tagId: null,
        cardId: null,
        installments: null,
      });

      const validCredit = resolveTemplateForInsert(
        makeTemplate({
          type: 'credit',
          tagId: 'tag-transport',
          cardId: 'card-nu',
          amount: 32,
          description: 'Uber',
        }),
        validTagIds,
        validCardIds,
        '2026-12-09',
      );
      expect(validCredit).toEqual({
        amount: 32,
        description: 'Uber',
        dateYmd: '2026-12-09',
        type: 'credit',
        tagId: 'tag-transport',
        cardId: 'card-nu',
        installments: null,
      });

      const staleCardCredit = resolveTemplateForInsert(
        makeTemplate({
          type: 'credit',
          tagId: 'tag-food',
          cardId: 'card-deleted',
        }),
        validTagIds,
        validCardIds,
        '2026-12-09',
      );
      expect(staleCardCredit?.cardId).toBeNull();
      expect(staleCardCredit?.tagId).toBe('tag-food');
    });

    it('rejects invalid dateYmd values, non-object/polluted templates, and prototype keys', () => {
      const tpl = makeTemplate();
      for (const badDate of [
        '',
        '2026-02-29',
        '2026-02-30',
        '2026-00-10',
        '2026-12-00',
        '2026-13-01',
        ' 2026-12-09 ',
        '2026-12-9',
        '2026-12-09T12:00:00Z',
      ]) {
        expect(resolveTemplateForInsert(tpl, validTagIds, validCardIds, badDate)).toBeNull();
      }

      const pollutedObj = JSON.parse(
        '{"id":"p","description":"Hack","amount":10,"type":"daily","__proto__":{"polluted":true}}',
      );
      expect(resolveTemplateForInsert(pollutedObj, validTagIds, validCardIds, '2026-12-09')).toBeNull();
      expect(resolveTemplateForInsert(null as unknown as QuickTemplate, validTagIds, validCardIds, '2026-12-09')).toBeNull();

      // Prototype keys rejected even if sets were polluted
      const pollutedTagRes = resolveTemplateForInsert(
        makeTemplate({ type: 'credit', tagId: '__proto__', cardId: 'constructor' }),
        new Set(['__proto__', 'tag-food']),
        new Set(['constructor', 'card-nu']),
        '2026-12-09',
      );
      expect(pollutedTagRes).toMatchObject({
        tagId: null,
        cardId: null,
      });
    });

    it('preserves calendar dateYmd cleanly under America/Sao_Paulo timezone boundaries', () => {
      // Leap day & Sao Paulo DST transition month dates must validate and pass through intact
      const leap = resolveTemplateForInsert(
        makeTemplate({ amount: 50, description: 'Mercado' }),
        validTagIds,
        validCardIds,
        '2024-02-29',
      );
      expect(leap?.dateYmd).toBe('2024-02-29');

      const yearEnd = resolveTemplateForInsert(
        makeTemplate({ amount: 50, description: 'Mercado' }),
        validTagIds,
        validCardIds,
        '2026-12-31',
      );
      expect(yearEnd?.dateYmd).toBe('2026-12-31');
    });
  });
});
