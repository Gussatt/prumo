import { endOfMonth, getDaysInMonth, startOfMonth } from 'date-fns';
import type { ColorSchemeId } from '../context/ThemeContext';
import type { BudgetCategory, CreditCard, Transaction } from '../db/db';
import { getBalanceSemaphore } from './balanceStatus';
import { calculateDailyBudget } from './budgetCalc';
import { toDateKey, toLocalNoonDate, toLocalNoonIso } from './dateKey';
import { computeDailyLedger } from './ledgerEngine';

export type OnboardingStep = 1 | 2 | 3;
export type OnboardingNudgeKind = 'both' | 'transactions' | 'daily' | null;

export interface RecurringDraftItem {
  id: string;
  type: 'income' | 'expense';
  description: string;
  amount: number;
  dayOfMonth: number;
  dayText?: string;
  forceToday?: boolean;
}

export interface BudgetDraftItem {
  id: string;
  name: string;
  monthlyAmount: number;
}

export function resolveNextOccurrenceDate(
  dayOfMonth: number,
  today: Date,
  options?: { hasOpeningBalanceAnchor?: boolean; forceToday?: boolean }
): Date {
  const anchorToday = toLocalNoonDate(today);
  const baseDate = Number.isNaN(anchorToday.getTime()) ? toLocalNoonDate(new Date()) : anchorToday;
  const clampedDayInput = Math.min(31, Math.max(1, Math.round(Number(dayOfMonth) || 1)));

  const year = baseDate.getFullYear();
  const month = baseDate.getMonth();
  const currentDay = baseDate.getDate();

  const clampedThisMonth = Math.min(clampedDayInput, getDaysInMonth(new Date(year, month, 1)));
  const hasOpeningAnchor = Boolean(options?.hasOpeningBalanceAnchor);
  const forceToday = Boolean(options?.forceToday);

  let scheduleThisMonth = false;
  if (clampedThisMonth > currentDay) {
    scheduleThisMonth = true;
  } else if (clampedThisMonth === currentDay) {
    scheduleThisMonth = !hasOpeningAnchor || forceToday;
  }

  if (scheduleThisMonth) {
    return new Date(year, month, clampedThisMonth, 12, 0, 0, 0);
  }

  const nextMonthFirst = new Date(year, month + 1, 1, 12, 0, 0, 0);
  const nextYear = nextMonthFirst.getFullYear();
  const nextMonth = nextMonthFirst.getMonth();
  const clampedNextMonth = Math.min(clampedDayInput, getDaysInMonth(nextMonthFirst));
  return new Date(nextYear, nextMonth, clampedNextMonth, 12, 0, 0, 0);
}

export interface BuildOnboardingDraftPreviewInput {
  existingTransactions: Transaction[];
  existingCategories: BudgetCategory[];
  creditCards?: CreditCard[];
  openingBalance: number;
  includeOpeningBalance: boolean;
  recurringDrafts: RecurringDraftItem[];
  budgetDrafts: BudgetDraftItem[];
  dailyDivisor: number;
  today?: Date;
}

export interface OnboardingDraftPreview {
  dailyAllowance: number;
  monthlyVariableTotal: number;
  todayBalance: number;
  endOfMonthBalance: number;
}

