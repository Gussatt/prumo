# Prumo Mobile Power-User OS — Pluggy Installments, Reactive Sync & Mobile UX Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate real-world transaction and credit card invoice drift on mobile by adding Pluggy debit + credit installment pulling (with future-installment projection and zero-duplicate reconciliation), reactive cloud auto-sync with blob-safe merging, a live Real Bank vs. Prumo drift indicator, mobile receipt capture parity, and a decluttered mobile Menu IA.

**Architecture:** Keep Prumo's local-first SQLite single-pool daily ledger (`Saldos` + `Horizonte`) intact while turning Pluggy Passport into a structured debit/credit/installment ingestion pipeline that reuses `bankImport.ts` + `commitBankImport` + `installments.ts`. Pair this with a debounced `dbEvents` auto-sync listener in `AuthContext`, item-level JSON merge for synced `config` blobs in `sync.ts`, and focused mobile UX upgrades in `app/(tabs)/index.tsx`, `app/credit-cards.tsx`, `src/components/Forms/TransactionForm.tsx`, and `app/(tabs)/menu.tsx`.

**Tech Stack:** Expo SDK 56, React Native 0.85, TypeScript, `expo-sqlite`, Vitest (`TZ=America/Sao_Paulo`), Supabase Cloud Sync, Pluggy Passport (`prumo-pluggy-passport`).

**Scope:** Personal mobile-first power-user finance OS (owner-only Pluggy Passport). No multi-account ledger rewrite; no changes to existing `sheeting.db` / `sheeting_web_db_v1` storage identifiers.

## Global Constraints

- Local-first: all financial state persists in local SQLite (`src/db/db.ts`) with offline fallbacks.
- Pure domain logic under `src/utils/` using integer-cent math and timezone-safe `src/utils/dateKey.ts` helpers (`toDateKey`, `parseDateKey`, `toLocalNoonIso`).
- Zero-leak Privacy Mode: every monetary value and `accessibilityLabel` routes through `usePrivacy()`.
- WCAG 2.1 AA across all 10 light/dark palettes, `tabular-nums`, `>= 44px` touch targets, PT-BR/EN copy in `src/context/translations.ts` via `interpolate()`.
- Verified before commit: `npm run lint` (`--max-warnings 0`), `TZ=America/Sao_Paulo npm test`, `npm run typecheck`, plus `npm run build:web` for UI changes.

## Review Focus

1. **Future installment arrival without duplicates:** Importing parcel `1/6` from Pluggy projects `2/6..6/6`; when next month's Pluggy pull returns real `2/6`, it must reconcile/update the projected `2/6` row in-place instead of inserting a second `2/6` row.
2. **Pluggy installments missing `creditCardMetadata`:** Some Brazilian banks omit `creditCardMetadata` and encode `PARC 02/10` or `2/6` only in `description`; parser must fall back safely without misclassifying dates (`02/10` as Oct 2) as installments.
3. **Sync loop prevention:** Reactive `dbEvents` auto-sync in `AuthContext` must ignore `dbEvents` emitted by `runCloudSync`'s own remote pull/upsert writes so it never enters an infinite pull→emit→sync loop.
4. **Config blob tombstone/merge safety:** Merging `config` JSON blobs (`confirmed_bills_v1`, `tag_budgets_v1`, `credit_card_limits_v1`, `savings_goals_v1`, `quick_templates_v1`, `ignored_duplicates_v1`, `dismissed_subscriptions_v1`) across devices must preserve both devices' non-conflicting additions instead of last-write-wins overwriting the entire blob.
5. **Owner-only & Privacy Mode isolation:** `PluggyDriftStrip` on Home must render nothing and execute zero Pluggy reads when `!isPluggyPassportOwner(user)`, and mask all drift/bank totals when `hideBalances` is active.

---

## Part 1 — Pluggy Debit & Credit Installment Ingestion + Future Projection

### Task 1: Pure Pluggy Installment Extraction, Deterministic Grouping & Projection Reconciler

**Files:**
- Create: `src/utils/pluggyInstallments.ts`
- Create: `src/utils/pluggyInstallments.test.ts`

