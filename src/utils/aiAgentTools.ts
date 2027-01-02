import type { BankSnapshotFocus } from './pluggyAiContext';

export const MAX_AGENT_SYSTEM_PROMPT_CHARS = 10_400;
export const MAX_AGENT_HISTORY_ENTRY_CHARS = 1_850;
export const MAX_AGENT_CALLS_PER_STEP = 4;
export const MAX_AGENT_STEPS_DEFAULT = 6;
export const MAX_AGENT_RECEIPTS_PER_REPLY = 12;

export type AgentToolName =
  // Read & Analytics
  | 'list_entities'
  | 'search_transactions'
  | 'get_financial_overview'
  | 'scan_recurring_bills'
  | 'detect_duplicates'
  // Transactions, Categorization & Recurrence
  | 'create_transactions'
  | 'update_transactions'
  | 'clean_descriptions'
  | 'confirm_bill_paid'
  | 'delete_transactions'
  // Tags, Keywords, Credit Cards, Goals & Budgets
  | 'manage_tag'
  | 'manage_tag_keyword'
  | 'manage_credit_card'
  | 'manage_savings_goal'
  | 'manage_budget'
  // Pluggy Open Finance (Owner-only)
  | 'pluggy_get_overview'
  | 'pluggy_sync_and_import'
  | 'pluggy_align_parity'
  // Settings, Onboarding, Cloud Sync & Navigation
  | 'get_onboarding_status'
  | 'complete_initial_setup'
  | 'change_settings'
  | 'sync_cloud_now'
  | 'navigate_to_screen';

export const ALL_AGENT_TOOLS: readonly AgentToolName[] = [
  'list_entities',
  'search_transactions',
  'get_financial_overview',
  'scan_recurring_bills',
  'detect_duplicates',
  'create_transactions',
  'update_transactions',
  'clean_descriptions',
  'confirm_bill_paid',
  'delete_transactions',
  'manage_tag',
  'manage_tag_keyword',
  'manage_credit_card',
  'manage_savings_goal',
  'manage_budget',
  'pluggy_get_overview',
  'pluggy_sync_and_import',
  'pluggy_align_parity',
  'get_onboarding_status',
  'complete_initial_setup',
  'change_settings',
  'sync_cloud_now',
  'navigate_to_screen',
];

export const ALLOWED_AGENT_TOOL_SET: ReadonlySet<AgentToolName> = new Set(ALL_AGENT_TOOLS);

export const OWNER_ONLY_AGENT_TOOLS: ReadonlySet<AgentToolName> = new Set([
  'pluggy_get_overview',
  'pluggy_sync_and_import',
  'pluggy_align_parity',
]);

export const AGENT_NAV_ROUTES = [
  '/',
  '/transactions',
  '/credit-cards',
  '/recurring',
  '/pluggy',
  '/pluggy-portfolio',
  '/tags',
  '/performance',
  '/horizonte',
  '/annual-report',
  '/menu',
  '/add',
] as const;

export type AgentNavRoute = (typeof AGENT_NAV_ROUTES)[number];

const AGENT_NAV_ROUTE_SET: ReadonlySet<string> = new Set(AGENT_NAV_ROUTES);

export interface AgentToolCall {
  tool: AgentToolName;
  args: Record<string, unknown>;
}

export interface AgentActionReceipt {
  id: string;
  tool: AgentToolName;
  status: 'ok' | 'error' | 'awaiting_confirmation';
  label: string;
  detail?: string;
  count?: number;
  mutated?: boolean;
}

export interface AgentTurnSummary {
  receipts: AgentActionReceipt[];
  navigateRoute?: AgentNavRoute;
  hasMutations: boolean;
}

export interface AgentStepProgress {
  step: number;
  maxSteps: number;
  tool?: AgentToolName;
  label: string;
}

export interface AgentConfirmationPreviewItem {
  id: string;
  title: string;
  subtitle?: string;
}

