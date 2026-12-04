# Prumo — New-User Onboarding & Missing-Setup Nudge Design

**Date:** 2026-12-04  
**Status:** Approved

---

## 1. Intent & Why

Unlike backward-looking expense trackers, **Prumo** is a forward-looking daily cashflow ledger: its value only clicks once **money available today**, **recurring income & fixed bills**, and **everyday variable budget (`Previsão do Diário`)** meet on the sheet to turn every day's projected **Saldo** green or red.

Previously, `app/(tabs)/index.tsx` only showed a passive `welcomeBanner` when **both** `transactions` and `budget_categories` were empty. Adding a single transaction hid the banner before the user ever configured `Previsão do Diário` (and vice versa), and entering mid-month recurring salaries/bills without anchoring today's real bank balance caused today's Saldo to look wrong.

**Core outcome (decided with user):** Right as onboarding finishes, the user lands on the Ledger and immediately sees:
1. **Whether their Saldo is green or red** through the month, and
2. **That today's Saldo is accurate** relative to their real bank balance right now.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
1. **Auto-open a fast, skippable 3-step setup wizard** (`ResponsiveModal` on both Web/Desktop and Mobile) on first open when both `transactions` and `budget_categories` are empty and local flag `onboarding_seen !== '1'`.
2. **Accurate mid-month balance anchoring:**
   - **Step 1 (`Saldo de hoje`):** Captures how much money the user actually has available right now (positive, zero, or negative/overdrawn) and records it on **today's date**.
   - **Step 2 (`Entradas & Contas fixas`):** Captures recurring monthly incomes and fixed bills (`dayOfMonth` `1..31`) and schedules each item on its **next upcoming occurrence** so already-settled items from earlier in the current month are never double-counted on top of today's balance.
   - **Step 3 (`Previsão do Diário` + Live Reveal):** Captures monthly variable spending categories (`budget_categories`), displays the live daily allowance (`total / daily_divisor`), and shows a **live Green/Red Saldo preview** (**Hoje** + **Fim do mês**) before the user clicks **"Ver meu Prumo"**.
3. **Catch partial setups (`Smart Missing-Step Nudge`):** Replace the old `welcomeBanner` in `app/(tabs)/index.tsx` with a compact, dismissible bar at the top of the Ledger whenever **either** `transactions` is empty **or** `budget_categories` is empty (until dismissed). Clicking the bar opens the wizard directly at the missing step (`Step 1` if transactions are missing; `Step 3` if only `Previsão do Diário` is missing).
4. **Cloud Sync escape hatch:** Include a clear *"Já usa o Prumo? Entrar na conta"* action on Step 1 for returning users on a fresh device so they can sign in and pull remote data instead of entering placeholder data.
5. **Re-launchable from Menu:** Provide a *"Configuração inicial"* item in `app/(tabs)/menu.tsx` to reopen the wizard anytime.

### Non-Goals
- Credit cards (`credit_cards`), installment purchases, savings (`savings`), and custom tags/keywords are excluded from the onboarding wizard so first-run setup finishes in under 60 seconds.

### Anti-Goals (Failure Modes to Prevent)
- **Startup flash:** Never flash the onboarding modal or nudge bar while initial SQLite/`WebStorageSQLFallback` queries are still loading or while `AuthContext` is restoring a session / actively running initial cloud sync (`authLoading || syncState === 'syncing'`).
- **Mid-month double-counting:** Never backdate Step 2 recurring bills/salary to earlier days of the current month when a Step 1 `Saldo de hoje` is being recorded.
- **Cloud config pollution:** Never upload device-local onboarding flags (`onboarding_seen`, `onboarding_nudge_dismissed`) to Supabase `user_config`.

---

## 3. Approaches Considered

1. **Approach 1 — Guided 3-Step Setup Wizard + Smart Missing-Step Nudge *(Selected)***
   - Auto-opens a 3-step `ResponsiveModal` when completely empty, and shows a compact targeted nudge bar on the Ledger whenever *either* `transactions` or `budget_categories` is still empty (opening the modal directly to the missing step), plus a `Menu` entry.
   - *Trade-off:* Slightly more UI state than a banner-only or wizard-only flow, **chosen** because it delivers the immediate green/red reveal while directly handling half-configured accounts.
2. **Approach 2 — First-Run Wizard Only (No Ledger Nudge After Skip)**
   - Runs the modal once and never nudges again on the Ledger even if `budget_categories` or `transactions` remains empty.
   - *Rejected:* Users who tap "Pular" to look around first lose the guided prompt to add missing transactions or `Previsão do Diário`.
