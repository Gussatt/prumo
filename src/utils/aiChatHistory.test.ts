import { describe, expect, it } from 'vitest';
import {
  AI_CHAT_ACTIVE_ID_CONFIG_KEY,
  AI_CHAT_HISTORY_CONFIG_KEY,
  AI_CHAT_HISTORY_MAX_BILL_CANDIDATES_PER_REPLY,
  AI_CHAT_HISTORY_MAX_BREAKDOWN_ITEMS,
  AI_CHAT_HISTORY_MAX_DRAFTS_PER_REPLY,
  AI_CHAT_HISTORY_MAX_FALLBACK_TEXT_CHARS,
  AI_CHAT_HISTORY_MAX_MESSAGES_PER_THREAD,
  AI_CHAT_HISTORY_MAX_MESSAGE_TEXT_CHARS,
  AI_CHAT_HISTORY_MAX_PREVIEW_CHARS,
  AI_CHAT_HISTORY_MAX_SAVED_IDS,
  AI_CHAT_HISTORY_MAX_SERIALIZED_BYTES,
  AI_CHAT_HISTORY_MAX_THREADS,
  AI_CHAT_HISTORY_MAX_TITLE_CHARS,
  AI_CHAT_HISTORY_MAX_TOMBSTONES,
  deriveConversationPreview,
  deriveConversationTitle,
  isUnsafeChatKey,
  listActiveConversations,
  parseChatHistory,
  pruneChatHistory,
  renameConversation,
  restoreSafeToSpendSummary,
  sanitizeConversation,
  sanitizeStoredReply,
  serializeChatHistory,
  softDeleteConversation,
  stripOwnerOnlyContent,
  toStoredSafeToSpendSummary,
  upsertConversation,
  type StoredChatConversation,
  type StoredChatMessage,
} from './aiChatHistory';
import { computeSafeToSpendToday, type SafeToSpendSummary } from './aiFinanceAssistant';
import type { AiBankSnapshotSummary } from './pluggyAiContext';

const SAMPLE_BANK_SNAPSHOT: AiBankSnapshotSummary = {
  syncedAt: '2026-06-01T12:00:00.000Z',
  hasAccountsData: true,
  hasPortfolioData: true,
  duplicateItemsExcluded: 0,
  duplicateEntriesExcluded: 0,
  bankAccounts: [{ bankName: 'Nubank', label: 'Conta', balance: 1500.5 }],
  creditCards: [
    {
      bankName: 'Nubank',
      label: 'Card',
      balance: 420.25,
      availableCreditLimit: 2579.75,
      creditLimit: 3000,
      balanceDueDate: '2026-06-10',
    },
  ],
  topInstitutions: [{ name: 'Nubank', balance: 1500.5 }],
  loans: [],
  totalBankBalance: 1500.5,
  totalCreditBalance: 420.25,
  totalCreditLimit: 3000,
  totalAvailableCreditLimit: 2579.75,
  totalInvestedBalance: 10000,
  investmentCount: 1,
  totalLoanOutstanding: 0,
  loanCount: 0,
  netLiquidCash: 1080.25,
  totalNetWorth: 11080.25,
  prumoProjectedBalance: 900,
  outsidePrumoDelta: 180.25,
};

function makeDraft(index: number) {
  return {
    id: `draft-${index}`,
    description: `Compra ${index}`,
    amount: 10 + index,
    type: 'daily' as const,
    date: '2026-06-01',
    tagId: 'tag-food',
    tagName: 'Alimentação',
    cardId: null,
    cardName: null,
    installments: null,
    isRecurring: false,
    confidence: 'high' as const,
  };
}

function makeConversation(
  id: string,
  updatedAt: string,
  messages: StoredChatMessage[] = [{ id: `${id}-m1`, role: 'user', text: `Olá ${id}` }],
  overrides: Partial<StoredChatConversation> = {}
): StoredChatConversation {
  return {
    id,
    title: deriveConversationTitle(messages),
    preview: deriveConversationPreview(messages),
    createdAt: updatedAt,
    updatedAt,
    messageCount: messages.length,
    messages,
    ...overrides,
  };
}

