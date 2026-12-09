import { toDateKey, toLocalNoonDate } from './dateKey';

export const SAVINGS_GOALS_CONFIG_KEY = 'savings_goals_v1';

export interface SavingsGoal {
  id: string;
  name: string;
  targetAmount: number;
  tagId?: string | null;
  initialSaved?: number;
  color?: string | null;
  createdAt: string;
}

export interface SavingsGoalTransactionInput {
  id: string;
  amount: number;
  type: 'income' | 'expense' | 'daily' | 'savings' | 'credit';
  date: Date | string;
  tagId?: string | null;
}

export interface SavingsGoalProgress {
  goal: SavingsGoal;
  savedAmount: number;
  remainingAmount: number;
  progressRatio: number;
  progressPercent: number;
  monthlyPace: number;
  projectedMonthsRemaining: number | null;
  projectedCompletionMonth: string | null; // YYYY-MM
  completed: boolean;
}

export function parseSavingsGoals(raw: string | null | undefined): SavingsGoal[] {
  if (!raw || typeof raw !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const goals: SavingsGoal[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as Record<string, unknown>;
      const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : '';
      const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 60) : '';
      const targetAmount =
        typeof obj.targetAmount === 'number' && Number.isFinite(obj.targetAmount)
          ? Math.round(obj.targetAmount * 100) / 100
          : 0;
      const initialSaved =
        typeof obj.initialSaved === 'number' && Number.isFinite(obj.initialSaved) && obj.initialSaved > 0
          ? Math.round(obj.initialSaved * 100) / 100
          : 0;
      if (!id || !name || targetAmount <= 0) continue;

      goals.push({
        id,
        name,
        targetAmount,
        tagId: typeof obj.tagId === 'string' && obj.tagId.trim() ? obj.tagId.trim() : null,
        initialSaved,
        color: typeof obj.color === 'string' && obj.color.trim() ? obj.color.trim() : null,
        createdAt:
          typeof obj.createdAt === 'string' && obj.createdAt.trim()
            ? obj.createdAt.trim()
            : new Date().toISOString(),
      });
    }
    return goals;
  } catch {
    return [];
  }
}

export function serializeSavingsGoals(goals: SavingsGoal[]): string {
  return JSON.stringify(goals);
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

  const recentMonths = new Set([
    monthKeyOffset(todayYmd, 0),
    monthKeyOffset(todayYmd, -1),
    monthKeyOffset(todayYmd, -2),
  ]);

  const savingsTxs = transactions
    .filter((tx) => tx.type === 'savings' && !tx.id.startsWith('virtual-') && tx.amount > 0)
    .map((tx) => {
      const dateKey = toDateKey(toLocalNoonDate(tx.date));
      return {
        cents: Math.round(tx.amount * 100),
        dateKey,
        monthKey: dateKey.slice(0, 7),
        tagId: tx.tagId ?? null,
      };
    })
    .filter((tx) => tx.dateKey <= todayYmd);

  return goals.map((goal) => {
    const targetCents = Math.round(goal.targetAmount * 100);
    const initialCents = Math.round((goal.initialSaved ?? 0) * 100);

    let savedCents = initialCents;
    let recent3MonthsCents = 0;

    for (const tx of savingsTxs) {
      if (goal.tagId && tx.tagId !== goal.tagId) continue;
      savedCents += tx.cents;
      if (recentMonths.has(tx.monthKey)) {
        recent3MonthsCents += tx.cents;
      }
    }

    const remainingCents = Math.max(0, targetCents - savedCents);
    const progressRatio = targetCents > 0 ? Math.min(1, savedCents / targetCents) : 0;
    const progressPercent = Math.round(progressRatio * 100);
    const completed = remainingCents === 0 && targetCents > 0;

    const monthlyPaceCents = Math.round(recent3MonthsCents / 3);
    const monthlyPace = monthlyPaceCents / 100;

    let projectedMonthsRemaining: number | null = null;
    let projectedCompletionMonth: string | null = null;

    if (completed) {
      projectedMonthsRemaining = 0;
      projectedCompletionMonth = todayYmd.slice(0, 7);
    } else if (monthlyPaceCents > 0) {
      projectedMonthsRemaining = Math.ceil(remainingCents / monthlyPaceCents);
      projectedCompletionMonth = monthKeyOffset(todayYmd, projectedMonthsRemaining);
    }

    return {
      goal,
      savedAmount: savedCents / 100,
      remainingAmount: remainingCents / 100,
      progressRatio,
      progressPercent,
      monthlyPace,
      projectedMonthsRemaining,
      projectedCompletionMonth,
      completed,
    };
  });
}
