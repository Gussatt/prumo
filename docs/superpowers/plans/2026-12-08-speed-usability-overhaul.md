# Prumo Speed & Usability Overhaul Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate redundant SQLite queries/projections and cut daily transaction logging, search, edit, duplicate, and delete-undo flows down to 1–2 interactions across Desktop Web and Mobile (Android/iOS).

**Architecture:** Introduce a table-scoped in-memory `SQLQueryCache` (with in-flight query deduplication) underneath `useSQL` plus a single `FinanceDataProvider` computing shared ledger/forecast data once for all tabs. Build a Compact Mobile Ledger + direct empty-cell add on top, collapse the 2-step `+` flow into a 1-step entry sheet with inline type pills, `Enter`-to-save, recent presets, live auto-tag preview, Duplicate, and a global 5-second Undo `ToastHost`, and add an accent-insensitive Global Search & Command Palette (`⌘K` / `/`) with desktop keyboard shortcuts.

**Tech Stack:** Expo SDK 56, React 19, React Native 0.85 + React Native Web, Expo Router, `expo-sqlite` + `WebStorageSQLFallback`, TypeScript, Vitest, ESLint (`--max-warnings 0`).

**Spec:** `docs/superpowers/specs/2026-12-08-speed-usability-overhaul-design.md`

## Global Constraints

- Relative imports only (`tsconfig.json` has no `@/*` path alias).
- Preserve all existing local storage keys verbatim: `'sheeting.db'`, `'sheeting_web_db_v1'`, `'@sheeting_theme'`, `'@prumo_color_scheme'`, `'sheeting-sidebar-collapsed'`.
- Maintain strict 1:1 key parity between `translations.pt` and `translations.en` in `src/context/translations.ts` (`useOnboardingState.test.ts` enforces this).
- Pure modules (`src/db/queryCache.ts`, `src/utils/ledgerWindow.ts`, `src/utils/recentPresets.ts`, `src/utils/transactionSearch.ts`) must have zero top-level `react-native` runtime imports so Node Vitest runs without mocks.
- Zero `eslint-disable` comments; `npm run lint` (`eslint . --max-warnings 0`), `npm run typecheck`, `npm test`, `npm run build:web`, and `node scripts/verify-web-build.mjs` must all pass.
- Web-only keyboard shortcuts (`⌘K`, `/`, `N`, `T`, `←/→`) must ignore events when typing in `input`/`textarea`/`contentEditable` or when another modal is open.
- Zero regressions to financial math (`ledgerEngine.ts`, `creditCardCycle.ts`, `recurrence.ts`, `installments.ts`, `budgetCalc.ts`).

## Review Focus

1. **Stale cache after `clearAllLocalData()`, Cloud Sync, or Backup Restore:** When `dbEvents.next(undefined)` fires (full table reset), `SQLQueryCache` must drop every cached entry and every in-flight promise so a pre-reset query cannot resolve after the reset and repopulate stale rows.
2. **Undo delete toast vs. concurrent deletes or Cloud Sync:** Deleting row A, then deleting row B within 5s must replace the toast cleanly (never restoring the wrong IDs); tapping Undo must restore all soft-deleted IDs (single or full installment group) with a fresh `updated_at = nowIso()` so Cloud Sync propagates the undelete.
3. **Desktop keyboard shortcuts colliding with open modals or text inputs:** Pressing `N`, `T`, or `/` while typing in `CommandPaletteModal`, `MovementModal`, `OnboardingModal`, or `TagEditorModal` must type into the input rather than triggering global shortcuts; `⌘K` / `Ctrl+K` must toggle cleanly without opening duplicate stacked modals.
4. **Compact mobile ledger with virtual daily rows & all-zero days:** Days that have only a virtual daily allowance (`virtual-...`) must still show the daily allowance sub-row in Compact mode rather than collapsing to an empty row; all-zero days must remain 1-tap addable without breaking day check-in toggles.
5. **Recent presets with installment suffixes or deleted tags/cards:** Presets derived from `"Notebook (2/6)"` must strip `(2/6)` cleanly (`"Notebook"`), ignore virtual (`virtual-*`) rows, and ignore `tagId`/`cardId` references to tags or cards that were subsequently deleted.

---

### Task 1: Reactive `SQLQueryCache` & Shared `FinanceDataContext`