describe('aiChatHistory constants and key safety', () => {
  it('exports the expected config keys and bounded cap constants', () => {
    expect(AI_CHAT_HISTORY_CONFIG_KEY).toBe('prumo_ai_chat_history_v1');
    expect(AI_CHAT_ACTIVE_ID_CONFIG_KEY).toBe('prumo_ai_chat_active_id_v1');
    expect(AI_CHAT_HISTORY_MAX_THREADS).toBe(30);
    expect(AI_CHAT_HISTORY_MAX_TOMBSTONES).toBe(40);
    expect(AI_CHAT_HISTORY_MAX_MESSAGES_PER_THREAD).toBe(60);
    expect(AI_CHAT_HISTORY_MAX_TITLE_CHARS).toBe(80);
    expect(AI_CHAT_HISTORY_MAX_PREVIEW_CHARS).toBe(120);
    expect(AI_CHAT_HISTORY_MAX_MESSAGE_TEXT_CHARS).toBe(4000);
    expect(AI_CHAT_HISTORY_MAX_FALLBACK_TEXT_CHARS).toBe(240);
    expect(AI_CHAT_HISTORY_MAX_DRAFTS_PER_REPLY).toBe(20);
    expect(AI_CHAT_HISTORY_MAX_BILL_CANDIDATES_PER_REPLY).toBe(5);
    expect(AI_CHAT_HISTORY_MAX_BREAKDOWN_ITEMS).toBe(10);
    expect(AI_CHAT_HISTORY_MAX_SAVED_IDS).toBe(50);
    expect(AI_CHAT_HISTORY_MAX_SERIALIZED_BYTES).toBe(512 * 1024);
  });

  it('detects prototype-polluting keys', () => {
    expect(isUnsafeChatKey('__proto__')).toBe(true);
    expect(isUnsafeChatKey('constructor')).toBe(true);
    expect(isUnsafeChatKey('prototype')).toBe(true);
    expect(isUnsafeChatKey('chat-1')).toBe(false);
    expect(isUnsafeChatKey('toString')).toBe(false);
  });
});

describe('deriveConversationTitle and deriveConversationPreview', () => {
  it('derives title from the first user message and preview from the latest message', () => {
    const messages: StoredChatMessage[] = [
      { id: 'm1', role: 'assistant', text: 'Como posso ajudar?' },
      { id: 'm2', role: 'user', text: '   Gastei   45   no   almoço   hoje  ' },
      { id: 'm3', role: 'assistant', text: 'Pronto, registrei R$ 45,00 em Alimentação.' },
    ];
    expect(deriveConversationTitle(messages)).toBe('Gastei 45 no almoço hoje');
    expect(deriveConversationPreview(messages)).toBe('Pronto, registrei R$ 45,00 em Alimentação.');
  });

  it('falls back to assistant reply text and bounds length safely', () => {
    const longUser = 'a'.repeat(AI_CHAT_HISTORY_MAX_TITLE_CHARS + 50);
    const longPreview = 'b'.repeat(AI_CHAT_HISTORY_MAX_PREVIEW_CHARS + 50);
    const title = deriveConversationTitle([{ id: 'm1', role: 'user', text: longUser }]);
    const preview = deriveConversationPreview([
      {
        id: 'm2',
        role: 'assistant',
        text: '',
        reply: { intent: 'help', message: longPreview, drafts: [], requiresConfirmation: false },
      },
    ]);
    expect(title.length).toBeLessThanOrEqual(AI_CHAT_HISTORY_MAX_TITLE_CHARS);
    expect(title.endsWith('…')).toBe(true);
    expect(preview.length).toBeLessThanOrEqual(AI_CHAT_HISTORY_MAX_PREVIEW_CHARS);
    expect(preview.endsWith('…')).toBe(true);
    expect(deriveConversationTitle([])).toBe('');
    expect(deriveConversationPreview([])).toBe('');
  });
});

