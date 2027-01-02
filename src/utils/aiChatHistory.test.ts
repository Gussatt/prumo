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

describe('Stage C edge-case audit: numerics, dates, surrogates, UTF-8 bytes, owner-only, and sync safety', () => {
  it('sanitizes 1e16, 1e308, MAX_SAFE_INTEGER, NaN, Infinity, and -0 across numeric fields', () => {
    const hugeValues = [1e16, 1e308, Number.MAX_SAFE_INTEGER, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0];
    for (const val of hugeValues) {
      const stored = toStoredSafeToSpendSummary({
        dailyTarget: val,
        spentToday: val,
        safeToSpendToday: val,
        daysRemainingInMonth: val,
        daysRemainingAfterToday: val,
        projectedMonthEndBalance: val,
        todayYmd: '2026-06-15',
        monthKey: '2026-06',
        upcomingBillsRemainingTotal: val,
        upcomingBillsCount: val,
        currentMonthIncome: val,
        currentMonthOutflow: val,
        safeToSpendTomorrow: val,
        status: 'comfortable',
        simulateTomorrowAfterSpend: () => ({ spendToday: 0, remainingToday: 0, tomorrowAllowance: 0 }),
      });
      const isMaxSafeInt = val === Number.MAX_SAFE_INTEGER;
      expect(stored!.dailyTarget).toBe(0);
      expect(Object.is(stored!.dailyTarget, 0)).toBe(true);
      expect(stored!.spentToday).toBe(0);
      expect(stored!.safeToSpendToday).toBe(0);
      expect(stored!.daysRemainingInMonth).toBe(isMaxSafeInt ? 31 : 1);
      expect(stored!.daysRemainingAfterToday).toBe(isMaxSafeInt ? 30 : 0);
      expect(stored!.projectedMonthEndBalance).toBe(0);
      expect(stored!.upcomingBillsCount).toBe(isMaxSafeInt ? Number.MAX_SAFE_INTEGER : 0);

      const reply = sanitizeStoredReply({
        intent: 'add_purchase',
        message: 'ok',
        drafts: [
          {
            ...makeDraft(1),
            amount: val,
            installments: val,
          },
        ],
        simulation: { spendToday: val, remainingToday: val, tomorrowAllowance: val },
        settingChanges: [{ key: 'tagBudget', tagId: 't1', tagName: 'Food', limit: val }],
        bankSnapshot: { ...SAMPLE_BANK_SNAPSHOT, totalBankBalance: val, loanCount: val },
        requiresConfirmation: true,
      });
      expect(reply!.drafts[0].amount).toBe(0);
      expect(reply!.drafts[0].installments).toBe(isMaxSafeInt ? Number.MAX_SAFE_INTEGER : null);
      expect(reply!.simulation).toEqual({ spendToday: 0, remainingToday: 0, tomorrowAllowance: 0 });
      expect(reply!.bankSnapshot!.totalBankBalance).toBe(0);
      expect(reply!.bankSnapshot!.loanCount).toBe(isMaxSafeInt ? Number.MAX_SAFE_INTEGER : 0);
      if (Object.is(val, -0)) {
        expect(reply!.settingChanges).toEqual([{ key: 'tagBudget', tagId: 't1', tagName: 'Food', limit: 0 }]);
      } else {
        expect(reply!.settingChanges).toBeUndefined();
      }
    }

    const conv = sanitizeConversation({
      id: 'c-sim-huge',
      createdAt: '2026-06-01T10:00:00.000Z',
      updatedAt: '2026-06-01T10:00:00.000Z',
      messages: [{ id: 'm1', role: 'assistant', text: 'sim' }],
      simPresets: { m1: { key: 'custom', amount: 1e308 } },
    });
    expect(conv!.simPresets!.m1).toEqual({ key: 'custom', amount: 0 });
  });

  it('does not split UTF-16 surrogate pairs when clamping titles, previews, and message texts', () => {
    const hasLoneSurrogate = (s: string) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);

    const emojiAtTitleBoundary = `${'a'.repeat(AI_CHAT_HISTORY_MAX_TITLE_CHARS - 2)}💸rest`;
    const title = deriveConversationTitle([{ id: 'm1', role: 'user', text: emojiAtTitleBoundary }]);
    expect(title.length).toBeLessThanOrEqual(AI_CHAT_HISTORY_MAX_TITLE_CHARS);
    expect(hasLoneSurrogate(title)).toBe(false);

    const emojiAtPreviewBoundary = `${'b'.repeat(AI_CHAT_HISTORY_MAX_PREVIEW_CHARS - 2)}🚀rest`;
    const preview = deriveConversationPreview([{ id: 'm1', role: 'assistant', text: emojiAtPreviewBoundary }]);
    expect(preview.length).toBeLessThanOrEqual(AI_CHAT_HISTORY_MAX_PREVIEW_CHARS);
    expect(hasLoneSurrogate(preview)).toBe(false);

    const emojiAtMsgBoundary = `${'c'.repeat(AI_CHAT_HISTORY_MAX_MESSAGE_TEXT_CHARS - 1)}😀tail`;
    const conv = sanitizeConversation(
      makeConversation('c-emoji', '2026-06-01T12:00:00.000Z', [
        { id: 'm1', role: 'user', text: emojiAtMsgBoundary },
      ])
    );
    expect(conv!.messages[0].text.length).toBe(AI_CHAT_HISTORY_MAX_MESSAGE_TEXT_CHARS - 1);
    expect(hasLoneSurrogate(conv!.messages[0].text)).toBe(false);
  });

  it('enforces maxBytes using UTF-8 byte length (PT-BR accents & emojis) and drops old active threads before tombstones', () => {
    const multiByteText = 'ação coração café 💸'.repeat(40);
    expect(new TextEncoder().encode(multiByteText).length).toBeGreaterThan(multiByteText.length);

    const oldActive = makeConversation('a-old', '2026-06-01T08:00:00.000Z', [
      { id: 'o1', role: 'user', text: multiByteText },
    ]);
    const newActive = makeConversation('a-new', '2026-06-02T08:00:00.000Z', [
      { id: 'n1', role: 'user', text: 'oi' },
    ]);
    const tombstone = makeConversation('t-keep', '2026-06-01T07:00:00.000Z', [], {
      deletedAt: '2026-06-01T07:00:00.000Z',
    });

    const budget = 420;
    const serialized = serializeChatHistory([oldActive, newActive, tombstone], { maxBytes: budget });
    expect(new TextEncoder().encode(serialized).length).toBeLessThanOrEqual(budget);

    const parsed = parseChatHistory(serialized);
    expect(parsed.some((c) => c.id === 'a-old')).toBe(false);
    expect(parsed.some((c) => c.id === 'a-new')).toBe(true);
    expect(parsed.some((c) => c.id === 't-keep' && Boolean(c.deletedAt))).toBe(true);

    // Also verify fallback utf8ByteLength when TextEncoder is unavailable
    const originalTextEncoder = globalThis.TextEncoder;
    try {
      (globalThis as { TextEncoder?: typeof TextEncoder }).TextEncoder = undefined;
      const fallbackSerialized = serializeChatHistory([oldActive, newActive, tombstone], {
        maxBytes: budget,
      });
      expect(new originalTextEncoder().encode(fallbackSerialized).length).toBeLessThanOrEqual(budget);
    } finally {
      globalThis.TextEncoder = originalTextEncoder;
    }

    // Lone high surrogate in fallback must not swallow next char
    const loneHigh = `abc\uD800é`;
    try {
      (globalThis as { TextEncoder?: typeof TextEncoder }).TextEncoder = undefined;
      const out = serializeChatHistory(
        [makeConversation('lone', '2026-06-02T08:00:00.000Z', [{ id: 'm1', role: 'user', text: loneHigh }])],
        { maxBytes: 400 }
      );
      expect(new originalTextEncoder().encode(out).length).toBeLessThanOrEqual(400);
    } finally {
      globalThis.TextEncoder = originalTextEncoder;
    }
  });

  it('rejects non-ISO and rolled-over dates while accepting leap-year and Sao Paulo offset month-end dates', () => {
    const invalidDates = [
      '1',
      '123',
      'foo 2026',
      '2026-02-29T12:00:00.000Z',
      '2026-04-31T12:00:00.000Z',
      '2026-06-01T24:00:00.000Z',
      '2026-06-01T12:00:00+25:00',
    ];
    for (const bad of invalidDates) {
      expect(
        sanitizeConversation({
          id: 'bad-date',
          createdAt: bad,
          updatedAt: bad,
          messages: [],
        })
      ).toBeNull();
    }

    const leap = sanitizeConversation({
      id: 'leap-2024',
      createdAt: '2024-02-29T23:59:59.000Z',
      updatedAt: '2024-02-29T23:59:59.000Z',
      messages: [],
    });
    expect(leap?.createdAt).toBe('2024-02-29T23:59:59.000Z');

    const monthEndSp = sanitizeConversation({
      id: 'sp-month-end',
      createdAt: '2026-01-31T23:30:00-03:00',
      updatedAt: '2026-01-31T23:30:00-03:00',
      messages: [],
    });
    expect(monthEndSp?.updatedAt).toBe('2026-01-31T23:30:00-03:00');

    // Unparseable deletedAt in unsanitized input must not turn thread into a tombstone
    const unsanitized = {
      ...makeConversation('c-active', '2026-06-01T12:00:00.000Z'),
      deletedAt: 'not-a-date',
    };
    const renamed = renameConversation([unsanitized], 'c-active', 'Renamed', '2026-06-02T12:00:00.000Z');
    expect(renamed[0].title).toBe('Renamed');
    expect(renamed[0].customTitle).toBe(true);
  });

  it('recomputes title/preview/messageCount and cleans cardStates, settingStates, and simPresets on allowBankSnapshot: false', () => {
    const conv = makeConversation(
      'c-owner-only',
      '2026-06-01T12:00:00.000Z',
      [
        {
          id: 'm-bank',
          role: 'assistant',
          text: 'Saldo Nubank R$ 5.000',
          reply: {
            intent: 'bank_snapshot',
            message: 'Saldo Nubank R$ 5.000',
            drafts: [],
            bankSnapshot: SAMPLE_BANK_SNAPSHOT,
            bankSnapshotFocus: 'banks',
            requiresConfirmation: false,
          },
        },
        { id: 'm-user', role: 'user', text: 'Gastei 30 no café' },
      ],
      {
        title: 'Saldo Nubank R$ 5.000',
        cardStates: {
          'm-bank': { status: 'saved', savedIds: ['s1'] },
          'm-user': { status: 'idle', savedIds: [] },
        },
        settingStates: {
          'm-bank': { status: 'applied' },
          'm-user': { status: 'undone' },
        },
        simPresets: {
          'm-bank': { key: '50', amount: 50 },
          'm-user': { key: '100', amount: 100 },
        },
      }
    );

    const stripped = stripOwnerOnlyContent(conv);
    expect(stripped.title).toBe('Gastei 30 no café');
    expect(stripped.preview).toBe('Gastei 30 no café');
    expect(stripped.messageCount).toBe(1);
    expect(Object.keys(stripped.cardStates!)).toEqual(['m-user']);
    expect(Object.keys(stripped.settingStates!)).toEqual(['m-user']);
    expect(Object.keys(stripped.simPresets!)).toEqual(['m-user']);

    // Whitespace-only customTitle falls back to derived title
    const blankCustom = stripOwnerOnlyContent({
      ...conv,
      customTitle: true,
      title: '   ',
    });
    expect(blankCustom.title).toBe('Gastei 30 no café');
    expect(blankCustom.customTitle).toBeUndefined();
  });

  it('handles softDeleteConversation, upsertConversation, nested unsafe keys, and month-end/leap-day simulation parity', () => {
    // Unsafe / empty IDs are no-ops
    const base = [makeConversation('c1', '2026-06-01T10:00:00.000Z')];
    expect(softDeleteConversation(base, '', '2026-06-02T00:00:00.000Z')).toEqual(base);
    expect(softDeleteConversation(base, '   ', '2026-06-02T00:00:00.000Z')).toEqual(base);
    expect(softDeleteConversation(base, '__proto__', '2026-06-02T00:00:00.000Z')).toEqual(base);
    expect(softDeleteConversation(base, 'constructor', '2026-06-02T00:00:00.000Z')).toEqual(base);

    // Future updatedAt + invalid nowIso still produces valid monotonic tombstone
    const future = [makeConversation('c-future', '2099-01-01T00:00:00.000Z')];
    const delFuture = softDeleteConversation(future, 'c-future', 'not-a-date');
    expect(delFuture[0].deletedAt).toBe('2099-01-01T00:00:00.001Z');

    // Duplicate unsanitized entries: tombstone must beat the newest duplicate
    const dupes = [
      makeConversation('c-dup', '2026-06-01T00:00:00.000Z'),
      makeConversation('c-dup', '2026-06-10T00:00:00.000Z'),
    ];
    const delDup = softDeleteConversation(dupes, 'c-dup', '2026-06-02T00:00:00.000Z');
    expect(delDup).toHaveLength(1);
    expect(delDup[0].deletedAt).toBe('2026-06-10T00:00:00.001Z');
    expect(delDup[0].createdAt).toBe('2026-06-01T00:00:00.000Z');

    // Already-deleted tombstone gets cleared and bumped
    const alreadyDel = softDeleteConversation(delDup, 'c-dup', '2026-06-02T00:00:00.000Z');
    expect(alreadyDel[0].deletedAt).toBe('2026-06-10T00:00:00.002Z');
    expect(alreadyDel[0].messages).toEqual([]);

    // MAX_JS_TIMESTAMP_MS does not throw RangeError
    const maxDate = [makeConversation('c-max', '+275760-09-13T00:00:00.000Z')];
    // Not matched by 4-digit ISO regex so falls back to valid nowIso cleanly
    const delMax = softDeleteConversation(maxDate, 'c-max', '2026-06-02T00:00:00.000Z');
    expect(delMax[0].deletedAt).toBe('2026-06-02T00:00:00.000Z');

    // upsertConversation: deletedAt: null treated as active, older tombstone cannot overwrite newer tombstone
    const activeWithNullDeleted = {
      ...makeConversation('c-dup', '2026-06-05T00:00:00.000Z'),
      deletedAt: null as unknown as string,
    };
    const afterNullUpsert = upsertConversation(alreadyDel, activeWithNullDeleted);
    expect(afterNullUpsert[0].deletedAt).toBe('2026-06-10T00:00:00.002Z');

    const olderTombstone = makeConversation('c-dup', '2026-06-03T00:00:00.000Z', [], {
      deletedAt: '2026-06-03T00:00:00.000Z',
    });
    const afterOlderTombstone = upsertConversation(alreadyDel, olderTombstone);
    expect(afterOlderTombstone[0].deletedAt).toBe('2026-06-10T00:00:00.002Z');

    // Malformed null item in array does not throw
    const withNull = upsertConversation(
      [null as unknown as StoredChatConversation, ...base],
      makeConversation('c2', '2026-06-02T00:00:00.000Z')
    );
    expect(withNull.map((c) => c.id)).toEqual(['c2', 'c1']);

    // Nested unsafe IDs stripped in drafts, billMatch, settingStates, simPresets
    const replyWithUnsafe = sanitizeStoredReply({
      intent: 'confirm_bill_paid',
      message: 'ok',
      drafts: [{ ...makeDraft(1), id: '__proto__' }, makeDraft(2)],
      billMatch: {
        matched: true,
        query: 'luz',
        bestMatch: {
          id: 'constructor',
          sourceBillId: 's',
          kind: 'recurring',
          title: 'Luz',
          amount: 100,
          dueDateKey: '2026-06-10',
          daysUntil: 1,
          overdue: false,
          score: 0.9,
          draft: makeDraft(3),
        },
        candidates: [],
      },
      requiresConfirmation: true,
    });
    expect(replyWithUnsafe!.drafts.map((d) => d.id)).toEqual(['draft-2']);
    expect(replyWithUnsafe!.billMatch!.bestMatch).toBeNull();

    // restoreSafeToSpendSummary parity on month-end (daysRemainingAfterToday = 0) and leap-day
    for (const todayYmd of ['2026-01-31', '2024-02-29']) {
      const live = computeSafeToSpendToday({
        transactions: [
          {
            id: 'tx-sal',
            description: 'Salário',
            amount: 4000,
            type: 'income',
            date: todayYmd.slice(0, 8) + '01',
            tagId: '',
            isRecurring: false,
          },
        ],
        tags: [],
        tagKeywords: [],
        creditCards: [],
        dailyTarget: 120,
        startingBalance: 200,
        todayYmd,
        language: 'pt',
      });
      const restored = restoreSafeToSpendSummary(JSON.parse(JSON.stringify(toStoredSafeToSpendSummary(live))));
      expect(restored!.simulateTomorrowAfterSpend(45.67)).toEqual(
        live.simulateTomorrowAfterSpend(45.67)
      );
      expect(restored!.simulateTomorrowAfterSpend(300)).toEqual(
        live.simulateTomorrowAfterSpend(300)
      );
    }
  });
});

