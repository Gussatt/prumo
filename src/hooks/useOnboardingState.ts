import { useCallback, useEffect, useRef, useState } from 'react';
import * as Crypto from 'expo-crypto';
import { useAuth } from '../context/AuthContext';
import { db, dbEvents, nowIso, setConfigValue } from '../db/db';
import { toLocalNoonDate, toLocalNoonIso } from '../utils/dateKey';
import {
  decideOnboardingVisibility,
  isPostSyncSnapshotSettled,
  resolveNextOccurrenceDate,
  subscribeResetOnboarding,
  type BudgetDraftItem,
  type OnboardingNudgeKind,
  type RecurringDraftItem,
} from '../utils/onboardingSchedule';

export interface OnboardingSnapshot {
  txCount: number;
  budgetCount: number;
  onboardingSeen: boolean;
  nudgeDismissed: boolean;
}

export async function readOnboardingSnapshot(): Promise<OnboardingSnapshot> {
  const [txRows, budgetRows, configRows] = await Promise.all([
    db.query<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM transactions WHERE deleted_at IS NULL'),
    db.query<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM budget_categories WHERE deleted_at IS NULL'
    ),
    db.query<{ key: string; value: string }>(
      'SELECT key, value FROM config WHERE deleted_at IS NULL'
    ),
  ]);

  const txCount = Number(txRows[0]?.cnt ?? 0);
  const budgetCount = Number(budgetRows[0]?.cnt ?? 0);
  const cfgMap = new Map(configRows.map((r) => [r.key, r.value]));

  return {
    txCount: Number.isFinite(txCount) ? txCount : 0,
    budgetCount: Number.isFinite(budgetCount) ? budgetCount : 0,
    onboardingSeen: cfgMap.get('onboarding_seen') === '1',
    nudgeDismissed: cfgMap.get('onboarding_nudge_dismissed') === '1',
  };
}

export async function markOnboardingSeen(): Promise<void> {
  await setConfigValue('onboarding_seen', '1', null);
}

export async function dismissOnboardingNudge(): Promise<void> {
  await setConfigValue('onboarding_nudge_dismissed', '1', null);
}

export interface CommitOnboardingInput {
  openingBalance: number;
  includeOpeningBalance: boolean;
  openingDescription: string;
  recurringDrafts: RecurringDraftItem[];
  budgetDrafts: BudgetDraftItem[];
  dailyDivisor: number;
  userId?: string | null;
  today?: Date;
  idGenerator?: () => string;
}

export async function commitOnboardingSetup({
  openingBalance,
  includeOpeningBalance,
  openingDescription,
  recurringDrafts,
  budgetDrafts,
  dailyDivisor,
  userId = null,
  today = new Date(),
  idGenerator = () => Crypto.randomUUID(),
}: CommitOnboardingInput): Promise<void> {
  const safeToday = toLocalNoonDate(today);
  const safeOpening = Number.isFinite(Number(openingBalance)) ? Number(openingBalance) : 0;
  const hasOpeningAnchor = includeOpeningBalance && safeOpening !== 0;
  const safeDivisor = Math.max(1, Math.round(Number(dailyDivisor) || 30));
  const now = nowIso();

  await db.withTransactionAsync(async () => {
    if (hasOpeningAnchor) {
      const openingId = idGenerator();
      await db.exec(
        `INSERT INTO transactions (
           id, user_id, amount, type, date, description, tag_id, card_id, is_recurring,
           recurring_frequency, recurring_indefinite, recurring_count,
           installment_group_id, installment_index, installment_total,
           updated_at, deleted_at
         ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 0, NULL, 1, NULL, NULL, NULL, NULL, ?, NULL)`,
        [
          openingId,
          userId,
          Math.abs(safeOpening),
          safeOpening > 0 ? 'income' : 'expense',
          toLocalNoonIso(safeToday),
          (openingDescription || 'Saldo inicial').trim() || 'Saldo inicial',
          now,
        ]
      );
    }

    for (const row of recurringDrafts) {
      const cleanDesc = (row.description || '').trim();
      const cleanAmount = Number(row.amount);
      if (!cleanDesc || !Number.isFinite(cleanAmount) || cleanAmount <= 0) continue;

      const startDate = resolveNextOccurrenceDate(row.dayOfMonth, safeToday, {
        hasOpeningBalanceAnchor: hasOpeningAnchor,
        forceToday: row.forceToday,
      });

      await db.exec(
        `INSERT INTO transactions (
           id, user_id, amount, type, date, description, tag_id, card_id, is_recurring,
           recurring_frequency, recurring_indefinite, recurring_count,
           installment_group_id, installment_index, installment_total,
           updated_at, deleted_at
         ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 1, 'monthly', 1, NULL, NULL, NULL, NULL, ?, NULL)`,
        [
          idGenerator(),
          userId,
          cleanAmount,
          row.type,
          toLocalNoonIso(startDate),
          cleanDesc,
          now,
        ]
      );
    }

    for (const cat of budgetDrafts) {
      const cleanName = (cat.name || '').trim();
      const cleanMonthly = Number(cat.monthlyAmount);
      if (!cleanName || !Number.isFinite(cleanMonthly) || cleanMonthly <= 0) continue;

      await db.exec(
        `INSERT INTO budget_categories (id, user_id, name, monthly_amount, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, NULL)`,
        [idGenerator(), userId, cleanName, cleanMonthly, now]
      );
    }

    await setConfigValue('daily_divisor', String(safeDivisor), userId);
    await setConfigValue('onboarding_seen', '1', null);
    await setConfigValue('onboarding_nudge_dismissed', '0', null);
  });
}

