import { addDays } from 'date-fns';
import type { CreditCard, Transaction } from '../db/db';
import { BALANCE_THRESHOLDS } from './balanceStatus';
import { toDateKey, toLocalNoonDate } from './dateKey';
import { computeDailyLedger, type DailyLedgerDay } from './ledgerEngine';

export type ForecastRiskKind =
  | 'already_negative'
  | 'zero_crossing'
  | 'critical_crossing'
  | 'warning_crossing';

export interface ForecastDriver {
  kind: 'transaction' | 'card_due' | 'virtual_daily';
  sourceId: string | null;
  cardId: string | null;
  label: string;
  amount: number;
}

export interface ForecastRiskEvent {
  id: string;
  kind: ForecastRiskKind;
  dateKey: string;
  daysUntil: number;
  projectedBalance: number;
  primaryDriver: ForecastDriver | null;
}

export interface ForecastRiskAnalysis {
  todayKey: string;
  horizonEndKey: string;
  horizonDays: number;
  status: 'healthy' | 'warning' | 'negative' | 'critical';
  events: ForecastRiskEvent[];
  lowestBalance: number;
  lowestBalanceDateKey: string;
  lowestDayDriver: ForecastDriver | null;
  recoveryDateKey: string | null;
}

export interface AnalyzeForecastCashflowRisksInput {
  transactions: Transaction[];
  creditCards?: CreditCard[];
  dailyAllowance?: number;
  today?: Date | string;
  horizonDays?: number;
  warningThreshold?: number;
  criticalThreshold?: number;
}

const DEFAULT_HORIZON_DAYS = 90;
const MIN_HORIZON_DAYS = 1;
const MAX_HORIZON_DAYS = 365;
const MAX_RISK_EVENTS = 4;

interface DriverCandidate {
  driver: ForecastDriver;
  cents: number;
  sortId: string;
}

function toCents(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  const cents = Math.round(num * 100);
  if (!Number.isSafeInteger(cents)) {
    return Math.max(
      -Number.MAX_SAFE_INTEGER,
      Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(cents)),
    );
  }
  return cents === 0 ? 0 : cents;
}

function toPositiveCents(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const cents = Math.round(num * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0) return 0;
  return cents;
}

function safeAddCents(a: number, b: number): number {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) {
    return sum > 0 ? Number.MAX_SAFE_INTEGER : -Number.MAX_SAFE_INTEGER;
  }
  return sum;
}

function centsToAmount(cents: number): number {
  return cents === 0 ? 0 : cents / 100;
}

function normalizeHorizonDays(horizonDays?: number): number {
  if (
    horizonDays === undefined ||
    typeof horizonDays !== 'number' ||
    !Number.isFinite(horizonDays)
  ) {
    return DEFAULT_HORIZON_DAYS;
  }
  const floored = Math.floor(horizonDays);
  if (floored < MIN_HORIZON_DAYS) return MIN_HORIZON_DAYS;
  if (floored > MAX_HORIZON_DAYS) return MAX_HORIZON_DAYS;
  return floored;
}

function normalizeDailyAllowance(dailyAllowance?: number): number {
  if (dailyAllowance === undefined || typeof dailyAllowance !== 'number') {
    return 0;
  }
  if (!Number.isFinite(dailyAllowance) || dailyAllowance <= 0) {
    return 0;
  }
  const cents = Math.round(dailyAllowance * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0) {
    return 0;
  }
  return cents / 100;
}

function normalizeThresholdCents(value: number | undefined, fallback: number): number {
  const raw =
    value === undefined || typeof value !== 'number' || !Number.isFinite(value)
      ? fallback
      : value;
  const cents = Math.round(raw * 100);
  if (!Number.isSafeInteger(cents)) {
    return Math.round(fallback * 100);
  }
  return cents === 0 ? 0 : cents;
}