3. **Approach 3 — Inline Ledger Checklist Linking to Existing Screens**
   - Puts a checklist on the Ledger linking out to `/add` and `/daily-calculation`.
   - *Rejected:* Bounces users across separate screens, requires manual mid-month date reasoning, and loses the cohesive live Saldo preview.

---

## 4. Detailed Behavior & Data Model

### 4.1 Hydration & Trigger State (`useOnboardingState` — Builder Call)
- Uses an explicit async hydration query (`Promise.all` reading active row counts of `transactions`, `budget_categories`, and `config` keys `onboarding_seen` & `onboarding_nudge_dismissed`) subscribed to `dbEvents` on `['transactions', 'budget_categories', 'config']`.
- Returns `isReady = false` until the initial DB query resolves **and** `!authLoading && syncState !== 'syncing'`.
- **Auto-open Wizard condition:** `isReady && txCount === 0 && budgetCount === 0 && !user && onboardingSeen !== '1'`. (If `user` is signed in and post-sync counts are still `0/0`, auto-open also triggers once `syncState !== 'syncing'`.)
- **Show Ledger Nudge Bar condition:** `isReady && !isWizardOpen && nudgeDismissed !== '1' && (txCount === 0 || budgetCount === 0)`.
  - Missing both (`txCount === 0 && budgetCount === 0`): *"Configure seu saldo inicial, contas fixas e Previsão do Diário"* → opens Wizard at **Step 1**.
  - Missing only transactions (`txCount === 0 && budgetCount > 0`): *"Adicione seu saldo de hoje e contas fixas para projetar seus Saldos"* → opens Wizard at **Step 1**.
  - Missing only `Previsão do Diário` (`txCount > 0 && budgetCount === 0`): *"Falta configurar sua Previsão do Diário para descontar gastos variáveis futuros"* → opens Wizard at **Step 3**.
  - Dismiss (`X`) writes `onboarding_nudge_dismissed = '1'` via `setConfigValue`. Note: if both `txCount > 0 && budgetCount > 0`, the nudge hides automatically without needing dismissal.

### 4.2 Local-Only Config Keys *(Builder Call)*
Add `'onboarding_seen'` and `'onboarding_nudge_dismissed'` to `LOCAL_ONLY_CONFIG_KEYS` in `src/services/sync.ts` (and `serializeBackup` already strips `LOCAL_ONLY_CONFIG_KEYS`). Because `db.clearAllLocalData()` clears `config`, full data resets naturally restore onboarding for fresh testing/re-setup.

### 4.3 Wizard Steps & Data Persistence

All wizard inputs are held in draft React state inside `OnboardingModal` so the user can step back/forward freely (`1 ↔ 2 ↔ 3`) and see a live preview in Step 3 before writing anything to SQLite. Clicking **"Pular por agora"** or closing the modal sets `onboarding_seen = '1'` without writing partial draft rows (leaving the Ledger Nudge Bar available if they want to resume).

