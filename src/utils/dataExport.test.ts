import { describe, it, expect } from 'vitest';
import { serializeBackup, parseBackup, transactionsToCsv } from './dataExport';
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