export type AgentConfirmationKind =
  | 'delete_transactions'
  | 'delete_tag'
  | 'delete_tag_keyword'
  | 'delete_credit_card'
  | 'delete_savings_goal'
  | 'delete_budget_category';

export interface AgentPendingConfirmation {
  id: string;
  kind: AgentConfirmationKind;
  tool: AgentToolName;
  title: string;
  summary: string;
  items: AgentConfirmationPreviewItem[];
  payload: Record<string, unknown>;
}

export interface AgentTxUpdateSnapshot {
  id: string;
  amount: number;
  type: string;
  date: string;
  description: string;
  tagId: string;
  cardId: string | null;
  isRecurring: number;
  recurringFrequency: string | null;
  recurringIndefinite: number | null;
  recurringCount: number | null;
  updatedAt: string | null;
  deletedAt: string | null;
}

export interface AgentTagSnapshot {
  id: string;
  name: string;
  color: string | null;
  calcSaldos: number;
  calcPerformance: number;
  calcEconomizado: number;
  calcCustoVida: number;
  calcDiarioMedio: number;
  updatedAt: string | null;
  deletedAt: string | null;
}

export interface AgentKeywordSnapshot {
  id: string;
  tagId: string;
  keyword: string;
  updatedAt: string | null;
  deletedAt: string | null;
}

export interface AgentCardSnapshot {
  id: string;
  name: string;
  closingDay: number | null;
  dueDay: number | null;
  color: string | null;
  updatedAt: string | null;
  deletedAt: string | null;
}

export interface AgentCategorySnapshot {
  id: string;
  name: string;
  monthlyAmount: number;
  updatedAt: string | null;
  deletedAt: string | null;
}

export interface AgentConfigSnapshot {
  key: string;
  existed: boolean;
  value: string | null;
  updatedAt: string | null;
  deletedAt: string | null;
}

export interface AgentRolloverSnapshot {
  id: string;
  isRecurring: boolean;
  recurringFrequency: 'daily' | 'weekly' | 'monthly' | 'yearly' | null;
  recurringIndefinite: boolean | null;
  recurringCount: number | null;
}

export interface AgentUiSettingSnapshot {
  theme?: 'light' | 'dark';
  colorScheme?: 'mango' | 'berry' | 'terracotta' | 'cobalt' | 'matcha';
  language?: 'pt' | 'en';
  hideBalances?: boolean;
  compactDays?: boolean;
}

export interface AgentUndoBundle {
  createdTxIds: string[];
  updatedTxs: AgentTxUpdateSnapshot[];
  softDeletedTxIds: string[];
  rolledOverRules: AgentRolloverSnapshot[];
  createdTagIds: string[];
  updatedTags: AgentTagSnapshot[];
  createdKeywordIds: string[];
  updatedKeywords: AgentKeywordSnapshot[];
  createdCardIds: string[];
  updatedCards: AgentCardSnapshot[];
  createdCategoryIds: string[];
  updatedCategories: AgentCategorySnapshot[];
  configSnapshots: AgentConfigSnapshot[];
  uiSettings?: AgentUiSettingSnapshot;
}

export function createEmptyAgentUndoBundle(): AgentUndoBundle {
  return {
    createdTxIds: [],
    updatedTxs: [],
    softDeletedTxIds: [],
    rolledOverRules: [],
    createdTagIds: [],
    updatedTags: [],
    createdKeywordIds: [],
    updatedKeywords: [],
    createdCardIds: [],
    updatedCards: [],
    createdCategoryIds: [],
    updatedCategories: [],
    configSnapshots: [],
  };
}

export function hasAgentUndoEntries(bundle: AgentUndoBundle | null | undefined): boolean {
  if (!bundle) return false;
  return (
    bundle.createdTxIds.length > 0 ||
    bundle.updatedTxs.length > 0 ||
    bundle.softDeletedTxIds.length > 0 ||
    bundle.rolledOverRules.length > 0 ||
    bundle.createdTagIds.length > 0 ||
    bundle.updatedTags.length > 0 ||
    bundle.createdKeywordIds.length > 0 ||
    bundle.updatedKeywords.length > 0 ||
    bundle.createdCardIds.length > 0 ||
    bundle.updatedCards.length > 0 ||
    bundle.createdCategoryIds.length > 0 ||
    bundle.updatedCategories.length > 0 ||
    bundle.configSnapshots.length > 0 ||
    Boolean(bundle.uiSettings && Object.keys(bundle.uiSettings).length > 0)
  );
}

