import { describe, expect, it } from 'vitest';
import {
  parseAmountToCents,
  parseSearchFilters,
  removeFilterToken,
} from './searchFilterParser';

describe('parseAmountToCents', () => {
  it('parses integer, PT-BR, and EN decimal formats into integer cents', () => {
    expect(parseAmountToCents('200')).toBe(20000);
    expect(parseAmountToCents('0')).toBe(0);
    expect(parseAmountToCents('120,50')).toBe(12050);
    expect(parseAmountToCents('120.50')).toBe(12050);
    expect(parseAmountToCents('1.200,50')).toBe(120050);
    expect(parseAmountToCents('1,200.50')).toBe(120050);
    expect(parseAmountToCents('1.200')).toBe(120000);
    expect(parseAmountToCents('1,200')).toBe(120000);
    expect(parseAmountToCents('0,50')).toBe(50);
    expect(parseAmountToCents('0.50')).toBe(50);
    expect(parseAmountToCents('19.99')).toBe(1999);
    expect(parseAmountToCents('R$1.200,50')).toBe(120050);
  });

  it('returns null for malformed numeric strings', () => {
    expect(parseAmountToCents('')).toBeNull();
    expect(parseAmountToCents('abc')).toBeNull();
    expect(parseAmountToCents('1.2.3')).toBeNull();
    expect(parseAmountToCents('1,2,3')).toBeNull();
    expect(parseAmountToCents('120,50.00')).toBeNull();
  });
});

describe('parseSearchFilters', () => {
  it('parses all five amount comparison operators with optional R$ prefix and ranges', () => {
    const parsed = parseSearchFilters('>200 >=R$1.200,50 <50.25 <=R$100 =1,200.50');
    expect(parsed.hasFilters).toBe(true);
    expect(parsed.hasInvalidFilter).toBe(false);
    expect(parsed.amountFilters).toEqual([
      { op: '>', cents: 20000 },
      { op: '>=', cents: 120050 },
      { op: '<', cents: 5025 },
      { op: '<=', cents: 10000 },
      { op: '=', cents: 120050 },
    ]);
    expect(parsed.chips.map((c) => c.raw)).toEqual([
      '>200',
      '>=R$1.200,50',
      '<50.25',
      '<=R$100',
      '=1,200.50',
    ]);
  });

  it('parses spaced amount operators like > R$ 200 and >= 50', () => {
    const parsed = parseSearchFilters('> R$ 200 <= 500,50');
    expect(parsed.hasFilters).toBe(true);
    expect(parsed.amountFilters).toEqual([
      { op: '>', cents: 20000 },
      { op: '<=', cents: 50050 },
    ]);
    expect(parsed.chips[0]).toMatchObject({
      kind: 'amount',
      raw: '> R$ 200',
      start: 0,
      end: 8,
    });
  });

  it('maps PT, EN, and accented type: aliases and marks unknown type:foo invalid', () => {
    const aliases: Array<[string, string]> = [
      ['type:income', 'income'],
      ['type:entrada', 'income'],
      ['type:entradas', 'income'],
      ['type:receita', 'income'],
      ['type:Salário', 'income'],
      ['type:expense', 'expense'],
      ['type:saída', 'expense'],
      ['type:saídas', 'expense'],
      ['type:despesa', 'expense'],
      ['type:fixa', 'expense'],
      ['type:daily', 'daily'],
      ['type:diário', 'daily'],
      ['type:savings', 'savings'],
      ['type:economia', 'savings'],
      ['type:economias', 'savings'],
      ['type:investimento', 'savings'],
      ['type:poupança', 'savings'],
      ['type:credit', 'credit'],
      ['type:cartão', 'credit'],
      ['type:cartões', 'credit'],
      ['type:crédito', 'credit'],
      ['type:card', 'credit'],
    ];

    for (const [token, expected] of aliases) {
      const parsed = parseSearchFilters(token);
      expect(parsed.hasFilters).toBe(true);
      expect(parsed.hasInvalidFilter).toBe(false);
      expect(parsed.typeFilters).toEqual([expected]);
    }

    const unknown = parseSearchFilters('type:foo');
    expect(unknown.hasFilters).toBe(true);
    expect(unknown.hasInvalidFilter).toBe(true);
    expect(unknown.typeFilters).toEqual([]);
    expect(unknown.chips[0]).toMatchObject({
      kind: 'type',
      raw: 'type:foo',
      isValid: false,
      txType: null,
    });
  });

  it('parses single-word and quoted tag: operators without splitting quoted values', () => {
    const single = parseSearchFilters('tag:Alimentação');
    expect(single.hasFilters).toBe(true);
    expect(single.tagFilters).toEqual(['alimentacao']);
    expect(single.freeTextTokens).toEqual([]);

    const doubleQuoted = parseSearchFilters('tag:"Alimentação Fora" cafe');
    expect(doubleQuoted.hasFilters).toBe(true);
    expect(doubleQuoted.tagFilters).toEqual(['alimentacao fora']);
    expect(doubleQuoted.freeTextTokens).toEqual(['cafe']);
    expect(doubleQuoted.chips[0]).toMatchObject({
      kind: 'tag',
      raw: 'tag:"Alimentação Fora"',
      start: 0,
      end: 22,
    });

    const singleQuoted = parseSearchFilters("tag:'Lazer FDS'");
    expect(singleQuoted.tagFilters).toEqual(['lazer fds']);

    const unclosedTagQuote = parseSearchFilters('tag:"alimentacao');
    expect(unclosedTagQuote.tagFilters).toEqual(['alimentacao']);
  });

  it('parses untagged and its PT aliases while keeping quoted "untagged" as a phrase', () => {
    for (const kw of ['untagged', 'sem-tag', 'semtag', 'SEM-TAG']) {
      const parsed = parseSearchFilters(kw);
      expect(parsed.hasFilters).toBe(true);
      expect(parsed.untagged).toBe(true);
      expect(parsed.chips[0].kind).toBe('untagged');
    }

    const quoted = parseSearchFilters('"untagged"');
    expect(quoted.hasFilters).toBe(false);
    expect(quoted.untagged).toBe(false);
    expect(quoted.quotedPhrases).toEqual(['untagged']);
  });

  it('validates month:YYYY-MM and rejects out-of-range months', () => {
    const valid = parseSearchFilters('month:2026-05');
    expect(valid.hasFilters).toBe(true);
    expect(valid.hasInvalidFilter).toBe(false);
    expect(valid.monthFilters).toEqual(['2026-05']);

    for (const bad of ['month:2026-13', 'month:2026-00', 'month:2026-5', 'month:abc']) {
      const invalid = parseSearchFilters(bad);
      expect(invalid.hasFilters).toBe(true);
      expect(invalid.hasInvalidFilter).toBe(true);
      expect(invalid.monthFilters).toEqual([]);
      expect(invalid.chips[0].isValid).toBe(false);
    }
  });

  it('parses standalone double/single quoted phrases and handles unclosed trailing quotes', () => {
    const parsed = parseSearchFilters('"Café da Manhã" \'aluguel ap\' nubank');
    expect(parsed.hasFilters).toBe(false);
    expect(parsed.quotedPhrases).toEqual(['cafe da manha', 'aluguel ap']);
    expect(parsed.freeTextTokens).toEqual(['nubank']);

    const unclosed = parseSearchFilters('nubank "cafe da');
    expect(unclosed.quotedPhrases).toEqual(['cafe da']);
    expect(unclosed.freeTextTokens).toEqual(['nubank']);

    const bareTrailingQuote = parseSearchFilters('cafe "');
    expect(bareTrailingQuote.quotedPhrases).toEqual([]);
    expect(bareTrailingQuote.freeTextTokens).toEqual(['cafe']);
  });

  it('ignores incomplete trailing typing tokens without marking invalid or flashing empty', () => {
    const incompleteQueries = [
      'cafe >',
      'cafe >=',
      'cafe >R',
      'cafe >R$',
      'cafe > R$',
      'cafe type:',
      'cafe type:""',
      'cafe tag:',
      'cafe tag:"',
      'cafe month:',
      'cafe month:2026',
      'cafe month:2026-',
      'cafe month:2026-0',
      'cafe month:2026-1',
    ];

    for (const q of incompleteQueries) {
      const parsed = parseSearchFilters(q);
      expect(parsed.hasInvalidFilter).toBe(false);
      expect(parsed.freeTextTokens).toEqual(['cafe']);
      expect(parsed.chips).toEqual([]);
    }

    const soloIncomplete = parseSearchFilters('type:');
    expect(soloIncomplete.hasInvalidFilter).toBe(false);
    expect(soloIncomplete.hasFilters).toBe(false);
  });

  it('marks hasFilters true on quick-add collision queries like type:credit 100 and untagged 50', () => {
    expect(parseSearchFilters('type:credit 100').hasFilters).toBe(true);
    expect(parseSearchFilters('untagged 50').hasFilters).toBe(true);
  });
});