**Files:**
- Create: `src/db/queryCache.ts`
- Test: `src/db/queryCache.test.ts`
- Modify: `src/db/expo-sqlite-db.ts:1-60,350-478`
- Create: `src/context/FinanceDataContext.tsx`
- Modify: `app/_layout.tsx:180-202`
- Modify: `app/(tabs)/_layout.tsx:55-102`, `app/(tabs)/index.tsx:130-185`, `app/(tabs)/tags.tsx:68-95`, `app/(tabs)/performance.tsx:150-210`

**Interfaces:**
- Produces (`src/db/queryCache.ts`):
  - `makeQueryCacheKey(query: string, params?: readonly unknown[]): string`
  - `class SQLQueryCache` with `get<T>(key: string): T[] | undefined`, `set<T>(key: string, data: T[], tables: ReadonlySet<string>): void`, `getOrFetch<T>(key: string, tables: ReadonlySet<string>, fetcher: () => Promise<T[]>): Promise<T[]>`, `invalidate(changedTables?: ReadonlySet<string>): void`, `clear(): void`
  - `export const sqlQueryCache: SQLQueryCache`
- Produces (`src/context/FinanceDataContext.tsx`):
  - `export const FinanceDataProvider: React.FC<{ children: React.ReactNode }>`
  - `export function useFinanceData(): FinanceDataValue` returning `{ transactions: Transaction[]; saldosTransactions: Transaction[]; tags: Tag[]; tagKeywords: { id: string; tagId: string; keyword: string }[]; budgetCategories: BudgetCategory[]; creditCards: CreditCard[]; dailyDivisor: number; dailyAllowance: number; futureBalances9: number[] }`

- [ ] **Step 1: Write failing tests in `src/db/queryCache.test.ts`**

