# Sheeting — Engineering Guide

**Sheeting** is a local-first personal finance app built with **Expo React Native + Expo Router + `expo-sqlite` + TypeScript**.

## Tech Stack
- **Framework:** Expo SDK 56, React Native 0.85, Expo Router (file-based routing in `app/`)
- **Database:** `expo-sqlite` (`src/db/expo-sqlite-db.ts`, re-exported via `src/db/db.ts`)
- **Preferences:** `@react-native-async-storage/async-storage` (theme, language)
- **Icons:** `lucide-react-native` + `react-native-svg` (`src/components/AppIcon.tsx`)
- **Testing:** Vitest (`npm test`), TypeScript (`npm run typecheck`)

## Engineering Mandates
1. **Local-First:** Keep all user financial data on-device in SQLite.
2. **Pure Domain Logic:** Keep recurrence, projection, balance status, auto-tagging, and export logic in pure functions under `src/utils/` with Vitest unit tests.
3. **Timezone-Safe Dates:** Always use `src/utils/dateKey.ts` (`toDateKey`, `parseDateKey`, `toLocalNoonDate`) instead of raw `.toISOString().split('T')[0]`.
4. **Verified Changes:** Run `npm run lint`, `npm test`, and `npm run typecheck` before committing.
5. **Keep `.todo.md` Filled & Up to Date:** Always update `.todo.md` whenever tasks are completed, discovered, or deferred—checking off finished items and keeping a concrete list of pending features, polish, and infra follow-ups so the backlog is never empty or stale.
6. **Always Open the Project Board on Session Start / Resume:** Whenever starting a new session or resuming a conversation in this project, inspect `.todo.md`, `git status`, `git log -n 5 --oneline`, and `git worktree list`, then create or refresh a self-contained interactive Kanban project board HTML artifact (`prumo_project_board.html`, `UserFacing: true`, `RequestFeedback: false`) synced with the current backlog, active worktrees/QA findings, local `main` state, and shipped milestones, and surface it upfront.