describe('SafeToSpendSummary serialization and restoration', () => {
  it('strips simulateTomorrowAfterSpend on store and restores identical integer-cent math', () => {
    const live: SafeToSpendSummary = computeSafeToSpendToday({
      transactions: [
        {
          id: 'tx-1',
          description: 'Salário',
          amount: 3000,
          type: 'income',
          date: '2026-06-01',
          tagId: '',
          isRecurring: false,
        },
        {
          id: 'tx-2',
          description: 'Café',
          amount: 15.5,
          type: 'daily',
          date: '2026-06-15',
          tagId: '',
          isRecurring: false,
        },
      ],
      tags: [],
      tagKeywords: [],
      creditCards: [],
      dailyTarget: 100,
      startingBalance: 500,
      todayYmd: '2026-06-15',
      language: 'pt',
    });

    const stored = toStoredSafeToSpendSummary(live);
    expect(stored).toBeDefined();
    expect('simulateTomorrowAfterSpend' in stored!).toBe(false);

    const roundTripped = JSON.parse(JSON.stringify(stored));
    const restored = restoreSafeToSpendSummary(roundTripped);
    expect(restored).toBeDefined();
    expect(restored!.simulateTomorrowAfterSpend(0)).toEqual(live.simulateTomorrowAfterSpend(0));
    expect(restored!.simulateTomorrowAfterSpend(37.25)).toEqual(
      live.simulateTomorrowAfterSpend(37.25)
    );
    expect(restored!.simulateTomorrowAfterSpend(250)).toEqual(
      live.simulateTomorrowAfterSpend(250)
    );

    expect(toStoredSafeToSpendSummary(undefined)).toBeUndefined();
    expect(restoreSafeToSpendSummary(undefined)).toBeUndefined();
  });

  it('normalizes NaN, Infinity, and -0 in safeToSpend summaries', () => {
    const stored = toStoredSafeToSpendSummary({
      dailyTarget: Number.NaN,
      spentToday: -0,
      safeToSpendToday: Number.POSITIVE_INFINITY,
      daysRemainingInMonth: 0,
      daysRemainingAfterToday: 99,
      projectedMonthEndBalance: Number.NEGATIVE_INFINITY,
      todayYmd: '2026-06-15',
      monthKey: '2026-06',
      upcomingBillsRemainingTotal: -0,
      upcomingBillsCount: -5,
      currentMonthIncome: Number.NaN,
      currentMonthOutflow: -0,
      safeToSpendTomorrow: Number.NaN,
      status: 'comfortable',
      simulateTomorrowAfterSpend: () => ({ spendToday: 0, remainingToday: 0, tomorrowAllowance: 0 }),
    });

    expect(stored).toBeDefined();
    expect(stored!.dailyTarget).toBe(0);
    expect(Object.is(stored!.spentToday, 0)).toBe(true);
    expect(stored!.safeToSpendToday).toBe(0);
    expect(stored!.daysRemainingInMonth).toBe(1);
    expect(stored!.daysRemainingAfterToday).toBe(30);
    expect(stored!.projectedMonthEndBalance).toBe(0);
    expect(Object.is(stored!.upcomingBillsRemainingTotal, 0)).toBe(true);
    expect(stored!.upcomingBillsCount).toBe(0);
  });
});

