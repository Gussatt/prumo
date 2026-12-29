import { describe, expect, it } from 'vitest';
import {
  MAX_QUICK_TEMPLATES,
  MAX_TEMPLATE_DESCRIPTION_LENGTH,
  QUICK_TEMPLATES_CONFIG_KEY,
  addOrUpdateQuickTemplate,
  getTemplateSignature,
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

    it('rejects NaN, Infinity, 0, negative, sub-cent, string, and unsafe-integer cent amounts', () => {
      const invalidCases: unknown[] = [
        { id: 'a', description: 'NaN', amount: Number.NaN, type: 'daily' },
        { id: 'b', description: 'Inf', amount: Number.POSITIVE_INFINITY, type: 'daily' },
        { id: 'c', description: 'NegInf', amount: Number.NEGATIVE_INFINITY, type: 'daily' },
        { id: 'd', description: 'Zero', amount: 0, type: 'daily' },
        { id: 'e', description: 'Neg', amount: -10, type: 'daily' },
        { id: 'f', description: 'Huge', amount: 1e20, type: 'daily' },
        { id: 'g', description: 'TooBigCents', amount: 1e14, type: 'daily' },
        { id: 'h', description: 'SubCent', amount: 0.004, type: 'daily' },
        { id: 'i', description: 'Str', amount: '12.50', type: 'daily' },
      ];

      expect(parseQuickTemplatesConfig(JSON.stringify(invalidCases))).toEqual([]);

      // Direct non-JSON NaN/Infinity objects via serialization / resolve checks
      expect(
        resolveTemplateForInsert(
          makeTemplate({ amount: Number.NaN }),
          new Set(['tag-food']),
          new Set(),
          '2026-12-09',
        ),
      ).toBeNull();
      expect(
        resolveTemplateForInsert(
          makeTemplate({ amount: Number.POSITIVE_INFINITY }),
          new Set(['tag-food']),
          new Set(),
          '2026-12-09',
        ),
      ).toBeNull();
      expect(
        resolveTemplateForInsert(
          makeTemplate({ amount: 1e20 }),
          new Set(['tag-food']),
          new Set(),
          '2026-12-09',
        ),
      ).toBeNull();
      expect(
        resolveTemplateForInsert(
          makeTemplate({ amount: 0 }),
          new Set(['tag-food']),
          new Set(),
          '2026-12-09',
        ),
      ).toBeNull();
      expect(
        resolveTemplateForInsert(
          makeTemplate({ amount: -10 }),
          new Set(['tag-food']),
          new Set(),
          '2026-12-09',
        ),
      ).toBeNull();
    });

    it('rejects prototype keys (__proto__, constructor, prototype) in object keys and id/tagId/cardId', () => {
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
    });

    it('strips cardId when type !== credit, caps description at 80 chars, and caps list at 12', () => {
      const longDesc = 'A'.repeat(100);
      const items = Array.from({ length: 15 }, (_, idx) => ({
        id: `id-${idx}`,
        description: idx === 0 ? `  ${longDesc}  ` : `Item ${idx}`,
        amount: 10 + idx,
        type: idx === 1 ? 'credit' : 'daily',
        tagId: 'tag-1',
        cardId: 'card-1',
        createdAt: '2026-12-01T12:00:00.000Z',
      }));

      const parsed = parseQuickTemplatesConfig(JSON.stringify(items));
      expect(parsed).toHaveLength(MAX_QUICK_TEMPLATES);
      expect(parsed[0].description).toHaveLength(80);
      expect(parsed[0].cardId).toBeNull();
      expect(parsed[1].type).toBe('credit');
      expect(parsed[1].cardId).toBe('card-1');

      const roundTripped = parseQuickTemplatesConfig(serializeQuickTemplatesConfig(parsed));
      expect(roundTripped).toEqual(parsed);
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
    });

    it('moves items up/down and treats boundary moves as no-ops', () => {
      const a = makeTemplate({ id: 'a', description: 'A' });
      const b = makeTemplate({ id: 'b', description: 'B' });
      const c = makeTemplate({ id: 'c', description: 'C' });
      const list = [a, b, c];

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

    it('rejects invalid dateYmd values and prototype keys', () => {
      const tpl = makeTemplate();
      expect(resolveTemplateForInsert(tpl, validTagIds, validCardIds, '')).toBeNull();
      expect(resolveTemplateForInsert(tpl, validTagIds, validCardIds, '2026-02-30')).toBeNull();
      expect(resolveTemplateForInsert(tpl, validTagIds, validCardIds, '2026-13-01')).toBeNull();
      expect(resolveTemplateForInsert(tpl, validTagIds, validCardIds, '2026-12-09T12:00:00Z')).toBeNull();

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
