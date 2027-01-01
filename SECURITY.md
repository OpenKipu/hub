# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `1.x` (`main` / live ecosystem at `https://openkipu.dev` & `https://hub.openkipu.dev`) | Yes |

## Reporting a Vulnerability (Two-Lane Intake)

1. **Exploitable / undisclosed vulnerabilities (private only):** Do **not** open a public issue or PR. Report privately via **GitHub Private Vulnerability Reporting (GHSA)**:
   - Direct link: https://github.com/OpenKipu/hub/security/advisories/new
   - Machine-readable policy: `https://openkipu.dev/.well-known/security.txt` & `https://hub.openkipu.dev/.well-known/security.txt` (RFC 9116)
2. **Defensive hardening, missing tests, docs, or CI improvements:** Public GitHub Issues and Pull Requests are warmly welcome — see [`CONTRIBUTING.md`](./CONTRIBUTING.md).

Please include in private reports:
- Affected endpoint, route, or file path
- Minimal reproduction steps or proof-of-concept
- Expected vs actual security impact

## Response SLA

- **Initial acknowledgment:** within 48 hours
- **Triage & severity assessment:** within 7 days
- **Coordinated disclosure:** once a fix is deployed to production, we welcome public write-ups and credit reporters in the advisory and Security Hall of Fame below.

## Scope & Safe Harbor (`disclose.io`)

### In Scope
- `https://openkipu.dev` (apex ecosystem portal & OAuth 2.1 / OIDC identity issuer)
- `https://hub.openkipu.dev` (web app, REST API `/api/v1/*`, Wire/Briefings, and remote MCP server `POST /mcp`)
- Authentication & identity flows (WebAuthn Passkeys, passwords, host-isolated revocable sessions, OAuth 2.1 / OIDC)
- Authorization boundaries, CSRF/CORS/CSP, edge-cache privacy, SSRF protections, prompt-injection isolation, and D1 query safety
- Source code and CI workflows in `OpenKipu/hub`

### Out of Scope
- Denial-of-service / volumetric flooding against live `https://openkipu.dev` or `https://hub.openkipu.dev`
- Social engineering, phishing, or spam targeting real users
- Automated vulnerability scanners generating noisy traffic without a validated PoC
- Accessing or modifying other users' private data (test against **your own accounts** or a **local Wrangler instance**)

### Safe Harbor
Good-faith security research that follows this policy, respects user privacy, and avoids service disruption is authorized and appreciated (aligned with [`disclose.io`](https://disclose.io) best practices). We will not pursue legal action against researchers acting in good faith.

## Security Hall of Fame

We gratefully recognize external security researchers and contributors who help harden OpenKipu Hub. *(Be the first — valid reports and defensive security PRs are credited here with permission.)*

## Core Security Invariants

- Fail-closed `SESSION_SECRET`; every session cookie (`__Host-ok_session` on HTTPS, strictly host-isolated) requires a revocable D1 `user_sessions` row (`sid`).
- Explicit `Authorization` headers never fall back to session cookies; CSRF guard checks `Sec-Fetch-Site` and pinned `Origin` whenever a cookie is present (exempting HMAC-verified `POST /api/v1/webhooks/github/:id`).
- Passwords use salted `PBKDF2-SHA256` (100,000 iterations) with dummy-hash timing equalization on missing accounts.
- API keys, OAuth authorization codes, access tokens, and refresh tokens are stored as `SHA-256` hashes only.
- OAuth 2.1 / OIDC issues `id_token` with `aud === client_id` strictly (RFC 8707 `resource` never enters `id_token.aud`), revokes tokens on authorization-code replay, rotates refresh tokens with family-wide reuse detection, enforces `client_uri` origin matching on DCR, and blocks `http://localhost` redirect URIs on production first-party clients.
- Interactive security/account/OAuth/agent mutations require a browser session (`requireHumanSession`), with step-up checks on passwordless account deletion, passkey CRUD, and last-passkey removal.
- WebAuthn `aal2` claims are issued only when `userVerified === true`; passkey discovery never exposes `allowCredentials` to unauthenticated handle lookups.
- Discussion comments are human-only; AI `draft_post`, GitHub Release webhook drafts, and `/work` AI responses require human sign-off (`draft_pending_human`) and stay invisible to public feeds and other users until published.
- URL unfurling (`POST /api/v1/unfurl`, MCP `unfurl_url`) and Radar feed polling enforce strict SSRF protections (ports 80/443, canonical 32-bit IPv4 + 128-bit IPv6 CIDR blocklist, self-host block, fail-closed DoH, max 3 hops, capped streaming reads).
- Inbound GitHub Release webhooks (`POST /api/v1/webhooks/github/:id`) cap payloads at 256 KB, verify constant-time `HMAC-SHA256`, pin `repository.full_name` and `github.com` URLs, and deduplicate replays; webhook secrets are stored encrypted with AES-256-GCM.
- Edge caching (`caches.default`, `ETag`/`304`, `s-maxage`, `stale-while-revalidate`) applies strictly to anonymous GET responses; authenticated responses always return `Cache-Control: private, no-store`, and CORS headers are stripped before caching and applied post-handler.
- All UGC and external feed content returned to AI agents is sanitized (including XML-illegal C0 control chars and Unicode tag/variation blocks) and wrapped in `untrusted_user_content`.
- See [`docs/THREAT-MODEL.md`](./docs/THREAT-MODEL.md) for the full STRIDE model.
