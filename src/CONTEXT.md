# Source Workspace Context — Prumo

This directory holds Prumo's database layer, pure domain engines, cloud/AI services, React contexts, hooks, theme tokens, and reusable UI components.

## Architecture & Patterns
- **Database (`src/db/`):** `expo-sqlite` (`expo-sqlite-db.ts`, re-exported via `db.ts`), `WebStorageSQLFallback` (`webStorageFallback.ts`) for web, and reactive `SQLQueryCache` (`queryCache.ts`). Use `useSQL` / `useConfigValue` and `FinanceDataContext` instead of direct ad-hoc queries.
- **Contexts (`src/context/`):** `FinanceDataContext`, `ThemeContext`, `LanguageContext` (+ `translations.ts`), `PrivacyContext`, `AuthContext`, and `ToastContext`.
- **Services (`src/services/`):** `sync.ts` (LWW cloud sync), `aiProvider.ts` (Gemini / OpenAI / Anthropic / Custom / Offline chat client + secret redaction), `mcpTokens.ts` (scoped token RPCs), `backupRestore.ts` (JSON `merge`/`replace`), and `bankImportCommit.ts` (CSV/OFX commit).
- **Domain Logic (`src/utils/`):** Pure, deterministic functions covering recurrence, projection, balance status, credit card cycles & float advisor, installments, bill splits, safe-to-spend, upcoming bills, tag budgets, savings goals, merchant/weekday analytics, NL search, receipt/statement parsing, MCP ingestion/analytics/protocol, and export formatting.
- **Components (`src/components/`):** Domain-grouped (`Ledger/`, `Forms/`, `Charts/`, `CreditCards/`, `Import/`, `Onboarding/`, `ui/`, `AppIcon.tsx`).
- **Hooks (`src/hooks/`):** `useTransaction`, `useFilteredTransactions`, `useDailyStatus`, `useOnboardingState`.

## Engineering Standards
- **Local-First:** Keep all financial data in local SQLite (`db.ts`) with offline fallbacks for optional cloud and AI flows.
- **Styling & Accessibility:** Use `useAppTheme()` tokens from `src/styles/theme.ts` (10 light/dark palettes) and contrast helpers from `src/utils/color.ts` verified by `src/styles/themeContrast.test.ts`. Follow quiet-chrome design (`16px` cards, `6–8px` chips, `tabular-nums`, `>= 44px` touch targets).
- **Privacy Mode:** Route visible currency amounts and `accessibilityLabel`s through `usePrivacy().formatMoney` / `maskDisplay`.
- **Localization:** Put all PT-BR / EN UI strings in `src/context/translations.ts` (exact key parity) and format templates with `src/utils/interpolate.ts`.
- **Dates & Money:** Always use `src/utils/dateKey.ts` (`toDateKey`, `parseDateKey`, `toLocalNoonDate`) instead of raw `.toISOString().split('T')[0]`, and use safe integer-cent math.
- **Icons:** Use `lucide-react-native` and geometric `react-native-svg` marks via `src/components/AppIcon.tsx`.
- **Imports:** Prefer `import type` for TypeScript interfaces.

## Testing Strategy
- **Framework:** Vitest (`npm test`, sibling `*.test.ts` files).
- **Timezone Safety:** Run pure date/math tests under `TZ=America/Sao_Paulo` as well as UTC.
- **Quality Gates:** `npm run lint` (`--max-warnings 0`), `npm run typecheck` (`tsc --noEmit`), and `npm test` must pass before committing.

## Tech Stack Reference
- Expo SDK 56 · React 19 · React Native 0.85 · React Native Web · Expo Router
- `expo-sqlite` + `WebStorageSQLFallback` · `AsyncStorage` · Supabase Auth / Postgres / Edge Functions
- TypeScript (strict) · Vitest · ESLint
