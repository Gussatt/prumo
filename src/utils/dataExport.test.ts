import { describe, it, expect } from 'vitest';
import { serializeBackup, parseBackup, transactionsToCsv } from './dataExport';
import type { Transaction, Tag } from '../db/db';

describe('dataExport', () => {
  const sampleTx: Transaction = {
    id: 'tx-1',
    amount: 123.45,
    type: 'expense',
    date: '2026-06-15T12:00:00.000Z',
    tagId: 'tag-1',
    isRecurring: false,
    description: 'Café, "padaria"',
  };
  const sampleTag: Tag = {
    id: 'tag-1',
    userId: '',
    name: 'Alimentação',
    color: '#B9F6CA',
    calcSaldos: true,
    calcPerformance: true,
    calcEconomizado: true,
    calcCustoVida: true,
    calcDiarioMedio: true,
  };

  it('round-trips backup JSON cleanly', () => {
    const raw = serializeBackup({
      transactions: [sampleTx],
      budgetCategories: [],
      tags: [sampleTag],
      tagKeywords: [],
      dailyStatus: [],
      config: [{ key: 'user_name', value: 'Gus' }],
    });
    const parsed = parseBackup(raw);
    expect(parsed.version).toBe(1);
    expect(parsed.transactions).toHaveLength(1);
    expect(parsed.tags[0].name).toBe('Alimentação');
  });

  it('rejects malformed or unsupported backups', () => {
    expect(() => parseBackup('not json')).toThrow();
    expect(() => parseBackup('{"version": 99}')).toThrow();
  });

  it('escapes commas and quotes in CSV export', () => {
    const csv = transactionsToCsv([sampleTx], [sampleTag]);
    const lines = csv.split('\n');
    expect(lines[0]).toContain('id,date,type,amount,description,tag');
    expect(lines[1]).toContain('"Café, ""padaria"""');
    expect(lines[1]).toContain('Alimentação');
  });
});
