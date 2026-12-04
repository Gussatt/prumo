import { beforeEach, describe, expect, it, vi } from 'vitest';

const memoryStorage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (key: string) => memoryStorage.get(key) ?? null,
    setItem: (key: string, val: string) => {
      memoryStorage.set(key, val);
    },
    removeItem: (key: string) => {
      memoryStorage.delete(key);
    },
    clear: () => {
      memoryStorage.clear();
    },
  },
  configurable: true,
});

let uuidSeq = 0;

vi.mock('react-native', () => ({
  Platform: { OS: 'web' },
}));

vi.mock('expo-sqlite', () => ({
  openDatabaseAsync: vi.fn().mockRejectedValue(new Error('force WebStorageSQLFallback in test')),
}));

vi.mock('expo-crypto', () => ({
  randomUUID: () => `uuid-${++uuidSeq}`,
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: null,
    loading: false,
    syncState: 'idle',
  }),
}));

import { translations } from '../context/translations';
import { db, type BudgetCategory, type Transaction } from '../db/db';
import {
  canDisplayOnboardingWizard,
  decideOnboardingVisibility,
  emitResetOnboarding,
  subscribeResetOnboarding,
} from '../utils/onboardingSchedule';
import {
  commitOnboardingSetup,
  dismissOnboardingNudge,
  markOnboardingSeen,
  readOnboardingSnapshot,
} from './useOnboardingState';

