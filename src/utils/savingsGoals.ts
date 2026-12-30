import { parseDateKey, toDateKey, toLocalNoonDate } from './dateKey';

export const SAVINGS_GOALS_CONFIG_KEY = 'savings_goals_v1';

const FORBIDDEN_GOAL_IDS = new Set(['__proto__', 'constructor', 'prototype']);
const HEX_COLOR_REGEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const MAX_SAFE_CENTS = Number.MAX_SAFE_INTEGER;

export interface SavingsGoal {
  id: string;
  name: string;
  targetAmount: number;
  tagId?: string | null;
  initialSaved?: number;
  color?: string | null;
  targetDate?: string | null;
  createdAt: string;
}

export interface SavingsGoalTransactionInput {
  id: string;
  amount: number;
  type: 'income' | 'expense' | 'daily' | 'savings' | 'credit';
  date: Date | string;
  tagId?: string | null;
  deletedAt?: string | null;
  isOccurrence?: boolean;
}

export interface SavingsGoalProgress {
  goal: SavingsGoal;
  savedAmount: number;
  remainingAmount: number;
  progressRatio: number;
  progressPercent: number;
  reachedMilestone: 0 | 25 | 50 | 75 | 100;
  monthlyPace: number;
  projectedMonthsRemaining: number | null;
  projectedCompletionMonth: string | null; // YYYY-MM
  monthsUntilTarget: number | null;
  requiredMonthlyPace: number | null;
  isTargetOverdue: boolean;
  completed: boolean;
}

const MIN_TARGET_YEAR = 1900;
const MAX_MILESTONE_SAFE_TARGET_CENTS = Math.floor(MAX_SAFE_CENTS / 4);

export function normalizeSavingsGoalTargetDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = parseDateKey(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  const year = Number(trimmed.slice(0, 4));
  if (!Number.isInteger(year) || year < MIN_TARGET_YEAR) return null;
  return trimmed;
}

function toSafePositiveCents(amount: unknown): number | null {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    return null;
  }
  const cents = Math.round(amount * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0) {
    return null;
  }
  return cents;
}

function addSafeCents(a: number, b: number): number {
  const sum = a + b;
  return Number.isSafeInteger(sum) ? sum : MAX_SAFE_CENTS;
}

function ceilDiv(numerator: number, denominator: number): number {
  if (numerator <= 0 || denominator <= 0) return 0;
  return Math.floor(numerator / denominator) + (numerator % denominator === 0 ? 0 : 1);
}

function computeReachedMilestone(
  savedCents: number,
  targetCents: number,
): SavingsGoalProgress['reachedMilestone'] {
  if (targetCents <= 0) return 0;
  if (savedCents >= targetCents) return 100;
  if (targetCents <= MAX_MILESTONE_SAFE_TARGET_CENTS) {
    const scaledSaved = savedCents * 4;
    if (scaledSaved >= targetCents * 3) return 75;
    if (scaledSaved >= targetCents * 2) return 50;
    if (scaledSaved >= targetCents) return 25;
    return 0;
  }
  const rawRatio = savedCents / targetCents;
  if (rawRatio >= 0.75) return 75;
  if (rawRatio >= 0.5) return 50;
  if (rawRatio >= 0.25) return 25;
  return 0;
}

export function parseSavingsGoals(raw: string | null | undefined): SavingsGoal[] {
  if (!raw || typeof raw !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const goals: SavingsGoal[] = [];
    const seenIds = new Set<string>();
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as Record<string, unknown>;
      const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : '';
      if (!id || FORBIDDEN_GOAL_IDS.has(id) || seenIds.has(id)) continue;

      const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 60) : '';
      const targetCents = toSafePositiveCents(obj.targetAmount);
      if (!name || targetCents === null) continue;

      const initialCents = toSafePositiveCents(obj.initialSaved);
      const initialSaved = initialCents !== null ? initialCents / 100 : 0;

      const rawTagId = typeof obj.tagId === 'string' && obj.tagId.trim() ? obj.tagId.trim() : null;
      const tagId = rawTagId && !FORBIDDEN_GOAL_IDS.has(rawTagId) ? rawTagId : null;

      const rawColor = typeof obj.color === 'string' ? obj.color.trim() : '';
      const color = rawColor && HEX_COLOR_REGEX.test(rawColor) ? rawColor : null;

      const targetDate = normalizeSavingsGoalTargetDate(obj.targetDate);

      const goal: SavingsGoal = {
        id,
        name,
        targetAmount: targetCents / 100,
        tagId,
        initialSaved,
        color,
        createdAt:
          typeof obj.createdAt === 'string' && obj.createdAt.trim()
            ? obj.createdAt.trim()
            : new Date().toISOString(),
      };
      if (targetDate) {
        goal.targetDate = targetDate;
      }
      seenIds.add(id);
      goals.push(goal);
    }
    return goals;
  } catch {
    return [];
  }
}

export function serializeSavingsGoals(goals: SavingsGoal[]): string {
  const sanitized = goals.map((goal) => {
    const normalizedDate = normalizeSavingsGoalTargetDate(goal.targetDate);
    if (normalizedDate) {
      return { ...goal, targetDate: normalizedDate };
    }
    const { targetDate: _omitted, ...rest } = goal;
    return rest;
  });
  return JSON.stringify(sanitized);
}

