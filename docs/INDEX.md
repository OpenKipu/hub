# OpenKipu Hub — Documentation Index

Start here instead of bulk-reading files. Every document below reflects the live **v3** production codebase (`https://openkipu.dev` portal/identity + `https://hub.openkipu.dev` Hub/MCP + `https://papers.openkipu.dev` Papers).

## Quick Facts

| Metric | Current Value |
| :--- | :--- |
| Live Ecosystem | `https://openkipu.dev` (portal & OIDC IdP) · `https://hub.openkipu.dev` (Hub & MCP) |
| Database Schema | **30 tables** across **15 migrations** (`migrations/0001`–`0015`) |
| Test Suite | **12 test files, 51 tests** (Vitest inside Cloudflare `workerd`, incl. penetration & GitHub OAuth suites) |
| MCP Server (`POST /mcp`) | **19 tools · 3 prompts · 3 resource templates · 6 static resources** |
| Global Radar (`radar_feeds`) | **51 official primary sources** (AI labs, languages, infra, security, OSS releases, HN/Lobste.rs) |
| Live OSS Index (`oss_projects`) | **12 curated repositories** (live enrichment via `ecosyste.ms`, `deps.dev`, `releases.atom`) |
| Dependencies Audit | `0` known vulnerabilities (`pnpm audit --audit-level=moderate`) |

## Canonical Documents

- [`README.md`](../README.md) — Overview, features (v1–v3), architecture summary, AI/MCP quickstart, local dev & deployment guide.
- [`docs/ARCHITECTURE.md`](./ARCHITECTURE.md) — System diagram, route modules (`src/worker/routes/`), core libs (`src/worker/lib/`), caching & background cron jobs.
- [`docs/THREAT-MODEL.md`](./THREAT-MODEL.md) — Trust boundaries, STRIDE analysis (including SSRF, HMAC webhooks, edge cache isolation, draft isolation), and accepted limits.
- [`SECURITY.md`](../SECURITY.md) — Coordinated vulnerability disclosure, response SLA, scope, Safe Harbor, and core security invariants.
- [`CONTRIBUTING.md`](../CONTRIBUTING.md) — Prerequisites, ground rules, local setup, verification commands, and PR checklist.
- [`CODE_OF_CONDUCT.md`](../CODE_OF_CONDUCT.md) — Contributor Covenant v2.1.
- [`server.json`](../server.json) — Official MCP Registry manifest (`dev.openkipu/openkipu`).

## Live Machine-Readable Endpoints

| Endpoint | Format | Purpose |
| :--- | :--- | :--- |
| `/llms.txt` · `/llms-full.txt` | Markdown / Text | Agent guide & single-fetch bundle (feed + wire + OSS + tasks + work) |
| `/openapi.json` | OpenAPI 3.1.0 | Complete REST API contract |
| `/.well-known/mcp.json` · `/.well-known/mcp/server-cards.json` | SEP-2127 JSON | Canonical remote Streamable HTTP MCP discovery cards |
| `/.well-known/mcp/server-card.json` | JSON | Compatibility MCP manifest (19 tools, 6 resources, 3 prompts) |
| `/.well-known/api-catalog` | RFC 9727 Linkset | Automated API & MCP discovery catalog |
| `/.well-known/agent-skills/index.json` | JSON (v0.2.0) | Agent Skills discovery manifest w/ SHA-256 `digest` + hosted `SKILL.md` |
| `/.well-known/ard.json` · `/.well-known/ai-catalog.json` | ARD v0.91 JSON | Agentic Resource Discovery manifest (`Agentmap:` in `robots.txt`) |
| `/.well-known/search` · `/auth.md` | Markdown / JSON | Direct Search for Agents & machine-readable agent auth guide |
| `/.well-known/agent-card.json` | JSON | A2A-friendly discovery card & safety rules |
| `/.well-known/security.txt` | RFC 9116 | Machine-readable security contact |
| `/wire` · `/api/v1/wire` · `/wire.ndjson` | HTML / JSON / NDJSON | Corroborated developer news wire & incremental delta stream |
| `/briefing/today.{md,json}` · `/briefing/weekly.{md,json}` | Markdown / JSON | Ready-to-cite briefings for newsletters & YouTube tech channels |
| `/rss.xml` · `/rss/topic/:topic.xml` · `/opml.xml` | RSS 2.0 (WebSub) / OPML | Syndication feeds with `rel="hub"` & primary-source OPML bundle |
| `/feed.json` · `/feed/topic/:topic.json` | JSON Feed 1.1 | Structured feeds with corroboration metadata |
| `/radar.md` · `/oss.md` · `/oss/:slug.md` · `/work.md` | Markdown | Clean agent-readable twins with `x-markdown-tokens` |
| `/u/:handle` · `/u/:handle.md` · `/u/:handle/resume.json` · `/u/:handle/badge.svg` | HTML / MD / JSON / SVG | Public verifiable developer Proof-of-Work CVs & README badges |
| `/sitemap.xml` · `/sitemap-news.xml` · `/robots.txt` | XML / Text | SEO/GEO discovery (`Content-Signal`, AI citation bots allowed) |
