import * as Crypto from 'expo-crypto';
import {
  db as defaultDb,
  nowIso,
  setConfigValue as defaultSetConfigValue,
  type BudgetCategory,
  type CreditCard,
  type Tag,
  type TagKeyword,
  type Transaction,
} from '../db/db';
import {
  createQuickTransaction as defaultCreateQuickTransaction,
  restoreTransactions as defaultRestoreTransactions,
  softDeleteTransactions as defaultSoftDeleteTransactions,
} from '../hooks/useTransaction';
import {
  commitBankImport as defaultCommitBankImport,
  loadImportedStatementRefs as defaultLoadImportedStatementRefs,
  rollbackBankImportRollovers as defaultRollbackBankImportRollovers,
} from './bankImportCommit';
import {
  fetchPluggyAccountTransactions as defaultFetchPluggyAccountTransactions,
  fetchPluggyPortfolio as defaultFetchPluggyPortfolio,
  loadStoredPluggyItems as defaultLoadStoredPluggyItems,
  saveStoredPluggyItems as defaultSaveStoredPluggyItems,
  syncPluggyItems as defaultSyncPluggyItems,
} from './pluggyPassport';
import type {
  AgentActionReceipt,
  AgentNavRoute,
  AgentPendingConfirmation,
  AgentToolCall,
  AgentToolName,
  AgentUiSettingSnapshot,
  AgentUndoBundle,
} from '../utils/aiAgentTools';
import {
  isAgentToolAllowed,
  isValidAgentNavRoute,
} from '../utils/aiAgentTools';
import {
  computeSafeToSpendToday,
  computeSpendingBreakdown,
  matchBillPaymentIntent,
  type AiAssistantContext,
  type AiSettingChange,
} from '../utils/aiFinanceAssistant';
import { computeCardFloatAdvisor } from '../utils/cardFloatAdvisor';
import {
  CREDIT_CARD_LIMITS_CONFIG_KEY,
  parseCardLimitsConfig,
  serializeCardLimitsConfig,
} from '../utils/creditCardCycle';
import { getDateKey, parseDateKey, toDateKey, toLocalNoonIso } from '../utils/dateKey';
import {
  IGNORED_DUPLICATES_CONFIG_KEY,
  detectDuplicateTransactions,
  parseIgnoredDuplicatesConfig,
} from '../utils/duplicateDetector';
import { computeFinancialHealthScore } from '../utils/financialHealth';
import { analyzeForecastCashflowRisks } from '../utils/forecastAlerts';
import { computeMonthlyDigest } from '../utils/monthlyDigest';
import {
  buildBankSnapshotSummary,
  parseAccountsSnapshotForAi,
  parsePortfolioSnapshotForAi,
  PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY,
  PLUGGY_PORTFOLIO_SNAPSHOT_CONFIG_KEY,
} from '../utils/pluggyAiContext';
import {
  buildPluggyBatchPreview,
  buildPluggyCommitPayload,
  type PluggyFetchedAccountBundle,
} from '../utils/pluggyAutoImport';
import {
  PLUGGY_AUTO_SYNC_ENABLED_KEY,
  PLUGGY_AUTO_SYNC_INTERVAL_KEY,
  parsePluggyAutoSyncEnabled,
  parsePluggyAutoSyncIntervalHours,
} from '../utils/pluggyAutoSync';
import {
  computeBankParityAudit,
  planPluggyCreditCardSync,
} from '../utils/pluggyParity';
import {
  MAX_PLUGGY_ITEMS,
  computePluggyDateRange,
  suggestCreditCardForPluggyAccount,
} from '../utils/pluggyPassport';
import {
  buildPluggyAccountsSnapshot,
  detectDuplicatePluggyItems,
  inferPluggyBankName,
  parsePluggyAccountsSnapshot,
  runWithConcurrency,
} from '../utils/pluggySmart';
import {
  detectSmartRecurringBills,
  isLikelyFalsePositiveRecurring,
} from '../utils/recurringBillClassifier';
import { resolveNextOccurrenceDate } from '../utils/onboardingSchedule';
import {
  SAVINGS_GOALS_CONFIG_KEY,
  parseSavingsGoals,
  serializeSavingsGoals,
  type SavingsGoal,
} from '../utils/savingsGoals';
import {
  DISMISSED_SUBSCRIPTIONS_CONFIG_KEY,
  parseDismissedSubscriptionsConfig,
} from '../utils/subscriptionDetector';
import {
  TAG_BUDGETS_CONFIG_KEY,
  parseTagBudgetsConfig,
  serializeTagBudgetsConfig,
} from '../utils/tagBudgets';
import {
  cleanTransactionDescription,
  hasRawBankBoilerplate,
} from '../utils/transactionDescription';
import { searchTransactions } from '../utils/transactionSearch';
import {
  CONFIRMED_BILLS_CONFIG_KEY,
  aggregateUpcomingBills,
  makeBillConfirmationKey,
  parseConfirmedBillsConfig,
  serializeConfirmedBillsConfig,
} from '../utils/upcomingBills';

export interface AgentDbLike {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string, params?: unknown[]): Promise<void>;
  withTransactionAsync(fn: () => Promise<void>): Promise<void>;
}

export interface AgentSettingsSnapshot {
  theme: 'light' | 'dark';
  colorScheme: 'mango' | 'berry' | 'terracotta' | 'cobalt' | 'matcha';
  language: 'pt' | 'en';
  hideBalances: boolean;
  compactDays: boolean;
}

export interface AgentPluggyImpl {
  syncPluggyItems: typeof defaultSyncPluggyItems;
  fetchPluggyAccountTransactions: typeof defaultFetchPluggyAccountTransactions;
  fetchPluggyPortfolio: typeof defaultFetchPluggyPortfolio;
  loadStoredPluggyItems: typeof defaultLoadStoredPluggyItems;
  saveStoredPluggyItems: typeof defaultSaveStoredPluggyItems;
}

export interface AgentExecutorDeps {
  userId: string | null;
  isOwner: boolean;
  language: 'pt' | 'en';
  todayYmd?: string;
  getSettings: () => AgentSettingsSnapshot;
  applySettings: (changes: Partial<AgentSettingsSnapshot>) => Promise<void> | void;
  syncNow: () => Promise<void>;
  dbImpl?: AgentDbLike;
  setConfigValueImpl?: (key: string, value: string, userId?: string | null) => Promise<void>;
  createQuickTransactionImpl?: typeof defaultCreateQuickTransaction;
  softDeleteTransactionsImpl?: typeof defaultSoftDeleteTransactions;
  restoreTransactionsImpl?: typeof defaultRestoreTransactions;
  commitBankImportImpl?: typeof defaultCommitBankImport;
  loadImportedStatementRefsImpl?: typeof defaultLoadImportedStatementRefs;
  rollbackBankImportRolloversImpl?: typeof defaultRollbackBankImportRollovers;
  pluggyImpl?: Partial<AgentPluggyImpl>;
}

export interface FreshLedgerSnapshot {
  transactions: Transaction[];
  tags: Tag[];
  tagKeywords: TagKeyword[];
  creditCards: CreditCard[];
  budgetCategories: BudgetCategory[];
  configMap: Record<string, string>;
  tagBudgetsByTagId: Record<string, number>;
  creditCardLimits: Record<string, number>;
  savingsGoals: SavingsGoal[];
  confirmedBills: Record<string, string>;
  ignoredDuplicates: string[];
  dismissedRecurring: string[];
  dailyDivisor: 28 | 30 | 31;
  userName: string;
  todayYmd: string;
  pluggyAccountsRaw: string;
  pluggyPortfolioRaw: string;
  pluggyAutoSyncEnabled: boolean;
  pluggyAutoSyncIntervalHours: number;
}

export interface AgentToolExecutionResult {
  ok: boolean;
  output: Record<string, unknown>;
  receipt: AgentActionReceipt;
  mutated: boolean;
  pendingConfirmation?: AgentPendingConfirmation;
  navigateRoute?: AgentNavRoute;
  settingChanges?: AiSettingChange[];
}

const VALID_TX_TYPES = new Set<Transaction['type']>([
  'income',
  'expense',
  'daily',
  'savings',
  'credit',
]);
const VALID_FREQS = new Set<NonNullable<Transaction['recurringFrequency']>>([
  'daily',
  'weekly',
  'monthly',
  'yearly',
]);
const VALID_THEMES = new Set<'light' | 'dark'>(['light', 'dark']);
const VALID_SCHEMES = new Set<'mango' | 'berry' | 'terracotta' | 'cobalt' | 'matcha'>([
  'mango',
  'berry',
  'terracotta',
  'cobalt',
  'matcha',
]);
const VALID_LANGS = new Set<'pt' | 'en'>(['pt', 'en']);
const VALID_DIVISORS = new Set<28 | 30 | 31>([28, 30, 31]);
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const DATE_YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