describe('sanitizeStoredReply, sanitizeConversation, and stripOwnerOnlyContent', () => {
  it('enforces caps on drafts, bill candidates, breakdown items, text lengths, and savedIds', () => {
    const manyDrafts = Array.from({ length: 30 }, (_, i) => makeDraft(i));
    const manyCandidates = Array.from({ length: 12 }, (_, i) => ({
      id: `bill-${i}`,
      sourceBillId: `src-${i}`,
      kind: 'recurring' as const,
      title: `Conta ${i}`,
      amount: 100 + i,
      dueDateKey: '2026-06-10',
      daysUntil: 5,
      overdue: false,
      score: 0.9,
      draft: makeDraft(i),
    }));
    const manyTags = Array.from({ length: 20 }, (_, i) => ({
      tagId: `tag-${i}`,
      name: `Tag ${i}`,
      color: '#123456',
      amount: 50,
      sharePercent: 5,
      count: 1,
      budgetLimit: null,
      budgetPercent: null,
      overBudget: false,
    }));

    const reply = sanitizeStoredReply({
      intent: 'add_purchase',
      message: 'x'.repeat(AI_CHAT_HISTORY_MAX_MESSAGE_TEXT_CHARS + 500),
      drafts: manyDrafts,
      billMatch: { matched: true, query: 'luz', bestMatch: manyCandidates[0], candidates: manyCandidates },
      spendingBreakdown: {
        monthKey: '2026-06',
        totalSpent: 1000,
        previousMonthSpent: 900,
        deltaPercent: 11.1,
        topTags: manyTags,
        topMerchants: Array.from({ length: 15 }, (_, i) => ({ name: `M${i}`, amount: 10, count: 1 })),
        overBudgetTags: manyTags,
      },
      settingChanges: [
        { key: 'theme', value: 'dark' },
        { key: 'dailyDivisor', value: 29 },
        { key: 'colorScheme', value: 'neon' },
        { key: 'tagBudget', tagId: 't1', tagName: 'Food', limit: 500 },
      ],
      requiresConfirmation: true,
    });

    expect(reply).toBeDefined();
    expect(reply!.message.length).toBe(AI_CHAT_HISTORY_MAX_MESSAGE_TEXT_CHARS);
    expect(reply!.drafts).toHaveLength(AI_CHAT_HISTORY_MAX_DRAFTS_PER_REPLY);
    expect(reply!.billMatch!.candidates).toHaveLength(AI_CHAT_HISTORY_MAX_BILL_CANDIDATES_PER_REPLY);
    expect(reply!.spendingBreakdown!.topTags).toHaveLength(AI_CHAT_HISTORY_MAX_BREAKDOWN_ITEMS);
    expect(reply!.spendingBreakdown!.topMerchants).toHaveLength(AI_CHAT_HISTORY_MAX_BREAKDOWN_ITEMS);
    expect(reply!.spendingBreakdown!.overBudgetTags).toHaveLength(AI_CHAT_HISTORY_MAX_BREAKDOWN_ITEMS);
    expect(reply!.settingChanges).toEqual([
      { key: 'theme', value: 'dark' },
      { key: 'tagBudget', tagId: 't1', tagName: 'Food', limit: 500 },
    ]);

    const manySavedIds = Array.from({ length: 80 }, (_, i) => `tx-${i}`);
    const conv = sanitizeConversation({
      id: 'c1',
      createdAt: '2026-06-01T10:00:00.000Z',
      updatedAt: '2026-06-01T10:05:00.000Z',
      messages: [
        {
          id: 'm1',
          role: 'assistant',
          text: 'hi',
          fallbackNotice: 'n'.repeat(AI_CHAT_HISTORY_MAX_FALLBACK_TEXT_CHARS + 50),
          fallbackReason: 'r'.repeat(AI_CHAT_HISTORY_MAX_FALLBACK_TEXT_CHARS + 50),
        },
      ],
      cardStates: {
        m1: { status: 'saved', savedIds: manySavedIds, alreadyConfirmed: true },
        orphan: { status: 'saved', savedIds: ['x'] },
      },
      settingStates: {
        m1: { status: 'applied' },
      },
      simPresets: {
        m1: { key: '50', amount: -25 },
      },
    });

    expect(conv).not.toBeNull();
    expect(conv!.messages[0].fallbackNotice!.length).toBe(AI_CHAT_HISTORY_MAX_FALLBACK_TEXT_CHARS);
    expect(conv!.messages[0].fallbackReason!.length).toBe(AI_CHAT_HISTORY_MAX_FALLBACK_TEXT_CHARS);
    expect(conv!.cardStates!.m1.savedIds).toHaveLength(AI_CHAT_HISTORY_MAX_SAVED_IDS);
    expect(conv!.cardStates!.orphan).toBeUndefined();
    expect(conv!.simPresets!.m1).toEqual({ key: '50', amount: 0 });
  });

  it('rejects prototype-polluting ids and strips unsafe map keys from JSON', () => {
    expect(
      sanitizeConversation({
        id: '__proto__',
        createdAt: '2026-06-01T10:00:00.000Z',
        updatedAt: '2026-06-01T10:00:00.000Z',
        messages: [],
      })
    ).toBeNull();
    expect(
      sanitizeConversation({
        id: 'constructor',
        createdAt: '2026-06-01T10:00:00.000Z',
        updatedAt: '2026-06-01T10:00:00.000Z',
        messages: [],
      })
    ).toBeNull();

    const poisonedJson = JSON.stringify([
      {
        id: '__proto__',
        createdAt: '2026-06-01T10:00:00.000Z',
        updatedAt: '2026-06-01T10:00:00.000Z',
        messages: [],
      },
      JSON.parse(
        `{"id":"safe-1","createdAt":"2026-06-01T10:00:00.000Z","updatedAt":"2026-06-01T10:00:00.000Z","messages":[{"id":"m1","role":"user","text":"ok"},{"id":"prototype","role":"user","text":"bad"}],"cardStates":{"__proto__":{"status":"saved","savedIds":["x"]},"constructor":{"status":"saved","savedIds":["y"]},"m1":{"status":"saved","savedIds":["s1","__proto__"]}}}`
      ),
    ]);

    const parsed = parseChatHistory(poisonedJson);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].id).toBe('safe-1');
    expect(parsed[0].messages).toHaveLength(1);
    expect(Object.keys(parsed[0].cardStates!)).toEqual(['m1']);
    expect(parsed[0].cardStates!.m1.savedIds).toEqual(['s1']);
    expect(({} as Record<string, unknown>).status).toBeUndefined();
  });

  it('strips bankSnapshot/bankSnapshotFocus and drops bank_snapshot messages when allowBankSnapshot is false', () => {
    const conv = makeConversation('c-bank', '2026-06-01T12:00:00.000Z', [
      { id: 'm1', role: 'user', text: 'Oi' },
      {
        id: 'm2',
        role: 'assistant',
        text: 'Seu saldo no Nubank é R$ 1.500,50',
        reply: {
          intent: 'bank_snapshot',
          message: 'Seu saldo no Nubank é R$ 1.500,50',
          drafts: [],
          bankSnapshot: SAMPLE_BANK_SNAPSHOT,
          bankSnapshotFocus: 'banks',
          requiresConfirmation: false,
        },
      },
      {
        id: 'm3',
        role: 'assistant',
        text: 'Posso ajudar com mais algo?',
        reply: {
          intent: 'help',
          message: 'Posso ajudar com mais algo?',
          drafts: [],
          bankSnapshot: SAMPLE_BANK_SNAPSHOT,
          bankSnapshotFocus: 'overview',
          requiresConfirmation: false,
        },
      },
    ], {
      cardStates: {
        m2: { status: 'saved', savedIds: ['s2'] },
        m3: { status: 'idle', savedIds: [] },
      },
    });

    const stripped = stripOwnerOnlyContent(conv);
    expect(stripped.messages.map((m) => m.id)).toEqual(['m1', 'm3']);
    expect(stripped.messageCount).toBe(2);
    expect(stripped.messages[1].reply?.bankSnapshot).toBeUndefined();
    expect(stripped.messages[1].reply?.bankSnapshotFocus).toBeUndefined();
    expect(stripped.cardStates?.m2).toBeUndefined();
    expect(stripped.cardStates?.m3).toBeDefined();

    const parsedWithoutBank = parseChatHistory(JSON.stringify([conv]), {
      allowBankSnapshot: false,
    });
    expect(parsedWithoutBank[0].messages.map((m) => m.id)).toEqual(['m1', 'm3']);
    expect(parsedWithoutBank[0].messages[1].reply?.bankSnapshot).toBeUndefined();
    expect(parsedWithoutBank[0].messages[1].reply?.bankSnapshotFocus).toBeUndefined();

    expect(
      sanitizeStoredReply(conv.messages[1].reply, { allowBankSnapshot: false })
    ).toBeUndefined();
  });

  it('handles malformed JSON and non-array roots gracefully', () => {
    expect(parseChatHistory(null)).toEqual([]);
    expect(parseChatHistory(undefined)).toEqual([]);
    expect(parseChatHistory('')).toEqual([]);
    expect(parseChatHistory('   ')).toEqual([]);
    expect(parseChatHistory('{broken')).toEqual([]);
    expect(parseChatHistory('{"id":"c1"}')).toEqual([]);
    expect(parseChatHistory('"string"')).toEqual([]);
    expect(parseChatHistory('123')).toEqual([]);
  });
});

