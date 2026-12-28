import { describe, expect, it } from 'vitest';
import { parseCommandPaletteQuickAdd } from './commandPaletteQuickAdd';
import {
  formatTagFilterToken,
  getTrailingTagQuery,
  parseAmountToCents,
  parseSearchFilters,
  removeFilterToken,
  shouldSuppressQuickAdd,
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
    expect(parseAmountToCents('1.000.000,50')).toBe(100000050);
    expect(parseAmountToCents('1,000,000.50')).toBe(100000050);
    expect(parseAmountToCents('0,50')).toBe(50);
    expect(parseAmountToCents('0.50')).toBe(50);
    expect(parseAmountToCents('0,500')).toBe(50);
    expect(parseAmountToCents('120,')).toBe(12000);
    expect(parseAmountToCents('19.99')).toBe(1999);
    expect(parseAmountToCents('9999999999.99')).toBe(999999999999);
    expect(parseAmountToCents('R$1.200,50')).toBe(120050);
  });

  it('returns null for malformed, negative, scientific, or overflowing numeric strings', () => {
    expect(parseAmountToCents('')).toBeNull();
    expect(parseAmountToCents('abc')).toBeNull();
    expect(parseAmountToCents('1.2.3')).toBeNull();
    expect(parseAmountToCents('1,2,3')).toBeNull();
    expect(parseAmountToCents('120,50.00')).toBeNull();
    expect(parseAmountToCents('1.23,45')).toBeNull();
    expect(parseAmountToCents('120,50.')).toBeNull();
    expect(parseAmountToCents('-50')).toBeNull();
    expect(parseAmountToCents('1e16')).toBeNull();
    expect(parseAmountToCents('99999999999999')).toBeNull();
    expect(parseAmountToCents('10000000000')).toBeNull();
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

  it('parses spaced amount operators like > R$ 200 and >= 50 without swallowing >R 100', () => {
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

    const malformedPrefix = parseSearchFilters('>R 100');
    expect(malformedPrefix.amountFilters).toEqual([]);
    expect(malformedPrefix.freeTextTokens).toEqual(['>r', '100']);
  });

  it('marks negative, scientific-notation, and overflowing amount filters invalid', () => {
    for (const bad of [
      '>1e16',
      '>=1e5',
      '>99999999999999',
      '>-50',
      '<-10',
      '>R$-50',
      '> -50',
      '> R$ -50',
      '> R$ 1e16',
      '> R$ 99999999999999',
    ]) {
      const parsed = parseSearchFilters(bad);
      expect(parsed.hasFilters, bad).toBe(true);
      expect(parsed.hasInvalidFilter, bad).toBe(true);
      expect(parsed.amountFilters, bad).toEqual([]);
      expect(parsed.chips, bad).toHaveLength(1);
      expect(parsed.chips[0].kind, bad).toBe('amount');
      expect(parsed.chips[0].isValid, bad).toBe(false);
    }
  });

  it('maps PT, EN, and accented type: aliases and marks unknown or prototype-key values invalid', () => {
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

    for (const badType of [
      'type:foo',
      'type:toString',
      'type:constructor',
      'type:__proto__',
      'type:valueOf',
      'type:hasOwnProperty',
    ]) {
      const unknown = parseSearchFilters(badType);
      expect(unknown.hasFilters, badType).toBe(true);
      expect(unknown.hasInvalidFilter, badType).toBe(true);
      expect(unknown.typeFilters, badType).toEqual([]);
      expect(unknown.chips[0], badType).toMatchObject({
        kind: 'type',
        raw: badType,
        isValid: false,
        txType: null,
      });
    }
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

    const unclosedMultiWordTag = parseSearchFilters('tag:"alimentacao fora');
    expect(unclosedMultiWordTag.tagFilters).toEqual(['alimentacao fora']);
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

  it('validates month:YYYY-MM and rejects out-of-range or malformed months', () => {
    const valid = parseSearchFilters('month:2026-05');
    expect(valid.hasFilters).toBe(true);
    expect(valid.hasInvalidFilter).toBe(false);
    expect(valid.monthFilters).toEqual(['2026-05']);

    const quotedValid = parseSearchFilters('month:"2026-12"');
    expect(quotedValid.hasInvalidFilter).toBe(false);
    expect(quotedValid.monthFilters).toEqual(['2026-12']);

    for (const bad of [
      'month:2026-13',
      'month:2026-00',
      'month:2026-5',
      'month:2026-2',
      'month:2026-02-15',
      'month:abc',
    ]) {
      const invalid = parseSearchFilters(bad);
      expect(invalid.hasFilters, bad).toBe(true);
      expect(invalid.hasInvalidFilter, bad).toBe(true);
      expect(invalid.monthFilters, bad).toEqual([]);
      expect(invalid.chips[0].isValid, bad).toBe(false);
    }

    const nonTrailingIncomplete = parseSearchFilters('month:2026-1 cafe');
    expect(nonTrailingIncomplete.hasInvalidFilter).toBe(true);
    expect(nonTrailingIncomplete.chips[0]).toMatchObject({
      kind: 'month',
      raw: 'month:2026-1',
      isValid: false,
    });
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

  it('ignores incomplete trailing typing tokens without marking invalid while flagging hasIncompleteOperator', () => {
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
      'cafe tag:"   "',
      'cafe month:',
      'cafe month:2026',
      'cafe month:2026-',
      'cafe month:2026-0',
      'cafe month:2026-1',
    ];

    for (const q of incompleteQueries) {
      const parsed = parseSearchFilters(q);
      expect(parsed.hasInvalidFilter, q).toBe(false);
      expect(parsed.hasIncompleteOperator, q).toBe(true);
      expect(parsed.freeTextTokens, q).toEqual(['cafe']);
      expect(parsed.chips, q).toEqual([]);
    }

    const soloIncomplete = parseSearchFilters('type:');
    expect(soloIncomplete.hasInvalidFilter).toBe(false);
    expect(soloIncomplete.hasFilters).toBe(false);
    expect(soloIncomplete.hasIncompleteOperator).toBe(true);
  });

  it('suppresses quick-add on all structured, quoted, and incomplete collision queries', () => {
    const collisionQueries = [
      'type:credit 100',
      'tag:food 50',
      'untagged 50',
      'month:2026-12 50',
      '>200 100',
      '"ifood" 45',
      "'ifood' 45",
      '"ifood 45',
      'type: 100',
      'tag: 50',
      'month: 50',
      'cafe 10 >',
      'cafe 10 > R$',
      '>R$ foo 50',
      '>1e16 50',
      '>-50 50',
    ];

    for (const query of collisionQueries) {
      const parsed = parseSearchFilters(query);
      expect(shouldSuppressQuickAdd(parsed), query).toBe(true);
      const preview = shouldSuppressQuickAdd(parsed)
        ? null
        : parseCommandPaletteQuickAdd({
            query,
            todayYmd: '2026-12-27',
            tags: [],
            tagKeywords: [],
            creditCards: [],
          });
      expect(preview, query).toBeNull();
    }

    // Normal quick-add expressions remain unsuppressed
    for (const normalQuery of ['cafe 45', 'R$ 45 almoço', 'pizza 2x 80 cartao']) {
      const parsed = parseSearchFilters(normalQuery);
      expect(shouldSuppressQuickAdd(parsed), normalQuery).toBe(false);
      expect(
        parseCommandPaletteQuickAdd({
          query: normalQuery,
          todayYmd: '2026-12-27',
          tags: [],
          tagKeywords: [],
          creditCards: [],
        }),
        normalQuery,
      ).not.toBeNull();
    }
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

  it('removes the exact duplicate chip span and handles adjacent quoted tokens', () => {
    const dupQuery = '>50 cafe >50';
    const dupChips = parseSearchFilters(dupQuery).chips;
    expect(dupChips).toHaveLength(2);
    expect(removeFilterToken(dupQuery, dupChips[0])).toBe('cafe >50');
    expect(removeFilterToken(dupQuery, dupChips[1])).toBe('>50 cafe');

    const onlyDups = '>50 >50';
    const onlyDupChips = parseSearchFilters(onlyDups).chips;
    expect(removeFilterToken(onlyDups, onlyDupChips[0])).toBe('>50');
    expect(removeFilterToken(onlyDups, onlyDupChips[1])).toBe('>50');

    const adjacent = '"a b"type:credit';
    const adjacentChips = parseSearchFilters(adjacent).chips;
    expect(adjacentChips).toHaveLength(1);
    expect(removeFilterToken(adjacent, adjacentChips[0])).toBe('"a b"');

    // Stale span fallback and empty chip.raw guard
    expect(removeFilterToken('a >50 b', { raw: '>50', start: 99, end: 102 })).toBe('a b');
    expect(removeFilterToken('a >50 b', { raw: '', start: 0, end: 0 })).toBe('a >50 b');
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

describe('getTrailingTagQuery', () => {
  it('extracts active trailing tag: tokens including empty, accented, and unclosed quoted tokens', () => {
    expect(getTrailingTagQuery('tag:')).toEqual({
      start: 0,
      end: 4,
      raw: 'tag:',
      partial: '',
    });

    expect(getTrailingTagQuery('type:credit tag:Alimentação')).toEqual({
      start: 12,
      end: 27,
      raw: 'tag:Alimentação',
      partial: 'alimentacao',
    });

    expect(getTrailingTagQuery('tag:"Alim ')).toEqual({
      start: 0,
      end: 10,
      raw: 'tag:"Alim ',
      partial: 'alim',
    });

    expect(getTrailingTagQuery('cafe tag:"Alimentação F')).toEqual({
      start: 5,
      end: 23,
      raw: 'tag:"Alimentação F',
      partial: 'alimentacao f',
    });

    expect(getTrailingTagQuery('month:2026-12 tag:"alim f')).toEqual({
      start: 14,
      end: 25,
      raw: 'tag:"alim f',
      partial: 'alim f',
    });

    expect(getTrailingTagQuery("tag:'alim ")).toEqual({
      start: 0,
      end: 10,
      raw: "tag:'alim ",
      partial: 'alim',
    });

    expect(getTrailingTagQuery('tag:"foo \\"bar')).toEqual({
      start: 0,
      end: 14,
      raw: 'tag:"foo \\"bar',
      partial: 'foo "bar',
    });

    expect(getTrailingTagQuery('tag:"foo \\"')).toEqual({
      start: 0,
      end: 11,
      raw: 'tag:"foo \\"',
      partial: 'foo "',
    });

    expect(getTrailingTagQuery('"a b"tag:Mor')).toEqual({
      start: 5,
      end: 12,
      raw: 'tag:Mor',
      partial: 'mor',
    });
  });

  it('returns null on trailing space, standalone quoted tokens, empty queries, or non-tag tokens', () => {
    expect(getTrailingTagQuery('')).toBeNull();
    expect(getTrailingTagQuery('   ')).toBeNull();
    expect(getTrailingTagQuery('cafe')).toBeNull();
    expect(getTrailingTagQuery('type:credit')).toBeNull();
    expect(getTrailingTagQuery('tag:Food ')).toBeNull();
    expect(getTrailingTagQuery('tag:"Alimentação Fora" ')).toBeNull();
    expect(getTrailingTagQuery('"tag:Food"')).toBeNull();
    expect(getTrailingTagQuery('"tag:foo"')).toBeNull();
    expect(getTrailingTagQuery('tag:Food cafe')).toBeNull();
  });
});

describe('formatTagFilterToken', () => {
  it('formats tag tokens and round-trips cleanly through parseSearchFilters', () => {
    const cases: Array<[string, string, string]> = [
      ['Alimentação', 'tag:Alimentação', 'alimentacao'],
      ['Alimentação Fora', 'tag:"Alimentação Fora"', 'alimentacao fora'],
      ["Bob's", 'tag:"Bob\'s"', "bob's"],
      ['Cafe "Top"', 'tag:\'Cafe "Top"\'', 'cafe "top"'],
      ['foo "bar" \'baz\'', 'tag:"foo \\"bar\\" \'baz\'"', 'foo "bar" \'baz\''],
      ['foo "bar baz" \'qux\'', 'tag:"foo \\"bar baz\\" \'qux\'"', 'foo "bar baz" \'qux\''],
      ['a\\b "c" \'d\'\\', 'tag:"a\\\\b \\"c\\" \'d\'\\\\"', 'a\\b "c" \'d\'\\'],
      ['Cafe \\ Day', 'tag:"Cafe \\\\ Day"', 'cafe \\ day'],
      ['Cafe\\Top', 'tag:Cafe\\Top', 'cafe\\top'],
      ['foo\\"bar', 'tag:\'foo\\\\"bar\'', 'foo\\"bar'],
    ];

    for (const [name, expectedToken, expectedNormalized] of cases) {
      const token = formatTagFilterToken(name);
      expect(token, name).toBe(expectedToken);

      const query = `${token} cafe`;
      const parsed = parseSearchFilters(query);
      expect(parsed.hasInvalidFilter, name).toBe(false);
      expect(parsed.tagFilters, name).toEqual([expectedNormalized]);
      expect(parsed.freeTextTokens, name).toEqual(['cafe']);
      expect(parsed.chips, name).toHaveLength(1);
      expect(removeFilterToken(query, parsed.chips[0]), name).toBe('cafe');
      expect(getTrailingTagQuery(`${token} `), name).toBeNull();
    }

    expect(formatTagFilterToken('   ')).toBe('tag:');
  });
});
