# prumo

**prumo** is a local-first personal finance app (Web + Mobile PWA + Expo React Native) built with **Expo** and **SQLite (`expo-sqlite`)** + optional **Supabase** cloud sync, focused on daily financial predictability and multi-month cashflow projections.

## Key Features

- **Core Financial Ledger (Saldos):** Day-to-day running balance with automatic opening balance carry-over across months, recurring transaction expansion, virtual daily forecasts for future dates, type filtering, and inline daily check-in toggles.
- **Financial Horizon (Horizonte):** Synchronized 4 / 6 / 12-month projection grid with unified health-color indicators and check-in tracking.
- **Performance & Totals (Totais):** Monthly performance, savings rate progress, cost of living, daily average, and per-tag metric calculation controls.
- **Daily Allowance Forecast (Previsão de diário):** Monthly budget category CRUD with configurable persisted divisor (28, 30, or 31 days).
- **Tags & Auto-Tagging:** Color-coded tags with keyword rules that automatically categorize transactions based on description, plus granular per-metric inclusion toggles.
- **Bilingual (PT-BR / EN) & Persistent Dark/Light Theme:** Full localization and theme persistence via `AsyncStorage`.
- **Local-First Backup & Export:** Export full JSON backups or Excel/Sheets-compatible CSV directly from the Menu.

## Tech Stack

- **Framework:** Expo SDK 56 + React Native 0.85 + Expo Router
- **Language:** TypeScript (strict mode)
- **Database:** `expo-sqlite` (WAL mode, foreign keys, indexed queries)
- **Icons:** `lucide-react-native` + inline theme-aware SVGs (`react-native-svg`)
- **Dates:** `date-fns`
- **Testing:** Vitest

## Getting Started

```bash
npm install --legacy-peer-deps
npm start
```

### Scripts

- `npm start` — Start Expo dev server
- `npm run android` / `npm run ios` / `npm run web` — Launch target platform
- `npm test` — Run Vitest unit test suite
- `npm run typecheck` — Run TypeScript strict type-checking

## Deployment & App Stores

See [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md) for the complete EAS Build / App Store / Google Play Store checklist and deployment guide.