export function buildOnboardingDraftPreview({
  existingTransactions,
  existingCategories,
  creditCards = [],
  openingBalance,
  includeOpeningBalance,
  recurringDrafts,
  budgetDrafts,
  dailyDivisor,
  today = new Date(),
}: BuildOnboardingDraftPreviewInput): OnboardingDraftPreview {
  const safeToday = toLocalNoonDate(today);
  const safeOpening = Number.isFinite(Number(openingBalance)) ? Number(openingBalance) : 0;
  const hasOpeningAnchor = includeOpeningBalance && safeOpening !== 0;

  const draftTransactions: Transaction[] = [];

  if (hasOpeningAnchor) {
    draftTransactions.push({
      id: 'draft-opening-balance',
      amount: Math.abs(safeOpening),
      type: safeOpening > 0 ? 'income' : 'expense',
      date: toLocalNoonIso(safeToday),
      description: 'Saldo inicial',
      tagId: '',
      isRecurring: false,
    });
  }

  for (const row of recurringDrafts) {
    const cleanDesc = (row.description || '').trim();
    const cleanAmount = Number(row.amount);
    if (!cleanDesc || !Number.isFinite(cleanAmount) || cleanAmount <= 0) continue;

    const startDate = resolveNextOccurrenceDate(row.dayOfMonth, safeToday, {
      hasOpeningBalanceAnchor: hasOpeningAnchor,
      forceToday: row.forceToday,
    });

    draftTransactions.push({
      id: `draft-rec-${row.id}`,
      amount: cleanAmount,
      type: row.type,
      date: toLocalNoonIso(startDate),
      description: cleanDesc,
      tagId: '',
      isRecurring: true,
      recurringFrequency: 'monthly',
      recurringIndefinite: true,
    });
  }

  const draftCategories: BudgetCategory[] = [];
  for (const cat of budgetDrafts) {
    const cleanName = (cat.name || '').trim();
    const cleanMonthly = Number(cat.monthlyAmount);
    if (!cleanName || !Number.isFinite(cleanMonthly) || cleanMonthly <= 0) continue;
    draftCategories.push({
      id: `draft-cat-${cat.id}`,
      name: cleanName,
      monthlyAmount: cleanMonthly,
    });
  }

  const safeDivisor = Math.max(1, Math.round(Number(dailyDivisor) || 30));
  const { total: monthlyVariableTotal, daily: dailyAllowance } = calculateDailyBudget(
    [...existingCategories, ...draftCategories],
    safeDivisor
  );

  const ledger = computeDailyLedger({
    transactions: [...existingTransactions, ...draftTransactions],
    creditCards,
    startDate: startOfMonth(safeToday),
    endDate: endOfMonth(safeToday),
    dailyAllowance,
    today: safeToday,
  });

  const todayKey = toDateKey(safeToday);
  const todayEntry = ledger.days.find((d) => d.dateKey === todayKey);

  return {
    dailyAllowance,
    monthlyVariableTotal,
    todayBalance: todayEntry ? todayEntry.balance : ledger.openingBalance,
    endOfMonthBalance: ledger.closingBalance,
  };
}

export interface DecideOnboardingVisibilityInput {
  isDbHydrated: boolean;
  authLoading: boolean;
  isSyncing: boolean;
  txCount: number;
  budgetCount: number;
  onboardingSeen: boolean;
  nudgeDismissed: boolean;
  isWizardOpen: boolean;
  isPasswordRecovery?: boolean;
}

export function decideOnboardingVisibility({
  isDbHydrated,
  authLoading,
  isSyncing,
  txCount,
  budgetCount,
  onboardingSeen,
  nudgeDismissed,
  isWizardOpen,
  isPasswordRecovery = false,
}: DecideOnboardingVisibilityInput): {
  shouldAutoOpenWizard: boolean;
  nudgeKind: OnboardingNudgeKind;
} {
  if (!isDbHydrated || authLoading || isSyncing || isWizardOpen || isPasswordRecovery) {
    return { shouldAutoOpenWizard: false, nudgeKind: null };
  }

  const missingTx = txCount === 0;
  const missingBudget = budgetCount === 0;

  const shouldAutoOpenWizard = missingTx && missingBudget && !onboardingSeen;

  if (nudgeDismissed || (!missingTx && !missingBudget)) {
    return { shouldAutoOpenWizard, nudgeKind: null };
  }

  if (missingTx && missingBudget) {
    return { shouldAutoOpenWizard, nudgeKind: 'both' };
  }
  if (missingTx) {
    return { shouldAutoOpenWizard, nudgeKind: 'transactions' };
  }
  return { shouldAutoOpenWizard, nudgeKind: 'daily' };
}

type OnboardingOpenListener = (step: OnboardingStep) => void;
type OnboardingResetListener = () => void;

const onboardingListeners = new Set<OnboardingOpenListener>();
let pendingOnboardingStep: OnboardingStep | null = null;

const onboardingResetListeners = new Set<OnboardingResetListener>();
let pendingOnboardingReset = false;

export function emitOpenOnboarding(step: OnboardingStep = 1): void {
  if (onboardingListeners.size === 0) {
    pendingOnboardingStep = step;
    return;
  }
  pendingOnboardingStep = null;
  for (const listener of onboardingListeners) {
    listener(step);
  }
}

export function subscribeOpenOnboarding(listener: OnboardingOpenListener): () => void {
  onboardingListeners.add(listener);
  return () => {
    onboardingListeners.delete(listener);
  };
}

export function consumePendingOnboardingStep(): OnboardingStep | null {
  const step = pendingOnboardingStep;
  pendingOnboardingStep = null;
  return step;
}

export function emitResetOnboarding(): void {
  if (onboardingResetListeners.size === 0) {
    pendingOnboardingReset = true;
    return;
  }
  pendingOnboardingReset = false;
  for (const listener of onboardingResetListeners) {
    listener();
  }
}

export function subscribeResetOnboarding(listener: OnboardingResetListener): () => void {
  onboardingResetListeners.add(listener);
  return () => {
    onboardingResetListeners.delete(listener);
  };
}

