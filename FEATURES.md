# Implemented Features — Prumo

This document summarizes the implemented capabilities and technical architecture of **Prumo** (Web PWA + Expo React Native Android/iOS).

## 1. Core Financial Ledger (Saldos)
- **Multi-Month Desktop Ledger & Mobile Compact Days:** Side-by-side multi-month columns on wide screens and a focused, compact day-by-day mobile ledger with inline check-in toggles.
- **Automatic Opening Balance Carry-Over:** Computes running daily balances across months, expanding recurring transactions and virtual daily forecasts for future dates.
- **Type Filtering & Status Coloring:** Filter by Entradas, Saídas, Diários, Economias, and Cartão, with unified balance health thresholds (green / yellow / red).
- **14-Day Upcoming Bills Strip:** Highlights upcoming scheduled bills and recurring expenses over the next 14 days directly in the ledger workflow.

## 2. Fast Entry & Search
- **1-Step Instant Entry + Smart Presets:** Rapid transaction creation with one-tap presets, live auto-tag preview based on keyword rules, and a 5-second Undo toast after saving or deleting.
- **Global Search & Command Palette (`⌘K` / `/` / `N` / `T`):** Keyboard-first palette for instant navigation, full-text transaction search, and natural-language quick-add (e.g., `"café 18,50"` or `"tênis 300 3x cartão"`).

## 3. Financial Horizon, Insights & Charts
- **Financial Horizon (Horizonte):** Synchronized 4-, 6-, and 12-month cashflow projection grid with daily health indicators and check-in tracking.
- **Monthly Spending Insights & Burn-Rate Forecast:** Tracks monthly pace, projected end-of-month spend, savings rate progress, cost of living, and daily averages.
- **6-Month SVG Spending Charts & Tag Sparklines:** Theme-aware `react-native-svg` visualizations comparing 6-month trends alongside per-tag sparklines.
- **Daily Allowance Forecast (Previsão de diário):** Monthly budget category CRUD with configurable persisted divisor (28, 30, or 31 days).

## 4. Credit Cards, Tags & Bank Imports
- **Credit Card Statement Cycle Breakdown & Utilization:** Manages card limits, closing/due days, current statement cycle totals, installment schedules, and utilization gauges.
- **Tags & Auto-Tagging:** Color-coded tags with keyword matching rules, auto-tag preview during entry, and per-metric inclusion toggles.
- **CSV / OFX Brazilian Bank Statement Importer:** Parses Brazilian bank CSV and OFX exports with duplicate detection, auto-tagging, and batch import preview.

## 5. Telegram + Vision AI Receipt Screenshot Bot
- **Screenshot & Quick-Text Capture:** Send Pix proofs, Nubank/Inter/Itaú notifications, iFood/Uber receipts, NFC-e photos, or quick text messages to your personal Telegram bot ([docs/telegram-ai-setup.md](./docs/telegram-ai-setup.md)).
- **Vision AI & Auto-Resolution:** Powered by a Supabase Edge Function (`Gemini 2.5 Flash` or `OpenAI gpt-4o-mini`) that extracts structured items, matches existing tags/keywords and credit cards, expands `Nx` installments, and replies with 1-tap type-switch and **Desfazer** inline buttons.
- **Hardened Security:** Fail-closed webhook secret verification with constant-time comparison, private-chat and `telegram_user_id` ownership checks, atomic idempotency claims, 10 MB image cap, and `FORCE ROW LEVEL SECURITY` on all bot tables.

## 6. Cloud Sync, Auth & Data Portability
- **Local-First SQLite + Web Fallback:** Persists data locally via `expo-sqlite` (WAL mode, foreign keys, indexed queries) on native and `WebStorageSQLFallback` on web.
- **Supabase Auth + LWW Cloud Sync:** Optional account sync with last-write-wins conflict resolution, password recovery flow, and self-service account deletion.
- **JSON Backup Import/Restore (`merge` / `replace`) & CSV Export:** Export full JSON backups or spreadsheet-ready CSV files, and restore JSON backups in either `merge` or `replace` mode.
- **Bilingual (PT-BR / EN) & Persistent Dark/Light Theme:** Full localization and theme persistence via `AsyncStorage`.

## 7. Technical Stack & Quality Gates
- **Runtime & UI:** Expo SDK 56, React 19, React Native 0.85, React Native Web, Expo Router, `lucide-react-native`, `react-native-svg`, `date-fns`.
- **Storage & Cloud:** `expo-sqlite` + `WebStorageSQLFallback`, Supabase Auth / Postgres / Edge Functions.
- **Quality & Delivery:** Strict TypeScript, Vitest (270+ unit & contract tests), zero-warning ESLint (`--max-warnings 0`), and automated Android APK release workflow.