**Interfaces:**
- Consumes: `PluggyRawTransaction` from `src/utils/pluggyPassport.ts`, `Transaction` from `src/db/db.ts`, `addMonths` from `date-fns`, `toDateKey` / `parseDateKey` / `toLocalNoonDate` from `src/utils/dateKey.ts`, `stripInstallmentSuffix` / `formatInstallmentDescription` from `src/utils/installments.ts`.
- Produces:
  - `export interface PluggyInstallmentInfo { installmentNumber: number; totalInstallments: number; baseDescription: string; purchaseDateYmd: string; groupKey: string; }`
  - `export function extractPluggyInstallmentInfo(tx: PluggyRawTransaction, resolvedDateYmd: string, accountId: string): PluggyInstallmentInfo | null`
  - `export interface ReconcileInstallmentMatch { existingTxId: string; existingGroupId: string; matchKind: 'projected_slot' | 'same_installment'; }`
  - `export function findExistingInstallmentMatch(info: PluggyInstallmentInfo, amount: number, cardId: string | null, existingTransactions: readonly Transaction[]): ReconcileInstallmentMatch | null`
  - `export interface ProjectedInstallmentRow { dateYmd: string; amount: number; description: string; installmentIndex: number; installmentTotal: number; syntheticExternalId: string; }`
  - `export function buildRemainingInstallmentProjections(params: { info: PluggyInstallmentInfo; currentDateYmd: string; perInstallmentAmount: number; groupId: string; existingTransactions: readonly Transaction[]; }): ProjectedInstallmentRow[]`

- [ ] **Step 1: Write failing tests in `src/utils/pluggyInstallments.test.ts`**

Cover:
- `extractPluggyInstallmentInfo` extracts `installmentNumber: 2, totalInstallments: 6` from `creditCardMetadata`, computes `purchaseDateYmd` from `creditCardMetadata.purchaseDate` (or shifts back `installmentNumber - 1` months from `resolvedDateYmd`), and returns a stable `groupKey`.
- Fallback description parsing extracts `PARC 3/12` and `(2/6)` when `creditCardMetadata` is absent, while rejecting `totalInstallments <= 1`, `totalInstallments > 48`, or calendar dates like `COMPRA 02/10` without parcel cue.
- `buildRemainingInstallmentProjections` for `2/6` on `2026-01-31` returns 4 rows (`3/6..6/6`) with month-end clamped dates (`2026-02-28`, `2026-03-31`, `2026-04-30`, `2026-05-31`) and skips any index already present in `existingTransactions` for the same `groupId`.
- `findExistingInstallmentMatch` matches a previously projected `2/6` row (same `installmentGroupId` or same normalized base description + `cardId` + `installmentIndex === 2` + `installmentTotal === 6` + amount within `R$ 0,05`) and returns `matchKind: 'projected_slot'`.

- [ ] **Step 2: Run test to verify it fails**

