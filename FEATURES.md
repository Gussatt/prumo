# Implemented Features — Prumo

This document summarizes the implemented capabilities and technical architecture of **Prumo** (Web PWA + Expo React Native Android/iOS).

## 1. Core Financial Ledger (`Saldos`)
- **Multi-Month Desktop Ledger & Mobile Compact Days:** Side-by-side multi-month columns on wide screens (`DesktopLedgerGrid`) and a compact day-by-day mobile ledger with inline check-in toggles.
- **Automatic Opening Balance Carry-Over & Filters:** Computes running daily balances across months with recurring expansion, virtual daily forecasts, type filters, and unified balance health tiers.
- **Safe-to-Spend Today (`Livre hoje`):** Calculates today's discretionary allowance factoring committed bills and remaining days, masked under Privacy Mode.
- **14-Day Upcoming Bills Strip with 1-Tap Confirm:** Surfaces overdue (up to 7d) and due-today recurring bills with 1-tap `Já paguei` / `Mark paid`, lossless `Desfazer`, and persistent `confirmed_bills_v1` (zero double-counting).

## 2. Fast Entry, Templates, Batch Actions & Search
- **1-Step Entry, Quick Templates & Recent Presets (`/add`):** Reusable templates, smart recent presets, live keyword auto-tag preview, and 5-second Undo toast.
- **Bill Split Calculator:** Equal, fixed-amount, and percentage splits with exact integer-cent remainders encoded cleanly in notes (zero schema changes).
- **Multi-Select Batch Actions (`/transactions`):** Bulk Tag, Type, Date shift, and Delete with lossless 5-second Undo.
- **Global Search & Command Palette (`⌘K` / `/` / `N` / `T`):** Full-text search with NL operators (`>`, `>=`, `<`, `<=`, `=`, `type:`, `tag:`, `untagged`, `month:YYYY-MM`, quoted phrases) and natural-language quick-add.

## 3. Financial Horizon, Insights, Goals & Reports
- **Financial Horizon (`/horizonte`):** Synchronized 4-, 6-, and 12-month cashflow projection grid with **90-day health & first-negative-day alerts** and an interactive **What-If Simulator** (zero DB mutation).
- **Prumo Score, Pace & Merchant Analytics (`/performance`):** Collapsible 0–100 health score (4 pillars), cumulative **Spending Pace** chart vs prior month/3-month avg, **Top Merchant Spending Rank**, **6-Month SVG Charts**, and per-tag sparklines.
- **Savings Goals with Quick Contribute:** Dedicated reserve buckets with completion ETA and 1-tap quick-deposit chips (`+R$ 100`, etc.).
- **Weekday Analytics & Annual Wrap-Up (`/diario-medio`, `/annual-report`):** 7-bar weekday/weekend SVG chart, 12×7 monthly intensity heatmap, selectable-year Bento metrics, 12-month bar chart, top 5 tags, and Markdown export.
- **Recurring Hub, Subscription Audit & Duplicate Cleanup (`/recurring`, `/menu`):** Grouped recurring rules with Stop/Undo, fuzzy 3+ month subscription detection with persistent dismiss, and duplicate transaction cleanup with Menu badge.
- **Monthly Digest Export:** 12-month summary modal with Markdown / Plain-text toggle, clipboard copy, and download/share.

## 4. Credit Cards, Tags, Budgets & Bank Imports
- **Credit Cards & Best-Buy-Day Advisor (`/credit-cards`):** Cycle breakdowns, utilization gauges, **Card Best-Buy-Day Advisor** (maximizing float days until due), statement drawer, and **12-Month Installment Payoff Timeline**.
- **Tags, Smart Suggestions & 3-Month Budget Caps (`/tags`):** Color-coded tags, keyword auto-tagging with retroactive backfill, `tag_budgets_v1` monthly caps with progress bars, and **3-month rolling average cap suggestions** (1-tap `Usar sugestão`).
- **CSV / OFX Brazilian Bank Statement Importer:** Parses bank exports with duplicate detection, auto-tagging, and preview.

## 5. AI Chat, Unified 15-Tool MCP & Telegram Bot
- **In-App AI Financial Assistant (`/ai-chat`):** Provider-agnostic chat supporting Google Gemini (**`gemini-3.5-flash-lite`** default), OpenAI, Anthropic, Custom OpenAI-compatible, and offline local fallback (Direct BYOK or Cloud Synced Edge proxy `prumo-ai-chat`). Includes Safe-to-Spend simulator card, spending breakdown card, compound purchase drafts with 1-tap Save/Undo, and bill payment confirmation cards.
- **Unified 15-Tool Cross-Device MCP (`/mcp`):** Local zero-dep Node 22 stdio CLI (`scripts/prumo-mcp-stdio.mjs`) and remote Supabase Streamable HTTP Edge Function (`prumo-mcp`) sharing 15 `snake_case` tools, 3 resources, 2 prompts, SHA-256 scoped `prm_...` tokens, idempotency, and audit log ([docs/mcp-setup.md](./docs/mcp-setup.md)).
- **Telegram + Vision AI Receipt Bot (`/telegram`):** Pix/card screenshot and quick-text capture powered by Supabase Edge Function `telegram-webhook` (**`gemini-3.5-flash-lite`** or OpenAI `gpt-4o-mini`), auto-tagging, installment splitting, and 1-tap Undo ([docs/telegram-ai-setup.md](./docs/telegram-ai-setup.md)).

## 6. Design System, Privacy, Sync & Quality Gates
- **Quiet-Chrome UI & 10 WCAG AA Palettes:** Calm single-layer surfaces, `tabular-nums`, `>= 44×44` touch targets, and automated WCAG AA contrast checks (`src/utils/color.ts`, `src/styles/themeContrast.test.ts`).
- **Privacy / Discreet Mode (`usePrivacy()`):** Masks monetary values across ledger, analytics, forecast, AI chat, and dialogs.
- **Cloud Sync, Auth & Data Portability:** Optional Supabase Auth (PKCE + `expo-secure-store`) with LWW sync, password recovery, self-service account deletion (`delete_my_account()` covering all 12 tables), JSON backups (`merge`/`replace`), CSV export, and full **PT-BR / EN** parity (`1,286` matched keys).
- **Quality & Delivery:** Strict TypeScript, Vitest (**1,053 tests across 73 suites**), zero-warning ESLint (`--max-warnings 0`), GitHub Actions CI, Vercel Web PWA, and Android APK release workflow.
