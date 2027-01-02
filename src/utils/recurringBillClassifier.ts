import type { Transaction } from '../db/db';
import { getDateKey } from './dateKey';
import { normalizeSubscriptionDescription } from './subscriptionDetector';

export type RecurringBillCategory =
  | 'water'
  | 'electricity'
  | 'gas'
  | 'telecom'
  | 'housing'
  | 'health'
  | 'subscription'
  | 'recurring_other';

export interface RecurringBillMatch {
  category: RecurringBillCategory;
  merchantKey: string;
  label: string;
  isVariableUtility: boolean;
  confidence: 'high' | 'medium';
}

export interface DetectedRecurringBillSummary {
  merchantKey: string;
  label: string;
  category: RecurringBillCategory;
  averageAmount: number;
  latestAmount: number;
  latestDateYmd: string;
  occurrenceCount: number;
  distinctMonths: number;
  alreadyRecurring: boolean;
  latestTxId: string | null;
  type: 'expense' | 'credit';
}

interface KnownBillRule {
  category: RecurringBillCategory;
  isVariableUtility: boolean;
  pattern: RegExp;
}

const KNOWN_RECURRING_RULES: readonly KnownBillRule[] = [
  // Water utilities (Brazil)
  {
    category: 'water',
    isVariableUtility: true,
    pattern:
      /\b(?:sabesp|copasa|sanepar|cedae|aguas\s+do\s+rio|igua\s+saneamento|embasa|cagece|corsan|saneago|caesb|compesa|casan|cosanpa|caema|cesan|deso|caern|saae|dae\s+jundiai|conta\s+de\s+agua|agua\s+e\s+esgoto|saneamento)\b/,
  },
  // Electricity utilities (Brazil)
  {
    category: 'electricity',
    isVariableUtility: true,
    pattern:
      /\b(?:enel|cpfl|cemig|copel|light\s+servicos|light\s+s\s*a|neoenergia|elektro|coelba|celpe|cosern|equatorial|celesc|energisa|edp\s+sp|edp\s+es|edp\s+brasil|rge\s+sul|eletropaulo|conta\s+de\s+luz|energia\s+eletrica)\b/,
  },
  // Gas utilities (Brazil)
  {
    category: 'gas',
    isVariableUtility: true,
    pattern: /\b(?:comgas|naturgy|ceg\s+rio|gasmig|bahiagas|scgas|sulgas|conta\s+de\s+gas)\b/,
  },
  // Telecom & Internet (Brazil)
  {
    category: 'telecom',
    isVariableUtility: false,
    pattern:
      /\b(?:vivo\s+fibra|vivo\s+movel|telefonica\s+brasil|claro\s+net|claro\s+movel|claro\s+residencial|tim\s+celular|tim\s+live|oi\s+fibra|brisanet|desktop\s+sigmanet|algar\s+telecom|starlink|sky\s+brasil|vero\s+internet)\b/,
  },
  // Housing & Condo
  {
    category: 'housing',
    isVariableUtility: false,
    pattern: /\b(?:condominio|aluguel|quinto\s*andar|iptu|taxa\s+condominial)\b/,
  },
  // Health, Insurance & Gym
  {
    category: 'health',
    isVariableUtility: false,
    pattern:
      /\b(?:unimed|bradesco\s+saude|sulamerica|sul\s+america|amil\s+assistencia|hapvida|notredame|porto\s+seguro|azul\s+seguros|smart\s*fit|bluefit|wellhub|gympass|totalpass)\b/,
  },
  // Streaming, Cloud & SaaS subscriptions
  {
    category: 'subscription',
    isVariableUtility: false,
    pattern:
      /\b(?:netflix|spotify|disney\s*plus|disneyplus|hbo\s*max|amazon\s+prime|prime\s+video|apple\s+com\s+bill|icloud|google\s+one|youtube\s+premium|chatgpt|openai|claude\s+ai|anthropic|notion|dropbox|canva|adobe|microsoft\s+365|office\s+365|1password|globoplay|meli\s+mais|paramount|crunchyroll|audible|kindle\s+unlimited)\b/,
  },
];

