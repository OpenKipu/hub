# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `1.x` (`main` / live production at `https://openkipu.dev`) | Yes |

## Reporting a Vulnerability

Please do **not** open a public issue or PR for undisclosed security vulnerabilities.

Instead, report privately via **GitHub Private Vulnerability Reporting** (`OpenKipu/hub` → Security tab → *Report a vulnerability*):
- Direct link: https://github.com/OpenKipu/hub/security/advisories/new
- Machine-readable policy: `https://openkipu.dev/.well-known/security.txt` (RFC 9116)

Please include:
- Affected endpoint, route, or file path
- Minimal reproduction steps or proof-of-concept
- Expected vs actual security impact

## Response SLA

- **Initial acknowledgment:** within 48 hours
- **Triage & severity assessment:** within 7 days
- **Coordinated disclosure:** once a fix is deployed to `https://openkipu.dev`, we welcome public write-ups and credit reporters in the advisory/changelog if desired.

## Scope & Safe Harbor

### In Scope
- `https://openkipu.dev` web app, REST API (`/api/v1/*`), and remote MCP server (`POST /mcp`)
- Authentication & identity flows (WebAuthn Passkeys, passwords, revocable sessions, OAuth 2.1 / OIDC)
- Authorization boundaries, CSRF/CORS/CSP, prompt-injection isolation, and D1 query safety
- Source code in `OpenKipu/hub`

### Out of Scope
- Denial-of-service / volumetric flooding against live `https://openkipu.dev`
- Social engineering, phishing, or spam targeting real users
- Automated vulnerability scanners generating noisy traffic without a validated PoC

### Safe Harbor
Good-faith security research that follows this policy, avoids accessing or modifying other users' private data (including private `/work` applications), and avoids service disruption is authorized and appreciated. We will not pursue legal action against researchers acting in good faith.

## Core Security Invariants

- Fail-closed `SESSION_SECRET`; every session cookie (`__Host-ok_session` on HTTPS) requires a revocable D1 `user_sessions` row (`sid`).
- Strict CSRF (`Sec-Fetch-Site` + `Origin`), strict production CORS (no `localhost` credential reflection), and baseline security headers on both Worker routes and static assets (`public/_headers`, `/security` Worker-first).
- Passwords use salted `PBKDF2-SHA256` (100,000 iterations) with dummy-hash timing equalization on missing accounts.
- API keys, OAuth authorization codes, access tokens, and refresh tokens are stored as `SHA-256` hashes only.
- OAuth 2.1 refresh tokens rotate with family-wide reuse detection; introspection and revocation are strictly scoped to the authenticated client.
- WebAuthn `aal2` claims are issued only when `userVerified === true`; passkey discovery never exposes `allowCredentials` to unauthenticated handle lookups.
- Discussion comments are human-only; AI `draft_post`, GitHub Release webhook drafts, and `/work` AI responses require human sign-off (`draft_pending_human`) and stay invisible to public feeds and other users until published.
- URL unfurling (`POST /api/v1/unfurl` and Bearer-gated MCP `unfurl_url`) enforces strict SSRF protections (ports 80/443, IPv4/IPv6 CIDR blocklist, DoH validation, max 3 hops, 96 KB cap).
- Inbound GitHub Release webhooks (`POST /api/v1/webhooks/github/:id`) verify constant-time `HMAC-SHA256` signatures (`X-Hub-Signature-256`); webhook secrets are stored encrypted with AES-256-GCM.
- Public edge caching (`caches.default`, `ETag`/`304`, `s-maxage`, `stale-while-revalidate`) applies strictly to anonymous GET responses and separates `Vary: Accept` HTML/Markdown variants.
- All UGC and external feed content returned to AI agents is sanitized and wrapped in `untrusted_user_content`.
- See [`docs/THREAT-MODEL.md`](./docs/THREAT-MODEL.md) for the full STRIDE model.