#### Step 1 — `Saldo de hoje` (Current Available Balance)
- Currency input (`R$ 0,00`) with a sign toggle (`Positivo` default / `Negativo (cheque especial)` — *Builder Call* so overdrawn accounts can also anchor accurately) and an optional checkbox/skip when reopened on an account that already has transactions (`txCount > 0`, where Step 1 defaults to blank / *"Manter saldo atual"* so re-running from `Menu` doesn't duplicate `Saldo inicial`).
- Secondary link at bottom when `!user`: **"Já usa o Prumo? Entrar na conta"** → sets `onboarding_seen = '1'`, closes modal, and navigates to `/auth/login`.
- **Persistence on finish:**
  - If `openingBalance > 0`: inserts a non-recurring transaction on `today` (`toLocalNoonIso(today)`): `type: 'income'`, `amount: openingBalance`, `description: t('onboarding.opening_balance_desc')` (`"Saldo inicial"` / `"Opening balance"`).
  - If `openingBalance < 0`: inserts a non-recurring transaction on `today`: `type: 'expense'`, `amount: Math.abs(openingBalance)`, `description: t('onboarding.opening_balance_desc')`.
  - If `openingBalance === 0` or skipped: inserts no transaction.

#### Step 2 — `Entradas & Contas fixas` (Monthly Recurring Movements)
- Preset quick-add chips (*Builder Call*):
  - Incomes (`type: 'income'`): *Salário*, *Renda extra*
  - Fixed Expenses (`type: 'expense'`): *Aluguel / Moradia*, *Condomínio*, *Luz / Água / Gás*, *Internet / Celular*, *Assinaturas*
  - Plus **"+ Adicionar outro"** custom row (`type: 'income' | 'expense'`, `description`, `amount`, `dayOfMonth: 1..31`).
- **Next Upcoming Occurrence Rule (`resolveNextOccurrenceDate(dayOfMonth, today)` in `src/utils/onboardingSchedule.ts`):**
  - Given `today` (year `Y`, month `M`, day `D`) and desired `dayOfMonth` (`1..31`):
    - Let `clampedThisMonth = Math.min(dayOfMonth, daysInMonth(Y, M))`.
    - If Step 1 is recording a `Saldo de hoje` (`hasOpeningBalanceAnchor === true`):
      - If `clampedThisMonth > D`: schedule in **current month** `(Y, M, clampedThisMonth)` (still upcoming this month).
      - If `clampedThisMonth <= D`: schedule in **next month** `(Y', M + 1, Math.min(dayOfMonth, daysInMonth(Y', M + 1)))` (already reflected in today's bank balance; *Builder Call* on `=== D` with a visible date badge on each row, e.g. *"Próx: 05/jan"*, and a 1-tap toggle to *"Ainda vai cair hoje"* if `clampedThisMonth === D`).
    - If Step 1 did **not** record a new `Saldo de hoje` (`hasOpeningBalanceAnchor === false`): still default to next upcoming (`>= D` this month, `< D` next month) with the same visible date badge.
- **Persistence on finish:** Each valid row (`amount > 0 && description.trim()`) inserts a transaction with `is_recurring = 1`, `recurring_frequency = 'monthly'`, `recurring_indefinite = 1`, `date = toLocalNoonIso(startDate)`.

#### Step 3 — `Previsão do Diário` + Live Green/Red Saldo Preview
- Preset quick-add chips (*Builder Call*): *Mercado*, *Restaurante / Delivery*, *Transporte / Combustível*, *Farmácia*, *Lazer*, plus **"+ Adicionar categoria"**.
- Selector for `daily_divisor` (`28`, `30`, `31` — defaults to current `useConfigValue('daily_divisor', '30')`).
- **Live Summary Card (the "Aha" Preview):**
  - Combines existing `filteredAllTransactions` + draft Step 1 & Step 2 transactions, and existing `categories` + draft Step 3 categories (`calculateDailyBudget`), then calls `computeDailyLedger` (`src/utils/ledgerEngine.ts`) from `startOfMonth(today)` to `endOfMonth(today)`!
  - Displays:
    1. **Meta diária (`Previsão do Diário`):** `R$ X,XX / dia`
    2. **Saldo de hoje:** formatted currency styled with `getBalanceStatusColors(todayBalance, ...)` (so the user immediately verifies *"is today's saldo right?"*)
    3. **Saldo projetado no fim do mês:** formatted currency + distinct **Green (`Em dia / Positivo`)** vs **Red (`No vermelho / Atenção`)** status pill from `getBalanceStatusColors(endOfMonthBalance, ...)`!
- **Commit Action (`"Ver meu Prumo"` / `"Concluir"`):**
  - Executes a single atomic `db.withTransactionAsync` inserting all non-empty Step 1 + Step 2 `transactions`, Step 3 `budget_categories`, updating `daily_divisor` (if changed), and setting `onboarding_seen = '1'` (stamping `user_id` if signed in, matching `useTransaction.ts`).
  - Closes modal and triggers `jumpToToday()` so the Ledger immediately focuses on today's row/month with all green/red balances live!

---

## 5. Constraints & Accessibility
- **Bilingual (`pt` / `en`):** All labels, preset chip names, nudge copy, and `Menu` items live in `src/context/translations.ts`.
- **Theme & Contrast:** Uses `useAppTheme()` tokens (`colors.brand`, `colors.brandOn`, `colors.brandText`, and `getBalanceStatusColors`) so all 5 Prumo color schemes pass WCAG AA in Light and Dark mode.
- **Responsive Layout:** Built inside `ResponsiveModal` (`maxWidth={540}`) with `KeyboardAvoidingView` + scrollable step body so both `390×844` mobile and `1280×800` desktop work cleanly without clipping.

---

## 6. Left to the Builder
- Exact visual spacing, step progress dots/bar styling, preset chip icons from `lucide-react-native`, and keyboard focus progression between amount and description inputs.
- File decomposition across `src/utils/onboardingSchedule.ts` (+ `.test.ts`), `src/hooks/useOnboardingState.ts`, and `src/components/Onboarding/OnboardingModal.tsx` + `OnboardingNudgeBanner.tsx`.