export function consumePendingOnboardingReset(): boolean {
  const pending = pendingOnboardingReset;
  pendingOnboardingReset = false;
  return pending;
}

export function getNudgeTargetStep(kind: Exclude<OnboardingNudgeKind, null>): OnboardingStep {
  return kind === 'daily' ? 3 : 1;
}

export function parseCurrencyDigits(text: string): number {
  const digits = String(text || '').replace(/\D/g, '');
  if (!digits) return 0;
  const parsed = parseInt(digits, 10) / 100;
  return Number.isFinite(parsed) ? parsed : 0;
}

export function parseDayOfMonthInput(text: string): number {
  const digits = String(text || '').replace(/\D/g, '');
  if (!digits) return 1;
  const num = parseInt(digits, 10);
  if (!Number.isFinite(num)) return 1;
  return Math.min(31, Math.max(1, num));
}

export function sanitizeDayDraftText(
  text: string,
  fallbackDay: number
): { dayText: string; dayOfMonth: number } {
  const safeFallback = Math.min(31, Math.max(1, Math.round(Number(fallbackDay) || 1)));
  const digits = String(text ?? '').replace(/\D/g, '').slice(0, 2);
  if (digits === '' || digits === '0') {
    return { dayText: digits, dayOfMonth: safeFallback };
  }
  const parsed = parseInt(digits, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return { dayText: '', dayOfMonth: safeFallback };
  }
  if (parsed > 31) {
    return { dayText: '31', dayOfMonth: 31 };
  }
  return { dayText: digits, dayOfMonth: parsed };
}

export function finalizeDayDraftText(
  text: string,
  fallbackDay: number
): { dayText: string; dayOfMonth: number } {
  const digits = String(text ?? '').replace(/\D/g, '').slice(0, 2);
  if (!digits) {
    return { dayText: '1', dayOfMonth: 1 };
  }
  const parsed = parseInt(digits, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return { dayText: '1', dayOfMonth: 1 };
  }
  const clamped = Math.min(31, Math.max(1, parsed));
  const safeDay = Number.isFinite(clamped) ? clamped : Math.min(31, Math.max(1, fallbackDay || 1));
  return { dayText: String(safeDay), dayOfMonth: safeDay };
}

export function isPostSyncSnapshotSettled(params: {
  syncState: 'idle' | 'syncing' | 'synced' | 'error';
  requiredPostSyncSeq: number;
  settledPostSyncSeq: number;
  lastSyncedAt?: string | null;
  settledSyncedAt?: string | null;
}): boolean {
  if (params.syncState === 'syncing') return false;
  if (params.settledPostSyncSeq < params.requiredPostSyncSeq) return false;
  if (
    params.lastSyncedAt !== undefined &&
    params.settledSyncedAt !== undefined &&
    params.lastSyncedAt !== params.settledSyncedAt
  ) {
    return false;
  }
  return true;
}

export function getOnboardingSemanticColors(
  kind: 'positive' | 'negative',
  scheme: ColorSchemeId,
  isDark: boolean
): { bg: string; text: string; border: string } {
  const sem = getBalanceSemaphore(kind === 'positive' ? 2500 : -1000, isDark, scheme);
  return {
    bg: sem.bg,
    text: sem.text,
    border: sem.accent,
  };
}

export function shouldLatchOnboardingAutoOpen(params: {
  isDbHydrated: boolean;
  shouldAutoOpenWizard: boolean;
  dismissedAutoOpenSession: boolean;
  latchedAutoOpenSession: boolean;
  isPasswordRecovery?: boolean;
}): boolean {
  if (params.isPasswordRecovery) return false;
  if (params.dismissedAutoOpenSession) return false;
  if (params.latchedAutoOpenSession) return true;
  return params.isDbHydrated && params.shouldAutoOpenWizard;
}

export function canDisplayOnboardingWizard(params: {
  isDbHydrated: boolean;
  manualWizardOpen: boolean;
  shouldAutoOpenWizard: boolean;
  dismissedAutoOpenSession: boolean;
  latchedAutoOpenSession?: boolean;
  isPasswordRecovery?: boolean;
}): boolean {
  if (params.isPasswordRecovery) return false;
  const autoLatched = shouldLatchOnboardingAutoOpen({
    isDbHydrated: params.isDbHydrated,
    shouldAutoOpenWizard: params.shouldAutoOpenWizard,
    dismissedAutoOpenSession: params.dismissedAutoOpenSession,
    latchedAutoOpenSession: Boolean(params.latchedAutoOpenSession),
    isPasswordRecovery: params.isPasswordRecovery,
  });
  if (autoLatched) return true;
  if (!params.isDbHydrated) return false;
  return params.manualWizardOpen;
}
