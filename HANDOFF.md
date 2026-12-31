# Session Handoff — December 30, 2026

## Project State
**Prumo** is a local-first personal finance app built with **Expo SDK 56 + React Native 0.85 + Expo Router + `expo-sqlite` + TypeScript** (Web PWA + Android / iOS), with optional **Supabase Auth + LWW Cloud Sync**, **Unified 15-Tool MCP**, **In-App AI Chat**, and **Telegram + Vision AI**.

- **Branch / Head:** `main` (pushed to `origin/main`; latest feature/config commit `590725a`, docs mandate commit `bdcebd5`)
- **Tests & Quality Gates:** `npm run lint` (`0` warnings), `npm run typecheck` (`0` errors), Vitest **`73 / 73` test files, `1,053 / 1,053` tests passing**, `npm run build:web` + `verify-web-build.mjs` clean (`4,032` modules)
- **Live Deployments:**
  - **GitHub Actions CI:** Green (`52851996926`)
  - **Vercel Web PWA:** Production deployment green (`https://prumo-three-ashy.vercel.app`, `ssoProtection: "all"`); CSP `connect-src` allows Supabase + Direct BYOK AI hosts (`generativelanguage.googleapis.com`, `api.openai.com`, `api.anthropic.com`)
  - **Supabase (`uwzcfqrmpaxjfaugjxgw`, `us-west-2`, Postgres 17.12):** `ACTIVE_HEALTHY`, migrations `0001`–`0007` applied (12 RLS-protected `public` tables), `prumo-mcp` (`ACTIVE` v2, `verify_jwt: false`), `prumo-ai-chat` (`ACTIVE` v3, `verify_jwt: true`), `GEMINI_API_KEY` secret set, default model upgraded to **`gemini-3.5-flash-lite`**

## Session-Start Mandate
Per `AGENTS.md` / `GEMINI.md` Mandate #7:
> Whenever starting a new session or resuming a conversation, inspect `.todo.md`, `git status`, `git log -n 5 --oneline`, and `git worktree list`, refresh the interactive Kanban board (`prumo_project_board.html`, `UserFacing: true`, `RequestFeedback: false`), and surface it upfront.

## Open Priority Queue (From 5-Agent QA Swarm @ `590725a`)
Overall QA verdict: **Usable (`0` P0 blockers, `5` P1 bugs, `15` P2 polish notes)** — tracked in `.todo.md` §2 and on the project board:
1. **P1 — AI Chat bill confirm** (`app/ai-chat.tsx:143-204, 1309`): writes a duplicate expense instead of persisting `confirmed_bills_v1`.
2. **P1 — AI Chat alternative bill chips** (`src/utils/aiFinanceAssistant.ts:954, 1035-1036`): `amountOverride` overwrites every candidate chip's amount.
3. **P1 — `/mcp` Playground compound text** (`app/mcp.tsx:495-511`): uses single-item `parseQuickTextPurchase` instead of `parseMcpQuickTextItems` (`src/utils/mcpIngestion.ts:574`).
4. **P1 — Privacy Mode `aria-label` leak** (`SixMonthComparisonChart.tsx:388-392`, `spendingCharts.ts:845-865`, sibling `TagSparkline.tsx:53-56`): screen-reader labels expose unmasked figures.
5. **P1 — `/credit-cards` KPI collapse at `320px`** (`app/credit-cards.tsx:1363-1367`): `flex: 0` inside column container collapses amounts to `height: 0px` on web.

## Remaining Infra & Release Follow-Ups (`.todo.md` §1)
- Sign in on Prumo, issue a scoped `prm_...` token in `/mcp`, and smoke-test live remote MCP + Cloud Synced `/ai-chat`.
- Optional: configure `TELEGRAM_BOT_TOKEN` & `TELEGRAM_WEBHOOK_SECRET`, deploy `telegram-webhook --no-verify-jwt`, and run `node scripts/setup-telegram-bot.mjs`.
- Trigger `.github/workflows/android-apk.yml` to cut `v1.1.0` Android APK and smoke-test on a device.

## Ready for Next Session
1. Fix the 5 `P1` QA swarm defects (plus quick `P2` polish items).
2. Re-run targeted QA verification + `lint` / `typecheck` / `test` / `build:web`, commit, and push `main`.
3. Optionally cut `v1.1.0` Android APK once fixes land.
