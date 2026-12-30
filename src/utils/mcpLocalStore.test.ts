import { describe, expect, it } from 'vitest';
import type { McpTransactionDraft } from './mcpTransactions';
import {
  createInMemoryMcpStore,
  parseBackupJson,
  serializeBackupJson,
  type SheetingBackup,
} from './mcpLocalStore';

function makeDraft(overrides: Partial<McpTransactionDraft> = {}): McpTransactionDraft {
  return {
    id: 'draft-1',
    amount: 45.9,
    type: 'daily',
    date: '2026-12-29',
    dateIso: '2026-12-29T12:00:00.000Z',
    description: 'Café da Manhã',
    tagId: null,
    tagName: null,
    cardId: null,
    cardName: null,
    isRecurring: false,
    installmentGroupId: null,
    installmentIndex: null,
    installmentTotal: null,
    ...overrides,
  };
}

describe('mcpLocalStore', () => {
  describe('parseBackupJson & serializeBackupJson', () => {
    it('parses and serializes valid v1 backups while preserving soft-delete tombstones', () => {
      const backup: SheetingBackup = {
        version: 1,
        exportedAt: '2026-12-29T12:00:00.000Z',
        transactions: [
          {
            id: 'tx-1',
            amount: 100,
            type: 'expense',
            date: '2026-12-01T12:00:00.000Z',
            tagId: 'tag-1',
            isRecurring: false,
            description: 'Internet',
            updatedAt: '2026-12-01T12:00:00.000Z',
            deletedAt: '2026-12-10T12:00:00.000Z',
          },
        ],
        budgetCategories: [{ id: 'cat-1', name: 'Moradia', monthlyAmount: 2000 }],
        tags: [
          {
            id: 'tag-1',
            name: 'Casa',
            color: '#22C55E',
            calcSaldos: true,
            calcPerformance: true,
            calcEconomizado: false,
            calcCustoVida: true,
            calcDiarioMedio: false,
          },
        ],
        tagKeywords: [{ id: 'kw-1', tagId: 'tag-1', keyword: 'internet' }],
        dailyStatus: [{ date: '2026-12-29', isChecked: true }],
        config: [{ key: 'daily_allowance', value: '80' }],
        creditCards: [{ id: 'card-1', name: 'Nubank', closingDay: 10, dueDay: 17 }],
      };

      const raw = serializeBackupJson(backup);
      const parsed = parseBackupJson(raw);

      expect(parsed.version).toBe(1);
      expect(parsed.transactions[0].deletedAt).toBe('2026-12-10T12:00:00.000Z');
      expect(parsed.transactions[0].updatedAt).toBe('2026-12-01T12:00:00.000Z');
      expect(parsed.creditCards).toHaveLength(1);
    });

    it('rejects malformed JSON, unsupported version, invalid records, and prototype pollution keys', () => {
      expect(() => parseBackupJson('not json')).toThrow('Invalid JSON');
      expect(() => parseBackupJson('{"version":2,"transactions":[]}')).toThrow('version');
      expect(() => parseBackupJson('{"version":1}')).toThrow('transactions');
      expect(() =>
        parseBackupJson('{"version":1,"transactions":[{"id":"x","amount":-5,"type":"daily","date":"2026-12-29"}]}'),
      ).toThrow('invalid amount');
      expect(() =>
        parseBackupJson('{"version":1,"transactions":[],"__proto__":{"polluted":true}}'),
      ).toThrow('forbidden prototype key');
      expect(() =>
        parseBackupJson(
          '{"version":1,"transactions":[{"id":"tx","amount":10,"type":"daily","date":"2026-12-29","constructor":{"x":1}}]}',
        ),
      ).toThrow('forbidden prototype key');
    });
  });

  describe('createInMemoryMcpStore', () => {
    it('normalizes tagId null to empty string and enforces immutability across callers', async () => {
      const initial: Partial<SheetingBackup> = {
        tags: [
          {
            id: 'tag-1',
            name: 'Food',
            color: '#fff',
            calcSaldos: true,
            calcPerformance: true,
            calcEconomizado: true,
            calcCustoVida: true,
            calcDiarioMedio: true,
          },
        ],
        transactions: [],
      };
      const store = createInMemoryMcpStore(initial);

      // Mutating caller initial array after creation must not affect store
      initial.tags?.push({
        id: 'tag-injected',
        name: 'Injected',
        color: '#000',
        calcSaldos: false,
        calcPerformance: false,
        calcEconomizado: false,
        calcCustoVida: false,
        calcDiarioMedio: false,
      });

      const ctxBefore = await store.getContext();
      expect(ctxBefore.tags).toHaveLength(1);

      const insertRes = await store.insertTransactions(
        [makeDraft({ id: 'tx-1', tagId: null }), makeDraft({ id: 'tx-2', tagId: 'tag-1' })],
        {
          toolName: 'batch_add_transactions',
          nowIso: '2026-12-29T15:00:00.000Z',
          externalRefs: ['ref-a', 'ref-b'],
        },
      );

      expect(insertRes.inserted).toHaveLength(2);
      expect(insertRes.inserted[0].tagId).toBe('');
      expect(insertRes.inserted[1].tagId).toBe('tag-1');

      // Mutating returned transaction must not affect internal store
      insertRes.inserted[0].description = 'MUTATED';
      const exported = store.exportBackup();
      expect(exported.transactions[0].description).toBe('Café da Manhã');

      const ctxAfter = await store.getContext();
      expect(ctxAfter.importedRefs).toBeInstanceOf(Set);
      expect((ctxAfter.importedRefs as Set<string>).has('ref-a')).toBe(true);
    });

    it('updates transactions monotonically and clears recurrence fields when undefined', async () => {
      const store = createInMemoryMcpStore({
        transactions: [
          {
            id: 'tx-rec',
            amount: 99,
            type: 'expense',
            date: '2026-12-01T12:00:00.000Z',
            tagId: 'tag-1',
            isRecurring: true,
            recurringFrequency: 'monthly',
            recurringIndefinite: false,
            recurringCount: 12,
            description: 'Assinatura',
            updatedAt: '2026-12-29T15:00:00.000Z',
          },
        ],
      });

      const updateRes = await store.updateTransaction(
        'tx-rec',
        {
          isRecurring: false,
          recurringFrequency: undefined,
          recurringIndefinite: true,
          recurringCount: undefined,
          amount: 120,
        },
        { toolName: 'update_transaction', nowIso: '2026-12-29T15:00:00.000Z' },
      );

      expect(updateRes.notFound).toBeUndefined();
      expect(updateRes.updated?.amount).toBe(120);
      expect(updateRes.updated?.isRecurring).toBe(false);
      expect(updateRes.updated?.recurringFrequency).toBeUndefined();
      expect(updateRes.updated?.recurringCount).toBeUndefined();
      expect('recurringFrequency' in (updateRes.updated ?? {})).toBe(false);
      expect('recurringCount' in (updateRes.updated ?? {})).toBe(false);
      // Monotonically advanced past identical timestamp
      expect(Date.parse(updateRes.updated?.updatedAt ?? '')).toBeGreaterThan(
        Date.parse('2026-12-29T15:00:00.000Z'),
      );

      const missingRes = await store.updateTransaction(
        'does-not-exist',
        { amount: 10 },
        { toolName: 'update_transaction', nowIso: '2026-12-29T15:01:00.000Z' },
      );
      expect(missingRes.notFound).toBe(true);
      expect(missingRes.updated).toBeNull();
    });

    it('supports soft-delete undo, monotonic deletedAt/updatedAt, lastBatch tracking, and idempotency cache', async () => {
      const store = createInMemoryMcpStore();

      await store.insertTransactions([makeDraft({ id: 'b1-1' }), makeDraft({ id: 'b1-2' })], {
        toolName: 'batch_add_transactions',
        nowIso: '2026-12-29T10:00:00.000Z',
      });
      await store.insertTransactions([makeDraft({ id: 'b2-1' })], {
        toolName: 'add_transaction',
        nowIso: '2026-12-29T10:05:00.000Z',
      });

      expect(await store.getLastUndoableIds()).toEqual(['b2-1']);

      const del1 = await store.softDeleteTransactions(['b2-1', 'missing-id'], {
        toolName: 'undo_transactions',
        nowIso: '2026-12-29T10:05:00.000Z',
      });
      expect(del1).toEqual({ deletedIds: ['b2-1'], notFoundIds: ['missing-id'] });

      const backupAfterDel1 = store.exportBackup();
      const b2Tx = backupAfterDel1.transactions.find((t) => t.id === 'b2-1');
      expect(b2Tx?.deletedAt).toBeTruthy();
      expect(Date.parse(b2Tx?.updatedAt ?? '')).toBeGreaterThan(
        Date.parse('2026-12-29T10:05:00.000Z'),
      );

      // Next lastUndoableIds should fall back to batch 1
      expect(await store.getLastUndoableIds()).toEqual(['b1-1', 'b1-2']);

      const del2 = await store.softDeleteTransactions(['b1-1', 'b1-2'], {
        toolName: 'undo_transactions',
        nowIso: '2026-12-29T10:06:00.000Z',
      });
      expect(del2.deletedIds).toEqual(['b1-1', 'b1-2']);
      expect(await store.getLastUndoableIds()).toEqual([]);

      // Audit log recorded all actions
      const log = store.getAuditLog();
      expect(log.map((e) => e.action)).toEqual(['insert', 'insert', 'soft_delete', 'soft_delete']);

      // Idempotency cache safety
      await store.saveIdempotency('req-1', { ok: true, count: 1 });
      const cached = await store.checkIdempotency('req-1');
      expect(cached).toEqual({ ok: true, count: 1 });
      expect(await store.checkIdempotency('__proto__')).toBeNull();
    });

    it('advances updatedAt/deletedAt monotonically under backward clock skew and keeps clones immutable', async () => {
      const store = createInMemoryMcpStore({
        transactions: [
          {
            id: 'tx-future',
            amount: 80,
            type: 'expense',
            date: '2026-12-01T12:00:00.000Z',
            tagId: 'tag-1',
            isRecurring: true,
            recurringFrequency: 'monthly',
            recurringIndefinite: false,
            recurringCount: 6,
            description: 'Future Stamp',
            updatedAt: '2027-06-01T12:00:00.000Z',
          },
        ],
        config: [
          {
            key: 'imported_statement_refs',
            value: JSON.stringify(['  __proto__  ', 'ref-ok']),
          },
        ],
      });

      const ctx = await store.getContext();
      expect((ctx.importedRefs as Set<string>).has('__proto__')).toBe(false);
      expect((ctx.importedRefs as Set<string>).has('ref-ok')).toBe(true);

      // Update with clock behind existing updatedAt and clear recurringCount via recurringIndefinite: true
      const updated = await store.updateTransaction(
        'tx-future',
        { recurringIndefinite: true, recurringCount: undefined },
        { toolName: 'update_transaction', nowIso: '2026-01-01T00:00:00.000Z' },
      );
      expect(updated.updated?.updatedAt).toBe('2027-06-01T12:00:00.001Z');
      expect(updated.updated?.recurringIndefinite).toBe(true);
      expect('recurringCount' in (updated.updated ?? {})).toBe(false);

      // Soft-delete with even older clock still advances monotonically past 12:00:00.001Z
      await store.softDeleteTransactions(['tx-future'], {
        toolName: 'undo_transactions',
        nowIso: '2025-01-01T00:00:00.000Z',
      });
      const exported = store.exportBackup();
      expect(exported.transactions[0].deletedAt).toBe('2027-06-01T12:00:00.002Z');
      expect(exported.transactions[0].updatedAt).toBe('2027-06-01T12:00:00.002Z');

      // Mutating audit log clone must not mutate internal log
      const logCopy = store.getAuditLog();
      logCopy[0].toolName = 'TAMPERED';
      expect(store.getAuditLog()[0].toolName).toBe('update_transaction');

      // Forbidden prototype key values rejected in non-transaction entity IDs
      expect(() =>
        parseBackupJson(
          JSON.stringify({
            version: 1,
            transactions: [],
            tags: [{ id: '__proto__', name: 'Bad' }],
          }),
        ),
      ).toThrow('invalid');
      expect(() =>
        parseBackupJson(
          JSON.stringify({
            version: 1,
            transactions: [],
            creditCards: [{ id: 'constructor', name: 'Bad' }],
          }),
        ),
      ).toThrow('invalid');
      expect(() =>
        parseBackupJson(
          JSON.stringify({
            version: 1,
            transactions: [],
            budgetCategories: [{ id: 'prototype', name: 'Bad', monthlyAmount: 100 }],
          }),
        ),
      ).toThrow('invalid');
      expect(() =>
        parseBackupJson(
          JSON.stringify({
            version: 1,
            transactions: [],
            tagKeywords: [{ id: 'kw-1', tagId: '__proto__', keyword: 'bad' }],
          }),
        ),
      ).toThrow('invalid');
    });
  });
});
