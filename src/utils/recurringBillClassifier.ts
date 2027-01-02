import { addMonths, differenceInCalendarMonths } from 'date-fns';
import type { Transaction } from '../db/db';
import { getDateKey, parseDateKey, toDateKey } from './dateKey';
import { normalizeSubscriptionDescription } from './subscriptionDetector';
import { cleanTransactionDescription } from './transactionDescription';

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
  typicalDayOfMonth: number;
  nextExpectedDateYmd: string;
  occurrenceCount: number;
  distinctMonths: number;
  alreadyRecurring: boolean;
  activeRecurringTxId: string | null;
  latestTxId: string | null;
  type: 'expense' | 'daily' | 'credit';
  isVariableAmount: boolean;
  confidence: 'high' | 'medium';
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

export interface DetectSmartRecurringOptions {
  dismissedKeys?: Iterable<string>;
}

interface KnownBillRule {
  category: RecurringBillCategory;
  canonicalKey: string;
  isVariableUtility: boolean;
  pattern: RegExp;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const KNOWN_RECURRING_RULES: readonly KnownBillRule[] = [
  // Water utilities (Brazil)
  { category: 'water', canonicalKey: 'sabesp', isVariableUtility: true, pattern: /\bsabesp\b/ },
  { category: 'water', canonicalKey: 'copasa', isVariableUtility: true, pattern: /\bcopasa\b/ },
  { category: 'water', canonicalKey: 'sanepar', isVariableUtility: true, pattern: /\bsanepar\b/ },
  { category: 'water', canonicalKey: 'cedae', isVariableUtility: true, pattern: /\bcedae\b/ },
  { category: 'water', canonicalKey: 'aguas_do_rio', isVariableUtility: true, pattern: /\baguas\s+do\s+rio\b/ },
  { category: 'water', canonicalKey: 'igua_saneamento', isVariableUtility: true, pattern: /\bigua\s+saneamento\b/ },
  { category: 'water', canonicalKey: 'brk_ambiental', isVariableUtility: true, pattern: /\bbrk\s+ambiental\b/ },
  { category: 'water', canonicalKey: 'aegea', isVariableUtility: true, pattern: /\baegea\b/ },
  { category: 'water', canonicalKey: 'embasa', isVariableUtility: true, pattern: /\bembasa\b/ },
  { category: 'water', canonicalKey: 'cagece', isVariableUtility: true, pattern: /\bcagece\b/ },
  { category: 'water', canonicalKey: 'corsan', isVariableUtility: true, pattern: /\bcorsan\b/ },
  { category: 'water', canonicalKey: 'saneago', isVariableUtility: true, pattern: /\bsaneago\b/ },
  { category: 'water', canonicalKey: 'caesb', isVariableUtility: true, pattern: /\bcaesb\b/ },
  { category: 'water', canonicalKey: 'compesa', isVariableUtility: true, pattern: /\bcompesa\b/ },
  { category: 'water', canonicalKey: 'casan', isVariableUtility: true, pattern: /\bcasan\b/ },
  { category: 'water', canonicalKey: 'cosanpa', isVariableUtility: true, pattern: /\bcosanpa\b/ },
  { category: 'water', canonicalKey: 'caema', isVariableUtility: true, pattern: /\bcaema\b/ },
  { category: 'water', canonicalKey: 'cesan', isVariableUtility: true, pattern: /\bcesan\b/ },
  { category: 'water', canonicalKey: 'deso', isVariableUtility: true, pattern: /\bdeso\b/ },
  { category: 'water', canonicalKey: 'caern', isVariableUtility: true, pattern: /\bcaern\b/ },
  { category: 'water', canonicalKey: 'saae', isVariableUtility: true, pattern: /\bsaae\b/ },
  { category: 'water', canonicalKey: 'dae', isVariableUtility: true, pattern: /\bdae(?:\s+jundiai)?\b/ },
  { category: 'water', canonicalKey: 'dmae', isVariableUtility: true, pattern: /\bdmae\b/ },
  { category: 'water', canonicalKey: 'sanasa', isVariableUtility: true, pattern: /\bsanasa\b/ },
  { category: 'water', canonicalKey: 'semae', isVariableUtility: true, pattern: /\bsemae\b/ },
  { category: 'water', canonicalKey: 'samae', isVariableUtility: true, pattern: /\bsamae\b/ },
  { category: 'water', canonicalKey: 'conta_de_agua', isVariableUtility: true, pattern: /\b(?:conta\s+de\s+agua|agua\s+e\s+esgoto|saneamento)\b/ },

  // Electricity utilities (Brazil)
  { category: 'electricity', canonicalKey: 'enel', isVariableUtility: true, pattern: /\benel\b/ },
  { category: 'electricity', canonicalKey: 'cpfl', isVariableUtility: true, pattern: /\bcpfl\b/ },
  { category: 'electricity', canonicalKey: 'cemig', isVariableUtility: true, pattern: /\bcemig\b/ },
  { category: 'electricity', canonicalKey: 'copel', isVariableUtility: true, pattern: /\bcopel\b/ },
  { category: 'electricity', canonicalKey: 'light', isVariableUtility: true, pattern: /\blight\s+(?:servicos|s\s*a)\b/ },
  { category: 'electricity', canonicalKey: 'neoenergia', isVariableUtility: true, pattern: /\bneoenergia\b/ },
  { category: 'electricity', canonicalKey: 'elektro', isVariableUtility: true, pattern: /\belektro\b/ },
  { category: 'electricity', canonicalKey: 'coelba', isVariableUtility: true, pattern: /\bcoelba\b/ },
  { category: 'electricity', canonicalKey: 'celpe', isVariableUtility: true, pattern: /\bcelpe\b/ },
  { category: 'electricity', canonicalKey: 'cosern', isVariableUtility: true, pattern: /\bcosern\b/ },
  { category: 'electricity', canonicalKey: 'equatorial', isVariableUtility: true, pattern: /\bequatorial\b/ },
  { category: 'electricity', canonicalKey: 'celesc', isVariableUtility: true, pattern: /\bcelesc\b/ },
  { category: 'electricity', canonicalKey: 'energisa', isVariableUtility: true, pattern: /\benergisa\b/ },
  { category: 'electricity', canonicalKey: 'edp', isVariableUtility: true, pattern: /\bedp\s+(?:sp|es|brasil)\b/ },
  { category: 'electricity', canonicalKey: 'rge_sul', isVariableUtility: true, pattern: /\brge\s+sul\b/ },
  { category: 'electricity', canonicalKey: 'eletropaulo', isVariableUtility: true, pattern: /\beletropaulo\b/ },
  { category: 'electricity', canonicalKey: 'cea', isVariableUtility: true, pattern: /\bcea\b/ },
  { category: 'electricity', canonicalKey: 'ceee', isVariableUtility: true, pattern: /\bceee\b/ },
  { category: 'electricity', canonicalKey: 'conta_de_luz', isVariableUtility: true, pattern: /\b(?:conta\s+de\s+luz|energia\s+eletrica)\b/ },

  // Gas utilities (Brazil)
  { category: 'gas', canonicalKey: 'comgas', isVariableUtility: true, pattern: /\bcomgas\b/ },
  { category: 'gas', canonicalKey: 'naturgy', isVariableUtility: true, pattern: /\bnaturgy\b/ },
  { category: 'gas', canonicalKey: 'ceg_rio', isVariableUtility: true, pattern: /\bceg\s+rio\b/ },
  { category: 'gas', canonicalKey: 'gasmig', isVariableUtility: true, pattern: /\bgasmig\b/ },
  { category: 'gas', canonicalKey: 'bahiagas', isVariableUtility: true, pattern: /\bbahiagas\b/ },
  { category: 'gas', canonicalKey: 'scgas', isVariableUtility: true, pattern: /\bscgas\b/ },
  { category: 'gas', canonicalKey: 'sulgas', isVariableUtility: true, pattern: /\bsulgas\b/ },
  { category: 'gas', canonicalKey: 'copergas', isVariableUtility: true, pattern: /\bcopergas\b/ },
  { category: 'gas', canonicalKey: 'conta_de_gas', isVariableUtility: true, pattern: /\b(?:conta\s+de\s+gas|gas\s+encanado)\b/ },

  // Telecom & Internet (Brazil)
  { category: 'telecom', canonicalKey: 'vivo', isVariableUtility: false, pattern: /\b(?:vivo\s+fibra|vivo\s+movel|telefonica\s+brasil|vivo)\b/ },
  { category: 'telecom', canonicalKey: 'claro', isVariableUtility: false, pattern: /\b(?:claro\s+net|claro\s+movel|claro\s+residencial|claro)\b/ },
  { category: 'telecom', canonicalKey: 'tim', isVariableUtility: false, pattern: /\b(?:tim\s+celular|tim\s+live|tim)\b/ },
  { category: 'telecom', canonicalKey: 'oi_fibra', isVariableUtility: false, pattern: /\boi\s+fibra\b/ },
  { category: 'telecom', canonicalKey: 'starlink', isVariableUtility: false, pattern: /\bstarlink\b/ },
  { category: 'telecom', canonicalKey: 'sky_brasil', isVariableUtility: false, pattern: /\bsky\s+brasil\b/ },
  { category: 'telecom', canonicalKey: 'brisanet', isVariableUtility: false, pattern: /\bbrisanet\b/ },
  { category: 'telecom', canonicalKey: 'desktop', isVariableUtility: false, pattern: /\bdesktop(?:\s+sigmanet)?\b/ },
  { category: 'telecom', canonicalKey: 'algar_telecom', isVariableUtility: false, pattern: /\balgar\s+telecom\b/ },
  { category: 'telecom', canonicalKey: 'vero_internet', isVariableUtility: false, pattern: /\bvero\s+internet\b/ },
  { category: 'telecom', canonicalKey: 'internet_fibra', isVariableUtility: false, pattern: /\binternet\s+fibra\b/ },

  // Housing & Condo
  { category: 'housing', canonicalKey: 'condominio', isVariableUtility: false, pattern: /\b(?:taxa\s+condominial|condominio)\b/ },
  { category: 'housing', canonicalKey: 'quintoandar', isVariableUtility: false, pattern: /\bquinto\s*andar\b/ },
  { category: 'housing', canonicalKey: 'aluguel', isVariableUtility: false, pattern: /\baluguel\b/ },
  { category: 'housing', canonicalKey: 'iptu', isVariableUtility: false, pattern: /\biptu\b/ },
  { category: 'housing', canonicalKey: 'lello', isVariableUtility: false, pattern: /\blello\b/ },
  { category: 'housing', canonicalKey: 'loft', isVariableUtility: false, pattern: /\bloft\b/ },

  // Health, Insurance & Gym
  { category: 'health', canonicalKey: 'unimed', isVariableUtility: false, pattern: /\bunimed\b/ },
  { category: 'health', canonicalKey: 'bradesco_saude', isVariableUtility: false, pattern: /\bbradesco\s+saude\b/ },
  { category: 'health', canonicalKey: 'sulamerica', isVariableUtility: false, pattern: /\b(?:sulamerica|sul\s+america)\b/ },
  { category: 'health', canonicalKey: 'amil', isVariableUtility: false, pattern: /\bamil\b/ },
  { category: 'health', canonicalKey: 'hapvida', isVariableUtility: false, pattern: /\bhapvida\b/ },
  { category: 'health', canonicalKey: 'notredame', isVariableUtility: false, pattern: /\bnotredame\b/ },
  { category: 'health', canonicalKey: 'porto_seguro', isVariableUtility: false, pattern: /\bporto\s+seguro\b/ },
  { category: 'health', canonicalKey: 'azul_seguros', isVariableUtility: false, pattern: /\bazul\s+seguros\b/ },
  { category: 'health', canonicalKey: 'smart_fit', isVariableUtility: false, pattern: /\bsmart\s*fit\b/ },
  { category: 'health', canonicalKey: 'bluefit', isVariableUtility: false, pattern: /\bbluefit\b/ },
  { category: 'health', canonicalKey: 'wellhub', isVariableUtility: false, pattern: /\bwellhub\b/ },
  { category: 'health', canonicalKey: 'gympass', isVariableUtility: false, pattern: /\bgympass\b/ },
  { category: 'health', canonicalKey: 'totalpass', isVariableUtility: false, pattern: /\btotalpass\b/ },

  // Subscriptions, Cloud, SaaS & Tolls
  { category: 'subscription', canonicalKey: 'netflix', isVariableUtility: false, pattern: /\bnetflix\b/ },
  { category: 'subscription', canonicalKey: 'spotify', isVariableUtility: false, pattern: /\bspotify\b/ },
  { category: 'subscription', canonicalKey: 'disney', isVariableUtility: false, pattern: /\bdisney(?:\s*plus)?\b/ },
  { category: 'subscription', canonicalKey: 'hbo_max', isVariableUtility: false, pattern: /\bhbo\s*max\b/ },
  { category: 'subscription', canonicalKey: 'amazon_prime', isVariableUtility: false, pattern: /\b(?:amazon\s*prime\s*br|amazon\s+prime|prime\s+video)\b/ },
  { category: 'subscription', canonicalKey: 'apple_bill', isVariableUtility: false, pattern: /\bapple\s+com\s+bill\b/ },
  { category: 'subscription', canonicalKey: 'icloud', isVariableUtility: false, pattern: /\bicloud\b/ },
  { category: 'subscription', canonicalKey: 'google_one', isVariableUtility: false, pattern: /\bgoogle\s+one\b/ },
  { category: 'subscription', canonicalKey: 'qobuz', isVariableUtility: false, pattern: /\bqobuz\b/ },
  { category: 'subscription', canonicalKey: 'youtube_premium', isVariableUtility: false, pattern: /\byoutube\s+premium\b/ },
  { category: 'subscription', canonicalKey: 'chatgpt', isVariableUtility: false, pattern: /\bchatgpt\b/ },
  { category: 'subscription', canonicalKey: 'openai', isVariableUtility: false, pattern: /\bopenai\b/ },
  { category: 'subscription', canonicalKey: 'claude', isVariableUtility: false, pattern: /\bclaude\b/ },
  { category: 'subscription', canonicalKey: 'anthropic', isVariableUtility: false, pattern: /\banthropic\b/ },
  { category: 'subscription', canonicalKey: 'github', isVariableUtility: false, pattern: /\bgithub\b/ },
  { category: 'subscription', canonicalKey: 'cursor', isVariableUtility: false, pattern: /\bcursor\b/ },
  { category: 'subscription', canonicalKey: 'notion', isVariableUtility: false, pattern: /\bnotion\b/ },
  { category: 'subscription', canonicalKey: 'dropbox', isVariableUtility: false, pattern: /\bdropbox\b/ },
  { category: 'subscription', canonicalKey: 'canva', isVariableUtility: false, pattern: /\bcanva\b/ },
  { category: 'subscription', canonicalKey: 'adobe', isVariableUtility: false, pattern: /\badobe\b/ },
  { category: 'subscription', canonicalKey: 'microsoft_365', isVariableUtility: false, pattern: /\b(?:microsoft|office)\s+365\b/ },
  { category: 'subscription', canonicalKey: '1password', isVariableUtility: false, pattern: /\b1password\b/ },
  { category: 'subscription', canonicalKey: 'globoplay', isVariableUtility: false, pattern: /\bgloboplay\b/ },
  { category: 'subscription', canonicalKey: 'meli_mais', isVariableUtility: false, pattern: /\bmeli\s*(?:mais|\+)\b|\bmelimais\b/ },
  { category: 'subscription', canonicalKey: 'uber_one', isVariableUtility: false, pattern: /\buber\s*\*?\s*one\b/ },
  { category: 'subscription', canonicalKey: 'ifood_club', isVariableUtility: false, pattern: /\bifood\s+club\b/ },
  { category: 'subscription', canonicalKey: 'paramount', isVariableUtility: false, pattern: /\bparamount\b/ },
  { category: 'subscription', canonicalKey: 'crunchyroll', isVariableUtility: false, pattern: /\bcrunchyroll\b/ },
  { category: 'subscription', canonicalKey: 'audible', isVariableUtility: false, pattern: /\baudible\b/ },
  { category: 'subscription', canonicalKey: 'kindle_unlimited', isVariableUtility: false, pattern: /\bkindle\s+unlimited\b/ },
  { category: 'subscription', canonicalKey: 'sem_parar', isVariableUtility: false, pattern: /\bsem\s+parar\b/ },
  { category: 'subscription', canonicalKey: 'conectcar', isVariableUtility: false, pattern: /\bconectcar\b/ },
  { category: 'subscription', canonicalKey: 'veloe', isVariableUtility: false, pattern: /\bveloe\b/ },
  { category: 'subscription', canonicalKey: 'taggy', isVariableUtility: false, pattern: /\btaggy\b/ },
];

const NON_RECURRING_EXCLUSION_REGEX =
  /\b(?:iof|juros|encargos?|multa|tarifa|cheque\s+especial|estorno|reembolso|devolucao|aplicacao\s+rdb|resgate\s+rdb|dinheiro\s+reservado|dinheiro\s+retirado|atacadao|assai|carrefour|supermercado|hipermercado|mercado\s+extra|mercearia|emporio|padaria|acougue|hortifruti|farmacia|drogaria|drogasil|droga\s+raia|cinemark|cinepolis|kinoplex|autopass|bilhete\s+unico|metro\s+sp|cptm|uber|99app|99pop|ifood|rappi|posto\s+(?:shell|ipiranga|petrobras|br)|shell\s+box)\b/;

function stripBrazilianPaymentBoilerplate(raw: string): string {
  let out = raw.trimStart();
  const prefixPatterns = [
    /^(?:transferencia\s+(?:enviada|recebida)\s+pelo\s+pix|reembolso\s+recebido\s+pelo\s+pix|compra\s+no\s+debito|pagamento\s+de\s+boleto(?:\s+efetuado)?)\s*\|\s*/i,
    /^(?:pagseguro|paypal|pag|mp|pg|pix)\s*\*\s*/i,
    /^deb(?:ito)?\.?\s*aut(?:omatico)?\.?\s*[-:]?\s*/i,
    /^pag(?:to|amento)?\.?\s*(?:de\s+)?(?:boleto|conta|eletronico|titulo)\.?\s*[-:]?\s*/i,
    /^convenio\.?\s*[-:]?\s*/i,
    /^pix\s+(?:enviado|recebido|devolvido|qr\s*code|transf(?:erencia)?)\.?\s*[-:]?\s*/i,
  ];
  while (true) {
    let changed = false;
    for (const pat of prefixPatterns) {
      const next = out.replace(pat, '').trimStart();
      if (next !== out) {
        out = next;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return out.trim() || raw.trim();
}

function normalizeForMatch(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  const stripped = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const withoutBoilerplate = stripBrazilianPaymentBoilerplate(stripped);
  return withoutBoilerplate
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function buildCleanLabel(raw: string, fallback: string): string {
  const cleaned = cleanTransactionDescription(raw || '');
  const trimmed = cleaned.trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, 80);
}

/**
 * Classify a transaction description (and optional Pluggy category hint) against
 * known Brazilian utilities (water, electricity, gas), telecom, housing, health,
 * and subscription/toll patterns.
 */
export function classifyRecurringBill(
  description: string,
  categoryHint?: string | null,
): RecurringBillMatch | null {
  const normDesc = normalizeForMatch(description);
  const normCat = normalizeForMatch(categoryHint);
  const baseKey = normalizeSubscriptionDescription(stripBrazilianPaymentBoilerplate(description || '')) || normDesc;
  if (!baseKey) return null;

  for (const rule of KNOWN_RECURRING_RULES) {
    if (rule.pattern.test(normDesc)) {
      return {
        category: rule.category,
        merchantKey: rule.canonicalKey,
        label: buildCleanLabel(description, rule.canonicalKey),
        isVariableUtility: rule.isVariableUtility,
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
      merchantKey: baseKey,
      label: buildCleanLabel(description, baseKey),
      isVariableUtility: false,
      confidence: 'medium',
    };
  }

  if (
    normCat.includes('utilities') ||
    normCat.includes('water') ||
    normCat.includes('electricity') ||
    normCat.includes('gas')
  ) {
    const cat: RecurringBillCategory = normCat.includes('water')
      ? 'water'
      : normCat.includes('electricity')
        ? 'electricity'
        : normCat.includes('gas')
          ? 'gas'
          : 'recurring_other';
    return {
      category: cat,
      merchantKey: baseKey,
      label: buildCleanLabel(description, baseKey),
      isVariableUtility: true,
      confidence: 'medium',
    };
  }

  return null;
}

/**
 * Resolve a stable canonical merchant key for recurring bill matching.
 * Known utilities collapse noisy bank descriptors (e.g., `DEB AUT SABESP 10/2026`
 * and `PAGTO BOLETO SABESP 11/2026`) into a single canonical key (`sabesp`).
 */
export function resolveRecurringMerchantKey(
  description: string,
  categoryHint?: string | null,
): string {
  const match = classifyRecurringBill(description, categoryHint);
  if (match) return match.merchantKey;
  const cleaned = stripBrazilianPaymentBoilerplate(
    (description || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase(),
  );
  // Also strip trailing MM/YYYY or MM/YY month references on custom bank bills
  const withoutMonthRef = cleaned.replace(/\b\d{2}\/\d{2,4}\b/g, ' ').trim();
  const key = normalizeSubscriptionDescription(withoutMonthRef);
  return FORBIDDEN_KEYS.has(key) ? '' : key;
}

function isVirtualOrDeletedTx(tx: Transaction): boolean {
  if (!tx || tx.deletedAt) return true;
  if (typeof tx.id !== 'string' || !tx.id) return true;
  if (tx.id.startsWith('virtual-') || tx.id.includes('__occ_')) return true;
  if ((tx as { isOccurrence?: boolean }).isOccurrence) return true;
  return false;
}

/**
 * Map canonical merchant key -> newest active recurring Transaction in local SQLite.
 */
export function buildExistingRecurringMap(
  existingTransactions: readonly Transaction[],
): Map<string, Transaction> {
  const map = new Map<string, Transaction>();
  for (const tx of existingTransactions) {
    if (isVirtualOrDeletedTx(tx) || !tx.isRecurring) continue;
    const key = resolveRecurringMerchantKey(tx.description || '');
    if (!key || FORBIDDEN_KEYS.has(key)) continue;
    const prev = map.get(key);
    if (!prev) {
      map.set(key, tx);
      continue;
    }
    const curDate = getDateKey(tx.date);
    const prevDate = getDateKey(prev.date);
    if (curDate > prevDate) {
      map.set(key, tx);
    }
  }
  return map;
}

/**
 * Build a set of canonical merchant keys that already have an active recurring rule
 * in the user's local SQLite ledger so imports never create duplicate recurring rules.
 */
export function buildExistingRecurringMerchantKeySet(
  existingTransactions: readonly Transaction[],
): Set<string> {
  return new Set(buildExistingRecurringMap(existingTransactions).keys());
}

/**
 * Compute how many monthly occurrences an existing active recurring rule should emit
 * so it stops cleanly right before `earliestNewDateYmd` (no double-counting, no lost months).
 * Returns `null` if no rollover cap is needed (same/earlier month or already capped earlier).
 */
export function computeRecurringRolloverCap(
  oldBaseDateYmd: string,
  earliestNewDateYmd: string,
  existingIndefinite: boolean | null | undefined,
  existingCount: number | null | undefined,
): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(oldBaseDateYmd) || !/^\d{4}-\d{2}-\d{2}$/.test(earliestNewDateYmd)) {
    return null;
  }
  const oldDate = parseDateKey(oldBaseDateYmd);
  const newDate = parseDateKey(earliestNewDateYmd);
  if (Number.isNaN(oldDate.getTime()) || Number.isNaN(newDate.getTime())) {
    return null;
  }

  const monthsElapsed = differenceInCalendarMonths(newDate, oldDate);
  if (monthsElapsed < 1) {
    return null;
  }

  if (existingIndefinite === false && typeof existingCount === 'number' && Number.isFinite(existingCount)) {
    const safeCount = Math.max(1, Math.floor(existingCount));
    if (safeCount <= monthsElapsed) {
      return null;
    }
  }

  return monthsElapsed;
}

function computeTypicalDayOfMonth(dateKeys: readonly string[]): number {
  const days = dateKeys
    .map((k) => Number(k.slice(8, 10)))
    .filter((d) => Number.isInteger(d) && d >= 1 && d <= 31)
    .sort((a, b) => a - b);
  if (days.length === 0) return 1;
  return days[Math.floor(days.length / 2)];
}

function computeNextExpectedDateYmd(latestDateYmd: string): string {
  const base = parseDateKey(latestDateYmd);
  if (Number.isNaN(base.getTime())) return latestDateYmd;
  return toDateKey(addMonths(base, 1));
}

function computeDaySpread(days: readonly number[]): number {
  if (days.length <= 1) return 0;
  // Compare both linear spread and wrap-around spread across month boundaries (e.g. 29 -> 2)
  const sorted = [...days].sort((a, b) => a - b);
  const linearSpread = sorted[sorted.length - 1] - sorted[0];
  let maxGap = 0;
  for (let i = 1; i < sorted.length; i += 1) {
    maxGap = Math.max(maxGap, sorted[i] - sorted[i - 1]);
  }
  const wrapGap = 31 - sorted[sorted.length - 1] + sorted[0];
  maxGap = Math.max(maxGap, wrapGap);
  const circularSpread = 31 - maxGap;
  return Math.min(linearSpread, circularSpread);
}

/**
 * Detect recurring bills and utilities across fetched bank candidates and existing
 * local transactions:
 * - Known utilities/subscriptions (water, electricity, gas, telecom, housing, health,
 *   SaaS, tolls) are detected from >= 1 occurrence, even with variable amounts.
 * - Custom/unknown recurring payments (e.g., private landlord, local gym, daycare) are
 *   detected from >= 2 distinct months when amounts stay within 35% spread OR the
 *   day-of-month cadence stays within 5 days and amounts stay within 60% spread.
 */
export function detectSmartRecurringBills(
  candidates: readonly RecurringScanCandidateInput[],
  existingTransactions: readonly Transaction[],
  options?: DetectSmartRecurringOptions,
): DetectedRecurringBillSummary[] {
  const activeRecurringMap = buildExistingRecurringMap(existingTransactions);
  const dismissedSet = new Set<string>();
  if (options?.dismissedKeys) {
    for (const raw of options.dismissedKeys) {
      if (typeof raw !== 'string') continue;
      const cleaned = raw.trim().toLowerCase();
      if (cleaned && !FORBIDDEN_KEYS.has(cleaned)) {
        dismissedSet.add(cleaned);
      }
    }
  }

  interface Bucket {
    merchantKey: string;
    label: string;
    category: RecurringBillCategory | null;
    isVariableUtility: boolean;
    confidence: 'high' | 'medium';
    entries: {
      id: string | null;
      dateYmd: string;
      monthKey: string;
      dayOfMonth: number;
      cents: number;
      type: 'expense' | 'daily' | 'credit';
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
    const merchantKey = match?.merchantKey ?? resolveRecurringMerchantKey(row.description, row.categoryHint);
    if (!merchantKey || merchantKey.length < 3 || FORBIDDEN_KEYS.has(merchantKey)) return;
    if (dismissedSet.has(merchantKey)) return;

    const cents = Math.round(row.amount * 100);
    if (!Number.isSafeInteger(cents) || cents <= 0) return;
    const monthKey = dateYmd.slice(0, 7);
    const dayOfMonth = Number(dateYmd.slice(8, 10));
    const normalizedType: 'expense' | 'daily' | 'credit' =
      row.type === 'credit' ? 'credit' : row.type === 'daily' ? 'daily' : 'expense';

    let bucket = buckets.get(merchantKey);
    if (!bucket) {
      bucket = {
        merchantKey,
        label: match?.label ?? buildCleanLabel(row.description, merchantKey),
        category: match?.category ?? null,
        isVariableUtility: match?.isVariableUtility ?? false,
        confidence: match?.confidence ?? 'medium',
        entries: [],
      };
      buckets.set(merchantKey, bucket);
    } else if (match && !bucket.category) {
      bucket.category = match.category;
      bucket.isVariableUtility = match.isVariableUtility;
      bucket.confidence = match.confidence;
    } else if (match && bucket.confidence === 'medium' && match.confidence === 'high') {
      bucket.category = match.category;
      bucket.isVariableUtility = match.isVariableUtility;
      bucket.confidence = 'high';
    }

    const dupIdx = bucket.entries.findIndex((e) => e.dateYmd === dateYmd && e.cents === cents);
    if (dupIdx === -1) {
      bucket.entries.push({
        id: row.id ?? null,
        dateYmd,
        monthKey,
        dayOfMonth,
        cents,
        type: normalizedType,
      });
    } else if (bucket.entries[dupIdx].id === null && row.id) {
      // Preserve local DB transaction id when both SQLite and batch preview carry the same bill
      bucket.entries[dupIdx].id = row.id;
    }
  };

  for (const tx of existingTransactions) {
    if (isVirtualOrDeletedTx(tx)) continue;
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
    const centsList = bucket.entries.map((e) => e.cents);
    const minC = Math.min(...centsList);
    const maxC = Math.max(...centsList);
    const totalCents = centsList.reduce((sum, c) => sum + c, 0);
    const avgC = totalCents / centsList.length;
    const spreadRatio = avgC > 0 ? (maxC - minC) / avgC : 0;

    const isKnownBill = bucket.category !== null;
    let confidence: 'high' | 'medium' = bucket.confidence;

    if (!isKnownBill) {
      if (distinctMonths < 2) continue;
      if (NON_RECURRING_EXCLUSION_REGEX.test(normalizeForMatch(bucket.label))) continue;
      const daySpread = computeDaySpread(bucket.entries.map((e) => e.dayOfMonth));
      const sortedByDate = [...bucket.entries].sort((a, b) => (a.dateYmd < b.dateYmd ? 1 : a.dateYmd > b.dateYmd ? -1 : 0));
      if (sortedByDate[0].cents < 500) continue;
      const passesAmount = spreadRatio <= 0.25;
      const passesDayCadence = daySpread <= 3 && spreadRatio <= 0.4;
      if (!passesAmount && !passesDayCadence) continue;
      confidence = spreadRatio <= 0.1 && daySpread <= 3 ? 'high' : 'medium';
    }

    bucket.entries.sort((a, b) => (a.dateYmd < b.dateYmd ? 1 : a.dateYmd > b.dateYmd ? -1 : 0));
    const latest = bucket.entries[0];
    const avgCents = Math.round(avgC);
    const existingRule = activeRecurringMap.get(bucket.merchantKey) ?? null;
    const typicalDayOfMonth = computeTypicalDayOfMonth(bucket.entries.map((e) => e.dateYmd));

    out.push({
      merchantKey: bucket.merchantKey,
      label: bucket.label,
      category: bucket.category ?? 'recurring_other',
      averageAmount: avgCents / 100,
      latestAmount: latest.cents / 100,
      latestDateYmd: latest.dateYmd,
      typicalDayOfMonth,
      nextExpectedDateYmd: computeNextExpectedDateYmd(latest.dateYmd),
      occurrenceCount: bucket.entries.length,
      distinctMonths,
      alreadyRecurring: existingRule !== null,
      activeRecurringTxId: existingRule?.id ?? null,
      latestTxId: latest.id,
      type: latest.type,
      isVariableAmount: minC !== maxC,
      confidence,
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

/**
 * Identify active `isRecurring` transactions that are almost certainly false positives
 * (e.g. IOF, overdraft interest, supermarkets, cinemas, rideshare, transit) while never
 * flagging known recurring utilities/subscriptions such as `Uber One` or `iFood Club`.
 */
export function isLikelyFalsePositiveRecurring(
  tx: Pick<Transaction, 'description' | 'type' | 'amount' | 'isRecurring'>,
): boolean {
  if (!tx.isRecurring) return false;
  if (tx.type === 'income' || tx.type === 'savings') return false;
  const desc = tx.description || '';
  const norm = normalizeForMatch(desc);
  if (!norm) return false;
  if (KNOWN_RECURRING_RULES.some((rule) => rule.pattern.test(norm))) {
    return false;
  }
  return NON_RECURRING_EXCLUSION_REGEX.test(norm);
}
