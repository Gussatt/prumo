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
import type { AgentStepProgress } from '../utils/aiAgentTools';
import type { AgentDbLike, AgentExecutorDeps } from './aiAgentExecutor';
import { runAgenticChatTurn } from './aiAgentLoop';

function makeMockDb(txsSeed: Transaction[]) {
  const txs = new Map<string, Record<string, unknown>>();
  for (const tx of txsSeed) {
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
      recurringIndefinite: 1,
      recurringCount: null,
      updatedAt: '2027-01-01T12:00:00.000Z',
      deletedAt: null,
    });
  }
  const dbImpl: AgentDbLike = {
    async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      if (sql.includes('FROM transactions WHERE deleted_at IS NULL')) {
        return Array.from(txs.values()).filter((r) => !r.deletedAt) as T[];
      }
      if (sql.includes('FROM transactions WHERE id = ?')) {
        const row = txs.get(String(params[0]));
        return row
          ? ([
              {
                ...row,
                rawIsRecurring: row.isRecurring,
                rawIndefinite: row.recurringIndefinite,
                rawCount: row.recurringCount,
              },
            ] as T[])
          : [];
      }
      if (sql.includes('FROM tags WHERE deleted_at IS NULL')) {
        return [
          {
            id: 'tag-contas',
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
        ] as T[];
      }
      return [];
    },
    async exec(sql: string, params: unknown[] = []): Promise<void> {
      if (sql.includes('UPDATE transactions') && sql.includes('SET description = ?, amount = ?')) {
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
      } else if (sql.startsWith('UPDATE transactions SET description = ?')) {
        const [desc, ts, id] = params;
        const row = txs.get(String(id));
        if (row) {
          row.description = desc;
          row.updatedAt = ts;
        }
      }
    },
    async withTransactionAsync(fn: () => Promise<void>): Promise<void> {
      await fn();
    },
  };
  return { dbImpl, txs };
}

describe('runAgenticChatTurn', () => {
  it('chains multi-step tool calls (search -> update) and syncs cloud once at the end', async () => {
    const { dbImpl, txs } = makeMockDb([
      {
        id: 'tx-sabesp',
        amount: 120,
        type: 'expense',
        date: '2027-01-01T15:00:00.000Z',
        description: 'Sabesp',
        tagId: '',
        isRecurring: false,
      },
    ]);
    const syncNow = vi.fn(async () => {});
    const deps: AgentExecutorDeps = {
      userId: 'u1',
      isOwner: true,
      language: 'pt',
      todayYmd: '2027-01-02',
      getSettings: () => ({
        theme: 'light',
        colorScheme: 'mango',
        language: 'pt',
        hideBalances: false,
        compactDays: false,
      }),
      applySettings: vi.fn(),
      syncNow,
      dbImpl,
      setConfigValueImpl: async () => {},
    };

    const responses = [
      JSON.stringify({
        mode: 'tool_calls',
        calls: [{ tool: 'search_transactions', args: { untaggedOnly: true } }],
      }),
      JSON.stringify({
        mode: 'tool_calls',
        calls: [
          {
            tool: 'update_transactions',
            args: { updates: [{ id: 'tx-sabesp', tagName: 'Contas', isRecurring: true }] },
          },
        ],
      }),
      JSON.stringify({
        mode: 'final',
        message: 'Classifiquei Sabesp em Contas e marquei como recorrente mensal.',
        cards: { navigateRoute: '/recurring' },
      }),
    ];
    let idx = 0;
    const fetchMock = vi.fn(async () => {
      const text = responses[idx++] ?? responses[responses.length - 1];
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const steps: AgentStepProgress[] = [];
    const res = await runAgenticChatTurn({
      message: 'Categoriza Sabesp como Contas e marca recorrente',
      context: {
        transactions: [],
        tags: [],
        tagKeywords: [],
        creditCards: [],
        todayYmd: '2027-01-02',
        language: 'pt',
      },
      executorDeps: deps,
      config: { mode: 'direct', provider: 'google', apiKey: 'test-key-123' },
      fetchImpl: fetchMock as unknown as typeof fetch,
      onStepProgress: (p) => steps.push(p),
    });

    expect(res.usedFallback).toBe(false);
    expect(res.reply.intent).toBe('agent_actions');
    expect(res.reply.agentSummary?.receipts).toHaveLength(2);
    expect(res.reply.agentSummary?.navigateRoute).toBe('/recurring');
    expect(res.undoBundle?.updatedTxs).toHaveLength(1);
    expect(txs.get('tx-sabesp')?.tagId).toBe('tag-contas');
    expect(txs.get('tx-sabesp')?.isRecurring).toBe(1);
    expect(syncNow).toHaveBeenCalledTimes(1);
    expect(steps.some((s) => s.tool === 'search_transactions')).toBe(true);
    expect(steps.some((s) => s.tool === 'update_transactions')).toBe(true);
  });

  it('executes offline agentic commands directly when offline', async () => {
    const { dbImpl, txs } = makeMockDb([
      {
        id: 'tx-pix',
        amount: 308.15,
        type: 'expense',
        date: '2027-01-01T15:00:00.000Z',
        description: 'Transferência enviada pelo Pix|ELETROPAULO',
        tagId: '',
        isRecurring: false,
      },
    ]);
    const syncNow = vi.fn(async () => {});
    const deps: AgentExecutorDeps = {
      userId: 'u1',
      isOwner: false,
      language: 'pt',
      todayYmd: '2027-01-02',
      getSettings: () => ({
        theme: 'light',
        colorScheme: 'mango',
        language: 'pt',
        hideBalances: false,
        compactDays: false,
      }),
      applySettings: vi.fn(),
      syncNow,
      dbImpl,
      setConfigValueImpl: async () => {},
    };

    const res = await runAgenticChatTurn({
      message: 'Limpa os nomes de pix',
      context: {
        transactions: [],
        tags: [],
        tagKeywords: [],
        creditCards: [],
        todayYmd: '2027-01-02',
        language: 'pt',
      },
      executorDeps: deps,
      config: { mode: 'offline', provider: 'offline' },
    });

    expect(res.usedFallback).toBe(true);
    expect(res.reply.intent).toBe('agent_actions');
    expect(txs.get('tx-pix')?.description).toBe('Enel (Eletropaulo)');
    expect(res.undoBundle?.updatedTxs).toHaveLength(1);
    expect(syncNow).toHaveBeenCalledTimes(1);
  });
});