export interface AgentFinalCardsRequest {
  safeToSpend?: boolean;
  simulateSpendToday?: number | null;
  spendingBreakdown?: boolean;
  monthKey?: string | null;
  bankSnapshot?: boolean;
  bankSnapshotFocus?: BankSnapshotFocus | null;
  navigateRoute?: AgentNavRoute | null;
}

export type AgentParsedModelOutput =
  | {
      mode: 'tool_calls';
      thought?: string;
      calls: AgentToolCall[];
    }
  | {
      mode: 'final';
      message: string;
      cards?: AgentFinalCardsRequest;
    }
  | {
      mode: 'legacy';
      rawText: string;
    };

export interface BuildAgentSystemPromptInput {
  todayYmd: string;
  language: 'pt' | 'en';
  isOwner: boolean;
  tagNames: readonly string[];
  cardNames: readonly string[];
  safeToSpendLine: string;
  monthSpendingLine: string;
  bankSnapshotLine?: string | null;
  upcomingBillsLine?: string | null;
  maxChars?: number;
}

function sanitizeLabel(raw: string, maxLen = 40): string {
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[{}[\]]/g, '')
    .trim()
    .slice(0, maxLen);
}

export function isValidAgentNavRoute(
  raw: unknown,
  isOwner: boolean,
): raw is AgentNavRoute {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!AGENT_NAV_ROUTE_SET.has(trimmed)) return false;
  if (!isOwner && (trimmed === '/pluggy' || trimmed === '/pluggy-portfolio')) {
    return false;
  }
  return true;
}

export function isAgentToolAllowed(tool: string, isOwner: boolean): tool is AgentToolName {
  if (!ALLOWED_AGENT_TOOL_SET.has(tool as AgentToolName)) return false;
  if (!isOwner && OWNER_ONLY_AGENT_TOOLS.has(tool as AgentToolName)) return false;
  return true;
}

