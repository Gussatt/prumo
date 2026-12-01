# System Architecture — Sheeting

## 1. Design Philosophy
Sheeting is a **100% local-first** mobile app:
- **Privacy:** All financial data stays in a local SQLite database on the user's device.
- **Offline-First:** Zero network dependency for core workflows.
- **Predictability:** Pure, deterministic projection and recurrence engines keep Ledger, Performance, and Horizonte mathematically consistent.

## 2. Stack
- **Runtime:** Expo SDK 56 + React Native 0.85 + Expo Router (file-based navigation)
- **Storage:** `expo-sqlite` (`sheeting.db` in WAL mode with foreign keys enabled) + `AsyncStorage` (theme and language preferences)
- **Testing:** Vitest for pure domain logic (`src/utils/`, `src/hooks/`)

## 3. Directory Structure
- `app/`: Expo Router screens (`(tabs)/index.tsx`, `performance.tsx`, `tags.tsx`, `menu.tsx`, plus stack screens `add.tsx`, `transactions.tsx`, `horizonte.tsx`, `daily-calculation.tsx`, `add-budget-category.tsx`, `diario-medio.tsx`).
- `src/db/`: SQLite wrapper (`expo-sqlite-db.ts`) with reactive `useSQL` and `useConfigValue` hooks.
- `src/utils/`: Pure domain engines:
  - `recurrence.ts`: Recurring transaction expansion & opening balance calculation
  - `projection.ts`: Multi-month daily projection engine
  - `budgetCalc.ts`: Daily allowance calculator
  - `balanceStatus.ts`: Unified balance health tier & color rules
  - `autoTag.ts`: Keyword-based auto-tagging matcher
  - `dateKey.ts` & `format.ts`: Timezone-safe date keys and locale-aware currency/date formatting
  - `dataExport.ts`: JSON backup and CSV serialization
- `src/components/`: Reusable UI (`Ledger/`, `Forms/`, `AppIcon.tsx`)
- `src/context/`: `ThemeContext` (persisted) and `LanguageContext` (PT/EN)
- `src/hooks/`: `useTransaction`, `useFilteredTransactions`, `useDailyStatus`

## 4. Database Tables
- `transactions` (indexed on `date`, `tag_id`)
- `budget_categories`
- `tags` (with 5 per-metric calculation flags)
- `tag_keywords` (FK `ON DELETE CASCADE` to `tags`)
- `daily_status`
- `config`
