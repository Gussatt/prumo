# Prumo — Engineering Guide

**Prumo** is a local-first personal finance app (Web PWA + Android / iOS) built with **Expo React Native + Expo Router + `expo-sqlite` + TypeScript**. *(Legacy internal storage identifiers `sheeting.db` and `sheeting_web_db_v1` are intentionally preserved for backwards compatibility.)*

## Tech Stack
- **Framework:** Expo SDK 56, React 19, React Native 0.85, React Native Web, Expo Router (file-based routing in `app/`)
- **Local Storage:** `expo-sqlite` (`src/db/expo-sqlite-db.ts`, re-exported via `src/db/db.ts`) + `WebStorageSQLFallback` + `SQLQueryCache` (`@react-native-async-storage/async-storage` for theme, language, and preferences)
- **Optional Cloud & AI:** Supabase Auth + LWW Cloud Sync + Edge Functions (`prumo-mcp`, `prumo-ai-chat`, `telegram-webhook`), Node 22 stdio MCP CLI (`scripts/prumo-mcp-stdio.mjs`)
- **UI & Charts:** `lucide-react-native` + `react-native-svg` (`src/components/AppIcon.tsx`), `src/styles/theme.ts` (10 light/dark palettes), `src/utils/color.ts`
- **Testing & Quality:** Vitest (`npm test`), ESLint (`npm run lint`, zero warnings), strict TypeScript (`npm run typecheck`)

## Engineering Mandates
1. **Local-First:** Keep all user financial data on-device in SQLite, with offline fallbacks for optional cloud and AI features.
2. **Pure Domain Logic:** Keep recurrence, projection, balance status, auto-tagging, parsing, analytics, and export logic in pure functions under `src/utils/` using integer-cent math with Vitest unit tests verified in `TZ=America/Sao_Paulo`.
3. **Timezone-Safe Dates:** Always use `src/utils/dateKey.ts` (`toDateKey`, `parseDateKey`, `toLocalNoonDate`) instead of raw `.toISOString().split('T')[0]`.
4. **Quiet-Chrome UI, WCAG AA & Zero-Leak Privacy:** Use `useAppTheme()` tokens across all 10 light/dark palettes (`src/utils/color.ts` + `themeContrast.test.ts`), `tabular-nums`, `>= 44px` touch targets, route monetary values and `accessibilityLabel`s through `usePrivacy()`, and keep all PT-BR / EN copy in `src/context/translations.ts` via `interpolate()`.
5. **Verified Changes:** Run `npm run lint`, `npm test`, and `npm run typecheck` before committing (plus `npm run build:web` for UI/web changes).
6. **Keep `.todo.md` Filled & Up to Date:** Always update `.todo.md` whenever tasks are completed, discovered, or deferred—checking off finished items and keeping a concrete list of pending features, polish, and infra follow-ups so the backlog is never empty or stale.
7. **Always Open the Project Board on Session Start / Resume:** Whenever starting a new session or resuming a conversation in this project, inspect `.todo.md`, `git status`, `git log -n 5 --oneline`, and `git worktree list`, then create or refresh a self-contained interactive Kanban project board HTML artifact (`prumo_project_board.html`, `UserFacing: true`, `RequestFeedback: false`) synced with the current backlog, active worktrees/QA findings, local `main` state, and shipped milestones, and surface it upfront.