describe('useOnboardingState & translations', () => {
  beforeEach(async () => {
    uuidSeq = 0;
    await db.clearAllLocalData();
  });

  it('keeps pt and en translation keys strictly identical including onboarding and menu keys', () => {
    const ptKeys = Object.keys(translations.pt).sort();
    const enKeys = Object.keys(translations.en).sort();
    expect(ptKeys).toEqual(enKeys);

    const requiredKeys = [
      'menu.onboarding',
      'menu.onboarding_sub',
      'onboarding.step_of',
      'onboarding.skip',
      'onboarding.back',
      'onboarding.next',
      'onboarding.finish',
      'onboarding.sign_in_prompt',
      'onboarding.opening_balance_desc',
      'onboarding.step1_title',
      'onboarding.step2_title',
      'onboarding.step3_title',
      'onboarding.nudge_both',
      'onboarding.nudge_tx',
      'onboarding.nudge_daily',
      'onboarding.nudge_cta',
      'onboarding.a11y_step_dot',
      'onboarding.a11y_opening_balance_input',
      'onboarding.a11y_remove_item',
      'onboarding.a11y_remove_fixed',
      'onboarding.a11y_remove_category',
    ];
    for (const k of requiredKeys) {
      expect(translations.pt).toHaveProperty(k);
      expect(translations.en).toHaveProperty(k);
    }
  });

  it('commits negative opening balance, recurring drafts, budget categories, divisor, and flags atomically', async () => {
    const today = new Date(2026, 5, 20, 12, 0, 0);

    const initialSnap = await readOnboardingSnapshot();
    expect(initialSnap).toEqual({
      txCount: 0,
      budgetCount: 0,
      onboardingSeen: false,
      nudgeDismissed: false,
    });

    await dismissOnboardingNudge();
    expect((await readOnboardingSnapshot()).nudgeDismissed).toBe(true);

    await commitOnboardingSetup({
      openingBalance: -250,
      includeOpeningBalance: true,
      openingDescription: 'Saldo inicial',
      recurringDrafts: [
        { id: 'r1', type: 'income', description: 'Salário', amount: 5000, dayOfMonth: 5 },
        { id: 'r2', type: 'expense', description: 'Aluguel', amount: 1800, dayOfMonth: 25 },
        { id: 'r3', type: 'expense', description: '   ', amount: 400, dayOfMonth: 22 },
        { id: 'r4', type: 'income', description: 'Zero', amount: 0, dayOfMonth: 22 },
      ],
      budgetDrafts: [
        { id: 'b1', name: 'Mercado', monthlyAmount: 1200 },
        { id: 'b2', name: '', monthlyAmount: 500 },
      ],
      dailyDivisor: 31,
      userId: 'user-abc',
      today,
    });

    const txs = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY date ASC'
    );
    expect(txs).toHaveLength(3);

    // 1) Opening negative balance on Jun 20 -> expense of 250, non-recurring
    expect(txs[0].type).toBe('expense');
    expect(txs[0].amount).toBe(250);
    expect(txs[0].isRecurring).toBe(false);
    expect(txs[0].description).toBe('Saldo inicial');
    expect(String(txs[0].date)).toContain('2026-06-20');
    expect(txs[0].userId).toBe('user-abc');

    // 2) Aluguel on day 25 -> upcoming in current month (Jun 25), monthly recurring
    expect(txs[1].type).toBe('expense');
    expect(txs[1].amount).toBe(1800);
    expect(txs[1].isRecurring).toBe(true);
    expect(txs[1].recurringFrequency).toBe('monthly');
    expect(txs[1].recurringIndefinite).toBe(true);
    expect(String(txs[1].date)).toContain('2026-06-25');

    // 3) Salário on day 5 -> already passed in June -> scheduled for Jul 5, monthly recurring
    expect(txs[2].type).toBe('income');
    expect(txs[2].amount).toBe(5000);
    expect(txs[2].isRecurring).toBe(true);
    expect(String(txs[2].date)).toContain('2026-07-05');

    const cats = await db.query<BudgetCategory>(
      'SELECT * FROM budget_categories WHERE deleted_at IS NULL'
    );
    expect(cats).toHaveLength(1);
    expect(cats[0].name).toBe('Mercado');
    expect(cats[0].monthlyAmount).toBe(1200);
    expect(cats[0].userId).toBe('user-abc');

    const divisorRows = await db.query<{ value: string }>(
      'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
      ['daily_divisor']
    );
    expect(divisorRows[0]?.value).toBe('31');

    const postSnap = await readOnboardingSnapshot();
    expect(postSnap).toEqual({
      txCount: 3,
      budgetCount: 1,
      onboardingSeen: true,
      nudgeDismissed: false,
    });
  });

  it('skips inserting an opening transaction when includeOpeningBalance is false or openingBalance is 0', async () => {
    await commitOnboardingSetup({
      openingBalance: 1500,
      includeOpeningBalance: false,
      openingDescription: 'Saldo inicial',
      recurringDrafts: [],
      budgetDrafts: [{ id: 'b1', name: 'Transporte', monthlyAmount: 300 }],
      dailyDivisor: 30,
      today: new Date(2026, 5, 20, 12, 0, 0),
    });

    const txs = await db.query<Transaction>('SELECT * FROM transactions WHERE deleted_at IS NULL');
    expect(txs).toHaveLength(0);

    await markOnboardingSeen();
    expect((await readOnboardingSnapshot()).onboardingSeen).toBe(true);
  });

  it('re-arms onboarding auto-open immediately after Menu -> Reset account without page reload', async () => {
    // User previously skipped/dismissed onboarding in this session
    let dismissedAutoOpenSession = true;
    await markOnboardingSeen();
    await dismissOnboardingNudge();

    const beforeResetSnap = await readOnboardingSnapshot();
    expect(beforeResetSnap.onboardingSeen).toBe(true);
    expect(beforeResetSnap.nudgeDismissed).toBe(true);

    const beforeVis = decideOnboardingVisibility({
      isDbHydrated: true,
      authLoading: false,
      isSyncing: false,
      ...beforeResetSnap,
      isWizardOpen: false,
    });
    expect(beforeVis.shouldAutoOpenWizard).toBe(false);
    expect(
      canDisplayOnboardingWizard({
        isDbHydrated: true,
        manualWizardOpen: false,
        shouldAutoOpenWizard: beforeVis.shouldAutoOpenWizard,
        dismissedAutoOpenSession,
      })
    ).toBe(false);

    // Subscribe to reset bus (as LedgerScreen does) and run Menu -> Reset account flow
    const unsub = subscribeResetOnboarding(() => {
      dismissedAutoOpenSession = false;
    });

    await db.clearAllLocalData();
    emitResetOnboarding();
    unsub();

    expect(dismissedAutoOpenSession).toBe(false);

    const afterResetSnap = await readOnboardingSnapshot();
    expect(afterResetSnap).toEqual({
      txCount: 0,
      budgetCount: 0,
      onboardingSeen: false,
      nudgeDismissed: false,
    });

    const afterVis = decideOnboardingVisibility({
      isDbHydrated: true,
      authLoading: false,
      isSyncing: false,
      ...afterResetSnap,
      isWizardOpen: false,
    });
    expect(afterVis).toEqual({
      shouldAutoOpenWizard: true,
      nudgeKind: 'both',
    });
    expect(
      canDisplayOnboardingWizard({
        isDbHydrated: true,
        manualWizardOpen: false,
        shouldAutoOpenWizard: afterVis.shouldAutoOpenWizard,
        dismissedAutoOpenSession,
      })
    ).toBe(true);
  });
});