Run: `TZ=America/Sao_Paulo npx vitest run src/utils/pluggyInstallments.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `src/utils/pluggyInstallments.ts`**

Normalize merchant text (lowercase, strip accents/punctuation/installment suffix), compute deterministic `groupKey` (`pluggy_grp:<accountId>:<merchantSlug>:<purchaseYmd>:<total>`), and use integer-cent comparison (`Math.abs(aCents - bCents) <= 5`) for projected slot matching.

- [ ] **Step 4: Run test to verify it passes**

Run: `TZ=America/Sao_Paulo npx vitest run src/utils/pluggyInstallments.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/utils/pluggyInstallments.ts src/utils/pluggyInstallments.test.ts
git commit -m "feat(pluggy): add pure installment extraction, projection, and reconciliation utils"
```

---

### Task 2: Thread Installment Metadata Through `pluggyPassport.ts`, `bankImport.ts`, and `bankImportCommit.ts`

**Files:**
- Modify: `src/utils/bankImport.ts` (`ParsedStatementRow`, `BankImportPreviewItem`, `buildBankImportPreview`)
- Modify: `src/utils/pluggyPassport.ts` (`mapPluggyTransactionsToStatementResult`)
- Modify: `src/services/bankImportCommit.ts` (`CommitBankImportRow`, `commitBankImport`)
- Test: `src/utils/pluggyPassport.test.ts`, `src/services/bankImportCommit.test.ts`

**Interfaces:**
- Consumes: `extractPluggyInstallmentInfo`, `findExistingInstallmentMatch`, `buildRemainingInstallmentProjections` from `src/utils/pluggyInstallments.ts`.
- Produces:
  - Optional fields on `ParsedStatementRow` & `BankImportPreviewItem`:
    - `installmentNumber?: number | null`
    - `totalInstallments?: number | null`
    - `installmentGroupKey?: string | null`
    - `installmentPurchaseDateYmd?: string | null`
    - `reconcileTargetId?: string | null`
    - `reconcileGroupId?: string | null`
    - `expandFutureInstallments?: boolean`
  - Extended `CommitBankImportRow` accepting `installmentGroupId`, `installmentIndex`, `installmentTotal`, `reconcileTargetId`, and `projectedFutureRows?: ProjectedInstallmentRow[]`.
  - `commitBankImport` returns `{ insertedIds: string[]; updatedIds: string[]; insertedCount: number; updatedCount: number; }`.

- [ ] **Step 1: Write failing tests in `src/utils/pluggyPassport.test.ts` and `src/services/bankImportCommit.test.ts`**

Cover:
- `mapPluggyTransactionsToStatementResult` populates `installmentNumber`, `totalInstallments`, `installmentGroupKey`, and `explicitType: 'credit'` for credit card installment transactions, and `explicitType: 'daily' | 'expense'` for debit outflows.
- `commitBankImport` inserts `installment_group_id`, `installment_index`, `installment_total` for parcel `1/4` AND inserts `2/4..4/4` sharing the same UUID `installment_group_id` when `projectedFutureRows` are provided.
- `commitBankImport` updates an existing projected row in-place (`UPDATE transactions SET amount = ?, date = ?, description = ?, updated_at = ? WHERE id = ?`) and records `externalId -> existingTxId` in `imported_statement_refs` when `reconcileTargetId` is set (zero duplicate rows).

- [ ] **Step 2: Run tests to verify they fail**

Run: `TZ=America/Sao_Paulo npx vitest run src/utils/pluggyPassport.test.ts src/services/bankImportCommit.test.ts`
Expected: FAIL.

- [ ] **Step 3: Update `bankImport.ts`, `pluggyPassport.ts`, and `bankImportCommit.ts`**

Keep all new fields optional so CSV/OFX imports remain 100% backwards-compatible. Inside `commitBankImport`, execute inserts, in-place reconciliations, and `imported_statement_refs` updates atomically in one `db.withTransactionAsync`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `TZ=America/Sao_Paulo npx vitest run src/utils/pluggyPassport.test.ts src/services/bankImportCommit.test.ts src/utils/bankImport.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/utils/bankImport.ts src/utils/pluggyPassport.ts src/services/bankImportCommit.ts src/utils/pluggyPassport.test.ts src/services/bankImportCommit.test.ts
git commit -m "feat(pluggy): persist debit, credit, and projected installment groups via bankImportCommit"
```

---

### Task 3: Pluggy Debit & Credit Installment Triage UI (`app/pluggy.tsx`)

**Files:**
- Modify: `app/pluggy.tsx`
- Modify: `src/context/translations.ts`

**Interfaces:**
- Consumes: extended `BankImportPreviewItem` + `buildRemainingInstallmentProjections` + `commitBankImport`.
- Produces: Per-row transaction type switcher (`Débito: Diário / Gasto` vs `Crédito`), installment badge (`Parcela 2/6 · +4 futuras`), per-row toggle for `Projetar parcelas futuras`, and `"Atualizar parcela projetada"` badge when `reconcileTargetId` matches an existing projected slot.

- [ ] **Step 1: Add PT-BR / EN translation keys in `src/context/translations.ts`**

Keys: `pluggy.installmentBadge`, `pluggy.projectFutureToggle`, `pluggy.reconcileProjectedBadge`, `pluggy.pullAllTransactions`, `pluggy.debitMode`, `pluggy.creditMode`, `pluggy.importedAndReconciledToast`.

- [ ] **Step 2: Wire debit/credit type picker, installment projection toggle, and in-place reconcile in `app/pluggy.tsx`**

Ensure every row's toggle has `>= 44px` hit area, monetary values use `usePrivacy().formatMoney`, and Undo soft-deletes newly inserted rows cleanly.

- [ ] **Step 3: Verify lint, typecheck, and tests**

Run: `npm run lint && npm run typecheck && TZ=America/Sao_Paulo npm test`
Expected: 0 warnings, 0 errors, all tests PASS.

- [ ] **Step 4: Commit**

```bash
git add app/pluggy.tsx src/context/translations.ts
git commit -m "feat(pluggy): add debit/credit installment projection and triage controls in /pluggy"
```

---

## Part 2 — Reactive Cloud Auto-Sync & Config Blob Merge Safety

### Task 4: Item-Level Config Blob Merger (`src/utils/syncConfigMerge.ts`)

**Files:**
- Create: `src/utils/syncConfigMerge.ts`
- Create: `src/utils/syncConfigMerge.test.ts`
- Modify: `src/services/sync.ts`

**Interfaces:**
- Produces:
  - `export const MERGEABLE_CONFIG_KEYS: ReadonlySet<string>` (`confirmed_bills_v1`, `tag_budgets_v1`, `credit_card_limits_v1`, `savings_goals_v1`, `quick_templates_v1`, `ignored_duplicates_v1`, `dismissed_subscriptions_v1`)
  - `export function mergeConfigBlobValue(key: string, localRaw: string | null | undefined, remoteRaw: string | null | undefined, preferRemoteOnConflict: boolean): string | null`
- Consumes in `src/services/sync.ts`: during `user_config` pull, if `MERGEABLE_CONFIG_KEYS.has(key)` and both `localRow` and `remoteRow` are non-deleted JSON values, merge them instead of overwriting the entire blob, and schedule the merged row for push if it differs from remote.

- [ ] **Step 1: Write failing tests in `src/utils/syncConfigMerge.test.ts` and `src/services/sync.stress.test.ts`**

Cover:
- Object-map blobs (`tag_budgets_v1`, `credit_card_limits_v1`, `confirmed_bills_v1`): Device A sets tag X, Device B sets tag Y -> merged blob contains both X and Y; conflicting key uses `preferRemoteOnConflict` (`remoteTs >= localTs`).
- Array-of-records blobs (`savings_goals_v1`, `quick_templates_v1`): union by `id` with `updatedAt` tie-break.
- Array-of-string-keys blobs (`ignored_duplicates_v1`, `dismissed_subscriptions_v1`): deduplicated union.
- Malformed JSON falls back safely to standard LWW without throwing.

- [ ] **Step 2: Run tests to verify failure**

Run: `TZ=America/Sao_Paulo npx vitest run src/utils/syncConfigMerge.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/utils/syncConfigMerge.ts` and wire into `src/services/sync.ts`**

- [ ] **Step 4: Run tests to verify pass**

Run: `TZ=America/Sao_Paulo npx vitest run src/utils/syncConfigMerge.test.ts src/services/sync.stress.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/utils/syncConfigMerge.ts src/utils/syncConfigMerge.test.ts src/services/sync.ts src/services/sync.stress.test.ts
git commit -m "feat(sync): merge synced config JSON blobs per item instead of whole-blob overwrite"
```

---

### Task 5: Reactive Debounced Auto-Sync & `setConfigValue` Ownership Guard

**Files:**
- Create: `src/utils/autoSyncScheduler.ts`
- Create: `src/utils/autoSyncScheduler.test.ts`
- Modify: `src/context/AuthContext.tsx`
- Modify: `src/db/expo-sqlite-db.ts` (`setConfigValue` fallback to `last_signed_in_user_id` when `userId` is omitted)

**Interfaces:**
- Produces:
  - `export function createAutoSyncScheduler(params: { debounceMs: number; maxBackoffMs: number; onTrigger: () => Promise<boolean>; }): { notifyLocalMutation(): void; notifyReconnect(): void; beginRemoteApply(): void; endRemoteApply(): void; dispose(): void; }`
- Consumes in `AuthContext.tsx`: subscribe to `dbEvents` (`change`), suppress triggers while `isSyncingRef.current` / `beginRemoteApply()` is active, debounce local writes by `2500ms`, and trigger on `AppState === 'active'` (native) and `window` `'online'` (web).

- [ ] **Step 1: Write failing tests in `src/utils/autoSyncScheduler.test.ts`**

Cover:
- Rapid bursts of 10 `notifyLocalMutation()` calls coalesce into 1 `onTrigger()` call after `2500ms`.
- Mutations emitted between `beginRemoteApply()` and `endRemoteApply()` do NOT schedule a sync (loop prevention).
- Failed `onTrigger()` (returns `false`) backs off (`5s -> 10s -> 20s`, capped at `maxBackoffMs`), and `notifyReconnect()` resets backoff and triggers immediately.

- [ ] **Step 2: Run test to verify failure**

Run: `TZ=America/Sao_Paulo npx vitest run src/utils/autoSyncScheduler.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `autoSyncScheduler.ts`, wire into `AuthContext.tsx`, and stamp `last_signed_in_user_id` default in `setConfigValue`**

