# Prumo

**Prumo** is a local-first personal finance app (Web PWA + Android / iOS via Expo React Native) built with **Expo SDK 56**, **React 19**, **SQLite (`expo-sqlite` + `WebStorageSQLFallback`)**, and optional **Supabase Auth + LWW Cloud Sync**, focused on daily cashflow predictability, multi-month projections, and AI-assisted capture.

## Key Features

- **Multi-Month Desktop Ledger & Mobile Compact Days (`Saldos`):** Running daily balance with automatic opening-balance carry-over, recurring expansion, type filters, **Safe-to-Spend Today (`Livre hoje`)**, and a **14-day upcoming bills strip with 1-tap `Já paguei` / `Undo`**.
- **In-App AI Financial Assistant (`/ai-chat`):** Natural-language chat supporting Google Gemini (**`gemini-3.5-flash-lite`** default), OpenAI, Anthropic, Custom OpenAI-compatible, or private **offline local fallback** — answers *"Quanto posso gastar hoje?"*, *"Onde eu tô gastando mais?"*, compound purchase drafts, and bill confirmations.
- **Unified 15-Tool Cross-Device MCP Server (`/mcp`):** Local zero-dep Node 22 stdio CLI (`scripts/prumo-mcp-stdio.mjs`) and live Supabase Streamable HTTP Edge Function (`prumo-mcp`) with scoped, SHA-256-hashed `prm_...` tokens for Claude Desktop, Cursor, Antigravity, and Codex — see [docs/mcp-setup.md](./docs/mcp-setup.md).
- **1-Step Entry, Templates, Bill Splits & Search (`⌘K` / `/` / `N` / `T`):** Quick transaction templates, recent presets, equal/fixed/percent bill splits, live keyword auto-tagging, multi-select batch actions with Undo, and natural-language search filters (`>100`, `type:daily`, `tag:`, `month:`).
- **Analytics, Goals & Annual Wrap-Up (`Totais`):** **Prumo Score** (0–100 health score), cumulative spending pace, **top merchant ranking**, 6-month SVG charts, weekday/weekend heatmap (`/diario-medio`), recurring bills hub (`/recurring`), subscription audit, duplicate cleanup, savings goals with quick-contribute chips, monthly Markdown/plain digest, and yearly wrap-up (`/annual-report`).
- **Horizon, Zero Alerts & Credit Cards:** Synchronized 4/6/12-month cashflow projection grid with **90-day health & first-negative-day alerts**, interactive **What-If simulator**, **Card Best-Buy-Day Advisor**, statement cycle breakdowns, utilization gauges, and **12-month installment payoff timeline**.
- **Tags, Budgets, Imports & Telegram Bot:** Smart tag rule suggestions, **3-month rolling average budget cap suggestions**, Brazilian **CSV / OFX bank statement importer**, and **Telegram + Vision AI** receipt screenshot capture — see [docs/telegram-ai-setup.md](./docs/telegram-ai-setup.md).
- **Privacy, Themes & Backups:** Zero-leak **Privacy / Discreet Mode**, **10 WCAG AA light/dark palettes**, full **PT-BR / EN** parity, optional Supabase Auth + LWW sync with password recovery, and JSON (`merge` / `replace`) + CSV exports.

See [FEATURES.md](./FEATURES.md) for the complete feature breakdown.

## Tech Stack

- **Framework:** Expo SDK 56, React 19, React Native 0.85, React Native Web, Expo Router
- **Language:** TypeScript (strict mode)
- **Storage & Cloud:** `expo-sqlite` + `WebStorageSQLFallback` + `SQLQueryCache`, optional Supabase Auth / Postgres RLS / Edge Functions
- **UI & Charts:** `lucide-react-native`, `react-native-svg`, `date-fns`, 10 light/dark WCAG AA palettes (`src/styles/theme.ts`)
- **Quality:** Vitest (**1,053 tests across 73 suites**), zero-warning ESLint (`--max-warnings 0`), strict TypeScript, CI + Vercel Web PWA + Android APK workflows

## Getting Started

```bash
npm install --legacy-peer-deps
npm start
```

### Scripts

- `npm start` — Start Expo dev server
- `npm run dev` / `npm run web` — Run on Web
- `npm run android` / `npm run ios` — Launch native target
- `npm run build:web` — Export static web bundle + patch HTML (`scripts/patch-web-html.mjs`)
- `npm test` — Run Vitest suite (`vitest run`)
- `npm run typecheck` — Run TypeScript strict check (`tsc --noEmit`)
- `npm run lint` — Run zero-warning ESLint (`eslint . --max-warnings 0`)

## Documentation & Guides

- **Engineering Guide & Mandates:** [AGENTS.md](./AGENTS.md)
- **System Architecture:** [ARCHITECTURE.md](./ARCHITECTURE.md)
- **CI/CD, Vercel, Supabase & Android APK:** [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md)
- **Unified 15-Tool MCP Setup:** [docs/mcp-setup.md](./docs/mcp-setup.md)
- **Telegram + Vision AI Bot Setup:** [docs/telegram-ai-setup.md](./docs/telegram-ai-setup.md)
- **Security & Privacy Compliance:** [docs/SECURITY_AND_PRIVACY.md](./docs/SECURITY_AND_PRIVACY.md)