describe('removeFilterToken', () => {
  it('removes chips cleanly without corrupting neighboring tokens or internal quoted spaces', () => {
    const query = '  "cafe   da manha"   tag:"alimentacao fora"   >R$200  type:credit ';
    const parsed = parseSearchFilters(query);
    expect(parsed.chips).toHaveLength(3);

    // Remove middle chip (tag:"alimentacao fora")
    const afterTagRemoved = removeFilterToken(query, parsed.chips[0]);
    expect(afterTagRemoved).toBe('"cafe   da manha" >R$200  type:credit');

    // Remove first chip from remaining
    const parsed2 = parseSearchFilters(afterTagRemoved);
    const afterAmountRemoved = removeFilterToken(afterTagRemoved, parsed2.chips[0]);
    expect(afterAmountRemoved).toBe('"cafe   da manha" type:credit');

    // Remove last chip
    const parsed3 = parseSearchFilters(afterAmountRemoved);
    const afterTypeRemoved = removeFilterToken(afterAmountRemoved, parsed3.chips[0]);
    expect(afterTypeRemoved).toBe('"cafe   da manha"');
  });

  it('removes the leading or sole chip cleanly', () => {
    const q1 = 'type:credit cafe';
    const c1 = parseSearchFilters(q1).chips[0];
    expect(removeFilterToken(q1, c1)).toBe('cafe');

    const q2 = 'untagged';
    const c2 = parseSearchFilters(q2).chips[0];
    expect(removeFilterToken(q2, c2)).toBe('');
  });

  it('preserves $ signs in operator labels when used with $-safe interpolation', () => {
    const template = 'Remover filtro {filter}';
    const value = '>R$200';
    const formatted = template.replace('{filter}', () => value);
    expect(formatted).toBe('Remover filtro >R$200');
  });
});