- [ ] **Step 4: Run verification**

Run: `TZ=America/Sao_Paulo npx vitest run src/utils/autoSyncScheduler.test.ts src/db/expo-sqlite-db.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/utils/autoSyncScheduler.ts src/utils/autoSyncScheduler.test.ts src/context/AuthContext.tsx src/db/expo-sqlite-db.ts
git commit -m "feat(sync): add debounced dbEvents auto-sync with reconnect trigger and loop guard"
```

---

## Part 3 — Real Bank vs. Prumo Drift Bar & Credit Card Pull Shortcut

### Task 6: Pure Drift Calculator + Owner-Only `PluggyDriftStrip` on Home & Card Pull CTA

**Files:**
- Create: `src/utils/pluggyDrift.ts`
- Create: `src/utils/pluggyDrift.test.ts`
- Create: `src/components/Ledger/PluggyDriftStrip.tsx`
- Modify: `app/(tabs)/index.tsx`
- Modify: `src/components/CreditCards/PluggyCardReconcilePanel.tsx`
- Modify: `src/context/translations.ts`

**Interfaces:**
- Produces:
  - `export interface PluggyLedgerDrift { bankTotalCents: number; ledgerTodayCents: number; driftCents: number; accountCount: number; snapshotUpdatedAt: string | null; isAligned: boolean; }`
  - `export function computePluggyLedgerDrift(accounts: readonly PluggyAccountSummary[], ledgerTodayBalance: number, snapshotUpdatedAt: string | null): PluggyLedgerDrift | null`
