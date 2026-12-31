# Contributing to Prumo

Thanks for contributing to **Prumo** (Expo SDK 56 + React Native 0.85 + Expo Router + `expo-sqlite` + TypeScript). Follow these standards to keep changes consistent across Web PWA, Android, and iOS.

## Design, Privacy & Localization Standards
- **Theme Tokens (`src/styles/theme.ts`):** Always read colors from `useAppTheme()` instead of hardcoding hex values or CSS variables. All **10 light/dark palettes** must pass WCAG AA contrast (`>= 4.5:1` text, `>= 3:1` UI) verified by `src/styles/themeContrast.test.ts` using `src/utils/color.ts`.
- **Quiet-Chrome Mobile Craft:** Prefer borderless `16px` cards, subtle `6–8px` chips, hairline dividers, `tabular-nums`, `>= 44×44` touch targets, and contrast-aware floating action buttons. Avoid nested borders, pill spam, and decorative icon-in-circle clutter.
- **Zero-Leak Privacy Mode:** Route every monetary value and `accessibilityLabel` through `usePrivacy().formatMoney` / `maskDisplay` so enabling Discreet Mode leaks zero raw figures (including screen readers).
- **Bilingual Copy (`src/context/translations.ts`):** Keep all PT-BR and EN strings in `translations.ts` with exact key parity and use `interpolate()` from `src/utils/interpolate.ts` instead of raw `.replace(...)`.

## Coding Mandates
- **Local-First:** Keep all user financial data on-device in SQLite via `src/db/db.ts` (`expo-sqlite` + `WebStorageSQLFallback`). External API calls must be optional and include a clean offline fallback.
- **Pure Domain Logic:** Put calculations, parsing, recurrence, projection, and export logic in pure functions under `src/utils/` using safe integer-cent math.
- **Timezone-Safe Dates:** Always use `src/utils/dateKey.ts` (`toDateKey`, `parseDateKey`, `toLocalNoonDate`) — never raw `.toISOString().split('T')[0]`.
- **TypeScript:** Keep strict typing clean and prefer `import type` for type-only imports.
- **Backlog & Project Board:** Update `.todo.md` whenever work is completed, discovered, or deferred, and keep `prumo_project_board.html` synced when starting or resuming a session (see `AGENTS.md`).

## Testing & Verification Commands
Run all gates before opening a PR or committing:
- `npm run lint` — zero-warning ESLint (`eslint . --max-warnings 0`)
- `npm run typecheck` — strict TypeScript check (`tsc --noEmit`)
- `npm test` — Vitest unit, contract, contrast, and stress suites (verify date logic with `TZ=America/Sao_Paulo` too)
- `npm run build:web` — static Expo Web export + PWA HTML patch (required for UI/web changes)

## Workflow
1. Create a feature branch (or isolated git worktree for multi-feature loops).
2. Implement pure logic + sibling `*.test.ts` unit tests + quiet-chrome UI + PT/EN translations.
3. Run `npm run lint && npm run typecheck && npm test` (and `npm run build:web` for UI/web changes).
4. Update `.todo.md` with completed items and any follow-ups discovered.
5. Submit a PR with clear scope, verification evidence, and screenshots for UI changes.
