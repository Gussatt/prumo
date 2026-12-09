# Prumo — Speed & Usability Overhaul Design Spec

**Date:** 2026-12-08  
**Status:** Ready for User Approval (Builder Check Complete)  
**Project Size:** Project (Multi-pillar architecture, ledger, forms, and navigation overhaul)

---

## 1. Intent & Why

Prumo (`v1.0.0`) is feature-complete, tested, and deployed across Web PWA and signed Android APK, but day-to-day usage still has two concrete classes of friction found directly in the codebase:

1. **Runtime & Rendering Latency:**
   - `DesktopLedgerGrid.tsx` already virtualizes offscreen month bodies (`visibleMonthIdx - 1 .. +2`), **but** still computes & formats all 12 months (`365` days × `5` categories) on every transaction write, queries `credit_cards` independently via `useSQL`, and re-renders alongside sibling tabs.
   - `useSQL` in `src/db/expo-sqlite-db.ts` has no shared query cache and starts every mount with `[]`, causing empty flashes on tab switches and running duplicate `SELECT * FROM transactions` queries + 3× redundant `computeFutureBalances(...)` passes across `app/(tabs)/index.tsx`, `app/(tabs)/_layout.tsx` (`SidebarHorizonteItem`), and `app/(tabs)/tags.tsx`.
   - Mobile `app/(tabs)/index.tsx` renders all 5 category sub-rows for every day (~155 sub-rows/month even when 4/5 are `R$ 0,00`) and lacks `getItemLayout` for instant Today scrolling.
2. **Daily Entry & Navigation Friction:**
   - Adding a transaction takes 4–5 steps because `+` opens an intermediate `TransactionTypeModal` before the actual entry form, neither form submits on `Enter`, and there are no 1-tap recent/frequent presets or live auto-tag previews.
   - Tapping an empty `R$ 0,00` cell on mobile routes to an empty `/transactions` list instead of going straight to Add.
   - Users have no global transaction search, no Undo toast after deleting an entry, no Duplicate entry action, and limited desktop keyboard shortcuts (only `ArrowLeft` / `ArrowRight`).

**Goal:** Make Prumo feel instantaneous on both Desktop Web and Mobile (Android/iOS) and reduce common daily actions (log an expense, find an entry, edit/duplicate/undo, jump across months) to 1–2 interactions.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- Eliminate duplicate full-table SQLite reads and redundant `computeFutureBalances` computations across tabs; make tab switches render cached data on frame 0 with zero empty flash.
- Cut desktop `DesktopLedgerGrid` mounted cell count by ~70–80% via horizontal month windowing while preserving smooth scrolling, exact scroll positions, and `Today` centering.
- Give mobile users a **Compact Days** ledger mode (defaulting to Compact on mobile, toggleable back to Expanded) that hides empty `R$ 0,00` sub-rows while keeping a 1-tap `+` per day, plus direct-add on tapping any empty `R$ 0,00` cell.
- Collapse the 2-step `+` -> type picker -> form flow into an instant 1-step entry experience with inline type pills, `Enter`-to-save, live auto-tag preview, and 1-tap recent/frequent presets.
- Add global **Search & Command Palette** (`⌘K` / `Ctrl+K` / `/` on desktop, search icon in mobile header), **Undo toast** on transaction deletion (single or installment group), **Duplicate** transaction button, and desktop keyboard shortcuts (`N`, `T`, `/`, `⌘K`, `←/→`, `Esc`).

### Non-Goals
- Changing the SQLite schema, Supabase tables, or Cloud Sync protocol (`0001`–`0005` stay untouched).
- Replacing `expo-router`, `expo-sqlite`, `WebStorageSQLFallback`, or the 5 color schemes (`mango`, `berry`, `terracotta`, `cobalt`, `matcha`).
- Adding external heavy dependencies (e.g. `FlashList`, Redux, TanStack Query) — keep everything lightweight and zero-dependency on top of React 19 + Expo SDK 56.

### Anti-Goals
- **No regressions to existing financial math:** `ledgerEngine.ts`, `creditCardCycle.ts`, `recurrence.ts`, `installments.ts`, and `budgetCalc.ts` outputs must remain 100% identical.
- **No broken local storage keys:** Never rename `'sheeting.db'`, `'sheeting_web_db_v1'`, `'@sheeting_theme'`, `'@prumo_color_scheme'`, or `'sheeting-sidebar-collapsed'`.
- **No stale cache bugs:** Every mutation (`db.exec`, `db.withTransactionAsync`, `db.clearAllLocalData`, Cloud Sync, Backup Restore) MUST invalidate affected cached queries immediately.
- **No ESLint warnings or broken PT/EN parity:** `eslint . --max-warnings 0`, `tsc --noEmit`, `vitest run`, and `build:web` must all pass cleanly.