- Consumes: `isPluggyPassportOwner` (`src/utils/pluggyAccess.ts`), `pluggy_accounts_snapshot_v1`, `usePrivacy()`.

- [ ] **Step 1: Write failing tests in `src/utils/pluggyDrift.test.ts`**

Cover:
- Sums only `type === 'BANK'` accounts in integer cents, ignores `CREDIT` accounts, computes signed `driftCents = bankTotalCents - ledgerTodayCents`, sets `isAligned = Math.abs(driftCents) <= 100` (within R$ 1,00).
- Returns `null` when no `BANK` accounts exist in snapshot.

- [ ] **Step 2: Run test to verify failure**

Run: `TZ=America/Sao_Paulo npx vitest run src/utils/pluggyDrift.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `pluggyDrift.ts`, `PluggyDriftStrip.tsx`, mount in `app/(tabs)/index.tsx`, and add `"Puxar fatura"` CTA in `PluggyCardReconcilePanel.tsx`**

`PluggyDriftStrip` renders only when `isPluggyPassportOwner(user)` is true and a bank snapshot exists; shows `Bancos vs Prumo`, signed drift (masked via `usePrivacy()`), and 1-tap jump to `/pluggy`. `PluggyCardReconcilePanel` adds a direct `"Puxar lançamentos"` button opening `/pluggy?accountId=<pluggyAccountId>` to pull missing debit/credit installments for that card.

- [ ] **Step 4: Run verification**

Run: `npm run lint && npm run typecheck && TZ=America/Sao_Paulo npx vitest run src/utils/pluggyDrift.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/utils/pluggyDrift.ts src/utils/pluggyDrift.test.ts src/components/Ledger/PluggyDriftStrip.tsx app/(tabs)/index.tsx src/components/CreditCards/PluggyCardReconcilePanel.tsx src/context/translations.ts
git commit -m "feat(pluggy): add Home Real-Bank vs Prumo drift strip and card invoice pull shortcut"
```

---

## Part 4 — Mobile Capture Parity & Ruthless Mobile Menu IA Cleanup

### Task 7: Mobile Receipt Vision Parity in `TransactionForm.tsx` + Open QA Fixes

**Files:**
- Modify: `src/components/Forms/TransactionForm.tsx`
- Modify: `src/components/ui/PrumoAiFab.tsx`
- Modify: `src/utils/aiFinanceAssistant.ts`
- Modify: `app/ai-chat.tsx`
- Test: `src/utils/aiFinanceAssistant.test.ts`, `src/utils/prumoFab.test.ts`

- [ ] **Step 1: Write failing test for `tema|theme` palette cue in `src/utils/aiFinanceAssistant.test.ts`**

Assert `"muda o tema para matcha"` and `"switch theme to cobalt"` resolve to `change_setting` palette intent.

- [ ] **Step 2: Run test to verify failure**

Run: `TZ=America/Sao_Paulo npx vitest run src/utils/aiFinanceAssistant.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement mobile capture parity & QA polish**