function monthKeyOffset(todayYmd: string, deltaMonths: number): string {
  const [y, m] = todayYmd.split('-').map(Number);
  const totalMonths = y * 12 + (m - 1) + deltaMonths;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  return `${targetYear}-${String(targetMonth + 1).padStart(2, '0')}`;
}

export function computeSavingsGoalsProgress(params: {
  goals: SavingsGoal[];
  transactions: SavingsGoalTransactionInput[];
  todayYmd: string;
}): SavingsGoalProgress[] {
  const { goals, transactions, todayYmd } = params;
  if (goals.length === 0) return [];

  const trimmedToday = typeof todayYmd === 'string' ? todayYmd.trim() : '';
  const todayParsed = parseDateKey(trimmedToday);
  const safeTodayYmd = Number.isNaN(todayParsed.getTime()) ? toDateKey(new Date()) : trimmedToday;
  const todayYear = Number(safeTodayYmd.slice(0, 4));
  const todayMonth = Number(safeTodayYmd.slice(5, 7));

  const recentMonths = new Set([
    monthKeyOffset(safeTodayYmd, 0),
    monthKeyOffset(safeTodayYmd, -1),
    monthKeyOffset(safeTodayYmd, -2),
  ]);

  // Sums logged non-deleted, non-virtual, non-occurrence savings rows (recurring base rows count once).
  const savingsTxs = transactions
    .filter((tx) => {
      if (!tx || tx.type !== 'savings') return false;
      if (tx.deletedAt != null) return false;
      if (tx.isOccurrence === true) return false;
      if (typeof tx.id !== 'string' || !tx.id || tx.id.startsWith('virtual-')) return false;
      return true;
    })
    .map((tx) => {
      const cents = toSafePositiveCents(tx.amount);
      if (cents === null) return null;
      const dateKey = toDateKey(toLocalNoonDate(tx.date));
      if (!dateKey || dateKey > safeTodayYmd) return null;
      return {
        cents,
        dateKey,
        monthKey: dateKey.slice(0, 7),
        tagId: tx.tagId ?? null,
      };
    })
    .filter((tx): tx is NonNullable<typeof tx> => tx !== null);

  return goals.map((goal) => {
    const targetCents = toSafePositiveCents(goal.targetAmount) ?? 0;
    const initialCents = toSafePositiveCents(goal.initialSaved) ?? 0;

    let savedCents = initialCents;
    let recent3MonthsCents = 0;

    for (const tx of savingsTxs) {
      if (goal.tagId && tx.tagId !== goal.tagId) continue;
      savedCents = addSafeCents(savedCents, tx.cents);
      if (recentMonths.has(tx.monthKey)) {
        recent3MonthsCents = addSafeCents(recent3MonthsCents, tx.cents);
      }
    }

    const remainingCents = Math.max(0, targetCents - savedCents);
    const rawRatio = targetCents > 0 ? savedCents / targetCents : 0;
    const progressRatio = Math.min(1, rawRatio);
    const progressPercent = Math.round(progressRatio * 100);
    const completed = remainingCents === 0 && targetCents > 0;

    const reachedMilestone = computeReachedMilestone(savedCents, targetCents);

    const monthlyPaceCents = Math.round(recent3MonthsCents / 3);
    const monthlyPace = monthlyPaceCents / 100;

    let projectedMonthsRemaining: number | null = null;
    let projectedCompletionMonth: string | null = null;

    if (completed) {
      projectedMonthsRemaining = 0;
      projectedCompletionMonth = safeTodayYmd.slice(0, 7);
    } else if (monthlyPaceCents > 0) {
      projectedMonthsRemaining = ceilDiv(remainingCents, monthlyPaceCents);
      projectedCompletionMonth = monthKeyOffset(safeTodayYmd, projectedMonthsRemaining);
    }

    const validTargetDate = normalizeSavingsGoalTargetDate(goal.targetDate);
    let monthsUntilTarget: number | null = null;
    let requiredMonthlyPace: number | null = null;
    let isTargetOverdue = false;

    if (validTargetDate) {
      const isPastTarget = validTargetDate < safeTodayYmd;
      isTargetOverdue = !completed && isPastTarget;

      if (isPastTarget) {
        monthsUntilTarget = 0;
      } else {
        const targetYear = Number(validTargetDate.slice(0, 4));
        const targetMonth = Number(validTargetDate.slice(5, 7));
        monthsUntilTarget = Math.max(
          0,
          (targetYear - todayYear) * 12 + (targetMonth - todayMonth),
        );
      }

      if (!completed && !isTargetOverdue && targetCents > 0) {
        requiredMonthlyPace = ceilDiv(remainingCents, Math.max(1, monthsUntilTarget)) / 100;
      }
    }

    return {
      goal,
      savedAmount: savedCents / 100,
      remainingAmount: remainingCents / 100,
      progressRatio,
      progressPercent,
      reachedMilestone,
      monthlyPace,
      projectedMonthsRemaining,
      projectedCompletionMonth,
      monthsUntilTarget,
      requiredMonthlyPace,
      isTargetOverdue,
      completed,
    };
  });
}