describe('pruneChatHistory, serializeChatHistory, upsert, rename, and softDelete', () => {
  it('caps active threads at 30, tombstones at 40, and messages per thread at 60', () => {
    const active = Array.from({ length: 35 }, (_, i) => {
      const ts = new Date(Date.UTC(2026, 5, 1, 0, i)).toISOString();
      return makeConversation(`a-${i}`, ts);
    });
    const tombstones = Array.from({ length: 48 }, (_, i) => {
      const ts = new Date(Date.UTC(2026, 5, 1, 0, i)).toISOString();
      return makeConversation(`t-${i}`, ts, [], { deletedAt: ts });
    });

    const pruned = pruneChatHistory([...active, ...tombstones]);
    const prunedActive = pruned.filter((c) => !c.deletedAt);
    const prunedTombstones = pruned.filter((c) => Boolean(c.deletedAt));

    expect(prunedActive).toHaveLength(AI_CHAT_HISTORY_MAX_THREADS);
    expect(prunedActive[0].id).toBe('a-34');
    expect(prunedActive[AI_CHAT_HISTORY_MAX_THREADS - 1].id).toBe('a-5');

    expect(prunedTombstones).toHaveLength(AI_CHAT_HISTORY_MAX_TOMBSTONES);
    expect(prunedTombstones[0].id).toBe('t-47');
    expect(prunedTombstones[AI_CHAT_HISTORY_MAX_TOMBSTONES - 1].id).toBe('t-8');

    const longMessages: StoredChatMessage[] = Array.from({ length: 85 }, (_, i) => ({
      id: `m-${i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: `msg ${i}`,
    }));
    const conv = sanitizeConversation(
      makeConversation('long-thread', '2026-06-01T12:00:00.000Z', longMessages)
    );
    expect(conv!.messages).toHaveLength(AI_CHAT_HISTORY_MAX_MESSAGES_PER_THREAD);
    expect(conv!.messages[0].id).toBe('m-25');
    expect(conv!.messages[AI_CHAT_HISTORY_MAX_MESSAGES_PER_THREAD - 1].id).toBe('m-84');
    expect(conv!.messageCount).toBe(AI_CHAT_HISTORY_MAX_MESSAGES_PER_THREAD);
  });

  it('enforces maxBytes budget by pruning oldest threads, trimming oldest messages, then tombstones', () => {
    const bigText = 'x'.repeat(800);
    const c1 = makeConversation(
      'old',
      '2026-06-01T10:00:00.000Z',
      [{ id: 'o1', role: 'user', text: bigText }]
    );
    const c2 = makeConversation(
      'new',
      '2026-06-02T10:00:00.000Z',
      [
        { id: 'n1', role: 'user', text: bigText },
        { id: 'n2', role: 'assistant', text: 'curto' },
      ]
    );
    const t1 = makeConversation('del-1', '2026-06-01T09:00:00.000Z', [], {
      deletedAt: '2026-06-01T09:00:00.000Z',
    });

    const serialized = serializeChatHistory([c1, c2, t1], { maxBytes: 450 });
    expect(new TextEncoder().encode(serialized).length).toBeLessThanOrEqual(450);

    const parsed = parseChatHistory(serialized);
    expect(parsed.some((c) => c.id === 'old')).toBe(false);
    const newest = parsed.find((c) => c.id === 'new');
    expect(newest).toBeDefined();
    expect(newest!.messages.map((m) => m.id)).toEqual(['n2']);
  });

  it('upserts, lists active newest-first, renames with customTitle, and soft-deletes with bumped timestamp', () => {
    const c1 = makeConversation('c1', '2026-06-01T10:00:00.000Z');
    const c2 = makeConversation('c2', '2026-06-02T10:00:00.000Z');

    let list = upsertConversation([], c1);
    list = upsertConversation(list, c2);
    expect(listActiveConversations(list).map((c) => c.id)).toEqual(['c2', 'c1']);

    const renamed = renameConversation(list, 'c1', '   Viagem   Julho   ', '2026-06-02T10:00:00.000Z');
    const r1 = renamed.find((c) => c.id === 'c1')!;
    expect(r1.title).toBe('Viagem Julho');
    expect(r1.customTitle).toBe(true);
    expect(r1.updatedAt).toBe('2026-06-02T10:00:00.000Z');

    // Soft delete with an earlier clock (clock skew) must still bump > existing updatedAt
    const withMaps = upsertConversation(renamed, {
      ...c2,
      cardStates: { 'c2-m1': { status: 'saved', savedIds: ['tx-1'] } },
      settingStates: { 'c2-m1': { status: 'applied' } },
      simPresets: { 'c2-m1': { key: '50', amount: 50 } },
    });
    const deleted = softDeleteConversation(withMaps, 'c2', '2026-06-01T00:00:00.000Z');
    const tombstone = deleted.find((c) => c.id === 'c2')!;

    expect(tombstone.deletedAt).toBe('2026-06-02T10:00:00.001Z');
    expect(tombstone.updatedAt).toBe('2026-06-02T10:00:00.001Z');
    expect(tombstone.messages).toEqual([]);
    expect(tombstone.messageCount).toBe(0);
    expect(tombstone.cardStates).toBeUndefined();
    expect(tombstone.settingStates).toBeUndefined();
    expect(tombstone.simPresets).toBeUndefined();
    expect(listActiveConversations(deleted).map((c) => c.id)).toEqual(['c1']);

    // Older active upsert must not resurrect a newer tombstone
    const afterStaleUpsert = upsertConversation(deleted, c2);
    expect(listActiveConversations(afterStaleUpsert).map((c) => c.id)).toEqual(['c1']);

    // Soft-deleting an unknown id creates a tombstone
    const deletedUnknown = softDeleteConversation(deleted, 'c-missing', '2026-06-03T10:00:00.000Z');
    expect(deletedUnknown.find((c) => c.id === 'c-missing')?.deletedAt).toBe(
      '2026-06-03T10:00:00.000Z'
    );
  });
});
