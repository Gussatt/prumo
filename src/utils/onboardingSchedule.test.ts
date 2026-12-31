import { describe, expect, it } from 'vitest';
import { LOCAL_ONLY_CONFIG_KEYS } from '../services/sync';
import { toDateKey } from './dateKey';
import type { ColorSchemeId } from '../context/ThemeContext';
import {
  buildOnboardingDraftPreview,
  canDisplayOnboardingWizard,
  consumePendingOnboardingReset,
  consumePendingOnboardingStep,
  decideOnboardingVisibility,
  emitOpenOnboarding,
  emitResetOnboarding,
  finalizeDayDraftText,
  getNudgeTargetStep,
  getOnboardingSemanticColors,
  isPostSyncSnapshotSettled,
  parseCurrencyDigits,
  parseDayOfMonthInput,
  resolveNextOccurrenceDate,
  sanitizeDayDraftText,
  shouldLatchOnboardingAutoOpen,
  subscribeOpenOnboarding,
  subscribeResetOnboarding,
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

  it('allows clearing dayOfMonth input to empty while typing and typing 2-digit days cleanly', () => {
    // Clearing "5" with Backspace keeps dayText="" without snapping to "1"
    const cleared = sanitizeDayDraftText('', 5);
    expect(cleared).toEqual({ dayText: '', dayOfMonth: 5 });
    // Typing "2" then "5" reaches "25" cleanly (not "12")
    const typed2 = sanitizeDayDraftText('2', cleared.dayOfMonth);
    expect(typed2).toEqual({ dayText: '2', dayOfMonth: 2 });
    const typed25 = sanitizeDayDraftText('25', typed2.dayOfMonth);
    expect(typed25).toEqual({ dayText: '25', dayOfMonth: 25 });
    // Typing > 31 clamps to "31"
    expect(sanitizeDayDraftText('39', 25)).toEqual({ dayText: '31', dayOfMonth: 31 });
    // Blurring an empty or "0" input normalizes back to valid day string
    expect(finalizeDayDraftText('', 5)).toEqual({ dayText: '1', dayOfMonth: 1 });
    expect(finalizeDayDraftText('0', 5)).toEqual({ dayText: '1', dayOfMonth: 1 });
    expect(finalizeDayDraftText('25', 25)).toEqual({ dayText: '25', dayOfMonth: 25 });
  });

  it('blocks onboarding visibility after cloud sync until a post-sync DB snapshot resolves', () => {
    // Sync bumped requiredSeq to 2, but latest resolved post-sync snapshot is still seq 1 -> unsettled
    expect(
      isPostSyncSnapshotSettled({
        syncState: 'synced',
        requiredPostSyncSeq: 2,
        settledPostSyncSeq: 1,
      })
    ).toBe(false);
    // Once post-sync snapshot seq 2 resolves -> settled
    expect(
      isPostSyncSnapshotSettled({
        syncState: 'synced',
        requiredPostSyncSeq: 2,
        settledPostSyncSeq: 2,
      })
    ).toBe(true);
    // While actively syncing -> unsettled
    expect(
      isPostSyncSnapshotSettled({
        syncState: 'syncing',
        requiredPostSyncSeq: 2,
        settledPostSyncSeq: 2,
      })
    ).toBe(false);
  });

  it('provides >= 4.5:1 WCAG AA contrast for positive/income and negative/expense onboarding pills across all 5 schemes in Light and Dark mode', () => {
    const luminance = (hex: string) => {
      const clean = hex.replace('#', '');
      const [r, g, b] = [0, 2, 4].map((i) => {
        const c = parseInt(clean.slice(i, i + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrastRatio = (fg: string, bg: string) => {
      const l1 = luminance(fg);
      const l2 = luminance(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const schemes: ColorSchemeId[] = ['mango', 'berry', 'terracotta', 'cobalt', 'matcha'];
    for (const schemeId of schemes) {
      for (const isDark of [false, true]) {
        const pos = getOnboardingSemanticColors('positive', schemeId, isDark);
        const neg = getOnboardingSemanticColors('negative', schemeId, isDark);
        expect(contrastRatio(pos.text, pos.bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(neg.text, neg.bg)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('waits for DB hydration before opening wizard on cold mount from Menu', () => {
    expect(
      canDisplayOnboardingWizard({
        isDbHydrated: false,
        manualWizardOpen: true,
        shouldAutoOpenWizard: false,
        dismissedAutoOpenSession: false,
      })
    ).toBe(false);
    expect(
      canDisplayOnboardingWizard({
        isDbHydrated: true,
        manualWizardOpen: true,
        shouldAutoOpenWizard: false,
        dismissedAutoOpenSession: false,
      })
    ).toBe(true);
  });

  it('latches auto-opened wizard session across mid-wizard syncs and Step 1/2 writes until dismissed or completed', () => {
    // 1) Initial fresh hydrated state latches auto-open
    let latched = shouldLatchOnboardingAutoOpen({
      isDbHydrated: true,
      shouldAutoOpenWizard: true,
      dismissedAutoOpenSession: false,
      latchedAutoOpenSession: false,
    });
    expect(latched).toBe(true);
    expect(
      canDisplayOnboardingWizard({
        isDbHydrated: true,
        manualWizardOpen: false,
        shouldAutoOpenWizard: true,
        dismissedAutoOpenSession: false,
        latchedAutoOpenSession: latched,
      })
    ).toBe(true);

    // 2) Mid-wizard background cloud sync temporarily un-settles hydration & sets shouldAutoOpenWizard=false
    latched = shouldLatchOnboardingAutoOpen({
      isDbHydrated: false,
      shouldAutoOpenWizard: false,
      dismissedAutoOpenSession: false,
      latchedAutoOpenSession: latched,
    });
    expect(latched).toBe(true);
    expect(
      canDisplayOnboardingWizard({
        isDbHydrated: false,
        manualWizardOpen: false,
        shouldAutoOpenWizard: false,
        dismissedAutoOpenSession: false,
        latchedAutoOpenSession: latched,
      })
    ).toBe(true);

    // 3) Mid-wizard Step 1/2 transaction write causes txCount > 0 (shouldAutoOpenWizard=false while hydrated)
    latched = shouldLatchOnboardingAutoOpen({
      isDbHydrated: true,
      shouldAutoOpenWizard: false,
      dismissedAutoOpenSession: false,
      latchedAutoOpenSession: latched,
    });
    expect(latched).toBe(true);
    expect(
      canDisplayOnboardingWizard({
        isDbHydrated: true,
        manualWizardOpen: false,
        shouldAutoOpenWizard: false,
        dismissedAutoOpenSession: false,
        latchedAutoOpenSession: latched,
      })
    ).toBe(true);

    // 4) User explicitly skips/closes or finishes Step 3 -> unlatches and closes immediately
    latched = shouldLatchOnboardingAutoOpen({
      isDbHydrated: true,
      shouldAutoOpenWizard: false,
      dismissedAutoOpenSession: true,
      latchedAutoOpenSession: latched,
    });
    expect(latched).toBe(false);
    expect(
      canDisplayOnboardingWizard({
        isDbHydrated: true,
        manualWizardOpen: false,
        shouldAutoOpenWizard: false,
        dismissedAutoOpenSession: true,
        latchedAutoOpenSession: latched,
      })
    ).toBe(false);
  });

  it('delivers or queues reset-onboarding events so Menu -> Reset account re-arms auto-open in the same session', () => {
    emitResetOnboarding();
    expect(consumePendingOnboardingReset()).toBe(true);
    expect(consumePendingOnboardingReset()).toBe(false);

    let resetCount = 0;
    const unsub = subscribeResetOnboarding(() => {
      resetCount += 1;
    });
    emitResetOnboarding();
    expect(resetCount).toBe(1);
    expect(consumePendingOnboardingReset()).toBe(false);
    unsub();
  });

  it('suppresses onboarding visibility, latch, and display while password recovery is active', () => {
    expect(
      decideOnboardingVisibility({
        isDbHydrated: true,
        authLoading: false,
        isSyncing: false,
        txCount: 0,
        budgetCount: 0,
        onboardingSeen: false,
        nudgeDismissed: false,
        isWizardOpen: false,
        isPasswordRecovery: true,
      })
    ).toEqual({ shouldAutoOpenWizard: false, nudgeKind: null });

    expect(
      shouldLatchOnboardingAutoOpen({
        isDbHydrated: true,
        shouldAutoOpenWizard: true,
        dismissedAutoOpenSession: false,
        latchedAutoOpenSession: true,
        isPasswordRecovery: true,
      })
    ).toBe(false);

    expect(
      canDisplayOnboardingWizard({
        isDbHydrated: true,
        manualWizardOpen: true,
        shouldAutoOpenWizard: true,
        dismissedAutoOpenSession: false,
        latchedAutoOpenSession: true,
        isPasswordRecovery: true,
      })
    ).toBe(false);

    expect(
      canDisplayOnboardingWizard({
        isDbHydrated: true,
        manualWizardOpen: false,
        shouldAutoOpenWizard: true,
        dismissedAutoOpenSession: false,
        latchedAutoOpenSession: false,
        isPasswordRecovery: false,
      })
    ).toBe(true);
  });
});