Test cases:
- `caches results by query+params key and returns synchronous hit`
- `deduplicates concurrent in-flight fetches for identical keys`
- `invalidates only entries overlapping changedTables`
- `invalidates all entries and drops stale in-flight promises when invalidate(undefined) fires during an in-flight read` (pins Review Focus #1)

- [ ] **Step 2: Run test to verify failure**

Run: `npx vitest run src/db/queryCache.test.ts`  
Expected: FAIL (`Cannot find module './queryCache'`)

- [ ] **Step 3: Implement `src/db/queryCache.ts` and integrate into `src/db/expo-sqlite-db.ts`**

Implement `SQLQueryCache` with monotonic `generation` counter per cache key / global epoch so an in-flight promise started before `invalidate()` resolves without writing stale data back into the cache. In `src/db/expo-sqlite-db.ts`, wire `dbEvents.next(changedTables)` to call `sqlQueryCache.invalidate(changedTables)` before notifying subscribers, and update `useSQL` to initialize `useState<T[]>(() => sqlQueryCache.get<T>(cacheKey) ?? [])` and fetch via `sqlQueryCache.getOrFetch(...)`.

- [ ] **Step 4: Run cache & DB tests**

Run: `npx vitest run src/db/queryCache.test.ts src/db/webStorageFallback.test.ts src/services/backupRestore.test.ts`  
Expected: PASS

- [ ] **Step 5: Implement `src/context/FinanceDataContext.tsx` and wire into `app/_layout.tsx` and tabs**

Wrap `<RootNavigator />` with `<FinanceDataProvider>` in `app/_layout.tsx` (inside `<AuthProvider>`). Refactor `SidebarHorizonteItem` (`app/(tabs)/_layout.tsx`), `app/(tabs)/index.tsx`, `app/(tabs)/tags.tsx`, and `app/(tabs)/performance.tsx` to read shared `transactions`, `saldosTransactions`, `tags`, `budgetCategories`, `creditCards`, `dailyDivisor`, `dailyAllowance`, and `futureBalances9` from `useFinanceData()`.

- [ ] **Step 6: Verify typecheck, lint & tests, then commit**

Run: `npx tsc --noEmit ; npx eslint src/db src/context/FinanceDataContext.tsx "app/_layout.tsx" "app/(tabs)/_layout.tsx" "app/(tabs)/index.tsx" "app/(tabs)/tags.tsx" "app/(tabs)/performance.tsx" --max-warnings 0 ; npm test`  
Expected: PASS (0 errors, 0 warnings)

---

### Task 2: Desktop Grid Tuning & Mobile Compact Days Ledger

**Files:**
- Create: `src/utils/ledgerWindow.ts`
- Test: `src/utils/ledgerWindow.test.ts`
- Modify: `src/components/Ledger/DesktopLedgerGrid.tsx` (consume `creditCards` from `useFinanceData()`, use `shouldMountMonthBody`)
- Modify: `src/components/Ledger/LedgerRow.tsx` (Compact Days mode + 1-tap `+` affordance + direct empty-cell tap)
- Modify: `app/(tabs)/index.tsx` (`@prumo_mobile_compact_days` toggle in header, direct empty-cell add in `handleCellClick`, `getItemLayout` for single-filter mode)
- Modify: `src/context/translations.ts` (add `ledger.compact_mode`, `ledger.expanded_mode`, `ledger.quick_add_day` in strict PT/EN parity)

**Interfaces:**
- Consumes: `useFinanceData()` from Task 1.
- Produces (`src/utils/ledgerWindow.ts`):
  - `shouldMountMonthBody(monthIndex: number, visibleMonthIndex: number, todayMonthIndex: number): boolean`
  - `getVisibleRowTypes(params: { filter: string; compactMode: boolean; totals: Record<TransactionType, number>; hasVirtualDaily: boolean }): TransactionType[]`

- [ ] **Step 1: Write failing tests in `src/utils/ledgerWindow.test.ts`**

Test cases:
- `shouldMountMonthBody mounts visibleMonthIndex - 1 through +2 and always mounts todayMonthIndex`
- `getVisibleRowTypes returns all 5 types in expanded mode when filter === 'all'`
- `getVisibleRowTypes returns only non-zero or virtual-daily types in compact mode` (pins Review Focus #4)
- `getVisibleRowTypes returns empty array on all-zero days in compact mode so LedgerRow renders the single compact + row`
- `getVisibleRowTypes returns [filter] when filter !== 'all'`

- [ ] **Step 2: Run test to verify failure**

Run: `npx vitest run src/utils/ledgerWindow.test.ts`  
Expected: FAIL (`Cannot find module './ledgerWindow'`)

- [ ] **Step 3: Implement `src/utils/ledgerWindow.ts` and wire into `DesktopLedgerGrid.tsx`**

Implement `shouldMountMonthBody` and `getVisibleRowTypes`. In `DesktopLedgerGrid.tsx`, replace the inline `useSQL<CreditCard>(...)` with `useFinanceData().creditCards`, use `shouldMountMonthBody(idx, visibleMonthIdx, todayMonthIndex)` for body mounting, and wrap `MonthCard` in `React.memo`.

- [ ] **Step 4: Implement Mobile Compact Days & Direct Empty-Cell Add in `LedgerRow.tsx` and `app/(tabs)/index.tsx`**

In `app/(tabs)/index.tsx`, persist `compactDays` (`@prumo_mobile_compact_days`, default `true`) in `localStorage` on Web / `AsyncStorage` on Native, add a compact/expanded toggle icon button in the columns header bar, update `handleCellClick(type, date, total)` so tapping a cell with `total === 0` opens `/add?type=${type}&date=${dateKey}` directly (while non-zero opens `/transactions`), and provide `getItemLayout` on `FlatList` when `filter !== 'all'`. In `LedgerRow.tsx`, accept `compactMode: boolean` and `onQuickAddDay?: (date: Date) => void`: when `visibleTypes.length === 0`, render a single 48px compact row with a subtle `+` trigger; when `compactMode` has active rows, show a small `+` button under the day number or row edge for 1-tap additional entry on that day. Add PT/EN keys in `src/context/translations.ts`.

- [ ] **Step 5: Verify lint, typecheck & tests**

Run: `npx vitest run src/utils/ledgerWindow.test.ts src/hooks/useOnboardingState.test.ts ; npx tsc --noEmit ; npx eslint src/utils/ledgerWindow.ts src/components/Ledger/DesktopLedgerGrid.tsx src/components/Ledger/LedgerRow.tsx "app/(tabs)/index.tsx" src/context/translations.ts --max-warnings 0`  
Expected: PASS

---

### Task 3: Smart Recent Presets, Live Auto-Tag Preview & Global Undo `ToastHost`

**Files:**
- Create: `src/utils/recentPresets.ts`
- Test: `src/utils/recentPresets.test.ts`
- Create: `src/components/ui/ToastHost.tsx`
- Modify: `src/hooks/useTransaction.ts` (return deleted IDs from `deleteTransaction`, add `restoreTransactions(ids: string[])` and `duplicateTransaction(tx: Partial<Transaction>): Promise<string>`)
- Modify: `app/_layout.tsx` (mount `<ToastHost />` next to `<AppAlertHost />`)
- Modify: `src/context/translations.ts` (add `toast.deleted`, `toast.undo`, `toast.duplicated`, `toast.edit`, `form.recent_presets`, `form.auto_tag_preview`, `form.duplicate` in strict PT/EN parity)

**Interfaces:**
- Consumes: `stripInstallmentSuffix` from `src/utils/installments.ts`, `db` / `nowIso` from `src/db/db.ts`.
- Produces (`src/utils/recentPresets.ts`):
  - `export interface TransactionPreset { key: string; description: string; amount: number; type: Transaction['type']; tagId: string; cardId: string | null; count: number; lastDate: string }`
  - `computeRecentPresets(params: { transactions: Transaction[]; validTagIds: ReadonlySet<string>; validCardIds: ReadonlySet<string>; limit?: number }): TransactionPreset[]`
- Produces (`src/components/ui/ToastHost.tsx`):
  - `export interface ToastPayload { message: string; actionLabel?: string; onAction?: () => void; durationMs?: number }`
  - `export function showToast(payload: ToastPayload): void`
  - `export const ToastHost: React.FC`
- Produces (`src/hooks/useTransaction.ts`):
  - `deleteTransaction: (scope?: 'single' | 'all') => Promise<string[]>`
  - `restoreTransactions: (ids: string[]) => Promise<void>`
  - `duplicateTransaction: (data: Partial<Transaction>) => Promise<string>`

- [ ] **Step 1: Write failing tests in `src/utils/recentPresets.test.ts`**

Test cases:
- `ranks frequent recent non-virtual transactions and strips (i/N) installment suffixes` (pins Review Focus #5)
- `skips empty descriptions, virtual-* rows, and clears deleted tagId/cardId references` (pins Review Focus #5)
- `deduplicates by normalized description + type using most recent amount`

- [ ] **Step 2: Run test to verify failure**

Run: `npx vitest run src/utils/recentPresets.test.ts`  
Expected: FAIL

- [ ] **Step 3: Implement `src/utils/recentPresets.ts`, `src/components/ui/ToastHost.tsx`, and `src/hooks/useTransaction.ts` extensions**

Implement `computeRecentPresets`. Build `<ToastHost />` as a lightweight floating bottom snackbar (`bottom: insets.bottom + 76` on mobile, `bottom: 24` on desktop, auto-dismissing after `durationMs = 5000`, replacing any active toast cleanly on subsequent `showToast` calls — pinning Review Focus #2). Extend `useTransaction.ts`: `deleteTransaction` queries matching active IDs before soft-deleting and returns `deletedIds`; export `restoreTransactions(ids: string[])` updating `deleted_at = NULL, updated_at = nowIso()` inside `db.withTransactionAsync`; add `duplicateTransaction(data)` inserting a fresh non-recurring, non-installment copy dated today (`toLocalNoonIso(new Date())`, `stripInstallmentSuffix(data.description)`) and returning the new UUID. Mount `<ToastHost />` in `app/_layout.tsx` and add PT/EN keys to `src/context/translations.ts`.

- [ ] **Step 4: Verify lint, typecheck & tests**

Run: `npx vitest run src/utils/recentPresets.test.ts src/hooks/useOnboardingState.test.ts ; npx tsc --noEmit ; npx eslint src/utils/recentPresets.ts src/components/ui/ToastHost.tsx src/hooks/useTransaction.ts "app/_layout.tsx" src/context/translations.ts --max-warnings 0`  
Expected: PASS

---

### Task 4: 1-Step Instant Entry (`MovementModal`, `TransactionForm`, `app/add.tsx`, `_layout.tsx`)

**Files:**
- Modify: `src/components/Forms/useTransactionFormState.ts` (live `autoTagMatch`, `applyPreset(preset)`, remember `@prumo_last_tx_type`)
- Modify: `src/components/Forms/MovementModal.tsx` (inline horizontal Type Pill Bar, auto-focus amount, `Enter`-to-save, recent preset chips, live auto-tag preview pill, Duplicate header button, 1-tap delete + Undo toast)
- Modify: `src/components/Forms/TransactionForm.tsx` (inline horizontal Type Pill Bar, `Enter`-to-save, recent preset chips, live auto-tag preview pill, Duplicate footer button)
- Modify: `app/add.tsx` (1-tap single delete + Undo toast, Duplicate handler opening new clone on toast Edit tap)
- Modify: `app/(tabs)/_layout.tsx` (`+` opens `MovementModal` directly on Desktop / `/add` directly on Mobile — bypassing `TransactionTypeModal`)

**Interfaces:**
- Consumes: `useFinanceData()` (Task 1), `computeRecentPresets` & `showToast` & `restoreTransactions` & `duplicateTransaction` (Task 3).
- Produces: Direct 1-step entry experience across Desktop and Mobile.

- [ ] **Step 1: Extend `useTransactionFormState.ts` with `autoTagMatch` and `applyPreset`**

Accept optional `tagKeywords` & `tags` to compute `autoMatchedTag: Tag | undefined` via `useMemo` when `!tagId && description.trim().length > 0`. Add `applyPreset(preset: TransactionPreset)` setting `amount`, `type`, `description`, `tagId`, `cardId`. Persist the last submitted `type` in `@prumo_last_tx_type` (`localStorage` on web; in-memory fallback on native) so `+` defaults to `'daily'` on first use and remembers the user's preferred entry type thereafter.

- [ ] **Step 2: Upgrade `MovementModal.tsx`, `TransactionForm.tsx`, `app/add.tsx`, and `app/(tabs)/_layout.tsx`**

- Add the compact 5-pill horizontal Type Bar (`Entrada`, `Saída`, `Diário`, `Economia`, `Cartão`) directly beneath the Amount input in both `MovementModal` and `TransactionForm`.
- Render the horizontal `recentPresets` chips row in Add mode (when `presets.length > 0` and `amount === 0 && !description`).
- Render the inline `"Auto: <Tag>"` badge on the Tags row whenever `!tagId && autoMatchedTag`.
- Wire `autoFocus={!editId}` on Amount in `MovementModal` and `onSubmitEditing` / `returnKeyType="done"` on Amount & Description inputs in both forms to submit when `amount > 0`.
- Wire the **Duplicate** button (`Copy` icon) in Edit mode -> `duplicateTransaction(...)` -> close -> `showToast({ message: t('toast.duplicated'), actionLabel: t('toast.edit'), onAction: openClone })`.
- Wire 1-tap Delete for single non-installment entries -> `const ids = await deleteTransaction('single')` -> close -> `showToast({ message: t('toast.deleted'), actionLabel: t('toast.undo'), onAction: () => void restoreTransactions(ids) })`; keep `single` vs `all` prompt for installment entries, also showing the Undo toast.
- In `app/(tabs)/_layout.tsx`, make Desktop sidebar `+` open `MovementModal` directly and Mobile center FAB push `/add` directly (removing the intermediate `TransactionTypeModal` tap).

- [ ] **Step 3: Verify lint, typecheck & tests**

Run: `npx tsc --noEmit ; npx eslint src/components/Forms app/add.tsx "app/(tabs)/_layout.tsx" --max-warnings 0 ; npm test`  
Expected: PASS

---

### Task 5: Global Search & Command Palette (`⌘K` / `/`) & Desktop Keyboard Shortcuts

**Files:**
- Create: `src/utils/transactionSearch.ts`
- Test: `src/utils/transactionSearch.test.ts`
- Create: `src/components/ui/CommandPaletteModal.tsx`
- Modify: `app/(tabs)/_layout.tsx` (mount `<CommandPaletteModal />`, global Web `keydown` shortcuts `⌘K` / `Ctrl+K`, `/`, `N`, `T`, plus desktop sidebar Search trigger)
- Modify: `app/(tabs)/index.tsx` (mobile header Search icon opening the palette via lightweight event bus or prop)
- Modify: `src/context/translations.ts` (add `search.*` and `shortcuts.*` keys in strict PT/EN parity)

**Interfaces:**
- Consumes: `useFinanceData()` (Task 1), `emitJumpToToday()` from `src/utils/jumpTodayBus.ts`, `isAnyWebModalOpen()` exported from `src/components/ui/ResponsiveModal.tsx`.
- Produces (`src/utils/transactionSearch.ts`):
  - `export interface TransactionSearchHit { transaction: Transaction; tagName: string; tagColor: string | null; cardName: string }`
  - `normalizeSearchText(raw: string): string`
  - `searchTransactions(params: { query: string; transactions: Transaction[]; tags: Tag[]; creditCards: CreditCard[]; limit?: number }): TransactionSearchHit[]`
- Produces (`src/components/ui/CommandPaletteModal.tsx`):
  - `export function emitOpenCommandPalette(): void`
  - `export const CommandPaletteModal: React.FC<{ onOpenTransaction: (tx: Transaction) => void; onNewTransaction: () => void }>`

- [ ] **Step 1: Write failing tests in `src/utils/transactionSearch.test.ts`**

Test cases:
- `matches descriptions case- and accent-insensitively ("cafe" matches "Café da manhã")`
- `matches tag names, credit card names, and formatted or raw amounts ("33,33" or "150")`
- `excludes virtual-* rows and sorts hits by date descending capped at limit`

- [ ] **Step 2: Run test to verify failure**

Run: `npx vitest run src/utils/transactionSearch.test.ts`  
Expected: FAIL

- [ ] **Step 3: Implement `src/utils/transactionSearch.ts`, `CommandPaletteModal.tsx`, and global shortcuts**

Export `isAnyWebModalOpen(): boolean` from `src/components/ui/ResponsiveModal.tsx` (`openWebModalStack.length > 0`) so global single-key shortcuts (`N`, `T`, `/`) never fire while any modal is open (pins Review Focus #3). Implement `CommandPaletteModal` with auto-focused search `TextInput`, Web `ArrowUp`/`ArrowDown`/`Enter` keyboard selection, Quick Actions (New Entry, Jump to Today, Projection, Daily Target, Credit Cards, Toggle Theme, Menu/Backup), and live `searchTransactions(...)` results where clicking/pressing `Enter` on a transaction opens `MovementModal` (Desktop) or `/add?id=<id>` (Mobile). Add Search button to Desktop sidebar (`app/(tabs)/_layout.tsx` with `⌘K` badge) and Mobile Ledger header (`app/(tabs)/index.tsx`). Add PT/EN keys to `src/context/translations.ts`.

- [ ] **Step 4: Verify lint, typecheck & tests**

Run: `npx vitest run src/utils/transactionSearch.test.ts src/hooks/useOnboardingState.test.ts ; npx tsc --noEmit ; npx eslint src/utils/transactionSearch.ts src/components/ui/CommandPaletteModal.tsx src/components/ui/ResponsiveModal.tsx "app/(tabs)/_layout.tsx" "app/(tabs)/index.tsx" src/context/translations.ts --max-warnings 0`  
Expected: PASS

---

### Task 6: Full-Suite Verification, Web Build & Live Browser Audit

**Files:**
- Verify all touched files + live Desktop (`1440×900`) and Mobile (`390×844`) UI across Light & Dark themes.

- [ ] **Step 1: Run full automated quality gates**

Run: `npm run lint ; if ($LASTEXITCODE -eq 0) { npm run typecheck } ; if ($LASTEXITCODE -eq 0) { npm test } ; if ($LASTEXITCODE -eq 0) { npm run build:web } ; if ($LASTEXITCODE -eq 0) { node scripts/verify-web-build.mjs }`  
Expected: 0 ESLint errors/warnings, 0 TS errors, all Vitest suites passing, verified `dist/` PWA artifacts.

- [ ] **Step 2: Live browser verification (Desktop & Mobile)**

Start local web dev server (`npx expo start --web --port 8082`) and verify via `browser` subagent:
- 1-step `+` entry with inline type pills, `Enter`-to-save, recent presets, and live auto-tag preview.
- Duplicate transaction + 1-tap delete + 5-second Undo toast restoration.
- `⌘K` / `/` Command Palette search (`"cafe"` -> `"Café"`) + click-to-edit + `N` / `T` shortcuts.
- Mobile Compact Days toggle (`390×844`) + empty-cell direct Add + zero console/runtime errors in Light & Dark modes.

- [ ] **Step 3: Commit & push**

Commit cleanly on `main` and verify `git status` is clean.
