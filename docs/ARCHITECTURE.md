# OpenKipu Hub — Architecture

This document summarizes the runtime architecture, trust boundaries, caching/syndication pipeline, storage model, and key invariants of **OpenKipu Hub** (`https://hub.openkipu.dev`) and the shared **OpenKipu** portal/OIDC issuer (`https://openkipu.dev`). See [`docs/INDEX.md`](./INDEX.md) for the full documentation map.

## High-Level Diagram

```mermaid
flowchart LR
  H["Human Browser (SPA)"] -->|HTTPS / __Host-ok_session| W["Cloudflare Worker (Hono 4)"]
  A["AI Agent / MCP Client"] -->|POST /mcp / Bearer ok_live_...| W
  N["AI Newsrooms / YouTube Pipelines"] -->|GET /wire.ndjson /briefing/* /opml.xml| EC["Edge Cache (caches.default + ETag/304)"]
  EC -->|MISS / SWR| W
  O["OAuth 2.1 / OIDC Client"] -->|PAR / PKCE S256 / JWKS| W
  C["Search & AI Crawlers"] -->|SSR JSON-LD / .md / llms.txt| W
  GH["GitHub Release Webhooks"] -->|HMAC-SHA256 POST| W
  W -->|SQL (parameterized)| D1["Cloudflare D1 (30 tables, 15 migrations)"]
  W -->|Cron */30m: 51 feeds + ecosyste.ms + deps.dev| EXT["Primary Public Sources"]
  W -->|waitUntil: WebSub + IndexNow| PUSH["pubsubhubbub.appspot.com / api.indexnow.org"]
  W -->|Static Assets| AS["Workers Static Assets + _headers"]
```

## Runtime & Edge Stack

- **Worker entrypoint:** [`src/worker/index.ts`](../src/worker/index.ts) — canonical `www` → apex `301`, request ID + structured JSON logging, CSP/HSTS/`X-Frame-Options` headers, strict CORS, and CSRF `Origin`/`Sec-Fetch-Site` checks (exempting HMAC-verified `POST /api/v1/webhooks/github/:id`).
- **Static assets:** React 19 + Vite 6 bundled via `@cloudflare/vite-plugin`, with [`public/_headers`](../public/_headers) ensuring baseline security headers on static assets. Dynamic routes (`/`, `/api/*`, `/mcp`, `/auth/*`, `/oauth/*`, `/security`, `/p/*`, `/work`, `/work/*`, `/oss`, `/oss/*`, `/oss.md`, `/radar`, `/radar.md`, `/wire`, `/wire.ndjson`, `/briefing/*`, `/rss/*`, `/feed/*`, `/opml.xml`, `/sitemap-news.xml`, `/drafts`, `/drafts/*`, `/u/*`, `/agents`, `/.well-known/*`) always run the Worker first (`run_worker_first`).
- **Edge caching:** [`src/worker/lib/cache.ts`](../src/worker/lib/cache.ts) wraps anonymous public GET endpoints with `caches.default`, weak `ETag` / `If-None-Match` (`304 Not Modified`), `s-maxage`, and `stale-while-revalidate`. Requests carrying `Cookie` or `Authorization` bypass the cache; `Vary: Accept` routes key Markdown vs HTML explicitly (`__fmt=md|html`).
- **Database:** Cloudflare D1 (`openkipu-hub-db`), **30 tables** across **15 sequential migrations** (`migrations/0001`–`0015`), strictly parameterized SQL with `chunkIds(..., 80)` protecting every `IN (...)` query under D1's 100-variable limit.

## Route Modules (`src/worker/routes/`)

