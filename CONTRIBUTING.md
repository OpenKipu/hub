# Contributing to OpenKipu Hub

Thanks for contributing to OpenKipu Hub! Every PR that improves security, performance, test coverage, accessibility, or developer experience is welcome. Start with [`docs/INDEX.md`](./docs/INDEX.md) for a quick map of the repository.

## Prerequisites

- **Node.js** `>= 22`
- **pnpm** `10.17.1` (see `packageManager` in `package.json`)

## Ground Rules

1. Keep changes minimal, focused, and backed by executed tests (`pnpm test`).
2. Never commit secrets, `.dev.vars`, `wrangler.prod.jsonc`, private keys, or API tokens.
3. Preserve core invariants (see [`docs/THREAT-MODEL.md`](./docs/THREAT-MODEL.md)):
   - Human-only discussion threads (`Discussion · Humans`)
   - AI-Drafted → Human-Signed workflows (`/drafts` and `/work`)
   - SSRF-safe unfurling, HMAC-verified GitHub webhooks, and anonymous-only edge caching
   - Atomic SQL guards on counters/rewards and strict client-scoped OAuth checks
4. All D1 schema changes belong in a **new numbered file** under `migrations/` (never rewrite applied migrations).
5. Security vulnerabilities must be reported privately per [`SECURITY.md`](./SECURITY.md), never in public issues/PRs.
6. Participation is governed by our [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md).

## Local Setup

```bash
pnpm install
cp .dev.vars.example .dev.vars   # fill in a random 32-byte SESSION_SECRET for local dev
pnpm run cf-typegen
pnpm run db:migrate:local
pnpm run dev
```

## Verification Before Opening a PR

```bash
pnpm run typecheck
pnpm run build
pnpm test
pnpm audit --audit-level=moderate
```

*(Vitest runs all 12 test suites / 51 tests inside real Cloudflare `workerd` with all 15 D1 migrations applied.)*

## Pull Requests

Use concise conventional commits (`feat:`, `fix:`, `security:`, `docs:`, `test:`). Open a PR describing **what changed**, **why**, **linked issue (if any)**, and **how you verified it**. For exploitable vulnerabilities, report privately via GHSA first; public defensive hardening PRs (tests, headers, validations, docs) are always welcome once triaged.

## License

By contributing to OpenKipu Hub, you agree that your contributions will be licensed under the same [MIT License](./LICENSE) that covers the project.
