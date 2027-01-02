import { describe, expect, it, vi } from 'vitest';

let uuidCounter = 0;
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('expo-sqlite', () => ({
  openDatabaseAsync: vi.fn().mockRejectedValue(new Error('mock')),
}));
vi.mock('expo-crypto', () => ({
  randomUUID: () => `11111111-2222-4333-8444-${String(++uuidCounter).padStart(12, '0')}`,
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => {}),
    removeItem: vi.fn(async () => {}),
  },
}));
vi.mock('../lib/supabase', () => ({ supabase: null }));

import type { Transaction } from '../db/db';
import { createEmptyAgentUndoBundle } from '../utils/aiAgentTools';
import {
  executeAgentToolCall,
  executeConfirmedAgentAction,
  undoAgentBundle,
  type AgentDbLike,
  type AgentExecutorDeps,
} from './aiAgentExecutor';

function makeInMemoryDb(initialTxs: Transaction[] = []) {
  const txs = new Map<string, Record<string, unknown>>();
  for (const tx of initialTxs) {
    txs.set(tx.id, {
      id: tx.id,
      amount: tx.amount,
      type: tx.type,
      date: tx.date,
      description: tx.description,
      tagId: tx.tagId ?? '',
      cardId: tx.cardId ?? null,
      isRecurring: tx.isRecurring ? 1 : 0,
      recurringFrequency: tx.recurringFrequency ?? null,
      recurringIndefinite: tx.recurringIndefinite === false ? 0 : 1,
      recurringCount: tx.recurringCount ?? null,
      updatedAt: tx.updatedAt ?? '2027-01-01T12:00:00.000Z',
      deletedAt: tx.deletedAt ?? null,
    });
  }
  const tags = new Map<string, Record<string, unknown>>([
    [
      'tag-util',
      {
        id: 'tag-util',
        name: 'Contas',
        color: '#D97706',
        calcSaldos: 1,
        calcPerformance: 1,
        calcEconomizado: 1,
        calcCustoVida: 1,
        calcDiarioMedio: 1,
        updatedAt: '2027-01-01T12:00:00.000Z',
        deletedAt: null,
      },
    ],
  ]);
  const budgets = new Map<string, Record<string, unknown>>();
  const cards = new Map<string, Record<string, unknown>>();
  const configs = new Map<string, { key: string; value: string; deletedAt: string | null; updatedAt: string }>();

  const dbImpl: AgentDbLike = {
    async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      if (sql.includes('FROM transactions WHERE deleted_at IS NULL')) {
        return Array.from(txs.values()).filter((r) => !r.deletedAt) as T[];
      }
      if (sql.includes('FROM transactions WHERE id = ?')) {
        const row = txs.get(String(params[0]));
        if (!row) return [];
        return [
          {
            ...row,
            rawIsRecurring: row.isRecurring,
            rawIndefinite: row.recurringIndefinite,
            rawCount: row.recurringCount,
          },
        ] as T[];
      }
      if (sql.includes('FROM tags WHERE deleted_at IS NULL')) {
        return Array.from(tags.values()).filter((r) => !r.deletedAt) as T[];
      }
      if (sql.includes('FROM budget_categories WHERE deleted_at IS NULL')) {
        return Array.from(budgets.values()).filter((r) => !r.deletedAt) as T[];
      }
      if (sql.includes('FROM credit_cards WHERE deleted_at IS NULL')) {
        return Array.from(cards.values()).filter((r) => !r.deletedAt) as T[];
      }
      if (sql.includes('FROM config WHERE deleted_at IS NULL')) {
        return Array.from(configs.values()).filter((r) => !r.deletedAt) as T[];
      }
      if (sql.includes('FROM config') && sql.includes('key IN')) {
        return Array.from(configs.values()).filter((r) => !r.deletedAt) as T[];
      }
      if (sql.includes('FROM config WHERE key = ?')) {
        const c = configs.get(String(params[0]));
        return c ? ([c] as T[]) : [];
      }
      return [];
    },
    async exec(sql: string, params: unknown[] = []): Promise<void> {
      if (sql.includes('INSERT INTO transactions')) {
        const [id, , amount, type, date, description, , , isRec] = params;
        txs.set(String(id), {
          id: String(id),
          amount,
          type,
          date,
          description,
          tagId: '',
          cardId: null,
          isRecurring: Number(isRec ?? 0),
          recurringFrequency: Number(isRec) ? 'monthly' : null,
          recurringIndefinite: 1,
          recurringCount: null,
          updatedAt: '2027-01-02T12:00:00.000Z',
          deletedAt: null,
        });
        return;
      }
      if (sql.includes('INSERT INTO budget_categories')) {
        const [id, , name, monthlyAmount] = params;
        budgets.set(String(id), {
          id: String(id),
          name,
          monthlyAmount,
          deletedAt: null,
        });
        return;
      }
      if (sql.includes('INSERT INTO credit_cards')) {
        const [id, , name, closingDay, dueDay, color] = params;
        cards.set(String(id), {
          id: String(id),
          name,
          closingDay,
          dueDay,
          color,
          deletedAt: null,
        });
        return;
      }
      if (sql.startsWith('UPDATE budget_categories SET deleted_at = ?')) {
        const [deletedAt, , id] = params;
        const row = budgets.get(String(id));
        if (row) row.deletedAt = deletedAt;
        return;
      }
      if (sql.startsWith('UPDATE credit_cards SET deleted_at = ?')) {
        const [deletedAt, , id] = params;
        const row = cards.get(String(id));
        if (row) row.deletedAt = deletedAt;
        return;
      }
      if (sql.startsWith('UPDATE config SET deleted_at = ?')) {
        const [deletedAt, , key] = params;
        const row = configs.get(String(key));
        if (row) row.deletedAt = String(deletedAt);
        return;
      }
      if (sql.startsWith('UPDATE config SET value = ?')) {
        const [value, deletedAt, , key] = params;
        const row = configs.get(String(key));
        if (row) {
          row.value = String(value);
          row.deletedAt = deletedAt ? String(deletedAt) : null;
        }
        return;
      }
      if (sql.startsWith('UPDATE transactions SET description = ?')) {
        const [desc, ts, id] = params;
        const row = txs.get(String(id));
        if (row) {
          row.description = desc;
          row.updatedAt = ts;
        }
      } else if (sql.includes('UPDATE transactions') && sql.includes('SET description = ?, amount = ?')) {
        const [desc, amount, type, date, tagId, cardId, isRec, freq, indef, count, ts, id] = params;
        const row = txs.get(String(id));
        if (row) {
          Object.assign(row, {
            description: desc,
            amount,
            type,
            date,
            tagId,
            cardId,
            isRecurring: isRec,
            recurringFrequency: freq,
            recurringIndefinite: indef,
            recurringCount: count,
            updatedAt: ts,
          });
        }
      } else if (sql.includes('UPDATE transactions') && sql.includes('SET amount = ?, type = ?')) {
        const [amount, type, date, desc, tagId, cardId, isRec, freq, indef, count, deletedAt, ts, id] = params;
        const row = txs.get(String(id));
        if (row) {
          Object.assign(row, {
            amount,
            type,
            date,
            description: desc,
            tagId,
            cardId,
            isRecurring: isRec,
            recurringFrequency: freq,
            recurringIndefinite: indef,
            recurringCount: count,
            deletedAt,
            updatedAt: ts,
          });
        }
      }
    },
    async withTransactionAsync(fn: () => Promise<void>): Promise<void> {
      await fn();
    },
  };

  return { dbImpl, txs, tags, budgets, cards, configs };
}