function compareLex(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function computePrimaryDriver(
  day: DailyLedgerDay,
  cardById: Map<string, CreditCard>,
): ForecastDriver | null {
  const candidates: DriverCandidate[] = [];
  const cardGroups = new Map<string, { cardId: string; label: string; cents: number }>();

  for (const tx of day.transactions) {
    if (!tx || tx.type === 'income') continue;
    const cents = toPositiveCents(tx.amount);
    if (cents <= 0) continue;

    if (tx.type === 'credit' && tx.cardId) {
      const card = cardById.get(tx.cardId);
      const cardLabel = card
        ? (card.name || '').trim()
        : (tx.description || '').trim();
      const existing = cardGroups.get(tx.cardId);
      if (existing) {
        existing.cents = safeAddCents(existing.cents, cents);
        if (!existing.label && cardLabel) {
          existing.label = cardLabel;
        }
      } else {
        cardGroups.set(tx.cardId, {
          cardId: tx.cardId,
          label: cardLabel,
          cents,
        });
      }
      continue;
    }

    const sourceId = tx.sourceId || tx.id;
    const label = (tx.description || '').trim();
    candidates.push({
      driver: {
        kind: 'transaction',
        sourceId,
        cardId: null,
        label,
        amount: centsToAmount(cents),
      },
      cents,
      sortId: sourceId,
    });
  }

  for (const group of cardGroups.values()) {
    candidates.push({
      driver: {
        kind: 'card_due',
        sourceId: null,
        cardId: group.cardId,
        label: group.label,
        amount: centsToAmount(group.cents),
      },
      cents: group.cents,
      sortId: group.cardId,
    });
  }

  if (day.isVirtualDaily) {
    const virtualCents = toPositiveCents(day.virtualDailyAmount);
    if (virtualCents > 0) {
      candidates.push({
        driver: {
          kind: 'virtual_daily',
          sourceId: null,
          cardId: null,
          label: 'Daily allowance',
          amount: centsToAmount(virtualCents),
        },
        cents: virtualCents,
        sortId: '__virtual_daily__',
      });
    }
  }

  if (candidates.length === 0) {
    return null;
  }

  candidates.sort((a, b) => {
    if (b.cents !== a.cents) return b.cents - a.cents;
    const labelOrder = compareLex(a.driver.label, b.driver.label);
    if (labelOrder !== 0) return labelOrder;
    return compareLex(a.sortId, b.sortId);
  });

  return candidates[0].driver;
}

/**
 * Pure integer-cent 90-day cashflow risk & zero-crossing analyzer.
 * Reuses `computeDailyLedger` so credit card cycles, recurring expansion, and
 * virtual daily allowance match `HorizonteGrid` cent-for-cent.
 */
export function analyzeForecastCashflowRisks({
  transactions,
  creditCards = [],
  dailyAllowance = 0,
  today = new Date(),
  horizonDays = DEFAULT_HORIZON_DAYS,
  warningThreshold = BALANCE_THRESHOLDS.warningBelow,
  criticalThreshold = BALANCE_THRESHOLDS.criticalBelow,
}: AnalyzeForecastCashflowRisksInput): ForecastRiskAnalysis {
  const safeHorizonDays = normalizeHorizonDays(horizonDays);
  const anchor = toLocalNoonDate(today ?? new Date());

  if (Number.isNaN(anchor.getTime())) {
    return {
      todayKey: '',
      horizonEndKey: '',
      horizonDays: safeHorizonDays,
      status: 'healthy',
      events: [],
      lowestBalance: 0,
      lowestBalanceDateKey: '',
      lowestDayDriver: null,
      recoveryDateKey: null,
    };
  }

  const activeTransactions = (transactions ?? []).filter(
    (tx): tx is Transaction => Boolean(tx) && tx.deletedAt == null,
  );
  const activeCards = (creditCards ?? []).filter(
    (card): card is CreditCard => Boolean(card) && card.deletedAt == null,
  );
  const cardById = new Map<string, CreditCard>();
  for (const card of activeCards) {
    cardById.set(card.id, card);
  }

  const safeDailyAllowance = normalizeDailyAllowance(dailyAllowance);
  const dailyAllowanceCents = toPositiveCents(safeDailyAllowance);
  const warningCents = normalizeThresholdCents(
    warningThreshold,
    BALANCE_THRESHOLDS.warningBelow,
  );
  const criticalCents = normalizeThresholdCents(
    criticalThreshold,
    BALANCE_THRESHOLDS.criticalBelow,
  );

  const endDate = addDays(anchor, safeHorizonDays - 1);
  const ledger = computeDailyLedger({
    transactions: activeTransactions,
    creditCards: activeCards,
    startDate: anchor,
    endDate,
    dailyAllowance: safeDailyAllowance,
    today: anchor,
  });

  const days = ledger.days;
  const todayKey = days[0]?.dateKey ?? toDateKey(anchor);
  const horizonEndKey = days[days.length - 1]?.dateKey ?? toDateKey(endDate);

  if (days.length === 0) {
    return {
      todayKey,
      horizonEndKey,
      horizonDays: safeHorizonDays,
      status: 'healthy',
      events: [],
      lowestBalance: 0,
      lowestBalanceDateKey: todayKey,
      lowestDayDriver: null,
      recoveryDateKey: null,
    };
  }

  const openingCents = toCents(ledger.openingBalance);
  const events: ForecastRiskEvent[] = [];

  let minCents = Number.POSITIVE_INFINITY;
  let minIndex = 0;
  let firstNegativeIndex = -1;
  let recoveryDateKey: string | null = null;
  let prevCents = openingCents;

  for (let i = 0; i < days.length; i++) {
    const day = days[i];
    const currCents = toCents(day.balance);

    if (currCents < minCents) {
      minCents = currCents;
      minIndex = i;
    }

    if (firstNegativeIndex === -1 && currCents < 0) {
      firstNegativeIndex = i;
    } else if (firstNegativeIndex !== -1 && recoveryDateKey === null && currCents >= 0) {
      recoveryDateKey = day.dateKey;
    }

    if (events.length < MAX_RISK_EVENTS) {
      if (i === 0) {
        if (currCents < 0) {
          events.push({
            id: `already_negative__${day.dateKey}`,
            kind: 'already_negative',
            dateKey: day.dateKey,
            daysUntil: 0,
            projectedBalance: centsToAmount(currCents),
            primaryDriver: computePrimaryDriver(day, cardById),
          });
        } else if (prevCents >= warningCents && currCents < warningCents) {
          events.push({
            id: `warning_crossing__${day.dateKey}`,
            kind: 'warning_crossing',
            dateKey: day.dateKey,
            daysUntil: 0,
            projectedBalance: centsToAmount(currCents),
            primaryDriver: computePrimaryDriver(day, cardById),
          });
        }
      } else {
        const crossedCritical = prevCents >= criticalCents && currCents < criticalCents;
        const crossedZero = prevCents >= 0 && currCents < 0;
        const crossedWarning = prevCents >= warningCents && currCents < warningCents;

        let kind: ForecastRiskKind | null = null;
        if (crossedCritical) {
          kind = 'critical_crossing';
        } else if (crossedZero) {
          kind = 'zero_crossing';
        } else if (crossedWarning) {
          kind = 'warning_crossing';
        }

        if (kind !== null) {
          events.push({
            id: `${kind}__${day.dateKey}`,
            kind,
            dateKey: day.dateKey,
            daysUntil: i,
            projectedBalance: centsToAmount(currCents),
            primaryDriver: computePrimaryDriver(day, cardById),
          });
        }
      }
    }

    prevCents = currCents;
  }

  const lowestDay = days[minIndex];
  const lowestBalance = centsToAmount(minCents);
  const lowestBalanceDateKey = lowestDay.dateKey;
  const lowestDayDriver = computePrimaryDriver(lowestDay, cardById);

  const hasActivity =
    activeTransactions.length > 0 || dailyAllowanceCents > 0 || openingCents !== 0;

  let status: ForecastRiskAnalysis['status'];
  if (!hasActivity) {
    status = 'healthy';
  } else if (minCents < criticalCents) {
    status = 'critical';
  } else if (minCents < 0) {
    status = 'negative';
  } else if (minCents < warningCents) {
    status = 'warning';
  } else {
    status = 'healthy';
  }

  return {
    todayKey,
    horizonEndKey,
    horizonDays: safeHorizonDays,
    status,
    events,
    lowestBalance,
    lowestBalanceDateKey,
    lowestDayDriver,
    recoveryDateKey,
  };
}