1. Mount `<ReceiptImageUploadButton compact />` inside `src/components/Forms/TransactionForm.tsx` (matching desktop `MovementModal.tsx`) so mobile `/add` can scan receipts directly, auto-filling amount, description, tag, card, and installments (plus inline item picker when `2+` items are returned).
2. Ensure `/add` `PrumoAiFab` wrapper/touchable box is `>= 44×44`.
3. Add `tema|theme` palette cue in `src/utils/aiFinanceAssistant.ts` and fix `app/ai-chat.tsx` web auto-scroll + toast clearance.

- [ ] **Step 4: Run verification**

Run: `npm run lint && npm run typecheck && TZ=America/Sao_Paulo npx vitest run src/utils/aiFinanceAssistant.test.ts src/utils/prumoFab.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/Forms/TransactionForm.tsx src/components/ui/PrumoAiFab.tsx src/utils/aiFinanceAssistant.ts app/ai-chat.tsx src/utils/aiFinanceAssistant.test.ts
git commit -m "feat(mobile): add Receipt Vision capture to mobile /add and close QA polish items"
```

---

### Task 8: Declutter Mobile Menu IA (`app/(tabs)/menu.tsx`) & Update `.todo.md`

**Files:**
- Modify: `app/(tabs)/menu.tsx`
- Modify: `src/context/translations.ts`
- Modify: `.todo.md`

- [ ] **Step 1: Reorganize `app/(tabs)/menu.tsx` into 3 clear tiers**

1. **Dia a dia (Daily Finance):** Pluggy Sync & Triage (owner-only), Credit Cards, Recurring Bills, Transactions.
2. **Planejamento & Relatórios (Insights):** Horizonte, Annual Report, Daily Avg, Monthly Digest, Daily Calculation.
3. **Integrações & Avançado (Collapsible accordion, collapsed by default on mobile):** MCP Server, Telegram Bot, CSV/OFX Import, Duplicate Cleanup, JSON Backup/Restore, Pluggy Portfolio.
Keep Account/Sync status + Theme/Language/Privacy preferences cleanly grouped below.

- [ ] **Step 2: Run full verification suite**

Run: `npm run lint && npm run typecheck && TZ=America/Sao_Paulo npm test && npm run build:web`
Expected: 0 warnings, 0 TS errors, all tests PASS, web bundle builds cleanly.

- [ ] **Step 3: Update `.todo.md` and commit**

```bash
git add app/(tabs)/menu.tsx src/context/translations.ts .todo.md
git commit -m "refactor(menu): group mobile menu into Daily, Insights, and collapsible Advanced tools"
```