function getToolCatalogLines(isOwner: boolean): string[] {
  const lines = [
    '- list_entities(): list tags+keywords+budgets, cards+limits, goals, budget categories, settings' +
      (isOwner ? ', Pluggy summary' : ''),
    '- search_transactions({query?,dateFrom?,dateTo?,type?,tagName?,tagId?,cardName?,cardId?,isRecurring?,untaggedOnly?,rawBoilerplateOnly?,minAmount?,maxAmount?,limit?})',
    '- get_financial_overview({sections:["safe_to_spend"|"spending_breakdown"|"upcoming_bills"|"forecast_risks"|"financial_health"|"card_advisor"|"monthly_digest"],monthKey?,simulateSpendToday?,windowDays?})',
    '- scan_recurring_bills(): active recurring rules, unflagged utility/bill suggestions, likely false positives',
    '- detect_duplicates(): duplicate transaction clusters',
    '- create_transactions({items:[{amount,description,type:"daily"|"credit"|"expense"|"income"|"savings",date:"YYYY-MM-DD",tagName?,cardName?,installments?,isRecurring?,recurringFrequency?,recurringIndefinite?,recurringCount?}]})',
    '- update_transactions({updates:[{id,description?,amount?,type?,date?,tagName?,tagId?,clearTag?,cardName?,cardId?,clearCard?,isRecurring?,recurringFrequency?,recurringIndefinite?,recurringCount?}]})',
    '- clean_descriptions({ids?:string[]}): strip Pix/bank boilerplate (all boilerplate rows if omitted)',
    '- confirm_bill_paid({billQuery?,confirmationKey?,markPaid?:boolean,logTransaction?:boolean,date?,amount?})',
    '- delete_transactions({ids:string[]}) [CONFIRMS WITH USER]',
    '- manage_tag({action:"create"|"update"|"delete",id?,name?,newName?,color?,calcSaldos?,calcPerformance?,calcEconomizado?,calcCustoVida?,calcDiarioMedio?})',
    '- manage_tag_keyword({action:"add"|"delete",tagName?,tagId?,keyword,applyRetroactively?:boolean})',
    '- manage_credit_card({action:"create"|"update"|"delete",id?,name?,newName?,closingDay?,dueDay?,color?,creditLimit?})',
    '- manage_savings_goal({action:"create"|"update"|"contribute"|"delete",id?,name?,newName?,targetAmount?,currentAmount?,deltaAmount?,targetDate?,color?})',
    '- manage_budget({action:"set_tag_budget"|"remove_tag_budget"|"create_category"|"update_category"|"delete_category",tagName?,tagId?,id?,name?,newName?,limit?,amount?})',
  ];
  if (isOwner) {
    lines.push(
      '- pluggy_get_overview({includePortfolio?:boolean}): Pluggy balances, investments, consent & parity audit',
      '- pluggy_sync_and_import({rangeDays?:number,includePending?:boolean}): live Pluggy sync, auto-create missing cards, import txs, auto-configure recurrences; returns untagged rows to categorize',
      '- pluggy_align_parity(): atomic card creation, boilerplate cleanup, false-positive unflagging & opening balance anchor',
    );
  }
  lines.push(
    '- get_onboarding_status(): check if initial setup is pending, tx/budget counts, current settings',
    '- complete_initial_setup({openingBalance?,includeOpeningBalance?,openingDescription?,recurringItems?:[{description,amount,type:"income"|"expense",dayOfMonth,forceToday?}],budgetCategories?:[{name,monthlyAmount}],creditCards?:[{name,closingDay,dueDay,creditLimit?}],dailyDivisor?,userName?,theme?,colorScheme?,language?,markCompleted?}): configure initial setup atomically',
    '- change_settings({theme?,colorScheme?,language?,privacy?,compactDays?,dailyDivisor?,userName?' +
      (isOwner ? ',pluggyAutoSyncEnabled?,pluggyAutoSyncIntervalHours?' : '') +
      '})',
    '- sync_cloud_now(): push/pull cloud sync immediately',
    `- navigate_to_screen({route:"${AGENT_NAV_ROUTES.filter((r) => isOwner || !r.startsWith('/pluggy')).join('"|"')}"})`,
  );
  return lines;
}

/**
 * Build a compact ReAct system prompt guaranteed to stay under `MAX_AGENT_SYSTEM_PROMPT_CHARS`
 * (compatible with the live deployed `prumo-ai-chat` 12,000-char systemPrompt cap).
 */