function makeDeps(dbImpl: AgentDbLike, isOwner = false): {
  deps: AgentExecutorDeps;
  syncNow: ReturnType<typeof vi.fn>;
  softDelete: ReturnType<typeof vi.fn>;
  restore: ReturnType<typeof vi.fn>;
} {
  const syncNow = vi.fn(async () => {});
  const softDelete = vi.fn(async () => {});
  const restore = vi.fn(async () => {});
  const deps: AgentExecutorDeps = {
    userId: 'user-1',
    isOwner,
    language: 'pt',
    todayYmd: '2027-01-02',
    getSettings: () => ({
      theme: 'light',
      colorScheme: 'mango',
      language: 'pt',
      hideBalances: false,
      compactDays: false,
    }),
    applySettings: vi.fn(async () => {}),
    syncNow,
    dbImpl,
    setConfigValueImpl: async () => {},
    softDeleteTransactionsImpl: softDelete as unknown as AgentExecutorDeps['softDeleteTransactionsImpl'],
    restoreTransactionsImpl: restore as unknown as AgentExecutorDeps['restoreTransactionsImpl'],
  };
  return { deps, syncNow, softDelete, restore };
}

describe('aiAgentExecutor', () => {
  it('blocks owner-only Pluggy tools for non-owners even if called directly', async () => {
    const { dbImpl } = makeInMemoryDb();
    const { deps } = makeDeps(dbImpl, false);
    const undo = createEmptyAgentUndoBundle();

    const res = await executeAgentToolCall({ tool: 'pluggy_sync_and_import', args: {} }, deps, undo);
    expect(res.ok).toBe(false);
    expect(res.output.error).toBe('OWNER_ONLY');
  });

  it('cleans raw Pix boilerplate and fully reverts on undoAgentBundle', async () => {
    const { dbImpl, txs } = makeInMemoryDb([
      {
        id: 'tx-enel',
        amount: 308.15,
        type: 'expense',
        date: '2027-01-01T15:00:00.000Z',
        description: 'Transferência enviada pelo Pix|ELETROPAULO METROPOLITANA ELETRICIDADE DE SAO PAULO S A',
        tagId: '',
        isRecurring: false,
      },
    ]);
    const { deps } = makeDeps(dbImpl, false);
    const undo = createEmptyAgentUndoBundle();

    const res = await executeAgentToolCall({ tool: 'clean_descriptions', args: {} }, deps, undo);
    expect(res.ok).toBe(true);
    expect(res.mutated).toBe(true);
    expect(txs.get('tx-enel')?.description).toBe('Enel (Eletropaulo)');

    await undoAgentBundle(undo, deps);
    expect(txs.get('tx-enel')?.description).toBe(
      'Transferência enviada pelo Pix|ELETROPAULO METROPOLITANA ELETRICIDADE DE SAO PAULO S A',
    );
  });

  it('gates delete_transactions behind confirmation, executes on confirm, and supports undo', async () => {
    const { dbImpl } = makeInMemoryDb([
      {
        id: 'tx-del',
        amount: 50,
        type: 'daily',
        date: '2027-01-01T15:00:00.000Z',
        description: 'Padaria',
        tagId: '',
        isRecurring: false,
      },
    ]);
    const { deps, softDelete, restore } = makeDeps(dbImpl, false);
    const undo = createEmptyAgentUndoBundle();

    const gated = await executeAgentToolCall(
      { tool: 'delete_transactions', args: { ids: ['tx-del'] } },
      deps,
      undo,
    );
    expect(gated.ok).toBe(true);
    expect(gated.mutated).toBe(false);
    expect(gated.pendingConfirmation).toBeDefined();
    expect(softDelete).not.toHaveBeenCalled();

    const confirmUndo = createEmptyAgentUndoBundle();
    const confirmed = await executeConfirmedAgentAction(
      gated.pendingConfirmation!,
      deps,
      confirmUndo,
    );
    expect(confirmed.ok).toBe(true);
    expect(softDelete).toHaveBeenCalledWith(['tx-del']);

    await undoAgentBundle(confirmUndo, deps);
    expect(restore).toHaveBeenCalledWith(['tx-del']);
  });

  it('checks onboarding status, applies complete_initial_setup atomically, and rolls back cleanly on undo', async () => {
    const { dbImpl, txs, budgets, cards, configs } = makeInMemoryDb();
    const { deps, softDelete } = makeDeps(dbImpl, false);
    deps.setConfigValueImpl = async (key, value) => {
      configs.set(key, {
        key,
        value,
        deletedAt: null,
        updatedAt: '2027-01-02T12:00:00.000Z',
      });
    };

    const statusBefore = await executeAgentToolCall(
      { tool: 'get_onboarding_status', args: {} },
      deps,
      createEmptyAgentUndoBundle(),
    );
    expect(statusBefore.ok).toBe(true);
    expect(statusBefore.output.needsInitialSetup).toBe(true);

    const undo = createEmptyAgentUndoBundle();
    const setupRes = await executeAgentToolCall(
      {
        tool: 'complete_initial_setup',
        args: {
          openingBalance: 3500,
          recurringItems: [
            { description: 'Salario', amount: 8000, type: 'income', dayOfMonth: 5 },
            { description: 'Aluguel', amount: 2200, type: 'expense', dayOfMonth: 10 },
          ],
          budgetCategories: [{ name: 'Mercado', monthlyAmount: 1200 }],
          creditCards: [{ name: 'Nubank', closingDay: 10, dueDay: 20, creditLimit: 5000 }],
          dailyDivisor: 30,
          userName: 'Gustavo',
          theme: 'dark',
        },
      },
      deps,
      undo,
    );

    expect(setupRes.ok).toBe(true);
    expect(setupRes.mutated).toBe(true);
    expect(setupRes.output.anchorCreated).toBe(1);
    expect(setupRes.output.recurringCreated).toBe(2);
    expect(setupRes.output.budgetsCreated).toBe(1);
    expect(setupRes.output.cardsCreated).toBe(1);
    expect(setupRes.output.onboardingCompleted).toBe(true);
    expect(txs.size).toBe(3);
    expect(budgets.size).toBe(1);
    expect(cards.size).toBe(1);
    expect(configs.get('onboarding_seen')?.value).toBe('1');
    expect(configs.get('user_name')?.value).toBe('Gustavo');

    const statusAfter = await executeAgentToolCall(
      { tool: 'get_onboarding_status', args: {} },
      deps,
      createEmptyAgentUndoBundle(),
    );
    expect(statusAfter.output.needsInitialSetup).toBe(false);

    await undoAgentBundle(undo, deps);
    expect(softDelete).toHaveBeenCalledTimes(1);
    expect(softDelete.mock.calls[0]?.[0]).toHaveLength(3);
    expect(Array.from(budgets.values()).every((b) => Boolean(b.deletedAt))).toBe(true);
    expect(Array.from(cards.values()).every((c) => Boolean(c.deletedAt))).toBe(true);
    expect(configs.get('onboarding_seen')?.deletedAt).toBeTruthy();
    expect(deps.applySettings).toHaveBeenCalledWith({ theme: 'light' });
  });
});
