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