---

## 3. Constraints

- **Relative imports only** (`tsconfig.json` has no `@/*` alias).
- **Strict PT/EN translation parity:** `Object.keys(translations.pt)` must strictly equal `Object.keys(translations.en)` (enforced by `useOnboardingState.test.ts`).
- **Node Vitest purity:** Pure utility modules (`src/utils/*`, `src/db/queryCache.ts`) must avoid top-level `react-native` runtime imports so Vitest runs cleanly without mocks.
- **Cross-platform Web + Android + iOS:** Keyboard shortcuts and `⌘K` hints only activate on Web (`Platform.OS === 'web'`); Android bottom sheets keep `Keyboard.addListener` inset avoidance; iOS keeps modal handoff safety (`AppAlertHost` + `ResponsiveModal`).

---

## 4. Approaches Considered

| Approach | Summary | Trade-offs |
|---|---|---|
| **A. Full Speed + Usability Overhaul (Selected)** | Shared reactive SQL query cache + `FinanceDataContext`, windowed `DesktopLedgerGrid`, mobile Compact Days + `getItemLayout`, 1-step entry with type pills / `Enter`-to-save / recent presets / live auto-tag preview, Global Search & Command Palette (`⌘K` / `/`), Undo delete toast + Duplicate, and desktop shortcuts. | Broadest scope across data, ledger, forms, and shell — requires careful verification across Web & Native, but eliminates both rendering lag and tap-count friction together. |
| **B. Usability & Shortcuts Only** | Collapse `+` flow, add presets, search, Undo toast, and empty-cell direct add without touching `useSQL` or `DesktopLedgerGrid`. | Smaller diff, but leaves 2,550 mounted desktop cells, 3× redundant `computeFutureBalances`, and empty-flash tab switches unfixed. |
| **C. Pure Performance Engine Only** | Optimize `useSQL` cache, desktop windowing, and mobile `FlatList` while keeping all existing modals and tap flows. | Faster frames, but daily logging still takes 4–5 taps with no search, keyboard shortcuts, or Undo. |

**Decision:** User selected **Approach A** (`1`).

---

## 5. Detailed Design

### Pillar 1 — Reactive Query Cache & Shared Finance Data Engine
1. **In-Memory Table-Scoped Query Cache (`src/db/queryCache.ts` + `src/db/expo-sqlite-db.ts`):**
   - Key cache entries by `${query}::${paramsStr}` storing `{ data, tables: Set<string> }`.
   - On `useSQL(query, params)` initial render, initialize `useState(() => queryCache.get(cacheKey) ?? [])` so returning to any tab renders immediately on frame 0 with zero empty flash.
   - Deduplicate concurrent in-flight identical queries (`inFlightPromises` map) so 3 components mounting with `SELECT * FROM transactions WHERE deleted_at IS NULL` share a single SQLite/WebStorage read!
   - Hook `dbEvents.next(changedTables)` to synchronously invalidate matching cache entries (or clear all entries when `changedTables === undefined`, e.g. `clearAllLocalData` / `restoreBackup`).
   - Add unit tests in `src/db/queryCache.test.ts` verifying cache hits, in-flight deduplication, table-scoped invalidation, and full invalidation.
2. **Shared `FinanceDataContext` (`src/context/FinanceDataContext.tsx`):**
   - Mounted inside `app/_layout.tsx` (under `AuthProvider`).
   - Holds the single reactive subscriptions for `transactions`, `tags`, `tagKeywords`, `budgetCategories`, `creditCards`, and `dailyDivisor`, plus memoized `saldosTransactions` (`useFilteredTransactions(..., 'calcSaldos')`), `dailyAllowance`, and `futureBalances9` (`computeFutureBalances(..., count: 9)`).
   - Consumers (`app/(tabs)/index.tsx`, `app/(tabs)/_layout.tsx` `SidebarHorizonteItem` using `futureBalances9.slice(0, 3)`, `app/(tabs)/tags.tsx`, `app/(tabs)/performance.tsx`, and the new Command Palette) read from `useFinanceData()` instead of re-querying SQLite and recomputing projections independently!

### Pillar 2 — Optimized Desktop Grid & Compact Mobile Ledger
1. **Desktop Grid Performance Tuning (`DesktopLedgerGrid.tsx` + `src/utils/ledgerWindow.ts`):**
   - *(Builder call — verified against existing lines 414–489, 1109–1135):* Preserve the existing `MonthCard` header/footer virtualization window (`(idx >= visibleMonthIdx - 1 && idx <= visibleMonthIdx + 2) || idx === todayMonthIndex`) so horizontal flings never flash blank cards and `todayMonthScrollRef` stays attached.
   - Extract the windowing predicate into a pure tested helper `shouldMountMonthBody(idx, visibleMonthIdx, todayMonthIndex)` in `src/utils/ledgerWindow.ts` (+ `ledgerWindow.test.ts`), remove the redundant `useSQL('SELECT * FROM credit_cards...')` inside `DesktopLedgerGrid` (consume `creditCards` from `useFinanceData()`), and memoize `MonthCard` props so unrelated state updates (drawer/modal open, hover) don't re-reconcile visible months.
