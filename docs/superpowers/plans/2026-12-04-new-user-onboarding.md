# New-User Onboarding & Missing-Setup Nudge Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a skippable 3-step onboarding wizard and targeted missing-step ledger nudge that anchor today's real balance, schedule recurring monthly income/bills on their next upcoming occurrence, configure `Previsão do Diário`, and reveal an immediate green/red balance projection.

**Architecture:** Extract pure scheduling, live preview calculation, and visibility gating into `src/utils/onboardingSchedule.ts` (consuming `computeDailyLedger` and `calculateDailyBudget`), add an async-hydrated `useOnboardingState` + atomic SQLite `commitOnboardingSetup` helper in `src/hooks/useOnboardingState.ts`, and render `OnboardingModal` + `OnboardingNudgeBanner` inside `app/(tabs)/index.tsx` with a re-launch entry in `app/(tabs)/menu.tsx`.

**Tech Stack:** Expo SDK 56, React Native 0.85 + React Native Web, TypeScript (`strict`), `expo-sqlite` + `WebStorageSQLFallback`, `date-fns`, `lucide-react-native`, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-04-new-user-onboarding-design.md`

## Global Constraints

- Relative imports only (`../../src/...`); `tsconfig.json` defines no `@/*` path alias.
- Never rename existing storage identifiers (`'sheeting.db'`, `'sheeting_web_db_v1'`, `'@sheeting_theme'`, `'sheeting-sidebar-collapsed'`).
- Add `'onboarding_seen'` and `'onboarding_nudge_dismissed'` to `LOCAL_ONLY_CONFIG_KEYS` in `src/services/sync.ts` so device-local onboarding flags are never uploaded to Supabase `user_config` or exported in JSON backups.
- Never flash the wizard or nudge bar while initial DB queries are unresolved or while `authLoading || syncState === 'syncing'`.
- All user-visible copy must exist in both `translations.pt` and `translations.en` in `src/context/translations.ts`.
- Use `useAppTheme()` tokens (`colors.brand`, `colors.brandOn`, `colors.brandText`) and `getBalanceStatusColors(...)` so all 5 Prumo color schemes meet WCAG AA contrast in Light and Dark modes.
- Windows PowerShell shell: chain commands with `;` (never `&&`) and do not rely on `rg`.

## Review Focus

1. **Month-end clamping across short/leap months:** Entering `dayOfMonth = 31` on Jan 31 (with opening balance anchor) must schedule on Feb 28 (or Feb 29 in a leap year), and `dayOfMonth = 31` on Apr 10 must clamp to Apr 30 without rolling into May 1.
2. **December-to-January year rollover:** Entering `dayOfMonth = 5` on Dec 18 must schedule on `Jan 5` of `year + 1`, not Jan 5 of the current year.
3. **Same-day (`dayOfMonth === today`) toggle with opening balance anchor:** When `hasOpeningBalanceAnchor === true` and `dayOfMonth === today.getDate()`, scheduling defaults to **next month** (avoiding double-counting what already hit today's bank balance), unless `forceToday === true` ("Ainda vai cair hoje") is explicitly enabled on that row.
4. **Overdrawn negative opening balance & incomplete draft rows:** An overdrawn Step 1 balance (`-350`) must anchor `todayBalance` to `-350` (`type: 'expense'`, `amount: 350`), and half-typed rows with `amount <= 0`, `NaN`, or blank `description` must be ignored without poisoning preview totals with `NaN`.
5. **Startup hydration & cloud-sync gating:** When `txCount === 0 && budgetCount === 0` only because the initial async DB read hasn't resolved yet (`isDbHydrated === false`) or initial auth/cloud sync is running (`authLoading === true` or `isSyncing === true`), neither the modal nor the nudge bar may appear.

---

### Task 1: Pure Onboarding Scheduling, Draft Preview, Visibility Gate & Bus

**Files:**
- Create: `src/utils/onboardingSchedule.ts`
- Modify: `src/services/sync.ts:44-48`
- Test: `src/utils/onboardingSchedule.test.ts`

**Interfaces:**
- Consumes:
  - `computeDailyLedger` from `src/utils/ledgerEngine.ts`
  - `calculateDailyBudget` from `src/utils/budgetCalc.ts`
  - `toLocalNoonDate`, `toLocalNoonIso`, `toDateKey` from `src/utils/dateKey.ts`
  - `Transaction`, `BudgetCategory`, `CreditCard` from `src/db/db.ts`
- Produces (exported from `src/utils/onboardingSchedule.ts`):
  - `export type OnboardingStep = 1 | 2 | 3;`
  - `export type OnboardingNudgeKind = 'both' | 'transactions' | 'daily' | null;`
  - `export interface RecurringDraftItem { id: string; type: 'income' | 'expense'; description: string; amount: number; dayOfMonth: number; forceToday?: boolean; }`
  - `export interface BudgetDraftItem { id: string; name: string; monthlyAmount: number; }`
  - `export function resolveNextOccurrenceDate(dayOfMonth: number, today: Date, options?: { hasOpeningBalanceAnchor?: boolean; forceToday?: boolean }): Date`
  - `export function buildOnboardingDraftPreview(params: { existingTransactions: Transaction[]; existingCategories: BudgetCategory[]; creditCards?: CreditCard[]; openingBalance: number; includeOpeningBalance: boolean; recurringDrafts: RecurringDraftItem[]; budgetDrafts: BudgetDraftItem[]; dailyDivisor: number; today?: Date }): { dailyAllowance: number; monthlyVariableTotal: number; todayBalance: number; endOfMonthBalance: number }`
  - `export function decideOnboardingVisibility(params: { isDbHydrated: boolean; authLoading: boolean; isSyncing: boolean; txCount: number; budgetCount: number; onboardingSeen: boolean; nudgeDismissed: boolean; isWizardOpen: boolean }): { shouldAutoOpenWizard: boolean; nudgeKind: OnboardingNudgeKind }`
  - `export function emitOpenOnboarding(step?: OnboardingStep): void`
  - `export function subscribeOpenOnboarding(listener: (step: OnboardingStep) => void): () => void`
  - `export function consumePendingOnboardingStep(): OnboardingStep | null`

- [ ] **Step 1: Write the failing unit tests in `src/utils/onboardingSchedule.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import { LOCAL_ONLY_CONFIG_KEYS } from '../services/sync';
import { toDateKey } from './dateKey';
import {
  buildOnboardingDraftPreview,
  consumePendingOnboardingStep,
  decideOnboardingVisibility,
  emitOpenOnboarding,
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
    expect(decideOnboardingVisibility({ ...base, onboardingSeen: true, txCount: 3, budgetCount: 0 })).toEqual({
      shouldAutoOpenWizard: false,
      nudgeKind: 'daily',
    });
    expect(decideOnboardingVisibility({ ...base, onboardingSeen: true, txCount: 0, budgetCount: 2 })).toEqual({
      shouldAutoOpenWizard: false,
      nudgeKind: 'transactions',
    });
    expect(decideOnboardingVisibility({ ...base, onboardingSeen: true, txCount: 3, budgetCount: 2 })).toEqual({
      shouldAutoOpenWizard: false,
      nudgeKind: null,
    });
    expect(decideOnboardingVisibility({ ...base, onboardingSeen: true, nudgeDismissed: true })).toEqual({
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
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/utils/onboardingSchedule.test.ts`
Expected: FAIL with module `./onboardingSchedule` not found.

- [ ] **Step 3: Add `'onboarding_seen'` and `'onboarding_nudge_dismissed'` to `LOCAL_ONLY_CONFIG_KEYS` in `src/services/sync.ts` and implement `src/utils/onboardingSchedule.ts`**

Clamp `dayOfMonth` to `[1, 31]` (`Math.min(31, Math.max(1, Math.round(dayOfMonth || 1)))`), compute month-end via `getDaysInMonth` from `date-fns`, return local-noon `Date`s (`new Date(y, m, d, 12, 0, 0, 0)`), and synthesize draft `Transaction[]` + `BudgetCategory[]` inside `buildOnboardingDraftPreview` before delegating to `calculateDailyBudget` and `computeDailyLedger` (`startOfMonth(today)`..`endOfMonth(today)`). When `isWizardOpen === true`, `decideOnboardingVisibility` returns `nudgeKind: null` and `shouldAutoOpenWizard: false`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/utils/onboardingSchedule.test.ts src/services/sync.stress.test.ts src/utils/dataExport.test.ts`
Expected: PASS (all suites green).

- [ ] **Step 5: Commit**

```powershell
git add src/utils/onboardingSchedule.ts src/utils/onboardingSchedule.test.ts src/services/sync.ts; git commit -m "feat(onboarding): add scheduling, preview math, visibility gate, and local config keys"
```

---

### Task 2: Hydrated Onboarding State Hook, Atomic Persistence & Bilingual Copy

**Files:**
- Create: `src/hooks/useOnboardingState.ts`
- Modify: `src/context/translations.ts`
- Test: `src/hooks/useOnboardingState.test.ts`

**Interfaces:**
- Consumes:
  - `RecurringDraftItem`, `BudgetDraftItem`, `OnboardingNudgeKind`, `decideOnboardingVisibility`, `resolveNextOccurrenceDate` from `src/utils/onboardingSchedule.ts`
  - `db`, `dbEvents`, `setConfigValue`, `nowIso` from `src/db/db.ts`
  - `useAuth` from `src/context/AuthContext.tsx`
- Produces (exported from `src/hooks/useOnboardingState.ts`):
  - `export interface CommitOnboardingInput { openingBalance: number; includeOpeningBalance: boolean; openingDescription: string; recurringDrafts: RecurringDraftItem[]; budgetDrafts: BudgetDraftItem[]; dailyDivisor: number; userId?: string | null; today?: Date; idGenerator?: () => string; }`
  - `export async function commitOnboardingSetup(input: CommitOnboardingInput): Promise<void>`
  - `export async function markOnboardingSeen(): Promise<void>`
  - `export async function dismissOnboardingNudge(): Promise<void>`
  - `export function useOnboardingState(isWizardOpen: boolean): { isDbHydrated: boolean; txCount: number; budgetCount: number; shouldAutoOpenWizard: boolean; nudgeKind: OnboardingNudgeKind; markSeen: () => Promise<void>; dismissNudge: () => Promise<void> }`

- [ ] **Step 1: Write the failing unit tests in `src/hooks/useOnboardingState.test.ts`**

Test:
1. `Object.keys(translations.pt)` and `Object.keys(translations.en)` contain identical keys including the new `onboarding.*` and `menu.onboarding*` entries.
2. `commitOnboardingSetup` against `db` (using `await db.clearAllLocalData()` in `beforeEach`):
   - Negative `openingBalance: -250` with `includeOpeningBalance: true` inserts an `'expense'` transaction of `amount: 250` on `today` (`isRecurring === false`).
   - `includeOpeningBalance: false` (or `openingBalance: 0`) inserts no opening balance transaction.
   - Valid `recurringDrafts` insert `is_recurring = 1`, `recurring_frequency = 'monthly'`, `recurring_indefinite = 1` on their `resolveNextOccurrenceDate`, while skipping blank/zero drafts.
   - Valid `budgetDrafts` insert into `budget_categories`, set `daily_divisor` in `config`, set `onboarding_seen = '1'`, and clear `onboarding_nudge_dismissed = '0'`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/hooks/useOnboardingState.test.ts`
Expected: FAIL with module `./useOnboardingState` not found.

- [ ] **Step 3: Add `onboarding.*` and `menu.onboarding*` keys to `src/context/translations.ts` and implement `src/hooks/useOnboardingState.ts`**

Required translation keys in both `pt` and `en`:
- `menu.onboarding`: `'Configuração inicial'` / `'Initial setup'`
- `menu.onboarding_sub`: `'Ajustar saldo de hoje, fixos e meta diária'` / `'Set today’s balance, fixed bills, and daily target'`
- `onboarding.step_of`: `'Passo {current} de {total}'` / `'Step {current} of {total}'`
- `onboarding.skip`: `'Pular por agora'` / `'Skip for now'`
- `onboarding.back`: `'Voltar'` / `'Back'`
- `onboarding.next`: `'Continuar'` / `'Continue'`
- `onboarding.finish`: `'Ver meu Prumo'` / `'See my Prumo'`
- `onboarding.sign_in_prompt`: `'Já usa o Prumo? Entrar na conta'` / `'Already use Prumo? Sign in'`
- `onboarding.opening_balance_desc`: `'Saldo inicial'` / `'Opening balance'`
- `onboarding.step1_title`, `onboarding.step1_sub`, `onboarding.positive`, `onboarding.negative`, `onboarding.keep_current_balance`
- `onboarding.step2_title`, `onboarding.step2_sub`, `onboarding.day_label`, `onboarding.next_date_prefix`, `onboarding.hits_today_toggle`, `onboarding.add_custom_fixed`
- Preset labels: `onboarding.preset.salary`, `onboarding.preset.extra_income`, `onboarding.preset.rent`, `onboarding.preset.condo`, `onboarding.preset.utilities`, `onboarding.preset.internet`, `onboarding.preset.subscriptions`, `onboarding.preset.groceries`, `onboarding.preset.dining`, `onboarding.preset.transport`, `onboarding.preset.pharmacy`, `onboarding.preset.leisure`
- `onboarding.step3_title`, `onboarding.step3_sub`, `onboarding.add_custom_category`, `onboarding.preview_title`, `onboarding.preview_daily`, `onboarding.preview_today`, `onboarding.preview_eom`, `onboarding.status_green`, `onboarding.status_red`
- `onboarding.nudge_both`, `onboarding.nudge_tx`, `onboarding.nudge_daily`, `onboarding.nudge_cta`

In `commitOnboardingSetup`, wrap all SQL writes inside a single `await db.withTransactionAsync(async () => { ... })` using `Crypto.randomUUID()` as default `idGenerator`. In `useOnboardingState`, query counts + `onboarding_seen` / `onboarding_nudge_dismissed` asynchronously via `Promise.all` and subscribe to `dbEvents` for `['transactions', 'budget_categories', 'config']`, flipping `isDbHydrated = true` only after the first `Promise.all` resolves.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/hooks/useOnboardingState.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add src/hooks/useOnboardingState.ts src/hooks/useOnboardingState.test.ts src/context/translations.ts; git commit -m "feat(onboarding): add hydrated state hook, atomic DB commit, and i18n copy"
```

---

### Task 3: `OnboardingModal`, `OnboardingNudgeBanner`, Ledger Integration & Menu Entry

**Files:**
- Create: `src/components/Onboarding/OnboardingModal.tsx`
- Create: `src/components/Onboarding/OnboardingNudgeBanner.tsx`
- Modify: `app/(tabs)/index.tsx:70-75,252-322,358-455`
- Modify: `app/(tabs)/menu.tsx:390-405`

**Interfaces:**
- Consumes:
  - `OnboardingStep`, `OnboardingNudgeKind`, `RecurringDraftItem`, `BudgetDraftItem`, `resolveNextOccurrenceDate`, `buildOnboardingDraftPreview`, `emitOpenOnboarding`, `subscribeOpenOnboarding`, `consumePendingOnboardingStep` from `src/utils/onboardingSchedule.ts`
  - `useOnboardingState`, `commitOnboardingSetup` from `src/hooks/useOnboardingState.ts`
  - `ResponsiveModal` from `src/components/ui/ResponsiveModal.tsx`
  - `getBalanceStatusColors` from `src/utils/balanceStatus.ts`
- Produces:
  - `OnboardingModal` (`props: { visible: boolean; initialStep?: OnboardingStep; existingTransactions: Transaction[]; existingCategories: BudgetCategory[]; creditCards: CreditCard[]; defaultDivisor: number; onClose: () => void; onCompleted: () => void }`)
  - `OnboardingNudgeBanner` (`props: { kind: Exclude<OnboardingNudgeKind, null>; onAction: (step: OnboardingStep) => void; onDismiss: () => void }`)

- [ ] **Step 1: Create `src/components/Onboarding/OnboardingNudgeBanner.tsx`**

Render a compact, accessible banner (`backgroundColor: colors.surface`, `borderColor: colors.border`) displaying the localized message for `kind` (`'both'` / `'transactions'` → opens Step `1`; `'daily'` → opens Step `3`), a primary CTA pill (`backgroundColor: colors.brand`, text/icon `colors.brandOn`), and a dismiss `X` button (`hitSlop={8}`).

- [ ] **Step 2: Create `src/components/Onboarding/OnboardingModal.tsx`**

Build inside `ResponsiveModal` (`maxWidth={540}`):
- Header: Step indicator (`1/3`, `2/3`, `3/3`) + `"Pular por agora"` / `X` close action.
- **Step 1 (`Saldo de hoje`):**
  - If `existingTransactions.length > 0`, show a toggleable *"Manter saldo atual"* chip (default on so reopening from `Menu` doesn't duplicate `Saldo inicial` unless the user opts in or types a non-zero amount).
  - Currency digit input (`formatAmountDigits`) + `Positivo` / `Negativo` segmented pill.
  - When `!user`, show *"Já usa o Prumo? Entrar na conta"* link at bottom (calls `onClose()` and `router.push('/auth/login')`).
- **Step 2 (`Entradas & Contas fixas`):**
  - Preset chips (*Salário*, *Renda extra*, *Aluguel / Moradia*, *Condomínio*, *Luz / Água / Gás*, *Internet / Celular*, *Assinaturas*) + `"+ Adicionar outro"`. Tapping a preset appends an editable row (`type` badge, `description`, `amount` input, `dayOfMonth` `1..31` input, remove button, and the resolved next-occurrence date badge from `resolveNextOccurrenceDate`).
  - When `hasOpeningBalanceAnchor && clampedDay === today.getDate()`, render a compact 1-tap toggle chip on that row to flip `forceToday` (*"Ainda vai cair hoje"* vs *"Próx mês"*).
- **Step 3 (`Previsão do Diário` + Live Green/Red Preview):**
  - Preset chips (*Mercado*, *Restaurante / Delivery*, *Transporte / Combustível*, *Farmácia*, *Lazer*) + `"+ Adicionar categoria"`, editable monthly amount rows, and `28 / 30 / 31` divisor pills.
  - Live Preview Card powered by `buildOnboardingDraftPreview(...)` and `getBalanceStatusColors(...)`: displays **Meta diária** (`R$ X / dia`), **Saldo de hoje**, and **Fim do mês** with a clear Green (`onboarding.status_green`) vs Red (`onboarding.status_red`) status badge.
  - Primary button `"Ver meu Prumo"` calls `commitOnboardingSetup(...)` inside `try/catch` (reporting errors via `appAlert`), then invokes `onCompleted()`.

- [ ] **Step 3: Wire `OnboardingModal` & `OnboardingNudgeBanner` into `app/(tabs)/index.tsx` and add `Menu` trigger in `app/(tabs)/menu.tsx`**

- In `app/(tabs)/index.tsx`:
  - Remove `dismissedWelcome` state and the old `welcomeBanner` JSX/styles.
  - Add `[wizardOpen, setWizardOpen]` + `[wizardInitialStep, setWizardInitialStep]` state; auto-open once when `shouldAutoOpenWizard` becomes `true` (calling `markSeen()` if the user skips/closes); subscribe to `consumePendingOnboardingStep()` / `subscribeOpenOnboarding(...)`.
  - Render `OnboardingNudgeBanner` when `nudgeKind !== null` above `DesktopLedgerGrid` (desktop) and as `ListHeaderComponent` (mobile `FlatList`).
  - Render `OnboardingModal` (lazy-mounted when `wizardOpen` is `true`), calling `setWizardOpen(false); jumpToToday();` in `onCompleted`.
- In `app/(tabs)/menu.tsx`:
  - Add a `SettingItem` under `menu.settings_section` (using `Sparkles` or `Compass` from `lucide-react-native`) with `label={t('menu.onboarding')}` and `value={t('menu.onboarding_sub')}`, calling `emitOpenOnboarding(1); router.navigate('/');`.

- [ ] **Step 4: Run full verification suite (`test`, `typecheck`, `lint`, `build:web`)**

Run: `npm test; npm run typecheck; npm run lint; npm run build:web`
Expected:
- `npm test`: all test suites PASS (`0` failures)
- `npm run typecheck`: `0` errors
- `npm run lint`: `0` errors
- `npm run build:web`: exports `dist/` and patches `dist/index.html` cleanly (`exit 0`)

- [ ] **Step 5: Commit**

```powershell
git add src/components/Onboarding/OnboardingModal.tsx src/components/Onboarding/OnboardingNudgeBanner.tsx app/(tabs)/index.tsx app/(tabs)/menu.tsx docs/superpowers/specs/2026-12-04-new-user-onboarding-design.md docs/superpowers/plans/2026-12-04-new-user-onboarding.md; git commit -m "feat(onboarding): add 3-step onboarding wizard and smart missing-setup nudge"
```