// Single-word telecom/utility brand matches that need exact-token care
const SHORT_UTILITY_TOKENS: readonly { category: RecurringBillCategory; isVariableUtility: boolean; token: string }[] = [
  { category: 'water', isVariableUtility: true, token: 'sabesp' },
  { category: 'water', isVariableUtility: true, token: 'copasa' },
  { category: 'water', isVariableUtility: true, token: 'sanepar' },
  { category: 'water', isVariableUtility: true, token: 'cedae' },
  { category: 'electricity', isVariableUtility: true, token: 'enel' },
  { category: 'electricity', isVariableUtility: true, token: 'cpfl' },
  { category: 'electricity', isVariableUtility: true, token: 'cemig' },
  { category: 'electricity', isVariableUtility: true, token: 'copel' },
  { category: 'electricity', isVariableUtility: true, token: 'energisa' },
  { category: 'electricity', isVariableUtility: true, token: 'celesc' },
  { category: 'gas', isVariableUtility: true, token: 'comgas' },
  { category: 'telecom', isVariableUtility: false, token: 'vivo' },
  { category: 'telecom', isVariableUtility: false, token: 'claro' },
  { category: 'telecom', isVariableUtility: false, token: 'tim' },
  { category: 'telecom', isVariableUtility: false, token: 'starlink' },
];