describe('Stage C Refine Pass 1: selectedBillIdByMsgId, rename trim, and O(N) byte pruning', () => {
  it('sanitizes selectedBillIdByMsgId, clears it on soft delete, and drops orphans on stripOwnerOnlyContent and message trimming', () => {
    const hasLoneSurrogate = (s: string) =>
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);
    const overlongBillId = `${'b'.repeat(239)}💸extra`;

    const raw = JSON.parse(
      `{"id":"c-bill","createdAt":"2026-06-01T10:00:00.000Z","updatedAt":"2026-06-01T10:05:00.000Z","messages":[{"id":"m-bank","role":"assistant","text":"Saldo","reply":{"intent":"bank_snapshot","message":"Saldo","drafts":[],"bankSnapshot":${JSON.stringify(
        SAMPLE_BANK_SNAPSHOT
      )},"bankSnapshotFocus":"banks","requiresConfirmation":false}},{"id":"m-bill","role":"assistant","text":"Qual conta?"},{"id":"m-clamp","role":"assistant","text":"Clamp"},{"id":"m-bad","role":"assistant","text":"Bad"}],"selectedBillIdByMsgId":{"__proto__":"evil","constructor":"evil","prototype":"evil","m-bank":"bill-bank","m-bill":"  bill-1  ","m-clamp":${JSON.stringify(
        overlongBillId
      )},"m-bad":"__proto__","m-orphan":"bill-orphan"}}`
    );

    // Inject non-string and empty values directly
    raw.selectedBillIdByMsgId['m-num'] = 42;
    raw.selectedBillIdByMsgId['m-empty'] = '   ';
    raw.messages.push(
      { id: 'm-num', role: 'assistant', text: 'num' },
      { id: 'm-empty', role: 'assistant', text: 'empty' }
    );

    const sanitized = sanitizeConversation(raw)!;
    expect(sanitized.selectedBillIdByMsgId).toBeDefined();
    expect(Object.keys(sanitized.selectedBillIdByMsgId!).sort()).toEqual([
      'm-bank',
      'm-bill',
      'm-clamp',
    ]);
    expect(sanitized.selectedBillIdByMsgId!['m-bill']).toBe('bill-1');
    expect(sanitized.selectedBillIdByMsgId!['m-bank']).toBe('bill-bank');
    expect(sanitized.selectedBillIdByMsgId!['m-clamp'].length).toBe(239);
    expect(hasLoneSurrogate(sanitized.selectedBillIdByMsgId!['m-clamp'])).toBe(false);
    expect(({} as Record<string, unknown>).evil).toBeUndefined();

    // allowBankSnapshot: false drops m-bank and its selectedBillIdByMsgId entry
    const stripped = stripOwnerOnlyContent(sanitized);
    expect(stripped.messages.some((m) => m.id === 'm-bank')).toBe(false);
    expect(stripped.selectedBillIdByMsgId?.['m-bank']).toBeUndefined();
    expect(stripped.selectedBillIdByMsgId?.['m-bill']).toBe('bill-1');

    const parsedNoBank = parseChatHistory(JSON.stringify([sanitized]), {
      allowBankSnapshot: false,
    });
    expect(parsedNoBank[0].selectedBillIdByMsgId?.['m-bank']).toBeUndefined();
    expect(parsedNoBank[0].selectedBillIdByMsgId?.['m-bill']).toBe('bill-1');

    // softDeleteConversation clears selectedBillIdByMsgId completely
    const deleted = softDeleteConversation([sanitized], 'c-bill', '2026-06-02T10:00:00.000Z');
    expect(deleted[0].selectedBillIdByMsgId).toBeUndefined();
    expect(deleted[0].deletedAt).toBe('2026-06-02T10:00:00.000Z');

    // Trimming oldest message under maxBytes drops orphaned selectedBillIdByMsgId entry
    const trimTarget = makeConversation(
      'c-trim-bill',
      '2026-06-02T10:00:00.000Z',
      [
        { id: 'm-old', role: 'user', text: 'x'.repeat(600) },
        { id: 'm-new', role: 'assistant', text: 'ok' },
      ],
      { selectedBillIdByMsgId: { 'm-old': 'bill-old', 'm-new': 'bill-new' } }
    );
    const trimmed = pruneChatHistory([trimTarget], { maxBytes: 420 });
    expect(trimmed).toHaveLength(1);
    expect(trimmed[0].messages.map((m) => m.id)).toEqual(['m-new']);
    expect(trimmed[0].selectedBillIdByMsgId).toEqual({ 'm-new': 'bill-new' });
  });

  it('trims and clamps item.id symmetrically in renameConversation and skips tombstones', () => {
    const padded = [
      makeConversation('  c-pad  ', '2026-06-01T10:00:00.000Z'),
      makeConversation('  c-del  ', '2026-06-01T10:00:00.000Z', [], {
        deletedAt: '2026-06-01T10:00:00.000Z',
      }),
    ];

    const renamed = renameConversation(
      padded,
      '   c-pad   ',
      '  Aluguel Maio  ',
      '2026-06-02T10:00:00.000Z'
    );
    expect(renamed[0].id).toBe('c-pad');
    expect(renamed[0].title).toBe('Aluguel Maio');
    expect(renamed[0].customTitle).toBe(true);
    expect(renamed[0].updatedAt).toBe('2026-06-02T10:00:00.000Z');

    const skipDeleted = renameConversation(
      padded,
      'c-del',
      'Nope',
      '2026-06-02T10:00:00.000Z'
    );
    expect(skipDeleted[1].title).toBe('');
    expect(skipDeleted[1].customTitle).toBeUndefined();
  });

  it('maintains exact UTF-8 byte accounting in O(N) during pruneChatHistory without re-serializing the full array each step', () => {
    const active = Array.from({ length: 12 }, (_, i) =>
      makeConversation(
        `a-${i}`,
        new Date(Date.UTC(2026, 5, 1, 0, i)).toISOString(),
        [
          { id: `m-${i}-1`, role: 'user', text: `café ação 💸 ${'x'.repeat(200)}` },
          { id: `m-${i}-2`, role: 'assistant', text: 'ok' },
        ]
      )
    );
    const tombstones = Array.from({ length: 4 }, (_, i) =>
      makeConversation(`t-${i}`, new Date(Date.UTC(2026, 5, 1, 0, i)).toISOString(), [], {
        deletedAt: new Date(Date.UTC(2026, 5, 1, 0, i)).toISOString(),
      })
    );

    const exactFullBytes = new TextEncoder().encode(
      JSON.stringify(pruneChatHistory([...active, ...tombstones], { maxBytes: 1_000_000 }))
    ).length;

    // Exact match retains every thread
    const atExact = pruneChatHistory([...active, ...tombstones], { maxBytes: exactFullBytes });
    expect(atExact).toHaveLength(16);

    // One byte under drops exactly the oldest active thread
    const oneUnder = pruneChatHistory([...active, ...tombstones], {
      maxBytes: exactFullBytes - 1,
    });
    expect(oneUnder).toHaveLength(15);
    expect(oneUnder.some((c) => c.id === 'a-0')).toBe(false);

    // Verify no O(N^2) full-array JSON.stringify inside loop
    const originalStringify = JSON.stringify;
    let stringifyCalls = 0;
    let arrayStringifyCalls = 0;
    JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
      stringifyCalls += 1;
      if (Array.isArray(args[0])) arrayStringifyCalls += 1;
      return originalStringify(...args);
    }) as typeof JSON.stringify;

    try {
      const pruned = pruneChatHistory([...active, ...tombstones], { maxBytes: 600 });
      const actualBytes = new TextEncoder().encode(originalStringify(pruned)).length;
      expect(actualBytes).toBeLessThanOrEqual(600);
      // 12 active + 4 tombstones initial = 16, plus at most 2 message trims on the last active thread
      expect(arrayStringifyCalls).toBe(0);
      expect(stringifyCalls).toBeLessThanOrEqual(18);
    } finally {
      JSON.stringify = originalStringify;
    }

    // Budget of 2 bytes returns empty array cleanly
    expect(pruneChatHistory(active, { maxBytes: 2 })).toEqual([]);
  });
});