export function useOnboardingState(isWizardOpen: boolean): {
  isDbHydrated: boolean;
  txCount: number;
  budgetCount: number;
  shouldAutoOpenWizard: boolean;
  nudgeKind: OnboardingNudgeKind;
  markSeen: () => Promise<void>;
  dismissNudge: () => Promise<void>;
} {
  const { loading: authLoading, syncState, lastSyncedAt, isPasswordRecovery } = useAuth();
  const [isDbHydrated, setIsDbHydrated] = useState(false);
  const [settledSyncedAt, setSettledSyncedAt] = useState<string | null>(lastSyncedAt ?? null);
  const [requiredPostSyncSeq, setRequiredPostSyncSeq] = useState(0);
  const [settledPostSyncSeq, setSettledPostSyncSeq] = useState(0);
  const [snapshot, setSnapshot] = useState<OnboardingSnapshot>({
    txCount: 0,
    budgetCount: 0,
    onboardingSeen: false,
    nudgeDismissed: false,
  });
  const reqIdRef = useRef(0);
  const syncSeqRef = useRef(0);
  const lastSyncedAtRef = useRef<string | null>(lastSyncedAt ?? null);

  useEffect(() => {
    lastSyncedAtRef.current = lastSyncedAt ?? null;
  }, [lastSyncedAt]);

  useEffect(() => {
    let cancelled = false;

    const refresh = async () => {
      const reqId = ++reqIdRef.current;
      const targetSeq = syncSeqRef.current;
      const targetSyncedAt = lastSyncedAtRef.current;
      try {
        const next = await readOnboardingSnapshot();
        if (!cancelled && reqId === reqIdRef.current) {
          setSnapshot(next);
          setSettledPostSyncSeq(targetSeq);
          setSettledSyncedAt(targetSyncedAt);
          setIsDbHydrated(true);
        }
      } catch (err) {
        if (!cancelled && reqId === reqIdRef.current) {
          console.error('useOnboardingState refresh error:', err);
          setSettledPostSyncSeq(targetSeq);
          setSettledSyncedAt(targetSyncedAt);
          setIsDbHydrated(true);
        }
      }
    };

    refresh();

    const sub = dbEvents.subscribe(() => {
      refresh();
    }, ['transactions', 'budget_categories', 'config']);
    const unsubReset = subscribeResetOnboarding(() => {
      refresh();
    });

    return () => {
      cancelled = true;
      sub.unsubscribe();
      unsubReset();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (syncState === 'syncing') {
      const nextSeq = ++syncSeqRef.current;
      Promise.resolve().then(() => {
        if (!cancelled) {
          setRequiredPostSyncSeq(nextSeq);
        }
      });
      return () => {
        cancelled = true;
      };
    }

    const reqId = ++reqIdRef.current;
    const targetSeq = syncSeqRef.current;
    const targetSyncedAt = lastSyncedAt ?? null;
    readOnboardingSnapshot()
      .then((next) => {
        if (!cancelled && reqId === reqIdRef.current) {
          setSnapshot(next);
          setSettledPostSyncSeq(targetSeq);
          setSettledSyncedAt(targetSyncedAt);
          setIsDbHydrated(true);
        }
      })
      .catch(() => {
        if (!cancelled && reqId === reqIdRef.current) {
          setSettledPostSyncSeq(targetSeq);
          setSettledSyncedAt(targetSyncedAt);
          setIsDbHydrated(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [syncState, lastSyncedAt]);

  const markSeen = useCallback(async () => {
    await markOnboardingSeen();
  }, []);

  const dismissNudge = useCallback(async () => {
    await dismissOnboardingNudge();
  }, []);

  const settled =
    isDbHydrated &&
    isPostSyncSnapshotSettled({
      syncState,
      requiredPostSyncSeq,
      settledPostSyncSeq,
      lastSyncedAt: lastSyncedAt ?? null,
      settledSyncedAt,
    });

  const { shouldAutoOpenWizard, nudgeKind } = decideOnboardingVisibility({
    isDbHydrated: settled,
    authLoading,
    isSyncing: syncState === 'syncing',
    txCount: snapshot.txCount,
    budgetCount: snapshot.budgetCount,
    onboardingSeen: snapshot.onboardingSeen,
    nudgeDismissed: snapshot.nudgeDismissed,
    isWizardOpen,
    isPasswordRecovery,
  });

  return {
    isDbHydrated: settled,
    txCount: snapshot.txCount,
    budgetCount: snapshot.budgetCount,
    shouldAutoOpenWizard,
    nudgeKind,
    markSeen,
    dismissNudge,
  };
}