export function buildAgentSystemPrompt(input: BuildAgentSystemPromptInput): string {
  const maxChars = Math.min(
    MAX_AGENT_SYSTEM_PROMPT_CHARS,
    typeof input.maxChars === 'number' && input.maxChars > 1000
      ? Math.floor(input.maxChars)
      : MAX_AGENT_SYSTEM_PROMPT_CHARS,
  );
  const langLabel = input.language === 'en' ? 'English' : 'Portuguese (PT-BR)';
  const safeTags = input.tagNames.map((n) => sanitizeLabel(n, 32)).filter(Boolean);
  const safeCards = input.cardNames.map((n) => sanitizeLabel(n, 32)).filter(Boolean);

  const buildWithLists = (tagCap: number, cardCap: number, includeUpcoming: boolean): string => {
    const tagStr =
      safeTags.length === 0
        ? '(none)'
        : safeTags.slice(0, tagCap).join(', ') +
          (safeTags.length > tagCap ? ` (+${safeTags.length - tagCap})` : '');
    const cardStr =
      safeCards.length === 0
        ? '(none)'
        : safeCards.slice(0, cardCap).join(', ') +
          (safeCards.length > cardCap ? ` (+${safeCards.length - cardCap})` : '');

    const lines: string[] = [
      'You are Prumo, a fully agentic personal finance assistant inside the Prumo app.',
      `Reply language: ${langLabel}. Today: ${input.todayYmd}.`,
      `Tags: ${tagStr}.`,
      `Cards: ${cardStr}.`,
      input.safeToSpendLine.slice(0, 320),
      input.monthSpendingLine.slice(0, 320),
    ];
    if (includeUpcoming && input.upcomingBillsLine) {
      lines.push(input.upcomingBillsLine.slice(0, 380));
    }
    if (input.isOwner && input.bankSnapshotLine) {
      lines.push(input.bankSnapshotLine.slice(0, 600));
    }
    lines.push(
      '',
      'TOOLS:',
      ...getToolCatalogLines(input.isOwner),
      '',
      'RULES:',
      '1. Respond ONLY with a single valid JSON object (no markdown fences).',
      '2. To run 1-4 tools, output: {"mode":"tool_calls","thought":"brief","calls":[{"tool":"name","args":{}}]}',
      '3. When done (or for pure Q&A), output: {"mode":"final","message":"concise reply using REAL tool numbers","cards":{"safeToSpend":false,"simulateSpendToday":null,"spendingBreakdown":false,"monthKey":null,"bankSnapshot":false,"bankSnapshotFocus":null,"navigateRoute":null}}',
      `4. Chain tools smartly: search_transactions before update_transactions/delete_transactions;${input.isOwner ? ' after pluggy_sync_and_import categorize any untagged rows;' : ''} after scan_recurring_bills toggle/unflag as requested; create tags before assigning them.`,
      '5. Never invent IDs, amounts, or balances. Deletes are confirmation-gated automatically.',
      '6. Use exact enum values: types daily|credit|expense|income|savings; themes light|dark; colorScheme mango|berry|terracotta|cobalt|matcha; dailyDivisor 28|30|31.',
      '7. Keep final messages concise, warm, accurate, and in the user language.',
    );
    return lines.join('\n');
  };

  let prompt = buildWithLists(30, 15, true);
  if (prompt.length <= maxChars) return prompt;

  prompt = buildWithLists(15, 10, false);
  if (prompt.length <= maxChars) return prompt;

  prompt = buildWithLists(8, 6, false);
  return prompt.length <= maxChars ? prompt : prompt.slice(0, maxChars);
}