function norm(raw: string | null | undefined): string {
  return (raw ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function getDb(deps: AgentExecutorDeps): AgentDbLike {
  return deps.dbImpl ?? defaultDb;
}

function getSetConfig(deps: AgentExecutorDeps) {
  return deps.setConfigValueImpl ?? defaultSetConfigValue;
}

function getPluggy(deps: AgentExecutorDeps): AgentPluggyImpl {
  return {
    syncPluggyItems: deps.pluggyImpl?.syncPluggyItems ?? defaultSyncPluggyItems,
    fetchPluggyAccountTransactions:
      deps.pluggyImpl?.fetchPluggyAccountTransactions ?? defaultFetchPluggyAccountTransactions,
    fetchPluggyPortfolio: deps.pluggyImpl?.fetchPluggyPortfolio ?? defaultFetchPluggyPortfolio,
    loadStoredPluggyItems: deps.pluggyImpl?.loadStoredPluggyItems ?? defaultLoadStoredPluggyItems,
    saveStoredPluggyItems: deps.pluggyImpl?.saveStoredPluggyItems ?? defaultSaveStoredPluggyItems,
  };
}

function makeReceipt(
  tool: AgentToolName,
  status: AgentActionReceipt['status'],
  label: string,
  extra?: Partial<Omit<AgentActionReceipt, 'id' | 'tool' | 'status' | 'label'>>,
): AgentActionReceipt {
  return {
    id: `rcpt-${Crypto.randomUUID()}`,
    tool,
    status,
    label,
    ...extra,
  };
}

function resolveDivisor(raw: string | undefined): 28 | 30 | 31 {
  const n = Number(raw);
  return VALID_DIVISORS.has(n as 28 | 30 | 31) ? (n as 28 | 30 | 31) : 30;
}

/**
 * Load a completely fresh snapshot of SQLite tables and config keys so every step
 * in a multi-step agent turn sees committed mutations from prior steps.
 */
export async function loadFreshLedgerSnapshot(
  deps: AgentExecutorDeps,
): Promise<FreshLedgerSnapshot> {
  const db = getDb(deps);
  const [transactions, tags, tagKeywords, creditCards, budgetCategories, configRows] =
    await Promise.all([
      db.query<Transaction>('SELECT * FROM transactions WHERE deleted_at IS NULL'),
      db.query<Tag>('SELECT * FROM tags WHERE deleted_at IS NULL'),
      db.query<TagKeyword>('SELECT * FROM tag_keywords WHERE deleted_at IS NULL'),
      db.query<CreditCard>('SELECT * FROM credit_cards WHERE deleted_at IS NULL'),
      db.query<BudgetCategory>('SELECT * FROM budget_categories WHERE deleted_at IS NULL'),
      db.query<{ key: string; value: string }>(
        'SELECT key, value FROM config WHERE deleted_at IS NULL',
      ),
    ]);

  const configMap: Record<string, string> = {};
  for (const row of configRows) {
    if (typeof row.key === 'string' && typeof row.value === 'string') {
      configMap[row.key] = row.value;
    }
  }

  const todayYmd =
    deps.todayYmd && DATE_YMD_RE.test(deps.todayYmd)
      ? deps.todayYmd
      : toDateKey(new Date());

  return {
    transactions,
    tags,
    tagKeywords,
    creditCards,
    budgetCategories,
    configMap,
    tagBudgetsByTagId: parseTagBudgetsConfig(configMap[TAG_BUDGETS_CONFIG_KEY]),
    creditCardLimits: parseCardLimitsConfig(configMap[CREDIT_CARD_LIMITS_CONFIG_KEY]),
    savingsGoals: parseSavingsGoals(configMap[SAVINGS_GOALS_CONFIG_KEY]),
    confirmedBills: parseConfirmedBillsConfig(configMap[CONFIRMED_BILLS_CONFIG_KEY]),
    ignoredDuplicates: parseIgnoredDuplicatesConfig(configMap[IGNORED_DUPLICATES_CONFIG_KEY]),
    dismissedRecurring: parseDismissedSubscriptionsConfig(
      configMap[DISMISSED_SUBSCRIPTIONS_CONFIG_KEY],
    ),
    dailyDivisor: resolveDivisor(configMap.daily_divisor),
    userName: configMap.user_name ?? '',
    todayYmd,
    pluggyAccountsRaw: deps.isOwner ? (configMap[PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY] ?? '') : '',
    pluggyPortfolioRaw: deps.isOwner ? (configMap[PLUGGY_PORTFOLIO_SNAPSHOT_CONFIG_KEY] ?? '') : '',
    pluggyAutoSyncEnabled: deps.isOwner
      ? parsePluggyAutoSyncEnabled(configMap[PLUGGY_AUTO_SYNC_ENABLED_KEY])
      : false,
    pluggyAutoSyncIntervalHours: deps.isOwner
      ? parsePluggyAutoSyncIntervalHours(configMap[PLUGGY_AUTO_SYNC_INTERVAL_KEY])
      : 6,
  };
}

export function buildAssistantContextFromSnapshot(
  snap: FreshLedgerSnapshot,
  deps: AgentExecutorDeps,
): AiAssistantContext {
  const bankContext = deps.isOwner
    ? buildBankSnapshotSummary(
        parseAccountsSnapshotForAi(snap.pluggyAccountsRaw),
        parsePortfolioSnapshotForAi(snap.pluggyPortfolioRaw),
      )
    : null;

  return {
    transactions: snap.transactions,
    tags: snap.tags,
    tagKeywords: snap.tagKeywords,
    creditCards: snap.creditCards,
    budgetCategories: snap.budgetCategories,
    tagBudgetsByTagId: snap.tagBudgetsByTagId,
    todayYmd: snap.todayYmd,
    language: deps.language,
    confirmedBillKeys: snap.confirmedBills,
    bankContext,
  };
}

async function captureConfigSnapshot(
  deps: AgentExecutorDeps,
  undo: AgentUndoBundle,
  key: string,
): Promise<void> {
  if (undo.configSnapshots.some((s) => s.key === key)) return;
  const rows = await getDb(deps).query<{
    key: string;
    value: string | null;
    updatedAt: string | null;
    deletedAt: string | null;
  }>('SELECT key, value, updated_at, deleted_at FROM config WHERE key = ? LIMIT 1', [key]);
  const row = rows[0];
  if (row) {
    undo.configSnapshots.push({
      key,
      existed: true,
      value: row.value ?? null,
      updatedAt: row.updatedAt ?? null,
      deletedAt: row.deletedAt ?? null,
    });
  } else {
    undo.configSnapshots.push({
      key,
      existed: false,
      value: null,
      updatedAt: null,
      deletedAt: null,
    });
  }
}

async function captureTxSnapshot(
  deps: AgentExecutorDeps,
  undo: AgentUndoBundle,
  id: string,
): Promise<boolean> {
  if (undo.updatedTxs.some((s) => s.id === id)) return true;
  const rows = await getDb(deps).query<{
    id: string;
    amount: number;
    type: string;
    date: string;
    description: string | null;
    tagId: string | null;
    cardId: string | null;
    rawIsRecurring: number | boolean | null;
    recurringFrequency: string | null;
    rawIndefinite: number | boolean | null;
    rawCount: number | null;
    updatedAt: string | null;
    deletedAt: string | null;
  }>(
    `SELECT id, amount, type, date, description, tag_id, card_id,
            is_recurring AS rawIsRecurring, recurring_frequency,
            recurring_indefinite AS rawIndefinite, recurring_count AS rawCount,
            updated_at, deleted_at
     FROM transactions WHERE id = ? LIMIT 1`,
    [id],
  );
  const row = rows[0];
  if (!row) return false;
  undo.updatedTxs.push({
    id: row.id,
    amount: Number(row.amount),
    type: row.type,
    date: row.date,
    description: row.description ?? '',
    tagId: row.tagId ?? '',
    cardId: row.cardId ?? null,
    isRecurring: row.rawIsRecurring ? 1 : 0,
    recurringFrequency: row.recurringFrequency ?? null,
    recurringIndefinite:
      row.rawIndefinite === null || row.rawIndefinite === undefined
        ? null
        : row.rawIndefinite
          ? 1
          : 0,
    recurringCount:
      row.rawCount === null || row.rawCount === undefined ? null : Number(row.rawCount),
    updatedAt: row.updatedAt ?? null,
    deletedAt: row.deletedAt ?? null,
  });
  return true;
}

async function captureTagSnapshot(
  deps: AgentExecutorDeps,
  undo: AgentUndoBundle,
  id: string,
): Promise<boolean> {
  if (undo.updatedTags.some((s) => s.id === id)) return true;
  const rows = await getDb(deps).query<{
    id: string;
    name: string;
    color: string | null;
    rawSaldos: number | boolean | null;
    rawPerf: number | boolean | null;
    rawEcon: number | boolean | null;
    rawCusto: number | boolean | null;
    rawDiario: number | boolean | null;
    updatedAt: string | null;
    deletedAt: string | null;
  }>(
    `SELECT id, name, color,
            calc_saldos AS rawSaldos, calc_performance AS rawPerf,
            calc_economizado AS rawEcon, calc_custo_vida AS rawCusto,
            calc_diario_medio AS rawDiario, updated_at, deleted_at
     FROM tags WHERE id = ? LIMIT 1`,
    [id],
  );
  const row = rows[0];
  if (!row) return false;
  undo.updatedTags.push({
    id: row.id,
    name: row.name,
    color: row.color ?? null,
    calcSaldos: row.rawSaldos ? 1 : 0,
    calcPerformance: row.rawPerf ? 1 : 0,
    calcEconomizado: row.rawEcon ? 1 : 0,
    calcCustoVida: row.rawCusto ? 1 : 0,
    calcDiarioMedio: row.rawDiario ? 1 : 0,
    updatedAt: row.updatedAt ?? null,
    deletedAt: row.deletedAt ?? null,
  });
  return true;
}

async function captureKeywordSnapshot(
  deps: AgentExecutorDeps,
  undo: AgentUndoBundle,
  id: string,
): Promise<boolean> {
  if (undo.updatedKeywords.some((s) => s.id === id)) return true;
  const rows = await getDb(deps).query<{
    id: string;
    tagId: string;
    keyword: string;
    updatedAt: string | null;
    deletedAt: string | null;
  }>('SELECT id, tag_id, keyword, updated_at, deleted_at FROM tag_keywords WHERE id = ? LIMIT 1', [
    id,
  ]);
  const row = rows[0];
  if (!row) return false;
  undo.updatedKeywords.push({
    id: row.id,
    tagId: row.tagId,
    keyword: row.keyword,
    updatedAt: row.updatedAt ?? null,
    deletedAt: row.deletedAt ?? null,
  });
  return true;
}

async function captureCardSnapshot(
  deps: AgentExecutorDeps,
  undo: AgentUndoBundle,
  id: string,
): Promise<boolean> {
  if (undo.updatedCards.some((s) => s.id === id)) return true;
  const rows = await getDb(deps).query<{
    id: string;
    name: string;
    closingDay: number | null;
    dueDay: number | null;
    color: string | null;
    updatedAt: string | null;
    deletedAt: string | null;
  }>(
    'SELECT id, name, closing_day, due_day, color, updated_at, deleted_at FROM credit_cards WHERE id = ? LIMIT 1',
    [id],
  );
  const row = rows[0];
  if (!row) return false;
  undo.updatedCards.push({
    id: row.id,
    name: row.name,
    closingDay: row.closingDay ?? null,
    dueDay: row.dueDay ?? null,
    color: row.color ?? null,
    updatedAt: row.updatedAt ?? null,
    deletedAt: row.deletedAt ?? null,
  });
  return true;
}

async function captureCategorySnapshot(
  deps: AgentExecutorDeps,
  undo: AgentUndoBundle,
  id: string,
): Promise<boolean> {
  if (undo.updatedCategories.some((s) => s.id === id)) return true;
  const rows = await getDb(deps).query<{
    id: string;
    name: string;
    monthlyAmount: number;
    updatedAt: string | null;
    deletedAt: string | null;
  }>(
    'SELECT id, name, monthly_amount, updated_at, deleted_at FROM budget_categories WHERE id = ? LIMIT 1',
    [id],
  );
  const row = rows[0];
  if (!row) return false;
  undo.updatedCategories.push({
    id: row.id,
    name: row.name,
    monthlyAmount: Number(row.monthlyAmount),
    updatedAt: row.updatedAt ?? null,
    deletedAt: row.deletedAt ?? null,
  });
  return true;
}

function resolveTagByRef(
  tags: readonly Tag[],
  idOrUndefined: unknown,
  nameOrUndefined: unknown,
): Tag | null {
  if (typeof idOrUndefined === 'string' && idOrUndefined.trim()) {
    const byId = tags.find((t) => t.id === idOrUndefined.trim());
    if (byId) return byId;
  }
  if (typeof nameOrUndefined === 'string' && nameOrUndefined.trim()) {
    const q = norm(nameOrUndefined);
    return (
      tags.find((t) => norm(t.name) === q) ??
      tags.find((t) => norm(t.name).includes(q) || q.includes(norm(t.name))) ??
      null
    );
  }
  return null;
}

function resolveCardByRef(
  cards: readonly CreditCard[],
  idOrUndefined: unknown,
  nameOrUndefined: unknown,
): CreditCard | null {
  if (typeof idOrUndefined === 'string' && idOrUndefined.trim()) {
    const byId = cards.find((c) => c.id === idOrUndefined.trim());
    if (byId) return byId;
  }
  if (typeof nameOrUndefined === 'string' && nameOrUndefined.trim()) {
    const q = norm(nameOrUndefined);
    return (
      cards.find((c) => norm(c.name) === q) ??
      cards.find((c) => norm(c.name).includes(q) || q.includes(norm(c.name))) ??
      null
    );
  }
  return null;
}

function roundMoney(v: number): number {
  return Math.round(v * 100) / 100;
}

function computeMonthlyAllowanceForOverview(snap: FreshLedgerSnapshot): number {
  const monthKey = snap.todayYmd.slice(0, 7);
  let monthlyIncomeCents = 0;
  for (const tx of snap.transactions) {
    if (tx.type !== 'income') continue;
    const dk = getDateKey(tx.date);
    if (dk.startsWith(monthKey) || tx.isRecurring) {
      monthlyIncomeCents += Math.round(tx.amount * 100);
    }
  }
  return monthlyIncomeCents > 0 ? roundMoney(monthlyIncomeCents / 100 / snap.dailyDivisor) : 0;
}

/**
 * Execute a single validated agent tool call against fresh SQLite state, recording
 * full atomic Undo snapshots and gating destructive deletes behind user confirmation.
 */
export async function executeAgentToolCall(
  call: AgentToolCall,
  deps: AgentExecutorDeps,
  undo: AgentUndoBundle,
): Promise<AgentToolExecutionResult> {
  const lang = deps.language;
  const pt = lang !== 'en';
  const db = getDb(deps);
  const setConfig = getSetConfig(deps);

  if (!isAgentToolAllowed(call.tool, deps.isOwner)) {
    return {
      ok: false,
      mutated: false,
      output: { error: String(call.tool).startsWith('pluggy_') ? 'OWNER_ONLY' : 'UNKNOWN_TOOL' },
      receipt: makeReceipt(
        call.tool,
        'error',
        pt ? 'Ação não permitida' : 'Action not allowed',
      ),
    };
  }

  const args = call.args ?? {};
  const snap = await loadFreshLedgerSnapshot(deps);
  const ctx = buildAssistantContextFromSnapshot(snap, deps);
  const tagById = new Map(snap.tags.map((t) => [t.id, t]));
  const cardById = new Map(snap.creditCards.map((c) => [c.id, c]));

  try {
    switch (call.tool) {
      case 'list_entities': {
        const keywordsByTag: Record<string, string[]> = {};
        for (const kw of snap.tagKeywords) {
          if (!keywordsByTag[kw.tagId]) keywordsByTag[kw.tagId] = [];
          keywordsByTag[kw.tagId].push(kw.keyword);
        }
        const settings = deps.getSettings();
        const pluggySnap = deps.isOwner
          ? parsePluggyAccountsSnapshot(snap.pluggyAccountsRaw)
          : null;
        return {
          ok: true,
          mutated: false,
          output: {
            tags: snap.tags.map((t) => ({
              id: t.id,
              name: t.name,
              color: t.color,
              budgetLimit: snap.tagBudgetsByTagId[t.id] ?? null,
              keywords: (keywordsByTag[t.id] ?? []).slice(0, 8),
            })),
            creditCards: snap.creditCards.map((c) => ({
              id: c.id,
              name: c.name,
              closingDay: c.closingDay,
              dueDay: c.dueDay,
              creditLimit: snap.creditCardLimits[c.id] ?? null,
            })),
            savingsGoals: snap.savingsGoals.map((g) => ({
              id: g.id,
              name: g.name,
              targetAmount: g.targetAmount,
              initialSaved: g.initialSaved ?? 0,
              targetDate: g.targetDate ?? null,
            })),
            budgetCategories: snap.budgetCategories.map((b) => ({
              id: b.id,
              name: b.name,
              monthlyAmount: b.monthlyAmount,
            })),
            settings: {
              ...settings,
              dailyDivisor: snap.dailyDivisor,
              userName: snap.userName,
              ...(deps.isOwner
                ? {
                    pluggyAutoSyncEnabled: snap.pluggyAutoSyncEnabled,
                    pluggyAutoSyncIntervalHours: snap.pluggyAutoSyncIntervalHours,
                  }
                : {}),
            },
            ...(deps.isOwner && pluggySnap
              ? {
                  pluggy: {
                    syncedAt: pluggySnap.syncedAt,
                    itemsCount: pluggySnap.items.length,
                    accountsCount: pluggySnap.accounts.length,
                  },
                }
              : {}),
          },
          receipt: makeReceipt(
            'list_entities',
            'ok',
            pt ? 'Consultou estrutura do app' : 'Listed tags, cards & goals',
            { count: snap.tags.length + snap.creditCards.length + snap.savingsGoals.length },
          ),
        };
      }

      case 'search_transactions': {
        const limit = Math.max(
          1,
          Math.min(50, typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.floor(args.limit) : 25),
        );
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        let candidates = snap.transactions;

        if (query) {
          const hits = searchTransactions({
            query,
            transactions: snap.transactions,
            tags: snap.tags,
            creditCards: snap.creditCards,
            limit: 120,
          });
          candidates = hits.map((h) => h.transaction);
        }

        const dateFrom =
          typeof args.dateFrom === 'string' && DATE_YMD_RE.test(args.dateFrom.trim())
            ? args.dateFrom.trim()
            : null;
        const dateTo =
          typeof args.dateTo === 'string' && DATE_YMD_RE.test(args.dateTo.trim())
            ? args.dateTo.trim()
            : null;
        const typeFilter =
          typeof args.type === 'string' && VALID_TX_TYPES.has(args.type.trim() as Transaction['type'])
            ? (args.type.trim() as Transaction['type'])
            : null;
        const tagFilter =
          args.tagId || args.tagName ? resolveTagByRef(snap.tags, args.tagId, args.tagName) : null;
        const cardFilter =
          args.cardId || args.cardName
            ? resolveCardByRef(snap.creditCards, args.cardId, args.cardName)
            : null;
        const isRecurringFilter =
          typeof args.isRecurring === 'boolean' ? args.isRecurring : null;
        const untaggedOnly = args.untaggedOnly === true;
        const rawBoilerplateOnly = args.rawBoilerplateOnly === true;
        const minAmount =
          typeof args.minAmount === 'number' && Number.isFinite(args.minAmount)
            ? args.minAmount
            : null;
        const maxAmount =
          typeof args.maxAmount === 'number' && Number.isFinite(args.maxAmount)
            ? args.maxAmount
            : null;

        const filtered = candidates
          .filter((tx) => {
            const dk = getDateKey(tx.date);
            if (dateFrom && dk < dateFrom) return false;
            if (dateTo && dk > dateTo) return false;
            if (typeFilter && tx.type !== typeFilter) return false;
            if (tagFilter && tx.tagId !== tagFilter.id) return false;
            if (cardFilter && tx.cardId !== cardFilter.id) return false;
            if (isRecurringFilter !== null && Boolean(tx.isRecurring) !== isRecurringFilter) {
              return false;
            }
            if (untaggedOnly && tx.tagId && tagById.has(tx.tagId)) return false;
            if (rawBoilerplateOnly && !hasRawBankBoilerplate(tx.description)) return false;
            if (minAmount !== null && tx.amount < minAmount) return false;
            if (maxAmount !== null && tx.amount > maxAmount) return false;
            return true;
          })
          .sort((a, b) => getDateKey(b.date).localeCompare(getDateKey(a.date)));

        const page = filtered.slice(0, limit).map((tx) => ({
          id: tx.id,
          date: getDateKey(tx.date),
          amount: roundMoney(tx.amount),
          type: tx.type,
          description: tx.description,
          tagName: tx.tagId ? (tagById.get(tx.tagId)?.name ?? null) : null,
          cardName: tx.cardId ? (cardById.get(tx.cardId)?.name ?? null) : null,
          isRecurring: Boolean(tx.isRecurring),
          recurringFrequency: tx.recurringFrequency ?? null,
        }));

        return {
          ok: true,
          mutated: false,
          output: {
            totalMatched: filtered.length,
            returned: page.length,
            transactions: page,
          },
          receipt: makeReceipt(
            'search_transactions',
            'ok',
            pt ? `Encontrou ${filtered.length} transação(ões)` : `Found ${filtered.length} transaction(s)`,
            { count: filtered.length },
          ),
        };
      }

      case 'get_financial_overview': {
        const requested = Array.isArray(args.sections)
          ? args.sections.filter((s): s is string => typeof s === 'string')
          : ['safe_to_spend', 'spending_breakdown', 'upcoming_bills'];
        const sectionSet = new Set(requested);
        const monthKey =
          typeof args.monthKey === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(args.monthKey.trim())
            ? args.monthKey.trim()
            : undefined;
        const windowDays =
          typeof args.windowDays === 'number' && Number.isFinite(args.windowDays)
            ? Math.max(7, Math.min(90, Math.floor(args.windowDays)))
            : 30;
        const out: Record<string, unknown> = {};

        if (sectionSet.has('safe_to_spend')) {
          const safe = computeSafeToSpendToday(ctx);
          const simAmt =
            typeof args.simulateSpendToday === 'number' && Number.isFinite(args.simulateSpendToday) && args.simulateSpendToday >= 0
              ? args.simulateSpendToday
              : null;
          out.safeToSpend = {
            dailyTarget: safe.dailyTarget,
            spentToday: safe.spentToday,
            safeToSpendToday: safe.safeToSpendToday,
            safeToSpendTomorrow: safe.safeToSpendTomorrow,
            upcomingBillsRemainingTotal: safe.upcomingBillsRemainingTotal,
            projectedMonthEndBalance: safe.projectedMonthEndBalance,
            status: safe.status,
            ...(simAmt !== null
              ? { simulation: safe.simulateTomorrowAfterSpend(simAmt) }
              : {}),
          };
        }

        if (sectionSet.has('spending_breakdown')) {
          const bd = computeSpendingBreakdown(ctx, monthKey);
          out.spendingBreakdown = {
            monthKey: bd.monthKey,
            totalSpent: bd.totalSpent,
            previousMonthSpent: bd.previousMonthSpent,
            deltaPercent: bd.deltaPercent,
            topTags: bd.topTags.slice(0, 6).map((t) => ({
              name: t.name,
              amount: t.amount,
              sharePercent: t.sharePercent,
              overBudget: t.overBudget,
            })),
            topMerchants: bd.topMerchants.slice(0, 5),
          };
        }

        if (sectionSet.has('upcoming_bills')) {
          const up = aggregateUpcomingBills({
            transactions: snap.transactions,
            creditCards: snap.creditCards,
            today: parseDateKey(snap.todayYmd),
            windowDays,
            confirmedBillKeys: snap.confirmedBills,
          });
          out.upcomingBills = {
            totalAmount: up.totalAmount,
            overdueCount: up.overdueCount,
            items: up.items.slice(0, 10).map((b) => {
              const cKey = makeBillConfirmationKey({
                kind: b.kind,
                sourceId: b.sourceId,
                cardId: b.cardId,
                dueDateKey: b.dueDateKey,
              });
              return {
                title: b.title,
                amount: b.amount,
                dueDateKey: b.dueDateKey,
                urgency: b.urgency,
                kind: b.kind,
                confirmed: Boolean(snap.confirmedBills[cKey]),
              };
            }),
          };
        }

        if (sectionSet.has('forecast_risks')) {
          const risks = analyzeForecastCashflowRisks({
            transactions: snap.transactions,
            creditCards: snap.creditCards,
            dailyAllowance: computeMonthlyAllowanceForOverview(snap),
            today: snap.todayYmd,
            horizonDays: windowDays,
          });
          out.forecastRisks = {
            status: risks.status,
            lowestBalance: risks.lowestBalance,
            lowestBalanceDateKey: risks.lowestBalanceDateKey,
            events: risks.events.slice(0, 6).map((e) => ({
              dateKey: e.dateKey,
              kind: e.kind,
              projectedBalance: e.projectedBalance,
            })),
          };
        }

        if (sectionSet.has('financial_health')) {
          const bd = computeSpendingBreakdown(ctx, monthKey);
          const digest = computeMonthlyDigest({
            transactions: snap.transactions,
            tags: snap.tags,
            creditCards: snap.creditCards,
            today: snap.todayYmd,
            monthKey,
            language: lang,
          });
          const health = computeFinancialHealthScore({
            income: digest.income,
            costOfLiving: digest.expense + digest.daily + digest.credit,
            savedIncome: digest.income,
            savedTotal: digest.saved,
            saldosTransactions: snap.transactions,
            creditCards: snap.creditCards,
            dailyAllowance: computeMonthlyAllowanceForOverview(snap),
            today: snap.todayYmd,
          });
          out.financialHealth = {
            score: health.score,
            band: health.band,
            monthSpent: bd.totalSpent,
            savingsRatePercent: digest.savingsRatePercent,
            pillars: health.pillars.map((p) => ({
              id: p.id,
              score: p.score,
              available: p.available,
            })),
          };
        }

        if (sectionSet.has('card_advisor')) {
          const advisor = computeCardFloatAdvisor({
            cards: snap.creditCards,
            today: snap.todayYmd,
          });
          out.cardAdvisor = {
            bestCardId: advisor.bestCard?.cardId ?? null,
            bestCardName: advisor.bestCard?.cardName ?? null,
            cards: advisor.rankedCards.slice(0, 5).map((r) => ({
              name: r.cardName,
              floatDays: r.floatDays,
              state: r.windowState,
              closingDay: r.closingDay,
              dueDay: r.dueDay,
            })),
          };
        }

        if (sectionSet.has('monthly_digest')) {
          const digest = computeMonthlyDigest({
            transactions: snap.transactions,
            tags: snap.tags,
            creditCards: snap.creditCards,
            today: snap.todayYmd,
            monthKey,
            language: lang,
          });
          out.monthlyDigest = {
            monthKey: digest.monthKey,
            income: digest.income,
            expense: digest.expense,
            daily: digest.daily,
            credit: digest.credit,
            saved: digest.saved,
            netResult: digest.netResult,
            savingsRatePercent: digest.savingsRatePercent,
          };
        }

        return {
          ok: true,
          mutated: false,
          output: out,
          receipt: makeReceipt(
            'get_financial_overview',
            'ok',
            pt ? 'Calculou resumo financeiro' : 'Computed financial overview',
          ),
        };
      }

      case 'scan_recurring_bills': {
        const detected = detectSmartRecurringBills([], snap.transactions, {
          dismissedKeys: snap.dismissedRecurring,
        });
        const falsePositives = snap.transactions
          .filter((tx) => isLikelyFalsePositiveRecurring(tx))
          .map((tx) => ({
            id: tx.id,
            description: cleanTransactionDescription(tx.description) || tx.description,
            amount: roundMoney(tx.amount),
            date: getDateKey(tx.date),
          }));
        const suggestions = detected
          .filter((d) => !d.alreadyRecurring)
          .slice(0, 12)
          .map((d) => ({
            merchantKey: d.merchantKey,
            label: d.label,
            category: d.category,
            averageAmount: d.averageAmount,
            latestAmount: d.latestAmount,
            latestTxId: d.latestTxId,
            nextExpectedDateYmd: d.nextExpectedDateYmd,
            distinctMonths: d.distinctMonths,
            confidence: d.confidence,
          }));
        const activeRules = snap.transactions
          .filter((tx) => tx.isRecurring)
          .slice(0, 20)
          .map((tx) => ({
            id: tx.id,
            description: cleanTransactionDescription(tx.description) || tx.description,
            amount: roundMoney(tx.amount),
            date: getDateKey(tx.date),
            frequency: tx.recurringFrequency ?? 'monthly',
          }));

        return {
          ok: true,
          mutated: false,
          output: {
            activeCount: snap.transactions.filter((tx) => tx.isRecurring).length,
            activeRules,
            suggestionsCount: detected.filter((d) => !d.alreadyRecurring).length,
            suggestions,
            falsePositivesCount: falsePositives.length,
            falsePositives: falsePositives.slice(0, 12),
          },
          receipt: makeReceipt(
            'scan_recurring_bills',
            'ok',
            pt
              ? `Recorrentes: ${suggestions.length} sugestão(ões), ${falsePositives.length} falso(s) positivo(s)`
              : `Recurring: ${suggestions.length} suggestion(s), ${falsePositives.length} false positive(s)`,
            { count: suggestions.length },
          ),
        };
      }

      case 'detect_duplicates': {
        const result = detectDuplicateTransactions(snap.transactions, {
          ignoredPairKeys: snap.ignoredDuplicates,
        });
        const clusters = result.clusters.slice(0, 10).map((c) => ({
          id: c.id,
          dateKey: c.dateKey,
          amount: c.amount,
          totalWastedAmount: c.totalWastedAmount,
          keepId: c.keep.id,
          keepDescription: c.keep.description,
          duplicates: c.duplicates.map((t) => ({
            id: t.id,
            date: getDateKey(t.date),
            amount: roundMoney(t.amount),
            description: t.description,
            type: t.type,
          })),
        }));
        return {
          ok: true,
          mutated: false,
          output: {
            clusterCount: result.clusters.length,
            clusters,
          },
          receipt: makeReceipt(
            'detect_duplicates',
            'ok',
            pt
              ? `Encontrou ${result.clusters.length} grupo(s) de duplicadas`
              : `Found ${result.clusters.length} duplicate cluster(s)`,
            { count: result.clusters.length },
          ),
        };
      }

      case 'create_transactions': {
        const rawItems = Array.isArray(args.items) ? args.items.slice(0, 25) : [];
        if (rawItems.length === 0) {
          return {
            ok: false,
            mutated: false,
            output: { error: 'No items provided' },
            receipt: makeReceipt(
              'create_transactions',
              'error',
              pt ? 'Nenhum lançamento informado' : 'No transactions provided',
            ),
          };
        }
        const createQuick = deps.createQuickTransactionImpl ?? defaultCreateQuickTransaction;
        const createdIds: string[] = [];
        const createdSummary: Array<{ id: string; description: string; amount: number; date: string; type: string }> = [];

        for (const raw of rawItems) {
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
          const entry = raw as Record<string, unknown>;
          const amount = Number(entry.amount);
          const description = typeof entry.description === 'string' ? entry.description.trim() : '';
          if (!Number.isFinite(amount) || amount <= 0 || !description) continue;
          const type: Transaction['type'] =
            typeof entry.type === 'string' && VALID_TX_TYPES.has(entry.type.trim() as Transaction['type'])
              ? (entry.type.trim() as Transaction['type'])
              : 'daily';
          const dateYmd =
            typeof entry.date === 'string' && DATE_YMD_RE.test(entry.date.trim())
              ? entry.date.trim()
              : snap.todayYmd;
          const tag = resolveTagByRef(snap.tags, entry.tagId, entry.tagName);
          const card =
            type === 'credit' ? resolveCardByRef(snap.creditCards, entry.cardId, entry.cardName) : null;
          const isRecurring = entry.isRecurring === true;
          const freq =
            typeof entry.recurringFrequency === 'string' &&
            VALID_FREQS.has(entry.recurringFrequency.trim() as NonNullable<Transaction['recurringFrequency']>)
              ? (entry.recurringFrequency.trim() as NonNullable<Transaction['recurringFrequency']>)
              : 'monthly';
          const installments =
            !isRecurring && typeof entry.installments === 'number' && Number.isInteger(entry.installments) && entry.installments >= 2
              ? Math.min(48, entry.installments)
              : null;

          if (isRecurring) {
            const newId = Crypto.randomUUID();
            const ts = nowIso();
            const parsedDate = parseDateKey(dateYmd);
            const indefinite = entry.recurringIndefinite !== false;
            const recCount =
              !indefinite && typeof entry.recurringCount === 'number' && Number.isInteger(entry.recurringCount) && entry.recurringCount >= 1
                ? entry.recurringCount
                : null;
            await db.exec(
              `INSERT INTO transactions (
                 id, user_id, amount, type, date, description, tag_id, card_id,
                 is_recurring, recurring_frequency, recurring_indefinite, recurring_count,
                 installment_group_id, installment_index, installment_total,
                 updated_at, deleted_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, NULL, NULL, NULL, ?, NULL)`,
              [
                newId,
                deps.userId,
                roundMoney(amount),
                type,
                toLocalNoonIso(parsedDate),
                description.slice(0, 140),
                tag?.id ?? '',
                card?.id ?? null,
                freq,
                indefinite ? 1 : 0,
                recCount,
                ts,
              ],
            );
            createdIds.push(newId);
            undo.createdTxIds.push(newId);
            createdSummary.push({
              id: newId,
              description,
              amount: roundMoney(amount),
              date: dateYmd,
              type,
            });
          } else {
            const ids = await createQuick({
              amount: roundMoney(amount),
              description: description.slice(0, 140),
              dateYmd,
              type,
              tagId: tag?.id ?? null,
              cardId: card?.id ?? null,
              installments,
            });
            createdIds.push(...ids);
            undo.createdTxIds.push(...ids);
            createdSummary.push({
              id: ids[0] ?? '',
              description,
              amount: roundMoney(amount),
              date: dateYmd,
              type,
            });
          }
        }

        return {
          ok: createdIds.length > 0,
          mutated: createdIds.length > 0,
          output: { createdCount: createdIds.length, created: createdSummary },
          receipt: makeReceipt(
            'create_transactions',
            createdIds.length > 0 ? 'ok' : 'error',
            pt
              ? `Criou ${createdIds.length} lançamento(s)`
              : `Created ${createdIds.length} transaction(s)`,
            { count: createdIds.length, mutated: createdIds.length > 0 },
          ),
        };
      }

      case 'update_transactions': {
        const updates = Array.isArray(args.updates) ? args.updates.slice(0, 50) : [];
        if (updates.length === 0) {
          return {
            ok: false,
            mutated: false,
            output: { error: 'No updates provided' },
            receipt: makeReceipt(
              'update_transactions',
              'error',
              pt ? 'Nenhuma atualização informada' : 'No updates provided',
            ),
          };
        }
        const ts = nowIso();
        let updatedCount = 0;
        const skippedIds: string[] = [];

        await db.withTransactionAsync(async () => {
          for (const raw of updates) {
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
            const u = raw as Record<string, unknown>;
            const id = typeof u.id === 'string' ? u.id.trim() : '';
            if (!id) continue;
            const existing = snap.transactions.find((t) => t.id === id);
            if (!existing) {
              skippedIds.push(id);
              continue;
            }
            const captured = await captureTxSnapshot(deps, undo, id);
            if (!captured) {
              skippedIds.push(id);
              continue;
            }

            const nextDesc =
              typeof u.description === 'string' && u.description.trim()
                ? u.description.trim().slice(0, 140)
                : existing.description;
            const nextAmount =
              typeof u.amount === 'number' && Number.isFinite(u.amount) && u.amount > 0
                ? roundMoney(u.amount)
                : existing.amount;
            const nextType: Transaction['type'] =
              typeof u.type === 'string' && VALID_TX_TYPES.has(u.type.trim() as Transaction['type'])
                ? (u.type.trim() as Transaction['type'])
                : existing.type;
            const nextDate =
              typeof u.date === 'string' && DATE_YMD_RE.test(u.date.trim())
                ? toLocalNoonIso(parseDateKey(u.date.trim()))
                : existing.date;

            let nextTagId = existing.tagId ?? '';
            if (u.clearTag === true) {
              nextTagId = '';
            } else if (u.tagId !== undefined || u.tagName !== undefined) {
              const resolvedTag = resolveTagByRef(snap.tags, u.tagId, u.tagName);
              if (resolvedTag) nextTagId = resolvedTag.id;
            }

            let nextCardId = existing.cardId ?? null;
            if (u.clearCard === true || nextType !== 'credit') {
              nextCardId = null;
            } else if (u.cardId !== undefined || u.cardName !== undefined) {
              const resolvedCard = resolveCardByRef(snap.creditCards, u.cardId, u.cardName);
              if (resolvedCard) nextCardId = resolvedCard.id;
            }

            const nextIsRecurring =
              typeof u.isRecurring === 'boolean' ? u.isRecurring : Boolean(existing.isRecurring);
            const rawFreq =
              typeof u.recurringFrequency === 'string' ? u.recurringFrequency.trim() : '';
            const nextFreq = nextIsRecurring
              ? VALID_FREQS.has(rawFreq as NonNullable<Transaction['recurringFrequency']>)
                ? rawFreq
                : (existing.recurringFrequency ?? 'monthly')
              : null;
            const nextIndefinite = nextIsRecurring
              ? typeof u.recurringIndefinite === 'boolean'
                ? u.recurringIndefinite
                  ? 1
                  : 0
                : existing.recurringIndefinite === false
                  ? 0
                  : 1
              : 1;
            const nextCount =
              nextIsRecurring && nextIndefinite === 0
                ? typeof u.recurringCount === 'number' && Number.isInteger(u.recurringCount) && u.recurringCount >= 1
                  ? u.recurringCount
                  : (existing.recurringCount ?? null)
                : null;

            await db.exec(
              `UPDATE transactions
               SET description = ?, amount = ?, type = ?, date = ?, tag_id = ?, card_id = ?,
                   is_recurring = ?, recurring_frequency = ?, recurring_indefinite = ?, recurring_count = ?,
                   updated_at = ?
               WHERE id = ?`,
              [
                nextDesc,
                nextAmount,
                nextType,
                nextDate,
                nextTagId,
                nextCardId,
                nextIsRecurring ? 1 : 0,
                nextFreq,
                nextIndefinite,
                nextCount,
                ts,
                id,
              ],
            );
            updatedCount += 1;
          }
        });

        return {
          ok: updatedCount > 0,
          mutated: updatedCount > 0,
          output: { updatedCount, skippedIds },
          receipt: makeReceipt(
            'update_transactions',
            updatedCount > 0 ? 'ok' : 'error',
            pt
              ? `Atualizou ${updatedCount} transação(ões)`
              : `Updated ${updatedCount} transaction(s)`,
            { count: updatedCount, mutated: updatedCount > 0 },
          ),
        };
      }

      case 'clean_descriptions': {
        const targetIds = Array.isArray(args.ids)
          ? new Set(args.ids.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))
          : null;
        const cleanups: Array<{ id: string; before: string; after: string }> = [];
        for (const tx of snap.transactions) {
          if (targetIds && !targetIds.has(tx.id)) continue;
          const desc = tx.description ?? '';
          if (!desc || !hasRawBankBoilerplate(desc)) continue;
          const cleaned = cleanTransactionDescription(desc, {
            direction: tx.type === 'income' ? 'inflow' : 'outflow',
          });
          if (cleaned && cleaned !== desc) {
            cleanups.push({ id: tx.id, before: desc, after: cleaned.slice(0, 140) });
          }
        }

        if (cleanups.length > 0) {
          const ts = nowIso();
          await db.withTransactionAsync(async () => {
            for (const item of cleanups) {
              await captureTxSnapshot(deps, undo, item.id);
              await db.exec(
                'UPDATE transactions SET description = ?, updated_at = ? WHERE id = ?',
                [item.after, ts, item.id],
              );
            }
          });
        }

        return {
          ok: true,
          mutated: cleanups.length > 0,
          output: {
            cleanedCount: cleanups.length,
            samples: cleanups.slice(0, 8),
          },
          receipt: makeReceipt(
            'clean_descriptions',
            'ok',
            cleanups.length > 0
              ? pt
                ? `Limpou ${cleanups.length} nome(s) de Pix/banco`
                : `Cleaned ${cleanups.length} Pix/bank name(s)`
              : pt
                ? 'Todos os nomes já estão limpos'
                : 'All descriptions are already clean',
            { count: cleanups.length, mutated: cleanups.length > 0 },
          ),
        };
      }

      case 'confirm_bill_paid': {
        const markPaid = args.markPaid !== false;
        const rawKey = typeof args.confirmationKey === 'string' ? args.confirmationKey.trim() : '';
        const billQuery = typeof args.billQuery === 'string' ? args.billQuery.trim() : '';
        const billAmount =
          typeof args.billAmount === 'number' && Number.isFinite(args.billAmount)
            ? args.billAmount
            : typeof args.amount === 'number' && Number.isFinite(args.amount)
              ? args.amount
              : null;

        let confirmationKey = rawKey;
        let matchedTitle = rawKey;
        let matchedDraftAmount: number | null = billAmount;
        let matchedDraftType: Transaction['type'] = 'expense';
        let matchedTagId: string | null = null;
        let matchedCardId: string | null = null;

        if (!confirmationKey && billQuery) {
          const match = matchBillPaymentIntent(billQuery, ctx, billAmount);
          if (!match.matched || !match.bestMatch) {
            return {
              ok: false,
              mutated: false,
              output: { error: 'BILL_NOT_FOUND', query: billQuery },
              receipt: makeReceipt(
                'confirm_bill_paid',
                'error',
                pt ? `Não encontrou a conta "${billQuery}"` : `Could not find bill "${billQuery}"`,
              ),
            };
          }
          const cand = match.bestMatch;
          confirmationKey = makeBillConfirmationKey({
            kind: cand.kind,
            sourceId: cand.kind === 'card_due' ? undefined : cand.sourceBillId,
            cardId:
              cand.kind === 'card_due'
                ? (cand.draft.cardId ?? cand.sourceBillId)
                : (cand.draft.cardId ?? undefined),
            dueDateKey: cand.dueDateKey,
          });
          matchedTitle = cand.title;
          matchedDraftAmount = billAmount ?? cand.amount;
          matchedDraftType = cand.draft.type;
          matchedTagId = cand.draft.tagId;
          matchedCardId = cand.draft.cardId;
        }

        if (!confirmationKey) {
          return {
            ok: false,
            mutated: false,
            output: { error: 'MISSING_BILL_IDENTIFIER' },
            receipt: makeReceipt(
              'confirm_bill_paid',
              'error',
              pt ? 'Informe qual conta deseja confirmar' : 'Specify which bill to confirm',
            ),
          };
        }

        await captureConfigSnapshot(deps, undo, CONFIRMED_BILLS_CONFIG_KEY);
        const nextMap = { ...snap.confirmedBills };
        if (markPaid) {
          nextMap[confirmationKey] = nowIso();
        } else {
          delete nextMap[confirmationKey];
        }
        await setConfig(
          CONFIRMED_BILLS_CONFIG_KEY,
          serializeConfirmedBillsConfig(nextMap),
          deps.userId,
        );

        let loggedTxId: string | null = null;
        if (markPaid && args.logTransaction === true && matchedDraftAmount && matchedDraftAmount > 0) {
          const createQuick = deps.createQuickTransactionImpl ?? defaultCreateQuickTransaction;
          const dateYmd =
            typeof args.date === 'string' && DATE_YMD_RE.test(args.date.trim())
              ? args.date.trim()
              : snap.todayYmd;
          const ids = await createQuick({
            amount: roundMoney(matchedDraftAmount),
            description: matchedTitle,
            dateYmd,
            type: matchedDraftType,
            tagId: matchedTagId,
            cardId: matchedCardId,
          });
          loggedTxId = ids[0] ?? null;
          undo.createdTxIds.push(...ids);
        }

        return {
          ok: true,
          mutated: true,
          output: { confirmationKey, title: matchedTitle, markPaid, loggedTxId },
          receipt: makeReceipt(
            'confirm_bill_paid',
            'ok',
            markPaid
              ? pt
                ? `Marcou "${matchedTitle}" como paga`
                : `Marked "${matchedTitle}" as paid`
              : pt
                ? `Reabriu "${matchedTitle}"`
                : `Reopened "${matchedTitle}"`,
            { mutated: true },
          ),
        };
      }

      case 'delete_transactions': {
        const ids = Array.isArray(args.ids)
          ? [...new Set(args.ids.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))].slice(0, 50)
          : [];
        const targets = ids
          .map((id) => snap.transactions.find((t) => t.id === id))
          .filter((t): t is Transaction => Boolean(t));
        if (targets.length === 0) {
          return {
            ok: false,
            mutated: false,
            output: { error: 'NO_MATCHING_TRANSACTIONS' },
            receipt: makeReceipt(
              'delete_transactions',
              'error',
              pt ? 'Nenhuma transação encontrada para excluir' : 'No matching transactions to delete',
            ),
          };
        }

        const pendingConfirmation: AgentPendingConfirmation = {
          id: `confirm-${Crypto.randomUUID()}`,
          kind: 'delete_transactions',
          tool: 'delete_transactions',
          title: pt
            ? `Excluir ${targets.length} transação(ões)?`
            : `Delete ${targets.length} transaction(s)?`,
          summary: pt
            ? 'Os lançamentos serão removidos com opção de desfazer.'
            : 'These entries will be removed (you can undo afterwards).',
          items: targets.slice(0, 10).map((tx) => ({
            id: tx.id,
            title: cleanTransactionDescription(tx.description) || tx.description,
            subtitle: `${getDateKey(tx.date)} · R$ ${tx.amount.toFixed(2).replace('.', ',')}`,
          })),
          payload: { ids: targets.map((t) => t.id) },
        };

        return {
          ok: true,
          mutated: false,
          pendingConfirmation,
          output: { awaitingConfirmation: true, count: targets.length },
          receipt: makeReceipt(
            'delete_transactions',
            'awaiting_confirmation',
            pt
              ? `Aguardando confirmação para excluir ${targets.length} item(ns)`
              : `Awaiting confirmation to delete ${targets.length} item(s)`,
            { count: targets.length },
          ),
        };
      }

      case 'manage_tag': {
        const action = typeof args.action === 'string' ? args.action.trim() : '';
        if (action === 'create') {
          const name = typeof args.name === 'string' ? args.name.trim().slice(0, 50) : '';
          if (!name) {
            return {
              ok: false,
              mutated: false,
              output: { error: 'MISSING_TAG_NAME' },
              receipt: makeReceipt('manage_tag', 'error', pt ? 'Nome da tag obrigatório' : 'Tag name required'),
            };
          }
          const existing = snap.tags.find((t) => norm(t.name) === norm(name));
          if (existing) {
            return {
              ok: true,
              mutated: false,
              output: { alreadyExists: true, tag: existing },
              receipt: makeReceipt('manage_tag', 'ok', pt ? `Tag "${existing.name}" já existe` : `Tag "${existing.name}" already exists`),
            };
          }
          const color =
            typeof args.color === 'string' && HEX_COLOR_RE.test(args.color.trim())
              ? args.color.trim()
              : '#D97706';
          const id = Crypto.randomUUID();
          const ts = nowIso();
          await db.exec(
            `INSERT INTO tags (id, user_id, name, color, calc_saldos, calc_performance, calc_economizado, calc_custo_vida, calc_diario_medio, updated_at, deleted_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
            [
              id,
              deps.userId,
              name,
              color,
              args.calcSaldos === false ? 0 : 1,
              args.calcPerformance === false ? 0 : 1,
              args.calcEconomizado === false ? 0 : 1,
              args.calcCustoVida === false ? 0 : 1,
              args.calcDiarioMedio === false ? 0 : 1,
              ts,
            ],
          );
          undo.createdTagIds.push(id);
          return {
            ok: true,
            mutated: true,
            output: { created: true, id, name, color },
            receipt: makeReceipt('manage_tag', 'ok', pt ? `Criou tag "${name}"` : `Created tag "${name}"`, { mutated: true }),
          };
        }

        const target = resolveTagByRef(snap.tags, args.id, args.name);
        if (!target) {
          return {
            ok: false,
            mutated: false,
            output: { error: 'TAG_NOT_FOUND' },
            receipt: makeReceipt('manage_tag', 'error', pt ? 'Tag não encontrada' : 'Tag not found'),
          };
        }

        if (action === 'update') {
          await captureTagSnapshot(deps, undo, target.id);
          const nextName =
            typeof args.newName === 'string' && args.newName.trim()
              ? args.newName.trim().slice(0, 50)
              : target.name;
          const nextColor =
            typeof args.color === 'string' && HEX_COLOR_RE.test(args.color.trim())
              ? args.color.trim()
              : target.color;
          const ts = nowIso();
          await db.exec(
            `UPDATE tags SET name = ?, color = ?, calc_saldos = ?, calc_performance = ?, calc_economizado = ?, calc_custo_vida = ?, calc_diario_medio = ?, updated_at = ? WHERE id = ?`,
            [
              nextName,
              nextColor,
              typeof args.calcSaldos === 'boolean' ? (args.calcSaldos ? 1 : 0) : target.calcSaldos ? 1 : 0,
              typeof args.calcPerformance === 'boolean' ? (args.calcPerformance ? 1 : 0) : target.calcPerformance ? 1 : 0,
              typeof args.calcEconomizado === 'boolean' ? (args.calcEconomizado ? 1 : 0) : target.calcEconomizado ? 1 : 0,
              typeof args.calcCustoVida === 'boolean' ? (args.calcCustoVida ? 1 : 0) : target.calcCustoVida ? 1 : 0,
              typeof args.calcDiarioMedio === 'boolean' ? (args.calcDiarioMedio ? 1 : 0) : target.calcDiarioMedio ? 1 : 0,
              ts,
              target.id,
            ],
          );
          return {
            ok: true,
            mutated: true,
            output: { updated: true, id: target.id, name: nextName, color: nextColor },
            receipt: makeReceipt('manage_tag', 'ok', pt ? `Atualizou tag "${nextName}"` : `Updated tag "${nextName}"`, { mutated: true }),
          };
        }

        if (action === 'delete') {
          return {
            ok: true,
            mutated: false,
            pendingConfirmation: {
              id: `confirm-${Crypto.randomUUID()}`,
              kind: 'delete_tag',
              tool: 'manage_tag',
              title: pt ? `Excluir tag "${target.name}"?` : `Delete tag "${target.name}"?`,
              summary: pt
                ? 'Transações vinculadas ficam sem tag.'
                : 'Linked transactions will become untagged.',
              items: [{ id: target.id, title: target.name }],
              payload: { id: target.id, name: target.name },
            },
            output: { awaitingConfirmation: true, tagId: target.id, name: target.name },
            receipt: makeReceipt(
              'manage_tag',
              'awaiting_confirmation',
              pt ? `Confirmação para excluir tag "${target.name}"` : `Confirm deleting tag "${target.name}"`,
            ),
          };
        }

        return {
          ok: false,
          mutated: false,
          output: { error: 'INVALID_ACTION' },
          receipt: makeReceipt('manage_tag', 'error', pt ? 'Ação inválida' : 'Invalid action'),
        };
      }

      case 'manage_tag_keyword': {
        const action = typeof args.action === 'string' ? args.action.trim() : '';
        const keyword = typeof args.keyword === 'string' ? args.keyword.trim().slice(0, 60) : '';
        if (!keyword) {
          return {
            ok: false,
            mutated: false,
            output: { error: 'MISSING_KEYWORD' },
            receipt: makeReceipt('manage_tag_keyword', 'error', pt ? 'Palavra-chave obrigatória' : 'Keyword required'),
          };
        }

        if (action === 'add') {
          const tag = resolveTagByRef(snap.tags, args.tagId, args.tagName);
          if (!tag) {
            return {
              ok: false,
              mutated: false,
              output: { error: 'TAG_NOT_FOUND' },
              receipt: makeReceipt('manage_tag_keyword', 'error', pt ? 'Tag não encontrada' : 'Tag not found'),
            };
          }
          const exists = snap.tagKeywords.find(
            (k) => k.tagId === tag.id && norm(k.keyword) === norm(keyword),
          );
          let added = false;
          if (!exists) {
            const id = Crypto.randomUUID();
            await db.exec(
              'INSERT INTO tag_keywords (id, user_id, tag_id, keyword, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, NULL)',
              [id, deps.userId, tag.id, keyword, nowIso()],
            );
            undo.createdKeywordIds.push(id);
            added = true;
          }

          let taggedCount = 0;
          if (args.applyRetroactively === true) {
            const kwNorm = norm(keyword);
            const ts = nowIso();
            await db.withTransactionAsync(async () => {
              for (const tx of snap.transactions) {
                if (tx.tagId && tagById.has(tx.tagId)) continue;
                if (norm(tx.description).includes(kwNorm)) {
                  await captureTxSnapshot(deps, undo, tx.id);
                  await db.exec(
                    'UPDATE transactions SET tag_id = ?, updated_at = ? WHERE id = ?',
                    [tag.id, ts, tx.id],
                  );
                  taggedCount += 1;
                }
              }
            });
          }

          return {
            ok: true,
            mutated: added || taggedCount > 0,
            output: { added, tagId: tag.id, tagName: tag.name, keyword, taggedRetroactively: taggedCount },
            receipt: makeReceipt(
              'manage_tag_keyword',
              'ok',
              pt
                ? `Regra "${keyword}" → ${tag.name}${taggedCount > 0 ? ` (${taggedCount} retro.)` : ''}`
                : `Rule "${keyword}" → ${tag.name}${taggedCount > 0 ? ` (${taggedCount} applied)` : ''}`,
              { count: taggedCount || (added ? 1 : 0), mutated: added || taggedCount > 0 },
            ),
          };
        }

        if (action === 'delete') {
          const target = snap.tagKeywords.find((k) => {
            if (norm(k.keyword) !== norm(keyword)) return false;
            if (args.tagId || args.tagName) {
              const t = resolveTagByRef(snap.tags, args.tagId, args.tagName);
              return t ? k.tagId === t.id : false;
            }
            return true;
          });
          if (!target) {
            return {
              ok: false,
              mutated: false,
              output: { error: 'KEYWORD_NOT_FOUND' },
              receipt: makeReceipt('manage_tag_keyword', 'error', pt ? 'Palavra-chave não encontrada' : 'Keyword not found'),
            };
          }
          const tagName = tagById.get(target.tagId)?.name ?? '';
          return {
            ok: true,
            mutated: false,
            pendingConfirmation: {
              id: `confirm-${Crypto.randomUUID()}`,
              kind: 'delete_tag_keyword',
              tool: 'manage_tag_keyword',
              title: pt ? `Remover regra "${target.keyword}"?` : `Remove rule "${target.keyword}"?`,
              summary: tagName ? `${tagName}` : '',
              items: [{ id: target.id, title: target.keyword, subtitle: tagName }],
              payload: { id: target.id, keyword: target.keyword },
            },
            output: { awaitingConfirmation: true, id: target.id },
            receipt: makeReceipt(
              'manage_tag_keyword',
              'awaiting_confirmation',
              pt ? `Confirmação para remover regra "${target.keyword}"` : `Confirm removing rule "${target.keyword}"`,
            ),
          };
        }

        return {
          ok: false,
          mutated: false,
          output: { error: 'INVALID_ACTION' },
          receipt: makeReceipt('manage_tag_keyword', 'error', pt ? 'Ação inválida' : 'Invalid action'),
        };
      }

      case 'manage_credit_card': {
        const action = typeof args.action === 'string' ? args.action.trim() : '';
        if (action === 'create') {
          const name = typeof args.name === 'string' ? args.name.trim().slice(0, 60) : '';
          if (!name) {
            return {
              ok: false,
              mutated: false,
              output: { error: 'MISSING_CARD_NAME' },
              receipt: makeReceipt('manage_credit_card', 'error', pt ? 'Nome do cartão obrigatório' : 'Card name required'),
            };
          }
          const closingDay =
            typeof args.closingDay === 'number' && Number.isInteger(args.closingDay)
              ? Math.max(1, Math.min(31, args.closingDay))
              : 1;
          const dueDay =
            typeof args.dueDay === 'number' && Number.isInteger(args.dueDay)
              ? Math.max(1, Math.min(31, args.dueDay))
              : 10;
          const color =
            typeof args.color === 'string' && HEX_COLOR_RE.test(args.color.trim())
              ? args.color.trim()
              : '#6D28D9';
          const id = Crypto.randomUUID();
          await db.exec(
            'INSERT INTO credit_cards (id, user_id, name, closing_day, due_day, color, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)',
            [id, deps.userId, name, closingDay, dueDay, color, nowIso()],
          );
          undo.createdCardIds.push(id);
          if (typeof args.creditLimit === 'number' && Number.isFinite(args.creditLimit) && args.creditLimit > 0) {
            await captureConfigSnapshot(deps, undo, CREDIT_CARD_LIMITS_CONFIG_KEY);
            const nextLimits = { ...snap.creditCardLimits, [id]: roundMoney(args.creditLimit) };
            await setConfig(CREDIT_CARD_LIMITS_CONFIG_KEY, serializeCardLimitsConfig(nextLimits), deps.userId);
          }
          return {
            ok: true,
            mutated: true,
            output: { created: true, id, name, closingDay, dueDay },
            receipt: makeReceipt('manage_credit_card', 'ok', pt ? `Criou cartão "${name}"` : `Created card "${name}"`, { mutated: true }),
          };
        }

        const target = resolveCardByRef(snap.creditCards, args.id, args.name);
        if (!target) {
          return {
            ok: false,
            mutated: false,
            output: { error: 'CARD_NOT_FOUND' },
            receipt: makeReceipt('manage_credit_card', 'error', pt ? 'Cartão não encontrado' : 'Card not found'),
          };
        }

        if (action === 'update') {
          await captureCardSnapshot(deps, undo, target.id);
          const nextName =
            typeof args.newName === 'string' && args.newName.trim()
              ? args.newName.trim().slice(0, 60)
              : target.name;
          const nextClosing =
            typeof args.closingDay === 'number' && Number.isInteger(args.closingDay)
              ? Math.max(1, Math.min(31, args.closingDay))
              : target.closingDay;
          const nextDue =
            typeof args.dueDay === 'number' && Number.isInteger(args.dueDay)
              ? Math.max(1, Math.min(31, args.dueDay))
              : target.dueDay;
          const nextColor =
            typeof args.color === 'string' && HEX_COLOR_RE.test(args.color.trim())
              ? args.color.trim()
              : target.color;
          await db.exec(
            'UPDATE credit_cards SET name = ?, closing_day = ?, due_day = ?, color = ?, updated_at = ? WHERE id = ?',
            [nextName, nextClosing, nextDue, nextColor, nowIso(), target.id],
          );
          if (typeof args.creditLimit === 'number' && Number.isFinite(args.creditLimit) && args.creditLimit >= 0) {
            await captureConfigSnapshot(deps, undo, CREDIT_CARD_LIMITS_CONFIG_KEY);
            const nextLimits = { ...snap.creditCardLimits };
            if (args.creditLimit > 0) nextLimits[target.id] = roundMoney(args.creditLimit);
            else delete nextLimits[target.id];
            await setConfig(CREDIT_CARD_LIMITS_CONFIG_KEY, serializeCardLimitsConfig(nextLimits), deps.userId);
          }
          return {
            ok: true,
            mutated: true,
            output: { updated: true, id: target.id, name: nextName, closingDay: nextClosing, dueDay: nextDue },
            receipt: makeReceipt('manage_credit_card', 'ok', pt ? `Atualizou cartão "${nextName}"` : `Updated card "${nextName}"`, { mutated: true }),
          };
        }

        if (action === 'delete') {
          return {
            ok: true,
            mutated: false,
            pendingConfirmation: {
              id: `confirm-${Crypto.randomUUID()}`,
              kind: 'delete_credit_card',
              tool: 'manage_credit_card',
              title: pt ? `Excluir cartão "${target.name}"?` : `Delete card "${target.name}"?`,
              summary: pt
                ? 'Compras antigas permanecerão salvas.'
                : 'Past purchases will remain in your ledger.',
              items: [{ id: target.id, title: target.name }],
              payload: { id: target.id, name: target.name },
            },
            output: { awaitingConfirmation: true, cardId: target.id },
            receipt: makeReceipt(
              'manage_credit_card',
              'awaiting_confirmation',
              pt ? `Confirmação para excluir cartão "${target.name}"` : `Confirm deleting card "${target.name}"`,
            ),
          };
        }

        return {
          ok: false,
          mutated: false,
          output: { error: 'INVALID_ACTION' },
          receipt: makeReceipt('manage_credit_card', 'error', pt ? 'Ação inválida' : 'Invalid action'),
        };
      }

      case 'manage_savings_goal': {
        const action = typeof args.action === 'string' ? args.action.trim() : '';
        const findGoal = (): SavingsGoal | null => {
          if (typeof args.id === 'string' && args.id.trim()) {
            const byId = snap.savingsGoals.find((g) => g.id === args.id?.toString().trim());
            if (byId) return byId;
          }
          if (typeof args.name === 'string' && args.name.trim()) {
            const q = norm(args.name);
            return (
              snap.savingsGoals.find((g) => norm(g.name) === q) ??
              snap.savingsGoals.find((g) => norm(g.name).includes(q)) ??
              null
            );
          }
          return null;
        };

        if (action === 'create') {
          const name = typeof args.name === 'string' ? args.name.trim().slice(0, 60) : '';
          const targetAmount = Number(args.targetAmount);
          if (!name || !Number.isFinite(targetAmount) || targetAmount <= 0) {
            return {
              ok: false,
              mutated: false,
              output: { error: 'INVALID_GOAL_PARAMS' },
              receipt: makeReceipt('manage_savings_goal', 'error', pt ? 'Informe nome e valor alvo' : 'Provide name and target amount'),
            };
          }
          await captureConfigSnapshot(deps, undo, SAVINGS_GOALS_CONFIG_KEY);
          const goal: SavingsGoal = {
            id: Crypto.randomUUID(),
            name,
            targetAmount: roundMoney(targetAmount),
            initialSaved:
              typeof args.currentAmount === 'number' && Number.isFinite(args.currentAmount) && args.currentAmount >= 0
                ? roundMoney(args.currentAmount)
                : typeof args.initialSaved === 'number' && Number.isFinite(args.initialSaved) && args.initialSaved >= 0
                  ? roundMoney(args.initialSaved)
                  : 0,
            targetDate:
              typeof args.targetDate === 'string' && DATE_YMD_RE.test(args.targetDate.trim())
                ? args.targetDate.trim()
                : undefined,
            color:
              typeof args.color === 'string' && HEX_COLOR_RE.test(args.color.trim())
                ? args.color.trim()
                : '#059669',
            createdAt: nowIso(),
          };
          await setConfig(
            SAVINGS_GOALS_CONFIG_KEY,
            serializeSavingsGoals([...snap.savingsGoals, goal]),
            deps.userId,
          );
          return {
            ok: true,
            mutated: true,
            output: { created: true, goal },
            receipt: makeReceipt('manage_savings_goal', 'ok', pt ? `Criou meta "${goal.name}"` : `Created goal "${goal.name}"`, { mutated: true }),
          };
        }

        const goal = findGoal();
        if (!goal) {
          return {
            ok: false,
            mutated: false,
            output: { error: 'GOAL_NOT_FOUND' },
            receipt: makeReceipt('manage_savings_goal', 'error', pt ? 'Meta não encontrada' : 'Goal not found'),
          };
        }

        if (action === 'update' || action === 'contribute') {
          await captureConfigSnapshot(deps, undo, SAVINGS_GOALS_CONFIG_KEY);
          const nextGoals = snap.savingsGoals.map((g) => {
            if (g.id !== goal.id) return g;
            const delta =
              typeof args.deltaAmount === 'number' && Number.isFinite(args.deltaAmount)
                ? args.deltaAmount
                : action === 'contribute' && typeof args.currentAmount === 'number' && Number.isFinite(args.currentAmount)
                  ? args.currentAmount
                  : 0;
            const setInitial =
              typeof args.initialSaved === 'number' && Number.isFinite(args.initialSaved) && args.initialSaved >= 0
                ? roundMoney(args.initialSaved)
                : typeof args.currentAmount === 'number' && Number.isFinite(args.currentAmount) && args.currentAmount >= 0
                  ? roundMoney(args.currentAmount)
                  : g.initialSaved;
            return {
              ...g,
              name:
                typeof args.newName === 'string' && args.newName.trim()
                  ? args.newName.trim().slice(0, 60)
                  : g.name,
              targetAmount:
                typeof args.targetAmount === 'number' && Number.isFinite(args.targetAmount) && args.targetAmount > 0
                  ? roundMoney(args.targetAmount)
                  : g.targetAmount,
              initialSaved:
                action === 'contribute'
                  ? roundMoney(Math.max(0, (g.initialSaved ?? 0) + delta))
                  : setInitial,
              targetDate:
                typeof args.targetDate === 'string' && DATE_YMD_RE.test(args.targetDate.trim())
                  ? args.targetDate.trim()
                  : g.targetDate,
              color:
                typeof args.color === 'string' && HEX_COLOR_RE.test(args.color.trim())
                  ? args.color.trim()
                  : g.color,
            };
          });
          await setConfig(SAVINGS_GOALS_CONFIG_KEY, serializeSavingsGoals(nextGoals), deps.userId);
          return {
            ok: true,
            mutated: true,
            output: { updated: true, goal: nextGoals.find((g) => g.id === goal.id) },
            receipt: makeReceipt(
              'manage_savings_goal',
              'ok',
              pt ? `Atualizou meta "${goal.name}"` : `Updated goal "${goal.name}"`,
              { mutated: true },
            ),
          };
        }

        if (action === 'delete') {
          return {
            ok: true,
            mutated: false,
            pendingConfirmation: {
              id: `confirm-${Crypto.randomUUID()}`,
              kind: 'delete_savings_goal',
              tool: 'manage_savings_goal',
              title: pt ? `Excluir meta "${goal.name}"?` : `Delete goal "${goal.name}"?`,
              summary: pt
                ? 'A meta será removida do painel.'
                : 'The goal will be removed from your overview.',
              items: [{ id: goal.id, title: goal.name, subtitle: `R$ ${goal.targetAmount.toFixed(2).replace('.', ',')}` }],
              payload: { id: goal.id, name: goal.name },
            },
            output: { awaitingConfirmation: true, goalId: goal.id },
            receipt: makeReceipt(
              'manage_savings_goal',
              'awaiting_confirmation',
              pt ? `Confirmação para excluir meta "${goal.name}"` : `Confirm deleting goal "${goal.name}"`,
            ),
          };
        }

        return {
          ok: false,
          mutated: false,
          output: { error: 'INVALID_ACTION' },
          receipt: makeReceipt('manage_savings_goal', 'error', pt ? 'Ação inválida' : 'Invalid action'),
        };
      }

      case 'manage_budget': {
        const action = typeof args.action === 'string' ? args.action.trim() : '';
        if (action === 'set_tag_budget' || action === 'remove_tag_budget') {
          const tag = resolveTagByRef(snap.tags, args.tagId, args.tagName);
          if (!tag) {
            return {
              ok: false,
              mutated: false,
              output: { error: 'TAG_NOT_FOUND' },
              receipt: makeReceipt('manage_budget', 'error', pt ? 'Tag não encontrada' : 'Tag not found'),
            };
          }
          await captureConfigSnapshot(deps, undo, TAG_BUDGETS_CONFIG_KEY);
          const next = { ...snap.tagBudgetsByTagId };
          if (action === 'remove_tag_budget') {
            delete next[tag.id];
          } else {
            const limit = Number(args.limit ?? args.amount);
            if (!Number.isFinite(limit) || limit <= 0) {
              return {
                ok: false,
                mutated: false,
                output: { error: 'INVALID_LIMIT' },
                receipt: makeReceipt('manage_budget', 'error', pt ? 'Limite inválido' : 'Invalid budget limit'),
              };
            }
            next[tag.id] = roundMoney(limit);
          }
          await setConfig(TAG_BUDGETS_CONFIG_KEY, serializeTagBudgetsConfig(next), deps.userId);
          return {
            ok: true,
            mutated: true,
            output: { tagId: tag.id, tagName: tag.name, limit: next[tag.id] ?? null },
            receipt: makeReceipt(
              'manage_budget',
              'ok',
              action === 'remove_tag_budget'
                ? pt ? `Removeu limite de ${tag.name}` : `Removed ${tag.name} budget`
                : pt ? `Definiu orçamento de ${tag.name}` : `Set ${tag.name} budget`,
              { mutated: true },
            ),
          };
        }

        if (action === 'create_category') {
          const name = typeof args.name === 'string' ? args.name.trim().slice(0, 60) : '';
          const amount = Number(args.amount ?? args.limit);
          if (!name || !Number.isFinite(amount) || amount <= 0) {
            return {
              ok: false,
              mutated: false,
              output: { error: 'INVALID_CATEGORY' },
              receipt: makeReceipt('manage_budget', 'error', pt ? 'Informe nome e valor mensal' : 'Provide name and monthly amount'),
            };
          }
          const id = Crypto.randomUUID();
          await db.exec(
            'INSERT INTO budget_categories (id, user_id, name, monthly_amount, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, NULL)',
            [id, deps.userId, name, roundMoney(amount), nowIso()],
          );
          undo.createdCategoryIds.push(id);
          return {
            ok: true,
            mutated: true,
            output: { created: true, id, name, monthlyAmount: roundMoney(amount) },
            receipt: makeReceipt('manage_budget', 'ok', pt ? `Criou categoria "${name}"` : `Created category "${name}"`, { mutated: true }),
          };
        }

        const cat =
          (typeof args.id === 'string' && snap.budgetCategories.find((c) => c.id === args.id?.toString().trim())) ||
          (typeof args.name === 'string' && snap.budgetCategories.find((c) => norm(c.name) === norm(args.name as string))) ||
          null;
        if (!cat) {
          return {
            ok: false,
            mutated: false,
            output: { error: 'CATEGORY_NOT_FOUND' },
            receipt: makeReceipt('manage_budget', 'error', pt ? 'Categoria não encontrada' : 'Category not found'),
          };
        }

        if (action === 'update_category') {
          await captureCategorySnapshot(deps, undo, cat.id);
          const nextName =
            typeof args.newName === 'string' && args.newName.trim()
              ? args.newName.trim().slice(0, 60)
              : cat.name;
          const nextAmt =
            typeof args.amount === 'number' && Number.isFinite(args.amount) && args.amount > 0
              ? roundMoney(args.amount)
              : typeof args.limit === 'number' && Number.isFinite(args.limit) && args.limit > 0
                ? roundMoney(args.limit)
                : cat.monthlyAmount;
          await db.exec(
            'UPDATE budget_categories SET name = ?, monthly_amount = ?, updated_at = ? WHERE id = ?',
            [nextName, nextAmt, nowIso(), cat.id],
          );
          return {
            ok: true,
            mutated: true,
            output: { updated: true, id: cat.id, name: nextName, monthlyAmount: nextAmt },
            receipt: makeReceipt('manage_budget', 'ok', pt ? `Atualizou categoria "${nextName}"` : `Updated category "${nextName}"`, { mutated: true }),
          };
        }

        if (action === 'delete_category') {
          return {
            ok: true,
            mutated: false,
            pendingConfirmation: {
              id: `confirm-${Crypto.randomUUID()}`,
              kind: 'delete_budget_category',
              tool: 'manage_budget',
              title: pt ? `Excluir categoria "${cat.name}"?` : `Delete category "${cat.name}"?`,
              summary: '',
              items: [{ id: cat.id, title: cat.name, subtitle: `R$ ${cat.monthlyAmount.toFixed(2).replace('.', ',')}` }],
              payload: { id: cat.id, name: cat.name },
            },
            output: { awaitingConfirmation: true, id: cat.id },
            receipt: makeReceipt(
              'manage_budget',
              'awaiting_confirmation',
              pt ? `Confirmação para excluir "${cat.name}"` : `Confirm deleting "${cat.name}"`,
            ),
          };
        }

        return {
          ok: false,
          mutated: false,
          output: { error: 'INVALID_ACTION' },
          receipt: makeReceipt('manage_budget', 'error', pt ? 'Ação inválida' : 'Invalid action'),
        };
      }

      case 'pluggy_get_overview': {
        const acctSnap = parsePluggyAccountsSnapshot(snap.pluggyAccountsRaw);
        const portSnap =
          args.includePortfolio === true
            ? parsePortfolioSnapshotForAi(snap.pluggyPortfolioRaw)
            : null;
        const parity = acctSnap
          ? computeBankParityAudit({
              snapshot: acctSnap,
              transactions: snap.transactions,
              creditCards: snap.creditCards,
              creditCardLimits: snap.creditCardLimits,
              todayKey: snap.todayYmd,
            })
          : null;
        return {
          ok: true,
          mutated: false,
          output: {
            syncedAt: acctSnap?.syncedAt ?? null,
            bankTotal: parity ? parity.bankCashCents / 100 : null,
            creditOwedTotal: parity ? parity.creditOwedCents / 100 : null,
            prumoTodayBalance: parity ? parity.prumoTodayCents / 100 : null,
            drift: parity ? parity.driftCents / 100 : null,
            missingCards: parity?.missingCreditCards.length ?? 0,
            boilerplateCount: parity?.descriptionCleanups.length ?? 0,
            falsePositiveRecurringCount: parity?.falsePositiveRecurring.length ?? 0,
            accounts: (parity?.bankAccounts ?? []).slice(0, 8),
            ...(portSnap
              ? {
                  investmentsTotal: portSnap.totalInvestedBalance,
                  investmentsCount: portSnap.investments.length,
                }
              : {}),
          },
          receipt: makeReceipt(
            'pluggy_get_overview',
            'ok',
            pt ? 'Consultou saldos e paridade da Pluggy' : 'Checked Pluggy balances & parity',
          ),
        };
      }

      case 'pluggy_sync_and_import': {
        const pluggy = getPluggy(deps);
        const rangeDays =
          typeof args.rangeDays === 'number' && Number.isFinite(args.rangeDays)
            ? Math.max(7, Math.min(365, Math.floor(args.rangeDays)))
            : 30;
        const includePending = args.includePending !== false;

        const storedItems = await pluggy.loadStoredPluggyItems();
        if (storedItems.length === 0) {
          return {
            ok: false,
            mutated: false,
            output: { error: 'NO_PLUGGY_ITEMS_CONNECTED' },
            receipt: makeReceipt(
              'pluggy_sync_and_import',
              'error',
              pt ? 'Nenhum banco conectado na Pluggy' : 'No Pluggy banks connected',
            ),
          };
        }
        const ids = storedItems.slice(0, MAX_PLUGGY_ITEMS).map((i) => i.itemId);
        const syncRes = await pluggy.syncPluggyItems(ids);
        await captureConfigSnapshot(deps, undo, PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY);
        const nextSnap = buildPluggyAccountsSnapshot(
          syncRes.items,
          syncRes.accounts,
          storedItems,
          syncRes.syncedAt,
        );
        await setConfig(PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY, JSON.stringify(nextSnap), deps.userId);

        const dupInfo = detectDuplicatePluggyItems(syncRes.items, syncRes.accounts);
        const dupSet = new Set(dupInfo.duplicateItemIds.map((id) => id.toLowerCase()));
        const targetAccounts = syncRes.accounts.filter((a) => !dupSet.has(a.itemId.toLowerCase()));

        // Auto-provision missing active Pluggy credit cards + limits
        const missingCards = planPluggyCreditCardSync(
          nextSnap.accounts,
          snap.creditCards,
          nextSnap.duplicateItemIds,
          snap.creditCardLimits,
        );
        const effectiveCards = [...snap.creditCards];
        if (missingCards.length > 0) {
          await captureConfigSnapshot(deps, undo, CREDIT_CARD_LIMITS_CONFIG_KEY);
          const nextLimits = { ...snap.creditCardLimits };
          const ts = nowIso();
          await db.withTransactionAsync(async () => {
            for (const draft of missingCards) {
              const cardId = Crypto.randomUUID();
              await db.exec(
                'INSERT INTO credit_cards (id, user_id, name, closing_day, due_day, color, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)',
                [cardId, deps.userId, draft.name, draft.closingDay, draft.dueDay, draft.color, ts],
              );
              undo.createdCardIds.push(cardId);
              effectiveCards.push({
                id: cardId,
                userId: deps.userId,
                name: draft.name,
                closingDay: draft.closingDay,
                dueDay: draft.dueDay,
                color: draft.color,
                updatedAt: ts,
                deletedAt: null,
              });
              if (draft.creditLimit !== null && draft.creditLimit > 0) {
                nextLimits[cardId] = draft.creditLimit;
              }
            }
            await setConfig(
              CREDIT_CARD_LIMITS_CONFIG_KEY,
              serializeCardLimitsConfig(nextLimits),
              deps.userId,
            );
          });
        }

        const syncRangeDays: 7 | 30 | 60 | 90 | 365 =
          rangeDays <= 7 ? 7 : rangeDays <= 30 ? 30 : rangeDays <= 60 ? 60 : rangeDays <= 90 ? 90 : 365;
        const { dateFrom, dateTo } = computePluggyDateRange(syncRangeDays);
        const refs = await (deps.loadImportedStatementRefsImpl ?? defaultLoadImportedStatementRefs)();
        const bankNameMap = new Map<string, string>();
        for (const entry of storedItems) {
          const idLower = entry.itemId.toLowerCase();
          const synced = syncRes.items.find((it) => it.id.toLowerCase() === idLower);
          const itemAccounts = syncRes.accounts.filter((acc) => acc.itemId.toLowerCase() === idLower);
          bankNameMap.set(idLower, inferPluggyBankName(synced, itemAccounts, entry.nickname));
        }

        const fetched = await runWithConcurrency(targetAccounts, 2, async (account): Promise<PluggyFetchedAccountBundle | null> => {
          try {
            const txRes = await pluggy.fetchPluggyAccountTransactions({
              accountId: account.id,
              dateFrom,
              dateTo,
            });
            return {
              account,
              bankName:
                bankNameMap.get(account.itemId.toLowerCase()) ??
                inferPluggyBankName(null, [account]),
              cardId: suggestCreditCardForPluggyAccount(account, effectiveCards),
              transactions: txRes.transactions,
              truncated: txRes.truncated,
            };
          } catch {
            return null;
          }
        });
        const validBundles = fetched.filter((b): b is PluggyFetchedAccountBundle => b !== null);

        const preview = buildPluggyBatchPreview({
          bundles: validBundles,
          existingTransactions: snap.transactions,
          tags: snap.tags,
          tagKeywords: snap.tagKeywords,
          creditCards: effectiveCards,
          knownRefs: refs,
          includePending,
          defaultOutflowType: 'daily',
          previewMode: 'batch',
          dismissedRecurringKeys: snap.dismissedRecurring,
        });

        const selectedRows = preview.items.filter((r) => r.selected);
        let insertedCount = 0;
        let updatedCount = 0;
        let insertedIds: string[] = [];
        let untaggedInserted: Array<{ id: string; description: string; amount: number; date: string; type: string }> = [];
        let recurringConfigured = 0;

        if (selectedRows.length > 0) {
          const payload = buildPluggyCommitPayload(selectedRows, snap.transactions);
          recurringConfigured = payload.filter((r) => r.isRecurring).length;
          const commitRes = await (deps.commitBankImportImpl ?? defaultCommitBankImport)(payload, {
            userId: deps.userId,
          });
          insertedCount = commitRes.insertedCount;
          updatedCount = commitRes.updatedCount;
          insertedIds = commitRes.insertedIds;
          undo.createdTxIds.push(...commitRes.insertedIds);
          for (const rr of commitRes.rolledOverRules) {
            undo.rolledOverRules.push({
              id: rr.id,
              isRecurring: rr.isRecurring,
              recurringFrequency: rr.recurringFrequency ?? null,
              recurringIndefinite: rr.recurringIndefinite,
              recurringCount: rr.recurringCount,
            });
          }

          if (insertedIds.length > 0) {
            const refreshed = await loadFreshLedgerSnapshot(deps);
            const insertedSet = new Set(insertedIds);
            untaggedInserted = refreshed.transactions
              .filter((tx) => insertedSet.has(tx.id) && (!tx.tagId || !tagById.has(tx.tagId)))
              .slice(0, 15)
              .map((tx) => ({
                id: tx.id,
                description: tx.description,
                amount: roundMoney(tx.amount),
                date: getDateKey(tx.date),
                type: tx.type,
              }));
          }
        }

        return {
          ok: true,
          mutated: insertedCount > 0 || updatedCount > 0 || missingCards.length > 0,
          output: {
            accountsChecked: validBundles.length,
            rangeDays,
            createdCardsCount: missingCards.length,
            insertedCount,
            updatedCount,
            recurringConfigured,
            detectedRecurringSuggestions: preview.detectedRecurringBills
              .filter((b) => !b.alreadyRecurring)
              .slice(0, 6)
              .map((b) => ({ label: b.label, latestAmount: b.latestAmount, latestTxId: b.latestTxId })),
            untaggedInserted,
          },
          receipt: makeReceipt(
            'pluggy_sync_and_import',
            'ok',
            pt
              ? `Pluggy: +${insertedCount} novo(s), ${recurringConfigured} recorrente(s)`
              : `Pluggy: +${insertedCount} new, ${recurringConfigured} recurring`,
            { count: insertedCount, mutated: insertedCount > 0 || updatedCount > 0 || missingCards.length > 0 },
          ),
        };
      }

      case 'pluggy_align_parity': {
        const acctSnap = parsePluggyAccountsSnapshot(snap.pluggyAccountsRaw);
        if (!acctSnap) {
          return {
            ok: false,
            mutated: false,
            output: { error: 'NO_PLUGGY_SNAPSHOT' },
            receipt: makeReceipt(
              'pluggy_align_parity',
              'error',
              pt ? 'Sincronize a Pluggy primeiro' : 'Sync Pluggy first',
            ),
          };
        }
        const audit = computeBankParityAudit({
          snapshot: acctSnap,
          transactions: snap.transactions,
          creditCards: snap.creditCards,
          creditCardLimits: snap.creditCardLimits,
          todayKey: snap.todayYmd,
        });
        if (!audit) {
          return {
            ok: false,
            mutated: false,
            output: { error: 'PARITY_UNAVAILABLE' },
            receipt: makeReceipt(
              'pluggy_align_parity',
              'error',
              pt ? 'Não foi possível auditar paridade' : 'Could not audit parity',
            ),
          };
        }

        const ts = nowIso();
        const descMap = new Map(audit.descriptionCleanups.map((d) => [d.id, d.after]));
        const fpSet = new Set(audit.falsePositiveRecurring.map((f) => f.id));
        const dupBillSet = new Set(audit.duplicateBillPayments.map((d) => d.id));
        const createdCardObjects = [...snap.creditCards];

        await db.withTransactionAsync(async () => {
          for (const dup of audit.duplicateBillPayments) {
            await captureTxSnapshot(deps, undo, dup.id);
            await db.exec(
              'UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
              [ts, ts, dup.id],
            );
          }
          for (const d of audit.descriptionCleanups) {
            await captureTxSnapshot(deps, undo, d.id);
            await db.exec('UPDATE transactions SET description = ?, updated_at = ? WHERE id = ?', [
              d.after,
              ts,
              d.id,
            ]);
          }
          for (const fp of audit.falsePositiveRecurring) {
            await captureTxSnapshot(deps, undo, fp.id);
            await db.exec(
              'UPDATE transactions SET is_recurring = 0, recurring_frequency = NULL, recurring_indefinite = 1, recurring_count = NULL, updated_at = ? WHERE id = ?',
              [ts, fp.id],
            );
          }
          if (audit.missingCreditCards.length > 0) {
            await captureConfigSnapshot(deps, undo, CREDIT_CARD_LIMITS_CONFIG_KEY);
            const nextLimits = { ...snap.creditCardLimits };
            for (const draft of audit.missingCreditCards) {
              const cardId = Crypto.randomUUID();
              await db.exec(
                'INSERT INTO credit_cards (id, user_id, name, closing_day, due_day, color, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)',
                [cardId, deps.userId, draft.name, draft.closingDay, draft.dueDay, draft.color, ts],
              );
              undo.createdCardIds.push(cardId);
              createdCardObjects.push({
                id: cardId,
                userId: deps.userId,
                name: draft.name,
                closingDay: draft.closingDay,
                dueDay: draft.dueDay,
                color: draft.color,
                updatedAt: ts,
                deletedAt: null,
              });
              if (draft.creditLimit !== null && draft.creditLimit > 0) {
                nextLimits[cardId] = draft.creditLimit;
              }
            }
            await setConfig(
              CREDIT_CARD_LIMITS_CONFIG_KEY,
              serializeCardLimitsConfig(nextLimits),
              deps.userId,
            );
          }

          const updatedTxs = snap.transactions
            .filter((tx) => !dupBillSet.has(tx.id))
            .map((tx) => ({
              ...tx,
              description: descMap.get(tx.id) ?? tx.description,
              ...(fpSet.has(tx.id)
                ? {
                    isRecurring: false,
                    recurringFrequency: undefined,
                    recurringIndefinite: true,
                    recurringCount: undefined,
                  }
                : {}),
            }));
          const finalAudit = computeBankParityAudit({
            snapshot: acctSnap,
            transactions: updatedTxs,
            creditCards: createdCardObjects,
            creditCardLimits: snap.creditCardLimits,
            todayKey: snap.todayYmd,
          });
          const anchor = finalAudit?.openingBalanceAnchor;
          if (anchor) {
            if (anchor.existingAnchorId) {
              await captureTxSnapshot(deps, undo, anchor.existingAnchorId);
              if (anchor.amountCents === 0) {
                await db.exec(
                  'UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE id = ?',
                  [ts, ts, anchor.existingAnchorId],
                );
              } else {
                await db.exec(
                  'UPDATE transactions SET amount = ?, type = ?, date = ?, description = ?, updated_at = ? WHERE id = ?',
                  [
                    anchor.amountCents / 100,
                    anchor.type,
                    toLocalNoonIso(anchor.anchorDateYmd),
                    anchor.description,
                    ts,
                    anchor.existingAnchorId,
                  ],
                );
              }
            } else if (anchor.amountCents > 0) {
              const anchorId = Crypto.randomUUID();
              undo.createdTxIds.push(anchorId);
              await db.exec(
                `INSERT INTO transactions (
                   id, user_id, amount, type, date, description, tag_id, card_id,
                   is_recurring, recurring_frequency, recurring_indefinite, recurring_count,
                   installment_group_id, installment_index, installment_total, updated_at, deleted_at
                 ) VALUES (?, ?, ?, ?, ?, ?, '', NULL, 0, NULL, 1, NULL, NULL, NULL, NULL, ?, NULL)`,
                [
                  anchorId,
                  deps.userId,
                  anchor.amountCents / 100,
                  anchor.type,
                  toLocalNoonIso(anchor.anchorDateYmd),
                  anchor.description,
                  ts,
                ],
              );
            }
          }
        });

        const totalChanges =
          audit.duplicateBillPayments.length +
          audit.descriptionCleanups.length +
          audit.falsePositiveRecurring.length +
          audit.missingCreditCards.length +
          (audit.openingBalanceAnchor ? 1 : 0);

        return {
          ok: true,
          mutated: totalChanges > 0,
          output: {
            removedBillPayments: audit.duplicateBillPayments.length,
            cleanedDescriptions: audit.descriptionCleanups.length,
            unflaggedRecurring: audit.falsePositiveRecurring.length,
            createdCards: audit.missingCreditCards.length,
            anchorSet: Boolean(audit.openingBalanceAnchor),
            bankCashTotal: audit.bankCashCents / 100,
          },
          receipt: makeReceipt(
            'pluggy_align_parity',
            'ok',
            pt
              ? `Paridade alinhada (${audit.duplicateBillPayments.length} faturas, ${audit.descriptionCleanups.length} nomes, ${audit.falsePositiveRecurring.length} recorrentes, ${audit.missingCreditCards.length} cartões)`
              : `Parity aligned (${audit.duplicateBillPayments.length} bill payments, ${audit.descriptionCleanups.length} names, ${audit.falsePositiveRecurring.length} recurring, ${audit.missingCreditCards.length} cards)`,
            { count: totalChanges, mutated: totalChanges > 0 },
          ),
        };
      }

      case 'get_onboarding_status': {
        const snap = await loadFreshLedgerSnapshot(deps);
        const cfgRows = await db.query<{ key: string; value: string }>(
          `SELECT key, value FROM config
           WHERE key IN ('onboarding_seen', 'onboarding_nudge_dismissed', 'user_name', 'daily_divisor')
             AND deleted_at IS NULL`,
        );
        const cfg = new Map(cfgRows.map((r) => [r.key, r.value]));
        const onboardingSeen = cfg.get('onboarding_seen') === '1';
        const nudgeDismissed = cfg.get('onboarding_nudge_dismissed') === '1';
        const userName = cfg.get('user_name') ?? null;
        const txCount = snap.transactions.length;
        const budgetCount = snap.budgetCategories.length;
        const cardCount = snap.creditCards.length;
        const needsInitialSetup = !onboardingSeen && txCount === 0 && budgetCount === 0;
        return {
          ok: true,
          output: {
            needsInitialSetup,
            onboardingSeen,
            nudgeDismissed,
            txCount,
            budgetCount,
            cardCount,
            tagCount: snap.tags.length,
            dailyDivisor: snap.dailyDivisor,
            userName,
            theme: deps.getSettings().theme,
            colorScheme: deps.getSettings().colorScheme,
            language: deps.getSettings().language,
          },
          mutated: false,
          receipt: makeReceipt(
            'get_onboarding_status',
            'ok',
            needsInitialSetup
              ? pt
                ? 'Configuração inicial pendente'
                : 'Initial setup is pending'
              : pt
                ? 'Configuração inicial já concluída'
                : 'Initial setup already configured',
            { count: txCount },
          ),
        };
      }

      case 'complete_initial_setup': {
        const snap = await loadFreshLedgerSnapshot(deps);
        const ts = nowIso();
        const todayDate = parseDateKey(snap.todayYmd);
        const rawOpening = Number(args.openingBalance);
        const hasValidOpening = Number.isFinite(rawOpening) && rawOpening !== 0;
        const includeOpening = args.includeOpeningBalance !== false && hasValidOpening;
        const openingDesc =
          typeof args.openingDescription === 'string' && args.openingDescription.trim()
            ? args.openingDescription.trim().slice(0, 80)
            : 'Saldo inicial';

        const rawRecurring = Array.isArray(args.recurringItems) ? args.recurringItems : [];
        const rawBudgets = Array.isArray(args.budgetCategories) ? args.budgetCategories : [];
        const rawCards = Array.isArray(args.creditCards) ? args.creditCards : [];
        const markCompleted = args.markCompleted !== false;

        let anchorCreated = 0;
        let anchorUpdated = 0;
        let recurringCreated = 0;
        let budgetsCreated = 0;
        let budgetsUpdated = 0;
        let cardsCreated = 0;

        const existingBudgetByName = new Map(
          snap.budgetCategories.map((b) => [norm(b.name), b]),
        );
        const existingCardByName = new Map(
          snap.creditCards.map((c) => [norm(c.name), c]),
        );
        const existingAnchor = snap.transactions.find(
          (tx) =>
            !tx.deletedAt &&
            !tx.isRecurring &&
            (norm(tx.description) === 'saldo inicial' ||
              norm(tx.description) === 'initial balance' ||
              norm(tx.description) === norm(openingDesc)),
        );

        await captureConfigSnapshot(deps, undo, 'onboarding_seen');
        await captureConfigSnapshot(deps, undo, 'onboarding_nudge_dismissed');
        if (typeof args.dailyDivisor === 'number' && VALID_DIVISORS.has(args.dailyDivisor as 28 | 30 | 31)) {
          await captureConfigSnapshot(deps, undo, 'daily_divisor');
        }
        if (typeof args.userName === 'string' && args.userName.trim()) {
          await captureConfigSnapshot(deps, undo, 'user_name');
        }
        if (rawCards.length > 0) {
          await captureConfigSnapshot(deps, undo, CREDIT_CARD_LIMITS_CONFIG_KEY);
        }

        const pendingLimits: Record<string, number> = { ...snap.creditCardLimits };
        let limitsDirty = false;
        const settingChanges: AiSettingChange[] = [];

        await db.withTransactionAsync(async () => {
          if (includeOpening) {
            const absAmount = roundMoney(Math.abs(rawOpening));
            const anchorType = rawOpening > 0 ? 'income' : 'expense';
            if (existingAnchor) {
              await captureTxSnapshot(deps, undo, existingAnchor.id);
              await db.exec(
                `UPDATE transactions
                 SET amount = ?, type = ?, date = ?, description = ?, updated_at = ?
                 WHERE id = ?`,
                [absAmount, anchorType, toLocalNoonIso(todayDate), openingDesc, ts, existingAnchor.id],
              );
              anchorUpdated += 1;
            } else {
              const anchorId = Crypto.randomUUID();
              undo.createdTxIds.push(anchorId);
              await db.exec(
                `INSERT INTO transactions (
                   id, user_id, amount, type, date, description, tag_id, card_id, is_recurring,
                   recurring_frequency, recurring_indefinite, recurring_count,
                   installment_group_id, installment_index, installment_total,
                   updated_at, deleted_at
                 ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 0, NULL, 1, NULL, NULL, NULL, NULL, ?, NULL)`,
                [anchorId, deps.userId, absAmount, anchorType, toLocalNoonIso(todayDate), openingDesc, ts],
              );
              anchorCreated += 1;
            }
          }

          for (const rawItem of rawRecurring.slice(0, 20)) {
            if (!rawItem || typeof rawItem !== 'object') continue;
            const item = rawItem as Record<string, unknown>;
            const desc = typeof item.description === 'string' ? item.description.trim().slice(0, 100) : '';
            const amt = roundMoney(Number(item.amount));
            const itemType = item.type === 'income' ? 'income' : 'expense';
            const day = Number(item.dayOfMonth);
            if (!desc || !Number.isFinite(amt) || amt <= 0) continue;
            const clampedDay = Number.isFinite(day) ? Math.max(1, Math.min(31, Math.floor(day))) : 1;
            const startDate = resolveNextOccurrenceDate(clampedDay, todayDate, {
              hasOpeningBalanceAnchor: includeOpening || Boolean(existingAnchor),
              forceToday: Boolean(item.forceToday),
            });
            const recId = Crypto.randomUUID();
            undo.createdTxIds.push(recId);
            await db.exec(
              `INSERT INTO transactions (
                 id, user_id, amount, type, date, description, tag_id, card_id, is_recurring,
                 recurring_frequency, recurring_indefinite, recurring_count,
                 installment_group_id, installment_index, installment_total,
                 updated_at, deleted_at
               ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 1, 'monthly', 1, NULL, NULL, NULL, NULL, ?, NULL)`,
              [recId, deps.userId, amt, itemType, toLocalNoonIso(startDate), desc, ts],
            );
            recurringCreated += 1;
          }

          for (const rawBudget of rawBudgets.slice(0, 20)) {
            if (!rawBudget || typeof rawBudget !== 'object') continue;
            const b = rawBudget as Record<string, unknown>;
            const name = typeof b.name === 'string' ? b.name.trim().slice(0, 60) : '';
            const monthly = roundMoney(Number(b.monthlyAmount));
            if (!name || !Number.isFinite(monthly) || monthly <= 0) continue;
            const existing = existingBudgetByName.get(norm(name));
            if (existing) {
              await captureCategorySnapshot(deps, undo, existing.id);
              await db.exec(
                'UPDATE budget_categories SET name = ?, monthly_amount = ?, updated_at = ? WHERE id = ?',
                [name, monthly, ts, existing.id],
              );
              budgetsUpdated += 1;
            } else {
              const catId = Crypto.randomUUID();
              undo.createdCategoryIds.push(catId);
              await db.exec(
                'INSERT INTO budget_categories (id, user_id, name, monthly_amount, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, NULL)',
                [catId, deps.userId, name, monthly, ts],
              );
              budgetsCreated += 1;
            }
          }

          for (const rawCard of rawCards.slice(0, 10)) {
            if (!rawCard || typeof rawCard !== 'object') continue;
            const c = rawCard as Record<string, unknown>;
            const name = typeof c.name === 'string' ? c.name.trim().slice(0, 50) : '';
            if (!name) continue;
            const existing = existingCardByName.get(norm(name));
            const rawClosing = Number(c.closingDay);
            const rawDue = Number(c.dueDay);
            const closingDay = Number.isFinite(rawClosing) ? Math.max(1, Math.min(31, Math.floor(rawClosing))) : 10;
            const dueDay = Number.isFinite(rawDue) ? Math.max(1, Math.min(31, Math.floor(rawDue))) : 20;
            const color = typeof c.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(c.color.trim())
              ? c.color.trim()
              : '#475569';
            const rawLimit = Number(c.creditLimit);
            let cardId: string;
            if (existing) {
              await captureCardSnapshot(deps, undo, existing.id);
              cardId = existing.id;
              await db.exec(
                'UPDATE credit_cards SET closing_day = ?, due_day = ?, updated_at = ? WHERE id = ?',
                [closingDay, dueDay, ts, cardId],
              );
            } else {
              cardId = Crypto.randomUUID();
              undo.createdCardIds.push(cardId);
              await db.exec(
                'INSERT INTO credit_cards (id, user_id, name, closing_day, due_day, color, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)',
                [cardId, deps.userId, name, closingDay, dueDay, color, ts],
              );
              cardsCreated += 1;
            }
            if (Number.isFinite(rawLimit) && rawLimit > 0) {
              pendingLimits[cardId] = roundMoney(rawLimit);
              limitsDirty = true;
            }
          }

          if (limitsDirty) {
            await setConfig(
              CREDIT_CARD_LIMITS_CONFIG_KEY,
              serializeCardLimitsConfig(pendingLimits),
              deps.userId,
            );
          }

          if (typeof args.dailyDivisor === 'number' && VALID_DIVISORS.has(args.dailyDivisor as 28 | 30 | 31)) {
            await setConfig('daily_divisor', String(args.dailyDivisor), deps.userId);
            settingChanges.push({ key: 'dailyDivisor', value: args.dailyDivisor as 28 | 30 | 31 });
          }
          if (typeof args.userName === 'string' && args.userName.trim()) {
            const cleanName = args.userName.trim().slice(0, 60);
            await setConfig('user_name', cleanName, deps.userId);
            settingChanges.push({ key: 'userName', value: cleanName });
          }
          if (markCompleted) {
            await setConfig('onboarding_seen', '1', null);
            await setConfig('onboarding_nudge_dismissed', '0', null);
          }
        });

        const currentUi = deps.getSettings();
        const prevUi: AgentUiSettingSnapshot = undo.uiSettings ? { ...undo.uiSettings } : {};
        const nextUiPatch: Partial<AgentSettingsSnapshot> = {};
        if (typeof args.theme === 'string' && VALID_THEMES.has(args.theme as 'light' | 'dark')) {
          if (prevUi.theme === undefined) prevUi.theme = currentUi.theme;
          nextUiPatch.theme = args.theme as 'light' | 'dark';
          settingChanges.push({ key: 'theme', value: nextUiPatch.theme });
        }
        if (
          typeof args.colorScheme === 'string' &&
          VALID_SCHEMES.has(args.colorScheme as AgentSettingsSnapshot['colorScheme'])
        ) {
          if (prevUi.colorScheme === undefined) prevUi.colorScheme = currentUi.colorScheme;
          nextUiPatch.colorScheme = args.colorScheme as AgentSettingsSnapshot['colorScheme'];
          settingChanges.push({ key: 'colorScheme', value: nextUiPatch.colorScheme });
        }
        if (typeof args.language === 'string' && VALID_LANGS.has(args.language as 'pt' | 'en')) {
          if (prevUi.language === undefined) prevUi.language = currentUi.language;
          nextUiPatch.language = args.language as 'pt' | 'en';
          settingChanges.push({ key: 'language', value: nextUiPatch.language });
        }
        if (Object.keys(nextUiPatch).length > 0) {
          undo.uiSettings = prevUi;
          await deps.applySettings(nextUiPatch);
        }

        const totalApplied =
          anchorCreated +
          anchorUpdated +
          recurringCreated +
          budgetsCreated +
          budgetsUpdated +
          cardsCreated +
          (markCompleted ? 1 : 0) +
          Object.keys(nextUiPatch).length;

        return {
          ok: true,
          output: {
            anchorCreated,
            anchorUpdated,
            recurringCreated,
            budgetsCreated,
            budgetsUpdated,
            cardsCreated,
            dailyDivisor:
              typeof args.dailyDivisor === 'number' && VALID_DIVISORS.has(args.dailyDivisor as 28 | 30 | 31)
                ? args.dailyDivisor
                : snap.dailyDivisor,
            onboardingCompleted: markCompleted,
          },
          mutated: totalApplied > 0,
          ...(settingChanges.length > 0 ? { settingChanges } : {}),
          receipt: makeReceipt(
            'complete_initial_setup',
            'ok',
            pt
              ? `Configuração inicial salva (${recurringCreated} recorrentes, ${budgetsCreated + budgetsUpdated} orçamentos, ${cardsCreated} cartões)`
              : `Initial setup saved (${recurringCreated} recurring, ${budgetsCreated + budgetsUpdated} budgets, ${cardsCreated} cards)`,
            { count: totalApplied, mutated: totalApplied > 0 },
          ),
        };
      }

      case 'change_settings': {
        const currentUi = deps.getSettings();
        const prevUi: AgentUiSettingSnapshot = undo.uiSettings ? { ...undo.uiSettings } : {};
        const nextUiPatch: Partial<AgentSettingsSnapshot> = {};
        const settingChanges: AiSettingChange[] = [];
        let changed = false;

        if (typeof args.theme === 'string' && VALID_THEMES.has(args.theme as 'light' | 'dark')) {
          if (prevUi.theme === undefined) prevUi.theme = currentUi.theme;
          nextUiPatch.theme = args.theme as 'light' | 'dark';
          settingChanges.push({ key: 'theme', value: nextUiPatch.theme });
          changed = true;
        }
        if (
          typeof args.colorScheme === 'string' &&
          VALID_SCHEMES.has(args.colorScheme as AgentSettingsSnapshot['colorScheme'])
        ) {
          if (prevUi.colorScheme === undefined) prevUi.colorScheme = currentUi.colorScheme;
          nextUiPatch.colorScheme = args.colorScheme as AgentSettingsSnapshot['colorScheme'];
          settingChanges.push({ key: 'colorScheme', value: nextUiPatch.colorScheme });
          changed = true;
        }
        if (typeof args.language === 'string' && VALID_LANGS.has(args.language as 'pt' | 'en')) {
          if (prevUi.language === undefined) prevUi.language = currentUi.language;
          nextUiPatch.language = args.language as 'pt' | 'en';
          settingChanges.push({ key: 'language', value: nextUiPatch.language });
          changed = true;
        }
        if (typeof args.privacy === 'boolean') {
          if (prevUi.hideBalances === undefined) prevUi.hideBalances = currentUi.hideBalances;
          nextUiPatch.hideBalances = args.privacy;
          settingChanges.push({ key: 'privacy', value: args.privacy });
          changed = true;
        }
        if (typeof args.compactDays === 'boolean') {
          if (prevUi.compactDays === undefined) prevUi.compactDays = currentUi.compactDays;
          nextUiPatch.compactDays = args.compactDays;
          settingChanges.push({ key: 'compactDays', value: args.compactDays });
          changed = true;
        }

        if (Object.keys(nextUiPatch).length > 0) {
          undo.uiSettings = prevUi;
          await deps.applySettings(nextUiPatch);
        }

        if (typeof args.dailyDivisor === 'number' && VALID_DIVISORS.has(args.dailyDivisor as 28 | 30 | 31)) {
          await captureConfigSnapshot(deps, undo, 'daily_divisor');
          await setConfig('daily_divisor', String(args.dailyDivisor), deps.userId);
          settingChanges.push({ key: 'dailyDivisor', value: args.dailyDivisor as 28 | 30 | 31 });
          changed = true;
        }
        if (typeof args.userName === 'string' && args.userName.trim()) {
          await captureConfigSnapshot(deps, undo, 'user_name');
          const cleanName = args.userName.trim().slice(0, 60);
          await setConfig('user_name', cleanName, deps.userId);
          settingChanges.push({ key: 'userName', value: cleanName });
          changed = true;
        }
        if (deps.isOwner && typeof args.pluggyAutoSyncEnabled === 'boolean') {
          await captureConfigSnapshot(deps, undo, PLUGGY_AUTO_SYNC_ENABLED_KEY);
          await setConfig(
            PLUGGY_AUTO_SYNC_ENABLED_KEY,
            args.pluggyAutoSyncEnabled ? 'true' : 'false',
            null,
          );
          changed = true;
        }
        if (
          deps.isOwner &&
          typeof args.pluggyAutoSyncIntervalHours === 'number' &&
          Number.isFinite(args.pluggyAutoSyncIntervalHours)
        ) {
          const hrs = Math.max(1, Math.min(168, Math.floor(args.pluggyAutoSyncIntervalHours)));
          await captureConfigSnapshot(deps, undo, PLUGGY_AUTO_SYNC_INTERVAL_KEY);
          await setConfig(PLUGGY_AUTO_SYNC_INTERVAL_KEY, String(hrs), null);
          changed = true;
        }

        return {
          ok: changed,
          mutated: changed,
          settingChanges: settingChanges.length > 0 ? settingChanges : undefined,
          output: { changed, appliedCount: settingChanges.length },
          receipt: makeReceipt(
            'change_settings',
            changed ? 'ok' : 'error',
            changed
              ? pt ? 'Configurações atualizadas' : 'Settings updated'
              : pt ? 'Nenhuma configuração válida informada' : 'No valid settings provided',
            { mutated: changed },
          ),
        };
      }

      case 'sync_cloud_now': {
        await deps.syncNow();
        return {
          ok: true,
          mutated: false,
          output: { synced: true },
          receipt: makeReceipt(
            'sync_cloud_now',
            'ok',
            pt ? 'Sincronização com a nuvem concluída' : 'Cloud sync completed',
          ),
        };
      }

      case 'navigate_to_screen': {
        const route = args.route;
        if (!isValidAgentNavRoute(route, deps.isOwner)) {
          return {
            ok: false,
            mutated: false,
            output: { error: 'INVALID_OR_DISALLOWED_ROUTE' },
            receipt: makeReceipt('navigate_to_screen', 'error', pt ? 'Tela indisponível' : 'Screen unavailable'),
          };
        }
        return {
          ok: true,
          mutated: false,
          navigateRoute: route,
          output: { route },
          receipt: makeReceipt(
            'navigate_to_screen',
            'ok',
            pt ? `Atalho pronto: ${route}` : `Shortcut ready: ${route}`,
          ),
        };
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? 'Tool failed');
    return {
      ok: false,
      mutated: false,
      output: { error: msg.slice(0, 180) },
      receipt: makeReceipt(
        call.tool,
        'error',
        pt ? `Falha: ${msg.slice(0, 60)}` : `Failed: ${msg.slice(0, 60)}`,
      ),
    };
  }
}

/**
 * Execute a user-confirmed destructive action and store its Undo snapshot.
 */
export async function executeConfirmedAgentAction(
  confirmation: AgentPendingConfirmation,
  deps: AgentExecutorDeps,
  undo: AgentUndoBundle,
): Promise<AgentToolExecutionResult> {
  const db = getDb(deps);
  const setConfig = getSetConfig(deps);
  const pt = deps.language !== 'en';
  const ts = nowIso();

  switch (confirmation.kind) {
    case 'delete_transactions': {
      const ids = Array.isArray(confirmation.payload.ids)
        ? confirmation.payload.ids.filter((id): id is string => typeof id === 'string')
        : [];
      if (ids.length === 0) {
        return {
          ok: false,
          mutated: false,
          output: { error: 'NO_IDS' },
          receipt: makeReceipt('delete_transactions', 'error', pt ? 'Nada para excluir' : 'Nothing to delete'),
        };
      }
      await (deps.softDeleteTransactionsImpl ?? defaultSoftDeleteTransactions)(ids);
      undo.softDeletedTxIds.push(...ids);
      await deps.syncNow();
      return {
        ok: true,
        mutated: true,
        output: { deletedCount: ids.length },
        receipt: makeReceipt(
          'delete_transactions',
          'ok',
          pt ? `Excluiu ${ids.length} transação(ões)` : `Deleted ${ids.length} transaction(s)`,
          { count: ids.length, mutated: true },
        ),
      };
    }
    case 'delete_tag': {
      const id = String(confirmation.payload.id ?? '');
      if (!id) {
        return { ok: false, mutated: false, output: { error: 'NO_ID' }, receipt: makeReceipt('manage_tag', 'error', pt ? 'Tag inválida' : 'Invalid tag') };
      }
      await captureTagSnapshot(deps, undo, id);
      await db.exec('UPDATE tags SET deleted_at = ?, updated_at = ? WHERE id = ?', [ts, ts, id]);
      await deps.syncNow();
      return {
        ok: true,
        mutated: true,
        output: { deleted: true, id },
        receipt: makeReceipt('manage_tag', 'ok', pt ? 'Tag excluída' : 'Tag deleted', { mutated: true }),
      };
    }
    case 'delete_tag_keyword': {
      const id = String(confirmation.payload.id ?? '');
      if (!id) {
        return { ok: false, mutated: false, output: { error: 'NO_ID' }, receipt: makeReceipt('manage_tag_keyword', 'error', pt ? 'Regra inválida' : 'Invalid rule') };
      }
      await captureKeywordSnapshot(deps, undo, id);
      await db.exec('UPDATE tag_keywords SET deleted_at = ?, updated_at = ? WHERE id = ?', [ts, ts, id]);
      await deps.syncNow();
      return {
        ok: true,
        mutated: true,
        output: { deleted: true, id },
        receipt: makeReceipt('manage_tag_keyword', 'ok', pt ? 'Regra removida' : 'Rule removed', { mutated: true }),
      };
    }
    case 'delete_credit_card': {
      const id = String(confirmation.payload.id ?? '');
      if (!id) {
        return { ok: false, mutated: false, output: { error: 'NO_ID' }, receipt: makeReceipt('manage_credit_card', 'error', pt ? 'Cartão inválido' : 'Invalid card') };
      }
      await captureCardSnapshot(deps, undo, id);
      await db.exec('UPDATE credit_cards SET deleted_at = ?, updated_at = ? WHERE id = ?', [ts, ts, id]);
      await deps.syncNow();
      return {
        ok: true,
        mutated: true,
        output: { deleted: true, id },
        receipt: makeReceipt('manage_credit_card', 'ok', pt ? 'Cartão excluído' : 'Card deleted', { mutated: true }),
      };
    }
    case 'delete_savings_goal': {
      const id = String(confirmation.payload.id ?? '');
      const snap = await loadFreshLedgerSnapshot(deps);
      await captureConfigSnapshot(deps, undo, SAVINGS_GOALS_CONFIG_KEY);
      const next = snap.savingsGoals.filter((g) => g.id !== id);
      await setConfig(SAVINGS_GOALS_CONFIG_KEY, serializeSavingsGoals(next), deps.userId);
      await deps.syncNow();
      return {
        ok: true,
        mutated: true,
        output: { deleted: true, id },
        receipt: makeReceipt('manage_savings_goal', 'ok', pt ? 'Meta excluída' : 'Goal deleted', { mutated: true }),
      };
    }
    case 'delete_budget_category': {
      const id = String(confirmation.payload.id ?? '');
      if (!id) {
        return { ok: false, mutated: false, output: { error: 'NO_ID' }, receipt: makeReceipt('manage_budget', 'error', pt ? 'Categoria inválida' : 'Invalid category') };
      }
      await captureCategorySnapshot(deps, undo, id);
      await db.exec('UPDATE budget_categories SET deleted_at = ?, updated_at = ? WHERE id = ?', [ts, ts, id]);
      await deps.syncNow();
      return {
        ok: true,
        mutated: true,
        output: { deleted: true, id },
        receipt: makeReceipt('manage_budget', 'ok', pt ? 'Categoria excluída' : 'Category deleted', { mutated: true }),
      };
    }
  }
}

/**
 * Atomically revert every mutation captured in an `AgentUndoBundle`, then sync cloud.
 */
export async function undoAgentBundle(
  bundle: AgentUndoBundle,
  deps: AgentExecutorDeps,
): Promise<void> {
  const db = getDb(deps);
  const ts = nowIso();

  if (bundle.createdTxIds.length > 0) {
    await (deps.softDeleteTransactionsImpl ?? defaultSoftDeleteTransactions)(bundle.createdTxIds);
  }
  if (bundle.softDeletedTxIds.length > 0) {
    await (deps.restoreTransactionsImpl ?? defaultRestoreTransactions)(bundle.softDeletedTxIds);
  }
  if (bundle.rolledOverRules.length > 0) {
    await (deps.rollbackBankImportRolloversImpl ?? defaultRollbackBankImportRollovers)(
      bundle.rolledOverRules.map((r) => ({
        id: r.id,
        isRecurring: r.isRecurring,
        recurringFrequency: r.recurringFrequency,
        recurringIndefinite: r.recurringIndefinite,
        recurringCount: r.recurringCount,
      })),
    );
  }

  await db.withTransactionAsync(async () => {
    for (const s of bundle.updatedTxs) {
      await db.exec(
        `UPDATE transactions
         SET amount = ?, type = ?, date = ?, description = ?, tag_id = ?, card_id = ?,
             is_recurring = ?, recurring_frequency = ?, recurring_indefinite = ?, recurring_count = ?,
             deleted_at = ?, updated_at = ?
         WHERE id = ?`,
        [
          s.amount,
          s.type,
          s.date,
          s.description,
          s.tagId,
          s.cardId,
          s.isRecurring,
          s.recurringFrequency,
          s.recurringIndefinite,
          s.recurringCount,
          s.deletedAt,
          ts,
          s.id,
        ],
      );
    }

    for (const id of bundle.createdTagIds) {
      await db.exec('UPDATE tags SET deleted_at = ?, updated_at = ? WHERE id = ?', [ts, ts, id]);
    }
    for (const s of bundle.updatedTags) {
      await db.exec(
        `UPDATE tags SET name = ?, color = ?, calc_saldos = ?, calc_performance = ?, calc_economizado = ?, calc_custo_vida = ?, calc_diario_medio = ?, deleted_at = ?, updated_at = ? WHERE id = ?`,
        [
          s.name,
          s.color,
          s.calcSaldos,
          s.calcPerformance,
          s.calcEconomizado,
          s.calcCustoVida,
          s.calcDiarioMedio,
          s.deletedAt,
          ts,
          s.id,
        ],
      );
    }

    for (const id of bundle.createdKeywordIds) {
      await db.exec('UPDATE tag_keywords SET deleted_at = ?, updated_at = ? WHERE id = ?', [ts, ts, id]);
    }
    for (const s of bundle.updatedKeywords) {
      await db.exec(
        'UPDATE tag_keywords SET tag_id = ?, keyword = ?, deleted_at = ?, updated_at = ? WHERE id = ?',
        [s.tagId, s.keyword, s.deletedAt, ts, s.id],
      );
    }

    for (const id of bundle.createdCardIds) {
      await db.exec('UPDATE credit_cards SET deleted_at = ?, updated_at = ? WHERE id = ?', [ts, ts, id]);
    }
    for (const s of bundle.updatedCards) {
      await db.exec(
        'UPDATE credit_cards SET name = ?, closing_day = ?, due_day = ?, color = ?, deleted_at = ?, updated_at = ? WHERE id = ?',
        [s.name, s.closingDay, s.dueDay, s.color, s.deletedAt, ts, s.id],
      );
    }

    for (const id of bundle.createdCategoryIds) {
      await db.exec('UPDATE budget_categories SET deleted_at = ?, updated_at = ? WHERE id = ?', [ts, ts, id]);
    }
    for (const s of bundle.updatedCategories) {
      await db.exec(
        'UPDATE budget_categories SET name = ?, monthly_amount = ?, deleted_at = ?, updated_at = ? WHERE id = ?',
        [s.name, s.monthlyAmount, s.deletedAt, ts, s.id],
      );
    }

    for (const c of bundle.configSnapshots) {
      if (c.existed) {
        await db.exec(
          'UPDATE config SET value = ?, deleted_at = ?, updated_at = ? WHERE key = ?',
          [c.value, c.deletedAt, ts, c.key],
        );
      } else {
        await db.exec('UPDATE config SET deleted_at = ?, updated_at = ? WHERE key = ?', [ts, ts, c.key]);
      }
    }
  });

  if (bundle.uiSettings && Object.keys(bundle.uiSettings).length > 0) {
    await deps.applySettings(bundle.uiSettings);
  }

  await deps.syncNow();
}