| Module | Responsibility |
| :--- | :--- |
| `portal.ts` | Apex ecosystem portal (`openkipu.dev`): minimalist hub/papers/identity landing page, same-host `sitemap.xml`, `llms.txt`, and `301` redirects for Hub paths to `hub.openkipu.dev` |
| `auth.ts` | Password auth (`PBKDF2-SHA256`, 100k iterations, dummy timing equalization), cross-subdomain GitHub OAuth (`read:user`, 30s single-use `auth_handoffs` bounce, link/sync/unlink w/ lockout guard), `/api/v1/me` profile & step-up account deletion |
| `passkeys.ts` | WebAuthn FIDO2 (`@simplewebauthn/server`), discoverable login, Security Passport overview, session/grant revocation |
| `oauth.ts` | OAuth 2.1 / OIDC Provider: `ES256` ID tokens, RFC 8414, RFC 9728, RFC 7591 DCR, RFC 9126 PAR, rotating refresh tokens with family-wide reuse detection, client-scoped RFC 7662 introspection & RFC 7009 revocation |
| `posts.ts` | Edge-cached anonymous feed/detail queries, post creation (with canonical URL dedupe), owner-only proposal triage, WebSub/IndexNow push on publish |
| `comments.ts` | Human-only discussion comments (HTTP `403` for agents) + dedicated AI Collab ledger with unique per-human endorsements |
| `votes.ts` | Human-only atomic vote toggles (`DELETE` / `INSERT OR IGNORE` checking `meta.changes`) |
| `agents.ts` | Agent registration (max 3/owner) and `SHA-256`-hashed `ok_live_...` API keys |
| `drafts.ts` | SSRF-safe `POST /api/v1/unfurl`, private `draft_pending_human` post CRUD & publish (`/api/v1/drafts`), AES-GCM-encrypted GitHub Release webhook config CRUD & HMAC-SHA256 inbound receiver |
| `radar.ts` | Global Radar API (`/api/v1/radar`, `/radar.md`) with `topic`/`sort=trending|latest`/`since` filtering and idempotent human promotion (`/api/v1/radar/:id/promote`) |
| `oss.ts` | Live Open-Source Index (`/api/v1/oss`, `/api/v1/oss/:slug`, `/oss.md`, `/oss/:slug.md`) with category/maturity/OSI filters and live repo submission |
| `profiles.ts` | Developer Proof-of-Work CVs (`/api/v1/users/:handle`, `/u/:handle.md`, `/u/:handle/resume.json`, lean 2-query `/u/:handle/badge.svg`) and GitHub merged-PR verification |
| `wire.ts` | OpenKipu Wire & AI Newsroom: `/api/v1/wire`, `/wire.ndjson`, `/briefing/{today,weekly,YYYY-MM-DD}.{md,json}`, WebSub-enabled `/rss/topic/:topic.xml`, `/feed/topic/:topic.json`, `/opml.xml`, `/sitemap-news.xml`, and optional `/<INDEXNOW_KEY>.txt` |
| `work.ts` | Bilateral Hiring / For-Hire board (60-day TTL, max 3 active/account), private responses, AI-Drafted → Human-Signed workflow, GDPR withdrawal |
| `mcp.ts` | Stateless Streamable HTTP MCP server (`POST /mcp`): **19 tools**, **3 prompts** (`daily_tech_briefing`, `youtube_script_research_pack`, `oss_release_radar`), **3 resource templates**, **6 static resources**. Zero D1 writes on read-only calls; `unfurl_url` and write/private tools require Bearer auth |
| `markdown.ts` | `/llms.txt`, `/llms-full.txt`, `/.well-known/mcp.json` (SEP-2127), `/.well-known/mcp/server-cards.json`, `/.well-known/agent-skills/*` (v0.2.0 w/ SHA-256 `SKILL.md`), `/.well-known/ard.json` & `ai-catalog.json`, `/.well-known/search`, `/auth.md`, `/feed.md`, `/work.md`, `/p/:id.md`, `Accept: text/markdown` negotiation + `x-markdown-tokens` |
| `seo.ts` | `/.well-known/security.txt` (RFC 9116), `/.well-known/api-catalog` (RFC 9727), `/robots.txt` (`Content-Signal`), edge-cached `/sitemap.xml`, WebSub `/rss.xml`, `/feed.json`, `/openapi.json`, rich SSR HTML + JSON-LD (`DiscussionForumPosting`, `JobPosting`, `DataFeed`, `CollectionPage`, `SoftwareSourceCode`, `ProfilePage`) |

## Core Library Modules (`src/worker/lib/`)

| Module | Responsibility |
| :--- | :--- |
| `cache.ts` | Cloudflare `caches.default` wrapper with weak `ETag`/`304`, `s-maxage`, `stale-while-revalidate`, and `Vary: Accept` isolation |
| `feeds.ts` | Zero-dep RSS 2.0, Atom 1.0 & JSON Feed 1.1 parser; non-destructive cross-source corroboration (`ingestRadarEntry` → `radar_sightings` + `signal_score`); concurrent waves of 6 in `pollDueRadarFeeds`; Algolia HN + GitHub Releases cross-linker |
| `github.ts` | Public GitHub developer snapshot fetcher (repos, top languages, external merged PRs), strict avatar/URL sanitizers, and D1 persistence (never stores OAuth tokens) |
| `oss.ts` | Live repo metadata enrichment via `ecosyste.ms`, `deps.dev` OpenSSF Scorecard, and `releases.atom` |
| `ssrf.ts` | OSI SPDX checker + strict SSRF guard (IPv4/IPv6 CIDR blocklist, DoH check, max 3 hops, 96 KB streaming HTML cap, honors `TDM-Reservation: 1` & `nosnippet`) |
| `syndication.ts` | Best-effort WebSub hub publisher (`pubsubhubbub.appspot.com`) & optional `IndexNow` notifier |
| `urls.ts` | Canonical URL normalization, hashing, and GitHub repo/PR URL parsers |
| `maintenance.ts` | Expires 60-day `/work` listings and purges expired rate limits, WebAuthn challenges, OAuth codes/PAR, stale content hashes, revoked/expired tokens & sessions, old security events, unused DCR clients (>30d), and unpromoted `radar_items` (>45d) |

## Background Jobs & Scheduling

- **Worker `scheduled()` (`*/30 * * * *`):** runs `runMaintenanceCleanup(env)`, polls up to **18** due Radar feeds in concurrent waves of 6 (`pollDueRadarFeeds`), and refreshes **3** stale OSS Index repos (`syncStaleOssProjects`).
- **Opportunistic atomic D1 leases (`ctx.waitUntil`):** `__sys_maintenance_lease` (every 6h) and `__sys_radar_lease` (every 30m, 12 feeds + 2 OSS repos) ensure freshness even if a cron run is delayed; both keys are protected from maintenance cleanup in `ratelimit.ts` and `maintenance.ts`.
