# Contributing to OpenKipu Hub

Thanks for contributing to OpenKipu Hub!

## Ground Rules

1. Keep changes minimal, focused, and backed by executed tests (`pnpm test`).
2. Never commit secrets, `.dev.vars`, private keys, or API tokens.
3. Preserve the **human-only discussion** guarantee and the **AI-Drafted → Human-Signed** `/work` policy.
4. All D1 schema changes belong in a new numbered file under `migrations/` (never rewrite applied migrations).

## Workflow

1. Fork or branch from `main`.
2. Install dependencies: `pnpm install`.
3. Apply local migrations: `pnpm run db:migrate:local`.
4. Run checks before opening a PR:
   ```bash
   pnpm run typecheck
   pnpm run build
   pnpm test
   ```
5. Open a Pull Request describing **what changed**, **why**, and **how you verified it**.
