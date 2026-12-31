# System Architecture — Prumo

## 1. Design Philosophy
**Prumo** is a **local-first** personal finance app (Web PWA + Android / iOS):
- **Privacy & Ownership:** All financial data lives on-device in SQLite (`expo-sqlite` on native, `WebStorageSQLFallback` on web). Privacy / Discreet Mode masks currency values across both visuals and `accessibilityLabel`s.
- **Offline-First:** Core workflows, analytics, parsers, and offline AI chat run with zero network dependency.
- **Predictability:** Pure, deterministic domain engines in `src/utils/` keep Ledger, Totals, Horizon, Credit Cards, and MCP mathematically consistent using safe integer-cent math and timezone-safe date keys (`src/utils/dateKey.ts`).

## 2. Tech Stack
- **Runtime:** Expo SDK 56 · React 19 · React Native 0.85 · React Native Web · Expo Router (file-based routing in `app/`)
- **Local Storage:** `expo-sqlite` (`sheeting.db` legacy filename in WAL mode with foreign keys enabled) + `WebStorageSQLFallback` (`sheeting_web_db_v1`) + reactive `SQLQueryCache` + `AsyncStorage` (theme, language, preferences, AI provider config)
- **Optional Cloud & Integrations:** Supabase Auth (PKCE + `expo-secure-store`) + LWW Cloud Sync + Postgres RLS + Edge Functions (`prumo-mcp`, `prumo-ai-chat`, `telegram-webhook`)
- **Local MCP CLI:** Zero-dependency Node 22 stdio server (`scripts/prumo-mcp-stdio.mjs`) supporting `--backup` local JSON and `--url`/`--token` HTTPS bridging
- **UI & Charts:** `lucide-react-native`, `react-native-svg` (`src/components/AppIcon.tsx`), `src/styles/theme.ts` (10 light/dark WCAG AA palettes), `src/utils/color.ts`
- **Quality:** Vitest (73 test files, 1,053 tests), ESLint (`--max-warnings 0`), strict TypeScript

## 3. Directory Structure
- `app/`: Expo Router screens:
  - `(tabs)/`: `index.tsx` (Saldos / Ledger), `performance.tsx` (Totais / Insights / Goals), `tags.tsx` (Tags & Budgets), `menu.tsx` (Settings / Tools), `_layout.tsx` (tab bar & FAB), `fab-placeholder.tsx`
  - Stack & modal routes: `add.tsx`, `transactions.tsx`, `horizonte.tsx`, `credit-cards.tsx`, `recurring.tsx`, `annual-report.tsx`, `daily-calculation.tsx`, `diario-medio.tsx`, `add-budget-category.tsx`, `ai-chat.tsx`, `mcp.tsx`, `telegram.tsx`, and `auth/` (`login`, `callback`, etc.)
- `src/db/`: `expo-sqlite-db.ts` (re-exported via `db.ts`), `webStorageFallback.ts`, `queryCache.ts`
- `src/context/`: `FinanceDataContext`, `ThemeContext`, `LanguageContext` (+ `translations.ts`), `PrivacyContext`, `AuthContext`, `ToastContext`
- `src/services/`: `sync.ts`, `aiProvider.ts`, `mcpTokens.ts`, `backupRestore.ts`, `bankImportCommit.ts`
- `src/utils/`: Pure domain engines (recurrence, projection, ledgerEngine, balanceStatus, creditCardCycle, cardFloatAdvisor, installmentTimeline, billSplit, safeToSpend, upcomingBills, tagBudgets, tagSuggestions, autoTag, savingsGoals, merchantAnalytics, weekdayAnalytics, financialHealth, spendingPace, spendingInsights, spendingCharts, subscriptionDetector, duplicateDetector, recurringHub, monthlyDigest, annualReport, whatIfSimulator, forecastAlerts, quickTemplates, searchFilterParser, transactionSearch, batchTransactions, bankImport, receiptTextParser, telegramReceipt, aiFinanceAssistant, mcpTransactions, mcpIngestion, mcpAnalytics, mcpProtocol, mcpLocalStore, mcpConfig, color, dateKey, format, interpolate, dataExport, authValidation, authRecovery)
- `src/components/`: `Ledger/`, `Forms/`, `Charts/`, `CreditCards/`, `Import/`, `Onboarding/`, `ui/`, `AppIcon.tsx`
- `src/hooks/`: `useTransaction`, `useFilteredTransactions`, `useDailyStatus`, `useOnboardingState`
- `src/styles/`: `theme.ts` (10 light/dark palettes) + `themeContrast.test.ts`
- `supabase/`: SQL migrations `0001`–`0007` + Edge Functions (`prumo-mcp`, `prumo-ai-chat`, `telegram-webhook`)
- `scripts/`: `prumo-mcp-stdio.mjs`, `patch-web-html.mjs`, `verify-web-build.mjs`, `setup-telegram-bot.mjs`, `restore-checkpoint.sh`

## 4. Data Schema
### Local SQLite Tables (7)
`transactions` (indexed on `date`, `tag_id`), `credit_cards`, `budget_categories`, `tags` (5 per-metric `calc_*` flags), `tag_keywords` (`ON DELETE CASCADE`), `daily_status`, and `config` (stores synced prefs such as `tag_budgets_v1`, `confirmed_bills_v1`, `dismissed_subscriptions_v1`, `ignored_duplicates_v1`, and `savings_goals_v1`).

### Optional Supabase Cloud Tables (12, `FORCE ROW LEVEL SECURITY`)
- Core sync (`0001`–`0005`): `transactions`, `credit_cards`, `budget_categories`, `tags`, `tag_keywords`, `daily_status`, `user_config`
- Telegram bot (`0006`): `telegram_links`, `telegram_pairing_codes`, `telegram_imports`
- Remote MCP (`0007`): `mcp_tokens`, `mcp_audit_log`