function extractJsonObject(rawText: string): Record<string, unknown> | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  try {
    const parsed: unknown = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const sliced: unknown = JSON.parse(candidate.slice(start, end + 1));
        if (sliced && typeof sliced === 'object' && !Array.isArray(sliced)) {
          return sliced as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

const VALID_BANK_FOCUS = new Set<BankSnapshotFocus>([
  'banks',
  'investments',
  'cards',
  'loans',
  'outside_prumo',
  'overview',
]);

/**
 * Parse a raw LLM JSON turn into ReAct `tool_calls`, `final`, or `legacy` fallback.
 * Strictly validates tool names and strips owner-only Pluggy tools for non-owners.
 */
export function parseAgentModelOutput(
  rawText: string,
  options: { isOwner: boolean },
): AgentParsedModelOutput {
  const parsed = extractJsonObject(rawText);
  if (!parsed) {
    return { mode: 'legacy', rawText };
  }

  const mode = typeof parsed.mode === 'string' ? parsed.mode.trim() : '';

  if (mode === 'tool_calls' && Array.isArray(parsed.calls)) {
    const calls: AgentToolCall[] = [];
    for (const entry of parsed.calls) {
      if (calls.length >= MAX_AGENT_CALLS_PER_STEP) break;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const obj = entry as Record<string, unknown>;
      const toolName = typeof obj.tool === 'string' ? obj.tool.trim() : '';
      if (!isAgentToolAllowed(toolName, options.isOwner)) continue;
      const args =
        obj.args && typeof obj.args === 'object' && !Array.isArray(obj.args)
          ? (obj.args as Record<string, unknown>)
          : {};
      calls.push({ tool: toolName, args });
    }
    const thought =
      typeof parsed.thought === 'string' && parsed.thought.trim()
        ? parsed.thought.trim().slice(0, 240)
        : undefined;
    if (calls.length > 0) {
      return { mode: 'tool_calls', thought, calls };
    }
    const fallbackMsg =
      typeof parsed.message === 'string' && parsed.message.trim()
        ? parsed.message.trim().slice(0, 1200)
        : '';
    if (fallbackMsg) {
      return { mode: 'final', message: fallbackMsg };
    }
    return { mode: 'legacy', rawText };
  }

  if (mode === 'final') {
    const message =
      typeof parsed.message === 'string' && parsed.message.trim()
        ? parsed.message.trim().slice(0, 1600)
        : '';
    let cards: AgentFinalCardsRequest | undefined;
    if (parsed.cards && typeof parsed.cards === 'object' && !Array.isArray(parsed.cards)) {
      const c = parsed.cards as Record<string, unknown>;
      cards = {};
      if (c.safeToSpend === true) cards.safeToSpend = true;
      if (typeof c.simulateSpendToday === 'number' && Number.isFinite(c.simulateSpendToday) && c.simulateSpendToday >= 0) {
        cards.simulateSpendToday = c.simulateSpendToday;
      }
      if (c.spendingBreakdown === true) cards.spendingBreakdown = true;
      if (typeof c.monthKey === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(c.monthKey.trim())) {
        cards.monthKey = c.monthKey.trim();
      }
      if (options.isOwner && c.bankSnapshot === true) cards.bankSnapshot = true;
      if (
        options.isOwner &&
        typeof c.bankSnapshotFocus === 'string' &&
        VALID_BANK_FOCUS.has(c.bankSnapshotFocus as BankSnapshotFocus)
      ) {
        cards.bankSnapshotFocus = c.bankSnapshotFocus as BankSnapshotFocus;
      }
      if (isValidAgentNavRoute(c.navigateRoute, options.isOwner)) {
        cards.navigateRoute = c.navigateRoute;
      }
    }
    return { mode: 'final', message, cards };
  }

  // Legacy single-turn JSON schema ({ intent, message, ... })
  return { mode: 'legacy', rawText };
}

function truncateValueForJson(value: unknown, arrayCap: number, strCap: number): unknown {
  if (typeof value === 'string') {
    return value.length > strCap ? `${value.slice(0, strCap)}…` : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    const sliced = value.slice(0, arrayCap).map((item) => truncateValueForJson(item, Math.max(2, Math.floor(arrayCap / 2)), strCap));
    return sliced;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      if (Array.isArray(v) && v.length > arrayCap) {
        out[k] = truncateValueForJson(v, arrayCap, strCap);
        out[`${k}Truncated`] = v.length - arrayCap;
      } else {
        out[k] = truncateValueForJson(v, arrayCap, strCap);
      }
    }
    return out;
  }
  return undefined;
}

/**
 * Serialize a tool observation into valid JSON guaranteed to be `<= maxChars` (default 1,850 chars)
 * so every history entry survives the live `prumo-ai-chat` 2,000-char sanitizer cleanly.
 */
export function compactToolResultForHistory(
  tool: AgentToolName,
  result: unknown,
  maxChars = MAX_AGENT_HISTORY_ENTRY_CHARS,
): string {
  const safeMax = Math.max(120, Math.floor(maxChars));
  const basePayload = { tool, result };
  const raw = JSON.stringify(basePayload);
  if (raw.length <= safeMax) return raw;

  const caps: Array<[number, number]> = [
    [15, 120],
    [10, 90],
    [6, 70],
    [4, 55],
    [2, 40],
    [1, 28],
    [0, 24],
  ];
  for (const [arrCap, strCap] of caps) {
    const trimmed = JSON.stringify({
      tool,
      truncated: true,
      result: truncateValueForJson(result, arrCap, strCap),
    });
    if (trimmed.length <= safeMax) {
      return trimmed;
    }
  }

  return JSON.stringify({
    tool,
    truncated: true,
    summary: 'Output omitted to fit limit',
  }).slice(0, safeMax);
}

/**
 * Match high-confidence PT-BR / EN agentic commands so offline mode (or fallback turns)
 * can still execute real tools directly inside the app.
 */
export function matchOfflineAgenticCalls(
  message: string,
  options: { isOwner: boolean },
): AgentToolCall[] {
  const norm = (message || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  if (!norm) return [];

  // 1. Pluggy align parity (owner only)
  if (
    options.isOwner &&
    /\b(?:alinhar|alinha|corrigir|corrige|reconciliar)\b/.test(norm) &&
    /\b(?:paridade|pluggy|open finance|bancos|saldo inicial)\b/.test(norm)
  ) {
    return [{ tool: 'pluggy_align_parity', args: {} }];
  }

  // 2. Pluggy live sync & import (owner only)
  if (
    options.isOwner &&
    /\b(?:puxar|puxa|sincronizar|sincroniza|importar|importa|atualizar|atualiza|buscar|busca|sync|pull|fetch)\b/.test(norm) &&
    /\b(?:pluggy|open finance|bancos?|extrato|contas? bancarias?)\b/.test(norm)
  ) {
    const daysMatch = norm.match(/\b(\d{1,3})\s*(?:dias?|days?)\b/);
    const rangeDays = daysMatch ? Math.max(7, Math.min(365, Number(daysMatch[1]))) : 30;
    return [{ tool: 'pluggy_sync_and_import', args: { rangeDays, includePending: true } }];
  }

  // 3. Clean noisy Pix/bank descriptions
  if (
    /\b(?:limpar|limpa|clean|corrigir|corrige|arrumar|arruma|normalizar|normaliza)\b/.test(norm) &&
    /\b(?:pix|descricoes?|nomes?|beneficiarios?|boilerplate|bancos?|descriptions?)\b/.test(norm)
  ) {
    return [{ tool: 'clean_descriptions', args: {} }];
  }

  // 4. Scan recurring bills
  if (
    /\b(?:detectar|detecta|escanear|escaneia|verificar|verifica|encontrar|encontra|achar|acha|listar|lista|scan|find|check)\b/.test(norm) &&
    /\b(?:recorrentes?|assinaturas?|contas? fixas?|recurring|subscriptions?)\b/.test(norm)
  ) {
    return [{ tool: 'scan_recurring_bills', args: {} }];
  }

  // 5. Detect duplicates
  if (
    /\b(?:duplicad[ao]s?|duplicat(?:e|es)|repetid[ao]s?)\b/.test(norm)
  ) {
    return [{ tool: 'detect_duplicates', args: {} }];
  }

  // 6. Sync cloud now
  if (
    /\b(?:sincronizar|sincroniza|sync)\b/.test(norm) &&
    /\b(?:nuvem|cloud|supabase|agora|now|tudo)\b/.test(norm)
  ) {
    return [{ tool: 'sync_cloud_now', args: {} }];
  }

  // 6b. Onboarding / initial setup status
  if (
    /\b(?:configuracao inicial|setup inicial|initial setup|onboarding|comecar do zero|configurar o app|configurar prumo|primeiros passos)\b/.test(
      norm,
    )
  ) {
    return [{ tool: 'get_onboarding_status', args: {} }];
  }

  // 7. Navigate commands
  if (/^(?:abrir|abre|ir para|vai para|mostrar|mostra|open|go to|show)\s+/.test(norm)) {
    const routeRules: Array<[RegExp, AgentNavRoute]> = [
      [/\b(?:pluggy|open finance)\b/, '/pluggy'],
      [/\b(?:investimentos?|carteira|portfolio)\b/, '/pluggy-portfolio'],
      [/\b(?:recorrentes?|assinaturas?|recurring)\b/, '/recurring'],
      [/\b(?:cartoes?|cartao|cards?|credit cards?)\b/, '/credit-cards'],
      [/\b(?:transacoes?|extrato|lancamentos?|transactions?)\b/, '/transactions'],
      [/\b(?:tags?|categorias?|categories?)\b/, '/tags'],
      [/\b(?:performance|totais|resumo|totals?)\b/, '/performance'],
      [/\b(?:horizonte|projecao|horizon)\b/, '/horizonte'],
      [/\b(?:relatorio anual|anual|annual)\b/, '/annual-report'],
      [/\b(?:menu|configuracoes?|settings?)\b/, '/menu'],
      [/\b(?:adicionar|novo lancamento|add)\b/, '/add'],
      [/\b(?:inicio|home|saldos?)\b/, '/'],
    ];
    for (const [re, route] of routeRules) {
      if (re.test(norm) && isValidAgentNavRoute(route, options.isOwner)) {
        return [{ tool: 'navigate_to_screen', args: { route } }];
      }
    }
  }

  return [];
}

/**
 * Return a short human-readable localized label for a tool call step (shown during execution).
 */
export function getAgentToolStepLabel(tool: AgentToolName, language: 'pt' | 'en'): string {
  const pt: Record<AgentToolName, string> = {
    list_entities: 'Consultando tags, cartões e metas…',
    search_transactions: 'Buscando transações…',
    get_financial_overview: 'Calculando resumo financeiro…',
    scan_recurring_bills: 'Analisando contas recorrentes…',
    detect_duplicates: 'Procurando duplicadas…',
    create_transactions: 'Criando lançamentos…',
    update_transactions: 'Atualizando transações…',
    clean_descriptions: 'Limpando nomes de Pix e bancos…',
    confirm_bill_paid: 'Atualizando status da conta…',
    delete_transactions: 'Preparando confirmação de exclusão…',
    manage_tag: 'Gerenciando tags…',
    manage_tag_keyword: 'Gerenciando palavras-chave…',
    manage_credit_card: 'Gerenciando cartões…',
    manage_savings_goal: 'Gerenciando metas…',
    manage_budget: 'Gerenciando orçamentos…',
    pluggy_get_overview: 'Consultando bancos na Pluggy…',
    pluggy_sync_and_import: 'Sincronizando Pluggy e importando…',
    pluggy_align_parity: 'Alinhando paridade bancária…',
    get_onboarding_status: 'Verificando configuração inicial…',
    complete_initial_setup: 'Aplicando configuração inicial…',
    change_settings: 'Alterando configurações…',
    sync_cloud_now: 'Sincronizando com a nuvem…',
    navigate_to_screen: 'Preparando atalho de tela…',
  };
  const en: Record<AgentToolName, string> = {
    list_entities: 'Checking tags, cards, and goals…',
    search_transactions: 'Searching transactions…',
    get_financial_overview: 'Computing financial overview…',
    scan_recurring_bills: 'Scanning recurring bills…',
    detect_duplicates: 'Checking for duplicates…',
    create_transactions: 'Creating transactions…',
    update_transactions: 'Updating transactions…',
    clean_descriptions: 'Cleaning Pix & bank names…',
    confirm_bill_paid: 'Updating bill payment status…',
    delete_transactions: 'Preparing delete confirmation…',
    manage_tag: 'Managing tags…',
    manage_tag_keyword: 'Managing tag keywords…',
    manage_credit_card: 'Managing credit cards…',
    manage_savings_goal: 'Managing savings goals…',
    manage_budget: 'Managing budgets…',
    pluggy_get_overview: 'Reading Pluggy balances…',
    pluggy_sync_and_import: 'Syncing Pluggy and importing…',
    pluggy_align_parity: 'Aligning bank parity…',
    get_onboarding_status: 'Checking initial setup status…',
    complete_initial_setup: 'Applying initial setup…',
    change_settings: 'Updating settings…',
    sync_cloud_now: 'Syncing with cloud…',
    navigate_to_screen: 'Preparing screen shortcut…',
  };
  return (language === 'en' ? en : pt)[tool] ?? (language === 'en' ? 'Working…' : 'Processando…');
}