2. **Mobile Compact Days Mode & Direct Empty-Cell Add (`app/(tabs)/index.tsx`, `src/components/Ledger/LedgerRow.tsx`):**
   - Add a persisted preference `@prumo_mobile_compact_days` (default: `true` for speed & scannability; toggleable via a crisp compact/expanded icon button in the mobile Ledger columns header next to the filter pill).
   - **In Compact mode (`filter === 'all'`):**
     - Each day row renders ONLY category sub-rows that have non-zero / virtual totals for that day.
     - If a day has zero entries across all 5 categories, it renders a single sleek compact row (`height: 48`, subtle `+` quick-add cue) instead of 5 empty `R$ 0,00` rows — turning a 155-row month into ~35–55 crisp scannable rows!
     - Even when a day has 1–2 active categories, a subtle compact `+` button in the day cell (or tapping the day's `+` affordance) lets you add another entry on that exact date in 1 tap.
   - **In Expanded mode (or when a specific type filter is selected):**
     - Preserves the classic full-grid view.
     - **Direct Empty-Cell Add:** Tapping ANY `R$ 0,00` cell (both in Expanded mode and single-filter mode) opens `/add?type=<type>&date=<dateKey>` directly instead of routing to an empty `/transactions` screen! Tapping a non-zero cell opens `/transactions?date=<dateKey>&type=<type>` as before.
   - **Fast Today Scroll:** When `filter !== 'all'` (uniform single-row height), provide `getItemLayout` on `FlatList` for O(1) jump-to-today.

### Pillar 3 — 1-Step Quick Entry, Smart Presets, Auto-Tag Preview & Undo/Duplicate
1. **Collapse 2-Step `+` Flow into Instant 1-Step Entry (`app/(tabs)/_layout.tsx`, `MovementModal.tsx`, `TransactionForm.tsx`):**
   - Tapping the `+` button (Mobile center FAB or Desktop sidebar `+`) opens **directly** into the entry form (`MovementModal` on Desktop, `/add?type=daily` on Mobile — defaulting to `'daily'`, the most frequent daily entry type, OR remembering the last used type via `@prumo_last_tx_type`!) with a **1-tap horizontal Type Pill Bar** (`Entrada`, `Saída`, `Diário`, `Economia`, `Cartão`) right below the amount input so switching types takes 1 tap instead of opening a separate modal!
   - Keep `TransactionTypeModal.tsx` clean or deprecated/unused if no longer needed (check all imports; remove dead code if unused).
2. **Speed Features Inside Entry Forms (`useTransactionFormState.ts`, `MovementModal.tsx`, `TransactionForm.tsx`):**
   - **Auto-focus & `Enter`-to-Save:** Auto-focus the amount input when opening in Add mode (on Web and Mobile), and wire `onSubmitEditing` / Web `Enter` key on Amount and Description inputs to submit immediately when `amount > 0`!
   - **Smart Recent Presets (`src/utils/recentPresets.ts` + `recentPresets.test.ts`):** Pure helper computing up to 5 top frequent/recent non-virtual transactions (`{ description, amount, type, tagId, cardId }`, deduplicated by normalized description + type). Rendered as compact horizontal quick-fill chips at the top of Add mode: 1 tap fills amount, type, description, tag, and card instantly!
   - **Live Auto-Tag Preview:** When no manual tag is chosen (`!tagId`) and the user types a description, compute `findMatchingTagId(description, tagKeywords)` live via `useMemo` and display an inline `"Auto: <Tag Name>"` pill (with its `TagTrapezoid` color) right on the Tags row so the user immediately sees auto-tagging in action before saving!
   - **Duplicate Action (Edit Mode):** *(Builder call):* Add a compact **Duplicate** button (`Copy` icon) in `MovementModal` header & `TransactionForm` footer when editing an existing transaction. Tapping Duplicate **immediately inserts a non-recurring, non-installment copy dated today** (preserving `amount`, `type`, `description` with any `(i/N)` suffix stripped, `tagId`, and `cardId`), closes the edit view, and shows a 5-second toast (`"Duplicado para hoje"` / `"Duplicated to today"`) with an **`Editar` / `Edit`** action button that opens the new clone directly if the user wants to tweak it.
3. **Global Undo Toast on Delete (`src/components/ui/ToastHost.tsx`, `src/hooks/useTransaction.ts`):**
   - Create a lightweight themed `<ToastHost />` mounted in `app/_layout.tsx` (next to `<AppAlertHost />`) supporting `showToast({ message, actionLabel, onAction, durationMs: 5000 })`.
   - In `useTransaction.ts`, when `deleteTransaction(scope)` soft-deletes rows (`SET deleted_at = ?, updated_at = ?`), capture and return the affected row IDs (`string[]`) and expose `restoreTransactions(ids: string[])` setting `deleted_at = NULL, updated_at = nowIso()`.
   - *(Builder call):* For **non-installment single transactions**, delete is **1-tap immediate** (no blocking confirmation alert) followed by closing the modal/screen and showing the 5-second Undo toast (`"Movimentação excluída"` / `"Entry deleted"` + **`Desfazer` / `Undo`**). Installment entries keep their `single` vs `all` scope prompt (so users choose which installments to delete), also followed by the 5-second Undo toast restoring all deleted IDs atomically.

### Pillar 4 — Global Search & Command Palette (`⌘K` / `/`) & Desktop Keyboard Navigation
1. **Pure Search Engine (`src/utils/transactionSearch.ts` + `transactionSearch.test.ts`):**
   - Case- and accent-insensitive (`NFD` diacritic-stripped) search across transactions matching:
     - Description (`"cafe"` matches `"Café"`)
     - Tag name (`"alimentacao"` matches `"Alimentação"`)
     - Credit card name (`"nubank"`)
     - Formatted or raw amount (`"150"` or `"33,33"`)
     - Type labels (`"cartao"`, `"entrada"`, `"saida"`, `"diario"`, `"economia"`)
   - Returns top 30 most recent matching active transactions sorted by date descending.
2. **Global Command Palette & Search Modal (`src/components/ui/CommandPaletteModal.tsx`):**
   - Accessible everywhere via:
     - Desktop Web: `⌘K` / `Ctrl+K` or `/` (when not typing in an input) AND a compact search button in the Desktop sidebar / Ledger toolbar.
     - Mobile: Search icon (`Search`) in the Ledger header (and Totais/Tags headers if space permits).
   - Shows:
     - Auto-focused search input with keyboard `↑` / `↓` + `Enter` navigation on Web.
     - **Quick Actions** when query is empty (or matching action keywords): New Entry, Jump to Today, Projection (`Horizonte`), Daily Target, Credit Cards, Import Backup, Toggle Dark/Light Theme.
     - **Matching Transactions** with type icon, description, formatted date, tag chip, and amount — *(Builder call):* clicking any result opens it **directly for editing** (`MovementModal` on Desktop, `/add?id=<id>` on Mobile) for instant 1-click access.
3. **Global Desktop Keyboard Shortcuts (`app/(tabs)/_layout.tsx` + `DesktopLedgerGrid.tsx`):**
   - Single coordinated Web `keydown` listener (respecting `input`/`textarea`/`contentEditable` focus and active modal stack from `ResponsiveModal`!):
     - `⌘K` / `Ctrl+K` or `/` -> Open Global Search & Command Palette
     - `N` -> Open Quick-Add `MovementModal` immediately
     - `T` -> Jump to Today (`emitJumpToToday()`)
     - `←` / `→` -> Step months in `DesktopLedgerGrid` (already exists; keep harmonized)
     - `Esc` -> Close topmost modal/drawer/palette (already handled by `ResponsiveModal` stack!)

---

## 6. What Is Left to the Builder

- Exact styling details (padding, border radii, chip truncation widths, subtle hover states) consistent with `src/styles/theme.ts` tokens across all 5 color schemes × Light/Dark.
- Internal helper decomposition and exact file boundaries inside `src/utils/` and `src/components/`.
- Choosing whether `TransactionTypeModal.tsx` is removed completely (if no remaining callers) or retained for any edge-case caller.

---

## 7. Verification Criteria

- **Unit & Integration Tests:** New Vitest suites for `queryCache.test.ts`, `ledgerWindow.test.ts`, `recentPresets.test.ts`, and `transactionSearch.test.ts` + full existing 22-suite regression pass (`npm test`).
- **Static Quality Gates:** `npm run lint` (`eslint . --max-warnings 0`), `npm run typecheck` (`tsc --noEmit`), `npm run build:web`, and `node scripts/verify-web-build.mjs`.
- **Live Visual & Functional Verification:** Verify Desktop Web (`1440×900` & `960×800`) and Mobile Web (`390×844`) across Light & Dark themes — testing 1-step `+` entry + type pills + `Enter`-to-save + recent presets + live auto-tag preview, `⌘K` / `/` Command Palette search & jump, Compact vs Expanded mobile days, empty-cell direct Add, Undo delete toast, Duplicate entry, and zero console errors.