function normalizeForMatch(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Classify a transaction description (and optional Pluggy category hint) against
 * known Brazilian utilities (water, electricity, gas), telecom, housing, health,
 * and subscription patterns.
 */
export function classifyRecurringBill(
  description: string,
  categoryHint?: string | null,
): RecurringBillMatch | null {
  const normDesc = normalizeForMatch(description);
  const normCat = normalizeForMatch(categoryHint);
  const merchantKey = normalizeSubscriptionDescription(description) || normDesc;
  if (!merchantKey) return null;

  for (const rule of KNOWN_RECURRING_RULES) {
    if (rule.pattern.test(normDesc)) {
      return {
        category: rule.category,
        merchantKey,
        label: (description || '').trim().slice(0, 80) || merchantKey,
        isVariableUtility: rule.isVariableUtility,
        confidence: 'high',
      };
    }
  }

  const tokens = normDesc.split(' ').filter(Boolean);
  for (const shortRule of SHORT_UTILITY_TOKENS) {
    if (tokens.includes(shortRule.token)) {
      return {
        category: shortRule.category,
        merchantKey,
        label: (description || '').trim().slice(0, 80) || merchantKey,
        isVariableUtility: shortRule.isVariableUtility,
        confidence: 'high',
      };
    }
  }

  if (
    normCat.includes('telecommunications') ||
    normCat.includes('internet') ||
    normCat.includes('mobile')
  ) {
    return {
      category: 'telecom',
      merchantKey,
      label: (description || '').trim().slice(0, 80) || merchantKey,
      isVariableUtility: false,
      confidence: 'medium',
    };
  }

  if (normCat.includes('utilities') || normCat.includes('water') || normCat.includes('electricity')) {
    const cat: RecurringBillCategory = normCat.includes('water')
      ? 'water'
      : normCat.includes('electricity')
        ? 'electricity'
        : 'recurring_other';
    return {
      category: cat,
      merchantKey,
      label: (description || '').trim().slice(0, 80) || merchantKey,
      isVariableUtility: true,
      confidence: 'medium',
    };
  }

  return null;
}

/**
 * Build a set of normalized merchant keys that already have an active recurring rule
 * in the user's local SQLite ledger so Pluggy imports never create duplicate recurring rules.
 */
export function buildExistingRecurringMerchantKeySet(
  existingTransactions: readonly Transaction[],
): Set<string> {
  const keys = new Set<string>();
  for (const tx of existingTransactions) {
    if (!tx.isRecurring || tx.deletedAt) continue;
    const key = normalizeSubscriptionDescription(tx.description || '');
    if (key) keys.add(key);
  }
  return keys;
}

export interface RecurringScanCandidateInput {
  id?: string | null;
  dateYmd: string;
  amount: number;
  description: string;
  type: Transaction['type'];
  categoryHint?: string | null;
  isInstallment?: boolean;
  isRecurring?: boolean;
}

/**
 * Detect recurring bills & utilities across a combined list of fetched Pluggy rows
 * and existing local transactions:
 * - Known utilities/subscriptions (water, electricity, gas, telecom, housing, health, SaaS)
 *   are detected immediately from >= 1 occurrence (even with variable amounts!).
 * - Custom/unknown recurring payments (e.g., private landlord, daycare, local gym) are
 *   detected when appearing across >= 2 distinct months with consistent amounts (<= 35% spread).
 */
export function detectSmartRecurringBills(
  candidates: readonly RecurringScanCandidateInput[],
  existingTransactions: readonly Transaction[],
): DetectedRecurringBillSummary[] {
  const activeRecurringKeys = buildExistingRecurringMerchantKeySet(existingTransactions);

  interface Bucket {
    merchantKey: string;
    label: string;
    category: RecurringBillCategory | null;
    isVariableUtility: boolean;
    entries: {
      id: string | null;
      dateYmd: string;
      monthKey: string;
      cents: number;
      type: 'expense' | 'credit';
    }[];
  }

  const buckets = new Map<string, Bucket>();

  const ingest = (row: RecurringScanCandidateInput) => {
    if (row.type === 'income' || row.type === 'savings') return;
    if (row.isInstallment) return;
    if (!Number.isFinite(row.amount) || row.amount <= 0) return;
    const dateYmd = row.dateYmd.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateYmd)) return;

    const match = classifyRecurringBill(row.description, row.categoryHint);
    const merchantKey = match?.merchantKey ?? normalizeSubscriptionDescription(row.description);
    if (!merchantKey || merchantKey.length < 3) return;

    const cents = Math.round(row.amount * 100);
    const monthKey = dateYmd.slice(0, 7);
    const normalizedType: 'expense' | 'credit' = row.type === 'credit' ? 'credit' : 'expense';

    let bucket = buckets.get(merchantKey);
    if (!bucket) {
      bucket = {
        merchantKey,
        label: match?.label ?? row.description.trim().slice(0, 80),
        category: match?.category ?? null,
        isVariableUtility: match?.isVariableUtility ?? false,
        entries: [],
      };
      buckets.set(merchantKey, bucket);
    } else if (match && !bucket.category) {
      bucket.category = match.category;
      bucket.isVariableUtility = match.isVariableUtility;
    }

    // Deduplicate identical date + cents within the same bucket
    const dup = bucket.entries.some((e) => e.dateYmd === dateYmd && e.cents === cents);
    if (!dup) {
      bucket.entries.push({
        id: row.id ?? null,
        dateYmd,
        monthKey,
        cents,
        type: normalizedType,
      });
    }
  };

  for (const tx of existingTransactions) {
    if (tx.deletedAt) continue;
    ingest({
      id: tx.id,
      dateYmd: getDateKey(tx.date),
      amount: tx.amount,
      description: tx.description || '',
      type: tx.type,
      isInstallment: Boolean(tx.installmentGroupId || (tx.installmentTotal && tx.installmentTotal > 1)),
      isRecurring: tx.isRecurring,
    });
  }

  for (const row of candidates) {
    ingest(row);
  }

  const out: DetectedRecurringBillSummary[] = [];

  for (const bucket of buckets.values()) {
    if (bucket.entries.length === 0) continue;
    const distinctMonths = new Set(bucket.entries.map((e) => e.monthKey)).size;

    const isKnownBill = bucket.category !== null;
    if (!isKnownBill) {
      if (distinctMonths < 2) continue;
      // Verify custom recurring payments have reasonably consistent monthly amounts (<= 35% spread)
      const centsList = bucket.entries.map((e) => e.cents);
      const minC = Math.min(...centsList);
      const maxC = Math.max(...centsList);
      const avgC = centsList.reduce((sum, c) => sum + c, 0) / centsList.length;
      if (avgC <= 0 || (maxC - minC) / avgC > 0.35) continue;
    }

    bucket.entries.sort((a, b) => b.dateYmd.localeCompare(a.dateYmd));
    const latest = bucket.entries[0];
    const totalCents = bucket.entries.reduce((sum, e) => sum + e.cents, 0);
    const avgCents = Math.round(totalCents / bucket.entries.length);

    out.push({
      merchantKey: bucket.merchantKey,
      label: bucket.label,
      category: bucket.category ?? 'recurring_other',
      averageAmount: avgCents / 100,
      latestAmount: latest.cents / 100,
      latestDateYmd: latest.dateYmd,
      occurrenceCount: bucket.entries.length,
      distinctMonths,
      alreadyRecurring: activeRecurringKeys.has(bucket.merchantKey),
      latestTxId: latest.id,
      type: latest.type,
    });
  }

  // Sort: unflagged bills first, then highest monthly amount
  out.sort((a, b) => {
    if (a.alreadyRecurring !== b.alreadyRecurring) {
      return a.alreadyRecurring ? 1 : -1;
    }
    return b.averageAmount - a.averageAmount;
  });

  return out;
}
