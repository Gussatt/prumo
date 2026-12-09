# prumo

**prumo** is a local-first personal finance app (Web PWA + Android / iOS via Expo React Native) built with **Expo SDK 56**, **React 19**, **SQLite (`expo-sqlite` + `WebStorageSQLFallback`)**, and optional **Supabase Auth + LWW Cloud Sync**, focused on daily financial predictability and multi-month cashflow projections.

## Key Features

- **Multi-Month Desktop Ledger & Mobile Compact Days (Saldos):** Running daily balance with automatic opening-balance carry-over, recurring transaction expansion, virtual daily forecasts, type filters, inline check-in toggles, and a **14-day upcoming bills strip**.
- **1-Step Instant Entry & Command Palette (`⌘K` / `/` / `N` / `T`):** Smart presets, live auto-tag preview, 5-second Undo toast, global search, and natural-language quick-add.
- **Financial Horizon & Spending Insights:** Synchronized 4 / 6 / 12-month cashflow projection grid, monthly burn-rate forecast, savings rate progress, **6-month SVG spending charts**, and per-tag sparklines.
- **Credit Card Statement Cycle Breakdown & Utilization:** Tracks closing/due dates, statement cycles, installment plans, and credit limit utilization.
- **Daily Allowance Forecast & Auto-Tagging:** Monthly budget categories with configurable divisor (28, 30, or 31 days) plus color-coded tags and keyword auto-tagging rules.
- **CSV / OFX Brazilian Bank Statement Importer:** Import bank statements with preview, duplicate detection, and automatic tag matching.
- **Telegram + Vision AI Receipt Screenshot Bot:** Forward purchase screenshots (Pix, card alerts, receipts) or quick text to your Telegram bot for automatic Vision AI extraction, auto-tagging, installment splitting, and 1-tap undo — see [docs/telegram-ai-setup.md](./docs/telegram-ai-setup.md).
- **Cloud Sync, Recovery & Local Backups:** Optional Supabase Auth with LWW sync and password recovery, plus JSON backup export/restore (`merge` or `replace`), CSV export, PT-BR / EN localization, and dark/light themes.

See [FEATURES.md](./FEATURES.md) for the full feature breakdown.

## Tech Stack

- **Framework:** Expo SDK 56, React 19, React Native 0.85, React Native Web, Expo Router
- **Language:** TypeScript (strict mode)
- **Storage & Sync:** `expo-sqlite` (WAL mode, foreign keys, indexed queries) + `WebStorageSQLFallback`, Supabase Auth + LWW Cloud Sync
- **UI & Charts:** `lucide-react-native`, `react-native-svg`, `date-fns`
- **Quality:** Vitest (270+ tests), ESLint (`--max-warnings 0`), Android APK release workflow

## Getting Started

```bash
npm install --legacy-peer-deps
npm start
```

### Scripts

- `npm start` — Start Expo dev server
- `npm run dev` / `npm run web` — Run on Web
- `npm run android` / `npm run ios` — Launch native target
- `npm run build:web` — Export static web bundle
- `npm test` — Run Vitest suite (`vitest run`)
- `npm run typecheck` — Run TypeScript strict check (`tsc --noEmit`)
- `npm run lint` — Run zero-warning ESLint (`eslint . --max-warnings 0`)

## Deployment & Integrations

- **App Stores & Android APK Release:** [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md)
- **Telegram + Vision AI Bot Setup:** [docs/telegram-ai-setup.md](./docs/telegram-ai-setup.md)
