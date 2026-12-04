import { describe, it, expect } from 'vitest';
import { serializeBackup, parseBackup, summarizeBackup, transactionsToCsv } from './dataExport';
import type { Transaction, Tag, CreditCard } from '../db/db';

describe('dataExport', () => {
  const sampleTx: Transaction = {
    id: 'tx-1',
    userId: 'user-secret',
    deletedAt: null,
    amount: 123.45,
    type: 'expense',
    date: '2026-06-15T12:00:00.000Z',
    tagId: 'tag-1',
    isRecurring: false,
    description: 'Café, "padaria"',
    cardId: 'card-1',
    installmentIndex: 1,
    installmentTotal: 3,
    installmentGroupId: 'grp-1',
  };
  const sampleTag: Tag = {
    id: 'tag-1',
    userId: 'user-secret',
    deletedAt: null,
    name: 'Alimentação',
    color: '#B9F6CA',
    calcSaldos: true,
    calcPerformance: true,
    calcEconomizado: true,
    calcCustoVida: true,
    calcDiarioMedio: true,
  };
  const sampleCard: CreditCard = {
    id: 'card-1',
    userId: 'user-secret',
    deletedAt: null,
    name: 'Nubank',
    closingDay: 10,
    dueDay: 17,
    color: '#820AD1',
  };

  it('round-trips backup JSON cleanly, including creditCards, while stripping local-only config & sync metadata', () => {
    const raw = serializeBackup({
      transactions: [sampleTx],
      budgetCategories: [],
      tags: [sampleTag],
      tagKeywords: [],
      dailyStatus: [],
      config: [
        { key: 'user_name', value: 'Gus' },
        { key: 'last_synced_at', value: '2026-06-15T12:00:00.000Z' },
        { key: 'cloud_migrated_user_id', value: 'user-secret' },
        { key: 'last_signed_in_user_id', value: 'user-secret' },
      ],
      creditCards: [sampleCard],
    });
    const parsed = parseBackup(raw);
    expect(parsed.version).toBe(1);
    expect(parsed.transactions).toHaveLength(1);
    expect(parsed.transactions[0].userId).toBeUndefined();
    expect(parsed.transactions[0].deletedAt).toBeUndefined();
    expect(parsed.tags[0].name).toBe('Alimentação');
    expect(parsed.tags[0].userId).toBeUndefined();
    expect(parsed.creditCards).toHaveLength(1);
    expect(parsed.creditCards?.[0].name).toBe('Nubank');
    expect(parsed.creditCards?.[0].userId).toBeUndefined();
    expect(parsed.config).toEqual([{ key: 'user_name', value: 'Gus' }]);
  });

  it('rejects malformed, unsupported, or invalid creditCards backups', () => {
    expect(() => parseBackup('not json')).toThrow();
    expect(() => parseBackup('{"version": 99}')).toThrow();
    expect(() => parseBackup('{"version": 1, "transactions": [], "creditCards": "bad"}')).toThrow();
    expect(() => parseBackup('{"version": 1, "transactions": [], "creditCards": [{"id": ""}]}')).toThrow();
    expect(() =>
      parseBackup('{"version": 1, "transactions": [{"id": "t1", "amount": "NaN", "type": "expense", "date": "2026-01-01"}]}')
    ).toThrow();
    expect(() =>
      parseBackup('{"version": 1, "transactions": [{"id": "t1", "amount": 10, "type": "bogus", "date": "2026-01-01"}]}')
    ).toThrow();
  });

  it('rejects non-numeric/boolean/empty-string/negative amounts, invalid card days, and empty tagKeywords', () => {
    for (const badAmount of [null, false, true, '', '   ', [], {}, -1]) {
      expect(() =>
        parseBackup(
          JSON.stringify({
            version: 1,
            transactions: [{ id: 't1', amount: badAmount, type: 'expense', date: '2026-01-01' }],
          })
        )
      ).toThrow();

      expect(() =>
        parseBackup(
          JSON.stringify({
            version: 1,
            transactions: [],
            budgetCategories: [{ id: 'bc-1', name: 'Moradia', monthlyAmount: badAmount }],
          })
        )
      ).toThrow();
    }

    // Rejects out-of-range or non-integer closingDay / dueDay
    for (const badDay of [0, 32, -5, 10.5, '', true, 'abc']) {
      expect(() =>
        parseBackup(
          JSON.stringify({
            version: 1,
            transactions: [],
            creditCards: [{ id: 'c1', name: 'Card', closingDay: badDay, dueDay: 10 }],
          })
        )
      ).toThrow();
      expect(() =>
        parseBackup(
          JSON.stringify({
            version: 1,
            transactions: [],
            creditCards: [{ id: 'c1', name: 'Card', closingDay: 10, dueDay: badDay }],
          })
        )
      ).toThrow();
    }

    // Normalizes omitted closingDay / dueDay to null and filters blank tagKeywords
    const parsed = parseBackup(
      JSON.stringify({
        version: 1,
        transactions: [],
        creditCards: [{ id: 'c-ok', name: 'Nubank' }],
        tagKeywords: [
          { id: '', tagId: 'tag-1', keyword: 'uber' },
          { id: 'kw-1', tagId: '   ', keyword: 'uber' },
          { id: 'kw-2', tagId: 'tag-1', keyword: '   ' },
          { id: ' kw-valid ', tagId: ' tag-1 ', keyword: ' uber ' },
        ],
      })
    );
    expect(parsed.creditCards?.[0]).toMatchObject({
      id: 'c-ok',
      name: 'Nubank',
      closingDay: null,
      dueDay: null,
    });
    expect(parsed.tagKeywords).toEqual([{ id: 'kw-valid', tagId: 'tag-1', keyword: 'uber' }]);
  });

  it('summarizes backup item counts accurately', () => {
    const raw = serializeBackup({
      transactions: [sampleTx],
      budgetCategories: [{ id: 'bc-1', name: 'Mercado', monthlyAmount: 800 }],
      tags: [sampleTag],
      tagKeywords: [{ id: 'kw-1', tagId: 'tag-1', keyword: 'cafe' }],
      dailyStatus: [{ date: '2026-06-15', isChecked: true }],
      config: [{ key: 'daily_divisor', value: '30' }],
      creditCards: [sampleCard],
    });
    const summary = summarizeBackup(parseBackup(raw));
    expect(summary.transactions).toBe(1);
    expect(summary.budgetCategories).toBe(1);
    expect(summary.tags).toBe(1);
    expect(summary.creditCards).toBe(1);
    expect(summary.dailyStatus).toBe(1);
  });

  it('escapes commas and quotes and includes card/installment columns in CSV export', () => {
    const csv = transactionsToCsv([sampleTx], [sampleTag]);
    const lines = csv.split('\n');
    expect(lines[0]).toBe(
      'id,date,type,amount,description,tag,isRecurring,recurringFrequency,cardId,installmentIndex,installmentTotal,installmentGroupId'
    );
    expect(lines[1]).toContain('"Café, ""padaria"""');
    expect(lines[1]).toContain('Alimentação');
    expect(lines[1]).toContain('card-1,1,3,grp-1');
  });
});
