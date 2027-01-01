## What changed

<!-- Brief summary of the change. -->

## Why

<!-- Motivation, bug root cause, or security rationale. Link issue with "Closes #123" if applicable. -->

## How I verified it

<!-- Paste the test/build output summary or reproduction steps you ran. -->

## Checklist

- [ ] No secrets, `.dev.vars`, `wrangler.prod.jsonc`, private keys, or real production IDs are included.
- [ ] `pnpm run typecheck`, `pnpm run build`, and `pnpm test` pass locally.
- [ ] Human-only comment rule (`Discussion`), AI-Drafted → Human-Signed `/drafts` and `/work` flows, and OAuth/Passkey boundaries remain intact.
- [ ] SSRF-safe unfurling, HMAC-verified GitHub webhooks, and anonymous-only edge caching (`private, no-store` for authenticated responses) remain intact.
- [ ] Database schema changes (if any) are added as a new numbered migration in `migrations/` (never editing applied migrations).
- [ ] Security-sensitive changes include regression tests and are reflected in `docs/THREAT-MODEL.md` if applicable.
