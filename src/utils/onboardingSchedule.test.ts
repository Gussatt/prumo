import { describe, expect, it } from 'vitest';
import { LOCAL_ONLY_CONFIG_KEYS } from '../services/sync';
import { toDateKey } from './dateKey';
import {
  buildOnboardingDraftPreview,
  consumePendingOnboardingStep,
  decideOnboardingVisibility,
  emitOpenOnboarding,
  getNudgeTargetStep,
  parseCurrencyDigits,
  parseDayOfMonthInput,
  resolveNextOccurrenceDate,
  subscribeOpenOnboarding,
} from './onboardingSchedule';

describe('onboardingSchedule', () => {
  it('marks onboarding config keys as local-only for cloud sync', () => {
    expect(LOCAL_ONLY_CONFIG_KEYS.has('onboarding_seen')).toBe(true);
    expect(LOCAL_ONLY_CONFIG_KEYS.has('onboarding_nudge_dismissed')).toBe(true);
  });

  it('schedules later-this-month vs next-month occurrences with month-end clamping and Dec rollover', () => {
    const dec18 = new Date(2026, 11, 18, 12, 0, 0);
    // Past day in Dec -> rolls to Jan next year
    expect(toDateKey(resolveNextOccurrenceDate(5, dec18, { hasOpeningBalanceAnchor: true }))).toBe(
      '2027-01-05'
    );
    // Upcoming day in Dec -> stays in Dec
    expect(toDateKey(resolveNextOccurrenceDate(25, dec18, { hasOpeningBalanceAnchor: true }))).toBe(
      '2026-12-25'
    );
    // Jan 31 with anchor -> clamps day 31 to Feb 28 (non-leap) and Feb 29 (leap)
    expect(
      toDateKey(
        resolveNextOccurrenceDate(31, new Date(2026, 0, 31, 12, 0, 0), {
          hasOpeningBalanceAnchor: true,
        })
      )
    ).toBe('2026-02-28');
    expect(
      toDateKey(
        resolveNextOccurrenceDate(31, new Date(2028, 0, 31, 12, 0, 0), {
          hasOpeningBalanceAnchor: true,
        })
      )
    ).toBe('2028-02-29');
    // Apr 10 wanting day 31 -> clamps to Apr 30
    expect(
      toDateKey(
        resolveNextOccurrenceDate(31, new Date(2026, 3, 10, 12, 0, 0), {
          hasOpeningBalanceAnchor: true,
        })
      )
    ).toBe('2026-04-30');
  });

  it('defaults same-day items to next month when opening balance is anchored unless forceToday is set', () => {
    const jun15 = new Date(2026, 5, 15, 12, 0, 0);
    expect(
      toDateKey(resolveNextOccurrenceDate(15, jun15, { hasOpeningBalanceAnchor: true }))
    ).toBe('2026-07-15');
    expect(
      toDateKey(
        resolveNextOccurrenceDate(15, jun15, { hasOpeningBalanceAnchor: true, forceToday: true })
      )
    ).toBe('2026-06-15');
    expect(
      toDateKey(resolveNextOccurrenceDate(15, jun15, { hasOpeningBalanceAnchor: false }))
    ).toBe('2026-06-15');
  });

  it('computes accurate today and end-of-month balances including negative opening balances and ignores incomplete drafts', () => {
    const today = new Date(2026, 5, 20, 12, 0, 0); // June 20 (10 future days: 21..30)
    const preview = buildOnboardingDraftPreview({
      existingTransactions: [],
      existingCategories: [],
      openingBalance: -350,
      includeOpeningBalance: true,
      recurringDrafts: [
        { id: '1', type: 'income', description: 'Freela', amount: 1000, dayOfMonth: 25 },
        { id: '2', type: 'expense', description: 'Aluguel passado', amount: 2000, dayOfMonth: 10 },
        { id: '3', type: 'expense', description: '   ', amount: 500, dayOfMonth: 22 },
        { id: '4', type: 'expense', description: 'Zero', amount: 0, dayOfMonth: 22 },
      ],
      budgetDrafts: [
        { id: 'b1', name: 'Mercado', monthlyAmount: 900 },
        { id: 'b2', name: '', monthlyAmount: 300 },
      ],
      dailyDivisor: 30,
      today,
    });

    // Mercado 900 / 30 = 30/day; 10 remaining future days (Jun 21..30) = -300
    // Today (Jun 20) = -350 (Aluguel day 10 is scheduled for Jul 10, not June!)
    // End of month (Jun 30) = -350 + 1000 (Jun 25) - 300 (10 * 30 virtual daily) = +350
    expect(preview.dailyAllowance).toBe(30);
    expect(preview.todayBalance).toBe(-350);
    expect(preview.endOfMonthBalance).toBe(350);
  });

  it('gates auto-open and nudge visibility on hydration, sync, and missing setup pieces', () => {
    const base = {
      isDbHydrated: true,
      authLoading: false,
      isSyncing: false,
      txCount: 0,
      budgetCount: 0,
      onboardingSeen: false,
      nudgeDismissed: false,
      isWizardOpen: false,
    };

    expect(decideOnboardingVisibility({ ...base, isDbHydrated: false })).toEqual({
      shouldAutoOpenWizard: false,
      nudgeKind: null,
    });
    expect(decideOnboardingVisibility({ ...base, isSyncing: true })).toEqual({
      shouldAutoOpenWizard: false,
      nudgeKind: null,
    });
    expect(decideOnboardingVisibility(base)).toEqual({
      shouldAutoOpenWizard: true,
      nudgeKind: 'both',
    });
    expect(
      decideOnboardingVisibility({ ...base, onboardingSeen: true, txCount: 3, budgetCount: 0 })
    ).toEqual({
      shouldAutoOpenWizard: false,
      nudgeKind: 'daily',
    });
    expect(
      decideOnboardingVisibility({ ...base, onboardingSeen: true, txCount: 0, budgetCount: 2 })
    ).toEqual({
      shouldAutoOpenWizard: false,
      nudgeKind: 'transactions',
    });
    expect(
      decideOnboardingVisibility({ ...base, onboardingSeen: true, txCount: 3, budgetCount: 2 })
    ).toEqual({
      shouldAutoOpenWizard: false,
      nudgeKind: null,
    });
    expect(
      decideOnboardingVisibility({ ...base, onboardingSeen: true, nudgeDismissed: true })
    ).toEqual({
      shouldAutoOpenWizard: false,
      nudgeKind: null,
    });
  });

  it('delivers or queues open-onboarding events via pub/sub bus', () => {
    emitOpenOnboarding(3);
    expect(consumePendingOnboardingStep()).toBe(3);
    expect(consumePendingOnboardingStep()).toBeNull();

    let received: number | null = null;
    const unsub = subscribeOpenOnboarding((step) => {
      received = step;
    });
    emitOpenOnboarding(2);
    expect(received).toBe(2);
    unsub();
  });

  it('maps nudge kinds to target steps and parses currency digits & day-of-month inputs safely', () => {
    expect(getNudgeTargetStep('both')).toBe(1);
    expect(getNudgeTargetStep('transactions')).toBe(1);
    expect(getNudgeTargetStep('daily')).toBe(3);

    expect(parseCurrencyDigits('R$ 2.400,50')).toBe(2400.5);
    expect(parseCurrencyDigits('')).toBe(0);

    expect(parseDayOfMonthInput('45')).toBe(31);
    expect(parseDayOfMonthInput('0')).toBe(1);
    expect(parseDayOfMonthInput('15')).toBe(15);
  });
});
