import { endOfMonth, getDaysInMonth, startOfMonth } from 'date-fns';
import type { BudgetCategory, CreditCard, Transaction } from '../db/db';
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
}: DecideOnboardingVisibilityInput): {
  shouldAutoOpenWizard: boolean;
  nudgeKind: OnboardingNudgeKind;
} {
  if (!isDbHydrated || authLoading || isSyncing || isWizardOpen) {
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

const onboardingListeners = new Set<OnboardingOpenListener>();
let pendingOnboardingStep: OnboardingStep | null = null;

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
