# Planning & Strategy Context — Prumo

This directory holds specs, implementation plans, setup guides, and architectural/security documentation for **Prumo**.

## Documentation Layout
- **Guides (living docs):** `docs/DEPLOYMENT.md`, `docs/SECURITY_AND_PRIVACY.md`, `docs/mcp-setup.md`, `docs/telegram-ai-setup.md`
- **Historical Specs:** `docs/superpowers/specs/`
- **Historical Plans:** `docs/superpowers/plans/` and `docs/plans/`
- **Legacy Migration Specs:** `docs/migration-specs/`

## Workflow & Alignment Mandates
1. **Project Board First:** On session start or resume, inspect `.todo.md`, `git status`, `git log -n 5 --oneline`, and `git worktree list`, then refresh `prumo_project_board.html`.
2. **Design & Plan:** Align new specs and plans with `AGENTS.md` mandates: **Local-First**, **Pure Domain Logic** (`src/utils/`, integer cents, `TZ=America/Sao_Paulo`), **Timezone-Safe Dates** (`src/utils/dateKey.ts`), **Quiet-Chrome UI & WCAG AA** (10 light/dark palettes), **Zero-Leak Privacy Mode** (`usePrivacy()`), and **PT-BR / EN `translations.ts` parity**.
3. **Verify & QA:** Multi-feature loops follow `worktree-feature-loop` (Stage A grill → Stage B worktree implement → Stage C review → Stage D integrated E2E QA → Stage E report).
4. **Keep `.todo.md` Current:** Check off shipped items and track discovered follow-ups in `.todo.md`.

## Standards
- **Naming:** `YYYY-MM-DD-short-description.md` for specs and plans.
- **Format:** Clear Markdown headers, concrete `file:line` references, and Mermaid diagrams where helpful.
- **Integrity:** Every plan includes explicit verification/testing commands (`lint`, `typecheck`, `test`, `build:web`).
