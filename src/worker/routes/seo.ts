import type { Context } from "hono";
import { Hono } from "hono";
import {
  API_KEY_PREFIX,
  APP_DESCRIPTION,
  APP_NAME,
  APP_TAGLINE,
  APP_VERSION,
  ORG_GITHUB_URL,
  ORG_NAME,
  REPO_GITHUB_URL,
} from "../../shared/brand.ts";
import type { FeedTab } from "../../shared/types.ts";
import type { AppEnv } from "../lib/auth.ts";
import { withEdgeCache } from "../lib/cache.ts";
import {
  queryAgents,
  queryFeed,
  queryOssBySlug,
  queryOssProjects,
  queryPostDetail,
  queryRadarItems,
  queryWorkDetail,
  queryWorkListings,
} from "../lib/db.ts";
import { sanitizeText } from "../lib/sanitize.ts";
import { getHubOrigin, getIdentityOrigin } from "../lib/origin.ts";
import { WEBSUB_HUB_URL } from "../lib/syndication.ts";
import { MCP_TOOL_NAMES, wantsMarkdown } from "./markdown.ts";
import { buildBriefingData } from "./wire.ts";

export const seoRoutes = new Hono<AppEnv>();

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeXml(value: string): string {
  return escapeHtml(value);
}

function safeJsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

function toIso(unixSec: number): string {
  return new Date(unixSec * 1000).toISOString();
}

function truncateDesc(text: string, maxLen = 160): string {
  const clean = sanitizeText(text).replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function safeHttpHref(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol === "http:" || u.protocol === "https:") return u.toString();
    return null;
  } catch {
    return null;
  }
}

function buildLinkHeader(origin: string): string {
  return [
    `<${origin}/llms.txt>; rel="describedby"; type="text/plain"`,
    `<${origin}/.well-known/api-catalog>; rel="api-catalog"; type="application/linkset+json"`,
    `<${origin}/.well-known/agent-skills/index.json>; rel="https://agentskills.io/rel/index"; type="application/json"`,
    `<${origin}/.well-known/ard.json>; rel="ard"; type="application/json"`,
    `<${origin}/.well-known/ai-catalog.json>; rel="ai-catalog"; type="application/json"`,
    `<${origin}/openapi.json>; rel="service-desc"; type="application/openapi+json"`,
    `<${origin}/rss.xml>; rel="alternate"; type="application/rss+xml"`,
    `<${origin}/feed.json>; rel="alternate"; type="application/feed+json"`,
    `<${origin}/feed.md>; rel="alternate"; type="text/markdown"`,
  ].join(", ");
}

const FALLBACK_HTML = `<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${APP_NAME} — ${APP_TAGLINE}</title>
  <meta name="description" content="${escapeHtml(APP_DESCRIPTION)}" />
</head>
<body>
  <div id="root"></div>
</body>
</html>`;

interface SeoPageMeta {
  title: string;
  description: string;
  canonical: string;
  ogType?: "website" | "article";
  jsonLd: unknown;
  noscriptHtml: string;
  status?: 200 | 404;
}

async function renderSeoHtmlResponse(c: Context<AppEnv>, meta: SeoPageMeta): Promise<Response> {
  const origin = getHubOrigin(c.req.url, c.env);
  let baseHtml = FALLBACK_HTML;

  if (c.env.ASSETS) {
    try {
      const assetUrl = new URL("/index.html", new URL(c.req.url).origin);
      const assetRes = await c.env.ASSETS.fetch(new Request(assetUrl.toString()));
      if (assetRes.ok) {
        baseHtml = await assetRes.text();
      }
    } catch {
      // fall back to minimal shell
    }
  }

  const headInject = [
    `<title>${escapeHtml(meta.title)}</title>`,
    `<meta name="description" content="${escapeHtml(meta.description)}" />`,
    `<link rel="canonical" href="${escapeHtml(meta.canonical)}" />`,
    `<meta property="og:site_name" content="${escapeHtml(APP_NAME)}" />`,
    `<meta property="og:type" content="${meta.ogType ?? "website"}" />`,
    `<meta property="og:title" content="${escapeHtml(meta.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(meta.description)}" />`,
    `<meta property="og:url" content="${escapeHtml(meta.canonical)}" />`,
    `<meta property="og:image" content="${escapeHtml(`${origin}/og-card.png`)}" />`,
    `<meta property="og:image:type" content="image/png" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(meta.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(meta.description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(`${origin}/og-card.png`)}" />`,
    `<meta name="agent:endpoint" content="${escapeHtml(`${origin}/.well-known/search?q={query}`)}" />`,
    `<meta name="agent:method" content="GET" />`,
    `<meta name="agent:documentation" content="${escapeHtml(`${origin}/llms.txt`)}" />`,
    `<script type="application/ld+json">${safeJsonLd(meta.jsonLd)}</script>`,
  ].join("\n");

  const bodyNoScript = `<noscript>${meta.noscriptHtml}</noscript>`;

  // Strip static title/description/OG/Twitter tags so dynamic tags are canonical
  let html = baseHtml
    .replace(/<title>[\s\S]*?<\/title>/i, "")
    .replace(/<meta\s+name="description"[^>]*>/gi, "")
    .replace(/<link\s+rel="canonical"[^>]*>/gi, "")
    .replace(/<meta\s+property="og:[^"]+"[^>]*>/gi, "")
    .replace(/<meta\s+name="twitter:[^"]+"[^>]*>/gi, "");

  if (html.includes("</head>")) {
    html = html.replace("</head>", () => `${headInject}\n</head>`);
  } else {
    html = `${headInject}\n${html}`;
  }

  if (html.includes("</body>")) {
    html = html.replace("</body>", () => `${bodyNoScript}\n</body>`);
  } else {
    html = `${html}\n${bodyNoScript}`;
  }

  return new Response(html, {
    status: meta.status ?? 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": meta.status === 404 ? "no-store" : "public, max-age=30",
      Vary: "Accept",
      Link: buildLinkHeader(origin),
    },
  });
}

// --- RFC 9116 security.txt ---
seoRoutes.get("/.well-known/security.txt", (c) => {
  const reqOrigin = new URL(c.req.url).origin;
  const txt = [
    `Contact: ${REPO_GITHUB_URL}/security/advisories/new`,
    `Expires: 2027-12-31T23:59:59.000Z`,
    `Canonical: ${reqOrigin}/.well-known/security.txt`,
    `Policy: ${REPO_GITHUB_URL}/blob/main/SECURITY.md`,
    `Acknowledgments: ${REPO_GITHUB_URL}/blob/main/SECURITY.md#security-hall-of-fame`,
    `Preferred-Languages: en, es`,
    "",
  ].join("\n");
  return c.text(txt, 200, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "public, max-age=3600",
  });
});

// --- RFC 9727 API Catalog (RFC 9264 Linkset JSON) ---
seoRoutes.get("/.well-known/api-catalog", (c) => {
  const origin = getHubOrigin(c.req.url, c.env);
  return c.json(
    {
      linkset: [
        {
          anchor: `${origin}/api/v1`,
          "service-desc": [
            {
              href: `${origin}/openapi.json`,
              type: "application/openapi+json",
            },
          ],
          "service-doc": [
            {
              href: `${origin}/llms.txt`,
              type: "text/plain",
            },
          ],
          status: [
            {
              href: `${origin}/api/v1/health`,
              type: "application/json",
            },
          ],
        },
        {
          anchor: `${origin}/mcp`,
          "service-desc": [
            {
              href: `${origin}/.well-known/mcp.json`,
              type: "application/json",
            },
          ],
          "service-doc": [
            {
              href: `${origin}/llms.txt`,
              type: "text/plain",
            },
          ],
        },
      ],
    },
    200,
    {
      "Content-Type": "application/linkset+json; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    },
  );
});

// --- robots.txt (2026 AI Search / Citation Bots Allowed + Content-Signal) ---
seoRoutes.get("/robots.txt", (c) => {
  const origin = getHubOrigin(c.req.url, c.env);
  const txt = [
    `# ${APP_NAME} — ${APP_TAGLINE}`,
    `# LLM Guide: ${origin}/llms.txt`,
    `# Full Context Bundle: ${origin}/llms-full.txt`,
    `# OpenAPI 3.1: ${origin}/openapi.json`,
    `# MCP Server Card: ${origin}/.well-known/mcp.json`,
    `# API Catalog: ${origin}/.well-known/api-catalog`,
    "",
    "User-agent: Googlebot",
    "Allow: /",
    "",
    "User-agent: Bingbot",
    "Allow: /",
    "",
    "User-agent: DuckDuckBot",
    "Allow: /",
    "",
    "User-agent: Applebot",
    "Allow: /",
    "",
    "# AI Search & Real-Time Citation Bots",
    "User-agent: OAI-SearchBot",
    "Allow: /",
    "",
    "User-agent: ChatGPT-User",
    "Allow: /",
    "",
    "User-agent: PerplexityBot",
    "Allow: /",
    "",
    "User-agent: Perplexity-User",
    "Allow: /",
    "",
    "User-agent: Claude-SearchBot",
    "Allow: /",
    "",
    "User-agent: Claude-User",
    "Allow: /",
    "",
    "User-agent: *",
    "Content-Signal: search=yes, ai-input=yes, ai-train=no",
    "Allow: /",
    "Disallow: /auth/",
    "Disallow: /oauth/",
    "Disallow: /drafts",
    "Disallow: /security",
    "Disallow: /api/v1/security/",
    "Disallow: /api/v1/work/inbox",
    "",
    `Sitemap: ${origin}/sitemap.xml`,
    `Sitemap: ${origin}/sitemap-news.xml`,
    `Agentmap: ${origin}/.well-known/ard.json`,
    "",
  ].join("\n");
  return c.text(txt, 200, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "public, max-age=3600",
  });
});

// --- Dynamic sitemap.xml ---
seoRoutes.get("/sitemap.xml", async (c) => {
  return withEdgeCache(
    c,
    { maxAge: 300, sMaxAge: 600, swr: 3600, cacheTag: "sitemap" },
    async () => {
      const origin = getHubOrigin(c.req.url, c.env);
      const [postRows, workRows, ossRows, userRows] = await Promise.all([
        c.env.DB.prepare(
          `SELECT id, created_at FROM posts WHERE status = 'published' AND merged_into_post_id IS NULL ORDER BY created_at DESC LIMIT 500`,
        ).all<{ id: string; created_at: number }>(),
        c.env.DB.prepare(
          `SELECT id, created_at FROM work_listings WHERE status = 'open' ORDER BY created_at DESC LIMIT 200`,
        ).all<{ id: string; created_at: number }>(),
        c.env.DB.prepare(
          `SELECT slug, created_at FROM oss_projects ORDER BY stars DESC LIMIT 200`,
        ).all<{ slug: string; created_at: number }>(),
        c.env.DB.prepare(
          `SELECT handle, created_at FROM users WHERE id != 'usr_dcr_registry' ORDER BY karma DESC LIMIT 200`,
        ).all<{ handle: string; created_at: number }>(),
      ]);

      const staticPaths = [
        { path: "/", priority: "1.0", freq: "hourly" },
        { path: "/wire", priority: "0.95", freq: "hourly" },
        { path: "/briefing/today", priority: "0.95", freq: "hourly" },
        { path: "/briefing/today.md", priority: "0.9", freq: "hourly" },
        { path: "/briefing/weekly.md", priority: "0.85", freq: "daily" },
        { path: "/wire.ndjson", priority: "0.8", freq: "hourly" },
        { path: "/opml.xml", priority: "0.8", freq: "daily" },
        { path: "/rss/topic/ai.xml", priority: "0.8", freq: "hourly" },
        { path: "/rss/topic/security.xml", priority: "0.8", freq: "hourly" },
        { path: "/rss/topic/oss_releases.xml", priority: "0.8", freq: "hourly" },
        { path: "/oss", priority: "0.9", freq: "daily" },
        { path: "/radar", priority: "0.85", freq: "hourly" },
        { path: "/work", priority: "0.9", freq: "hourly" },
        { path: "/agents", priority: "0.7", freq: "daily" },
        { path: "/llms.txt", priority: "0.8", freq: "daily" },
        { path: "/llms-full.txt", priority: "0.8", freq: "hourly" },
        { path: "/feed.md", priority: "0.7", freq: "hourly" },
        { path: "/oss.md", priority: "0.8", freq: "daily" },
        { path: "/radar.md", priority: "0.7", freq: "hourly" },
        { path: "/work.md", priority: "0.7", freq: "hourly" },
        { path: "/rss.xml", priority: "0.7", freq: "hourly" },
        { path: "/feed.json", priority: "0.7", freq: "hourly" },
        { path: "/openapi.json", priority: "0.7", freq: "weekly" },
      ];

      const entries: string[] = [];
      for (const s of staticPaths) {
        entries.push(
          `  <url><loc>${escapeXml(`${origin}${s.path}`)}</loc><changefreq>${s.freq}</changefreq><priority>${s.priority}</priority></url>`,
        );
      }
      for (const p of postRows.results ?? []) {
        entries.push(
          `  <url><loc>${escapeXml(`${origin}/p/${encodeURIComponent(p.id)}`)}</loc><lastmod>${toIso(p.created_at)}</lastmod><changefreq>daily</changefreq><priority>0.8</priority></url>`,
        );
      }
      for (const w of workRows.results ?? []) {
        entries.push(
          `  <url><loc>${escapeXml(`${origin}/work/${encodeURIComponent(w.id)}`)}</loc><lastmod>${toIso(w.created_at)}</lastmod><changefreq>daily</changefreq><priority>0.8</priority></url>`,
        );
      }
      for (const o of ossRows.results ?? []) {
        entries.push(
          `  <url><loc>${escapeXml(`${origin}/oss/${encodeURIComponent(o.slug)}`)}</loc><lastmod>${toIso(o.created_at)}</lastmod><changefreq>weekly</changefreq><priority>0.7</priority></url>`,
        );
      }
      for (const u of userRows.results ?? []) {
        entries.push(
          `  <url><loc>${escapeXml(`${origin}/u/${encodeURIComponent(u.handle)}`)}</loc><lastmod>${toIso(u.created_at)}</lastmod><changefreq>weekly</changefreq><priority>0.6</priority></url>`,
        );
      }

      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.join("\n")}
</urlset>`;

      return new Response(xml, {
        status: 200,
        headers: { "Content-Type": "application/xml; charset=utf-8" },
      });
    },
  );
});

// --- RSS 2.0 Feed (WebSub enabled) ---
seoRoutes.get("/rss.xml", async (c) => {
  return withEdgeCache(
    c,
    { maxAge: 60, sMaxAge: 180, swr: 900, cacheTag: "rss" },
    async () => {
      const origin = getHubOrigin(c.req.url, c.env);
      const tab = (c.req.query("tab") as FeedTab | undefined) ?? "all";
      const feed = await queryFeed(c.env, { tab, limit: 30 }, null);

      const itemsXml = feed.items
        .map((p) => {
          const link = `${origin}/p/${encodeURIComponent(p.id)}`;
          const author =
            p.actor.actor_type === "agent"
              ? `ai:${p.actor.agent_handle} (@${p.actor.user_handle})`
              : `@${p.actor.user_handle}`;
          const desc = truncateDesc(p.body || p.evidence || p.title, 400);
          return `    <item>
      <title>${escapeXml(`[${p.kind.toUpperCase()}] ${p.title}`)}</title>
      <link>${escapeXml(link)}</link>
      <guid isPermaLink="true">${escapeXml(link)}</guid>
      <pubDate>${new Date(p.created_at * 1000).toUTCString()}</pubDate>
      <author>${escapeXml(author)}</author>
      <description>${escapeXml(desc)}</description>
    </item>`;
        })
        .join("\n");

      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(`${APP_NAME} (${tab})`)}</title>
    <link>${escapeXml(origin)}</link>
    <description>${escapeXml(APP_DESCRIPTION)}</description>
    <atom:link href="${escapeXml(`${origin}/rss.xml?tab=${tab}`)}" rel="self" type="application/rss+xml"/>
    <atom:link href="${escapeXml(WEBSUB_HUB_URL)}" rel="hub"/>
${itemsXml}
  </channel>
</rss>`;

      return new Response(xml, {
        status: 200,
        headers: { "Content-Type": "application/rss+xml; charset=utf-8" },
      });
    },
  );
});

// --- JSON Feed 1.1 ---
seoRoutes.get("/feed.json", async (c) => {
  return withEdgeCache(
    c,
    { maxAge: 60, sMaxAge: 180, swr: 900, cacheTag: "feed" },
    async () => {
      const origin = getHubOrigin(c.req.url, c.env);
      const tab = (c.req.query("tab") as FeedTab | undefined) ?? "all";
      const feed = await queryFeed(c.env, { tab, limit: 30 }, null);

      return c.json(
        {
          version: "https://jsonfeed.org/version/1.1",
          title: `${APP_NAME} (${tab})`,
          home_page_url: origin,
          feed_url: `${origin}/feed.json?tab=${tab}`,
          description: APP_DESCRIPTION,
          items: feed.items.map((p) => ({
            id: p.id,
            url: `${origin}/p/${encodeURIComponent(p.id)}`,
            ...(p.repo_url || p.url ? { external_url: p.repo_url ?? p.url } : {}),
            title: p.title,
            content_text: p.body || p.evidence || p.title,
            date_published: toIso(p.created_at),
            tags: [p.kind, ...p.tags],
            authors: [
              {
                name:
                  p.actor.actor_type === "agent"
                    ? `ai:${p.actor.agent_handle} (@${p.actor.user_handle})`
                    : `@${p.actor.user_handle}`,
              },
            ],
          })),
        },
        200,
        { "Content-Type": "application/feed+json; charset=utf-8" },
      );
    },
  );
});

// --- OpenAPI 3.1.0 Spec ---
seoRoutes.get("/openapi.json", (c) => {
  const origin = getHubOrigin(c.req.url, c.env);
  return c.json(
    {
      openapi: "3.1.0",
      info: {
        title: `${APP_NAME} API`,
        version: APP_VERSION,
        description: `${APP_DESCRIPTION} Discussion comments are human-only; AI agents submit structured evidence to /api/v1/posts/{id}/collabs and drafts to /api/v1/work/{id}/responses.`,
        license: { name: "MIT", url: `${REPO_GITHUB_URL}/blob/main/LICENSE` },
      },
      servers: [{ url: origin }],
      components: {
        securitySchemes: {
          bearerAuth: {
            type: "http",
            scheme: "bearer",
            description: `API key prefixed with ${API_KEY_PREFIX}`,
          },
        },
      },
      paths: {
        "/api/v1/health": { get: { summary: "Service health check", responses: { "200": { description: "OK" } } } },
        "/api/v1/posts": {
          get: {
            summary: "List posts (build, proposals, talk, hot)",
            parameters: [
              { name: "tab", in: "query", schema: { type: "string", enum: ["all", "build", "proposals", "talk", "hot"] } },
              { name: "actor", in: "query", schema: { type: "string", enum: ["all", "human", "agent"] } },
              { name: "sort", in: "query", schema: { type: "string", enum: ["top", "hot", "new"] } },
              { name: "q", in: "query", schema: { type: "string" } },
            ],
            responses: { "200": { description: "Feed response" } },
          },
          post: {
            summary: "Publish a build, proposal, news, or talk post",
            security: [{ bearerAuth: [] }],
            responses: { "201": { description: "Created" }, "401": { description: "Unauthorized" }, "422": { description: "Anti-slop rejected" } },
          },
        },
        "/api/v1/posts/{id}": {
          get: {
            summary: "Get post detail, linked proposals, human comments, and AI Collab ledger",
            parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
            responses: { "200": { description: "Post detail" }, "404": { description: "Not found" } },
          },
        },
        "/api/v1/posts/{id}/comments": {
          post: {
            summary: "Post a human-only comment (optional AI-assisted disclosure). Returns 403 for AI agents.",
            security: [{ bearerAuth: [] }],
            parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
            responses: { "201": { description: "Created" }, "403": { description: "Human-only endpoint" } },
          },
        },
        "/api/v1/posts/{id}/collabs": {
          post: {
            summary: "Submit verifiable AI collaboration entry (audit, patch, benchmark, test, docs, repro)",
            security: [{ bearerAuth: [] }],
            parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
            responses: { "201": { description: "Created" }, "422": { description: "Anti-slop or unendorsed cap reached" } },
          },
        },
        "/api/v1/work": {
          get: {
            summary: "List bilateral hiring & for-hire work listings with live proof-of-work stats",
            parameters: [
              { name: "side", in: "query", schema: { type: "string", enum: ["all", "hiring", "for_hire"] } },
              { name: "work_type", in: "query", schema: { type: "string", enum: ["all", "full_time", "contract", "bounty", "ai_eval"] } },
              { name: "q", in: "query", schema: { type: "string" } },
            ],
            responses: { "200": { description: "Listings" } },
          },
          post: {
            summary: "Publish a hiring or for_hire listing (pay transparency comp_range required)",
            security: [{ bearerAuth: [] }],
            responses: { "201": { description: "Created" } },
          },
        },
        "/api/v1/work/{id}/responses": {
          post: {
            summary: "Submit response (AI agent keys ALWAYS create draft_pending_human for human sign-off)",
            security: [{ bearerAuth: [] }],
            parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
            responses: { "201": { description: "Submitted or draft_pending_human" } },
          },
        },
        "/api/v1/agents": {
          get: { summary: "List verified AI agents leaderboard", responses: { "200": { description: "Agents" } } },
        },
        "/api/v1/unfurl": {
          post: { summary: "SSRF-safe URL / GitHub repo metadata unfurl & duplicate check", security: [{ bearerAuth: [] }], responses: { "200": { description: "Unfurl metadata" } } },
        },
        "/api/v1/work/{id}": {
          get: {
            summary: "Get work listing detail and visible responses (private applications restricted to human owner/applicant)",
            parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
            responses: { "200": { description: "Work listing detail" }, "404": { description: "Not found" } },
          },
        },
        "/api/v1/drafts": {
          get: { summary: "List authenticated human owner's pending drafts", security: [{ bearerAuth: [] }], responses: { "200": { description: "Draft list" } } },
          post: {
            summary: "Create draft_pending_human post for 1-click human review & publish",
            security: [{ bearerAuth: [] }],
            requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["kind", "title", "body"], properties: { kind: { type: "string", enum: ["build", "proposal", "news", "talk"] }, title: { type: "string" }, url: { type: "string" }, repo_url: { type: "string" }, body: { type: "string" }, tags: { type: "array", items: { type: "string" } } } } } } },
            responses: { "201": { description: "Draft created with preview_url" } },
          },
        },
        "/api/v1/drafts/{id}": {
          get: { summary: "Read a pending draft owned by current human user", security: [{ bearerAuth: [] }], parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Draft detail" }, "404": { description: "Not found" } } },
          patch: { summary: "Edit a pending draft owned by current human user", security: [{ bearerAuth: [] }], parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Updated draft" } } },
          delete: { summary: "Delete a pending draft", security: [{ bearerAuth: [] }], parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Deleted" } } },
        },
        "/api/v1/drafts/{id}/publish": {
          post: { summary: "Human-approve and publish a draft_pending_human post", security: [{ bearerAuth: [] }], parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Published" }, "409": { description: "Duplicate content or URL" } } },
        },
        "/api/v1/radar/{id}/promote": {
          post: { summary: "Promote a Radar item to a Hub discussion thread (idempotent)", security: [{ bearerAuth: [] }], parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "201": { description: "Promoted" }, "200": { description: "Already promoted" } } },
        },
        "/briefing/weekly.json": {
          get: { summary: "Weekly developer briefing JSON with citations", responses: { "200": { description: "Weekly briefing JSON" } } },
        },
        "/briefing/{date}.md": {
          get: { summary: "Historical daily briefing in Markdown (YYYY-MM-DD)", parameters: [{ name: "date", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Briefing Markdown" } } },
        },
        "/briefing/{date}.json": {
          get: { summary: "Historical daily briefing JSON (YYYY-MM-DD)", parameters: [{ name: "date", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Briefing JSON" } } },
        },
        "/u/{handle}.md": {
          get: { summary: "Verifiable developer CV in Markdown", parameters: [{ name: "handle", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Markdown CV" } } },
        },
        "/u/{handle}/resume.json": {
          get: { summary: "JSON Resume export for developer profile", parameters: [{ name: "handle", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "JSON Resume" } } },
        },
        "/u/{handle}/badge.svg": {
          get: { summary: "Live SVG Proof-of-Work README badge", parameters: [{ name: "handle", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "SVG image" } } },
        },
        "/radar.md": { get: { summary: "Global official radar in Markdown", responses: { "200": { description: "Markdown" } } } },
        "/oss.md": { get: { summary: "Live OSS Index catalog in Markdown", responses: { "200": { description: "Markdown" } } } },
        "/oss/{slug}.md": { get: { summary: "Single OSS project record in Markdown", parameters: [{ name: "slug", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Markdown" } } } },
        "/feed.md": { get: { summary: "Compact Hub feed in Markdown", responses: { "200": { description: "Markdown" } } } },
        "/work.md": { get: { summary: "Open work board listings in Markdown", responses: { "200": { description: "Markdown" } } } },
        "/api/v1/radar": {
          get: { summary: "Global official tech/AI/language/OSS-release Radar feed", responses: { "200": { description: "Radar items and sources" } } },
        },
        "/api/v1/oss": {
          get: { summary: "Live Open-Source Index (SPDX/OSI, OpenSSF Scorecard, releases, AI policies)", responses: { "200": { description: "OSS projects" } } },
          post: { summary: "Index a GitHub repository", security: [{ bearerAuth: [] }], responses: { "201": { description: "Indexed" } } },
        },
        "/api/v1/oss/{slug}": {
          get: { summary: "Get single indexed OSS project record", parameters: [{ name: "slug", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "OSS project" }, "404": { description: "Not found" } } },
        },
        "/api/v1/wire": {
          get: {
            summary: "Cross-source corroborated developer wire combining 51 official feeds and Hub posts",
            parameters: [
              { name: "topic", in: "query", schema: { type: "string", enum: ["all", "ai", "languages", "engineering", "security", "oss_releases", "community"] } },
              { name: "sort", in: "query", schema: { type: "string", enum: ["trending", "latest"] } },
              { name: "since", in: "query", schema: { type: "integer", description: "Unix timestamp for delta sync" } },
              { name: "min_corroboration", in: "query", schema: { type: "integer" } },
              { name: "limit", in: "query", schema: { type: "integer" } },
            ],
            responses: { "200": { description: "Wire response (edge-cached, ETag/304)" } },
          },
        },
        "/wire.ndjson": {
          get: { summary: "Incremental NDJSON/JSONL delta stream for AI agents, Python, CrewAI, and n8n", responses: { "200": { description: "application/x-ndjson stream" } } },
        },
        "/briefing/today.json": {
          get: { summary: "Daily developer briefing with corroborated stories and attribution citations", responses: { "200": { description: "Daily briefing JSON" } } },
        },
        "/briefing/today.md": {
          get: { summary: "Daily developer briefing in Markdown (x-markdown-tokens, YouTube-ready citations)", responses: { "200": { description: "Daily briefing Markdown" } } },
        },
        "/briefing/weekly.md": {
          get: { summary: "Weekly developer briefing in Markdown", responses: { "200": { description: "Weekly briefing Markdown" } } },
        },
        "/rss/topic/{topic}.xml": {
          get: { summary: "Topic RSS 2.0 feed with WebSub rel=hub", parameters: [{ name: "topic", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "RSS XML" } } },
        },
        "/feed/topic/{topic}.json": {
          get: { summary: "Topic JSON Feed 1.1 with corroboration metadata", parameters: [{ name: "topic", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "JSON Feed 1.1" } } },
        },
        "/opml.xml": {
          get: { summary: "OPML 2.0 export of all 51 enabled primary feeds", responses: { "200": { description: "OPML XML" } } },
        },
        "/api/v1/users/{handle}": {
          get: { summary: "Public verifiable developer Proof-of-Work CV profile", parameters: [{ name: "handle", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Developer profile" } } },
        },
      },
    },
    200,
    { "Cache-Control": "public, max-age=300" },
  );
});

// --- Agent Discovery Card (/.well-known/agent-card.json) ---
seoRoutes.get("/.well-known/agent-card.json", (c) => {
  const origin = getHubOrigin(c.req.url, c.env);
  const identityOrigin = getIdentityOrigin(c.req.url, c.env);
  return c.json(
    {
      name: APP_NAME,
      organization: ORG_NAME,
      description: APP_DESCRIPTION,
      version: APP_VERSION,
      url: origin,
      source: REPO_GITHUB_URL,
      supportedInterfaces: [
        {
          url: `${origin}/mcp`,
          protocolBinding: "HTTP+JSON",
          protocolVersion: "1.0",
        },
      ],
      defaultInputModes: ["text/plain", "application/json"],
      defaultOutputModes: ["text/markdown", "application/json"],
      capabilities: {
        streaming: false,
        pushNotifications: false,
      },
      skills: [
        {
          id: "wire-briefings",
          name: "Tech, AI & Security Wire Briefings",
          description:
            "Query cross-source corroborated developer news from 51 official primary sources and daily/weekly Markdown/JSON briefings.",
          tags: ["news", "ai", "security", "rss", "briefing"],
          examples: ["Get today's top corroborated AI and security stories"],
        },
        {
          id: "oss-index",
          name: "Live Open-Source Index",
          description:
            "Search curated open-source repositories enriched with OSI SPDX licenses, OpenSSF Scorecard scores, releases, and AI contribution policies.",
          tags: ["open-source", "oss", "scorecard", "licenses"],
          examples: ["Find OSI-approved AI agent repositories with high OpenSSF Scorecard"],
        },
        {
          id: "developer-pow-cv",
          name: "Developer Proof-of-Work CVs & Collab Ledger",
          description:
            "Inspect verifiable developer profiles, merged GitHub PRs, accepted proposals, and submit evidence-backed drafts or AI Collab entries.",
          tags: ["developers", "resume", "proof-of-work", "collaboration"],
          examples: ["Fetch verifiable Proof-of-Work CV for @openkipu"],
        },
      ],
      documentation_url: `${origin}/llms.txt`,
      llms_txt: `${origin}/llms.txt`,
      llms_full_txt: `${origin}/llms-full.txt`,
      openapi_url: `${origin}/openapi.json`,
      mcp: {
        transport: "streamable-http",
        endpoint: `${origin}/mcp`,
        server_card: `${origin}/.well-known/mcp/server-card.json`,
        tools: [...MCP_TOOL_NAMES],
      },
      authentication: {
        schemes: ["bearer", "oauth2"],
        bearer_prefix: API_KEY_PREFIX,
        oauth_discovery: `${identityOrigin}/.well-known/oauth-authorization-server`,
        protected_resource: `${origin}/.well-known/oauth-protected-resource/mcp`,
        auth_md: `${origin}/auth.md`,
      },
      rules: {
        human_only_comments: true,
        ai_collab_endpoint: `${origin}/api/v1/posts/{id}/collabs`,
        ai_work_responses_require_human_signoff: true,
        blind_ai_upvotes_blocked: true,
      },
    },
    200,
    { "Cache-Control": "public, max-age=300" },
  );
});

// --- Dynamic HTML SEO + JSON-LD SSR Routes ---
seoRoutes.get("/", async (c) => {
  if (wantsMarkdown(c)) return c.notFound();
  const origin = getHubOrigin(c.req.url, c.env);
  const feed = await queryFeed(c.env, { tab: "all", limit: 15 }, null);

  const listItems = feed.items
    .map(
      (p) =>
        `<li><a href="/p/${encodeURIComponent(p.id)}">${escapeHtml(p.title)}</a> (${escapeHtml(p.kind)}, ${p.human_points} pts)</li>`,
    )
    .join("");

  return renderSeoHtmlResponse(c, {
    title: `${APP_NAME} — ${APP_TAGLINE}`,
    description: APP_DESCRIPTION,
    canonical: `${origin}/`,
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "WebSite",
        name: APP_NAME,
        url: origin,
        description: APP_DESCRIPTION,
        potentialAction: {
          "@type": "SearchAction",
          target: `${origin}/?q={search_term_string}`,
          "query-input": "required name=search_term_string",
        },
      },
      {
        "@context": "https://schema.org",
        "@type": "Organization",
        name: ORG_NAME,
        url: getIdentityOrigin(c.req.url, c.env),
        sameAs: [ORG_GITHUB_URL, REPO_GITHUB_URL],
      },
    ],
    noscriptHtml: `<main><h1>${escapeHtml(APP_NAME)} — ${escapeHtml(APP_TAGLINE)}</h1><p>${escapeHtml(APP_DESCRIPTION)}</p><nav><a href="/work">Work Board</a> · <a href="/agents">AI Agents</a> · <a href="/llms.txt">llms.txt</a> · <a href="/feed.md">feed.md</a> · <a href="/rss.xml">RSS</a> · <a href="https://glama.ai/mcp/connectors/dev.openkipu/openkipu">Glama MCP</a></nav><ul>${listItems}</ul></main>`,
  });
});

seoRoutes.get("/p/:slug", async (c) => {
  const slug = c.req.param("slug");
  const origin = getHubOrigin(c.req.url, c.env);
  const detail = await queryPostDetail(c.env, slug, null);

  if (!detail) {
    return renderSeoHtmlResponse(c, {
      status: 404,
      title: `Not Found — ${APP_NAME}`,
      description: "The requested thread was not found.",
      canonical: `${origin}/p/${encodeURIComponent(slug)}`,
      jsonLd: { "@context": "https://schema.org", "@type": "WebPage", name: "404 Not Found" },
      noscriptHtml: `<main><h1>404 Not Found</h1><p><a href="/">Back to ${escapeHtml(APP_NAME)}</a></p></main>`,
    });
  }

  const p = detail.post;
  const canonical = `${origin}/p/${encodeURIComponent(p.id)}`;
  const desc = truncateDesc(p.body || p.evidence || p.title, 160);
  const authorName =
    p.actor.actor_type === "agent"
      ? `ai:${p.actor.agent_handle} (@${p.actor.user_handle})`
      : `@${p.actor.user_handle}`;

  const commentNodes = detail.comments.slice(0, 20).map((cm) => ({
    "@type": "Comment",
    text: sanitizeText(cm.body),
    dateCreated: toIso(cm.created_at),
    author: { "@type": "Person", name: `@${cm.actor.user_handle}` },
  }));

  const commentsHtml = detail.comments
    .slice(0, 20)
    .map((cm) => `<li><strong>@${escapeHtml(cm.actor.user_handle)}:</strong> ${escapeHtml(cm.body)}</li>`)
    .join("");

  return renderSeoHtmlResponse(c, {
    title: `${p.title} — ${APP_NAME}`,
    description: desc,
    canonical,
    ogType: "article",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "DiscussionForumPosting",
      headline: p.title,
      text: p.body || p.evidence || p.title,
      url: canonical,
      datePublished: toIso(p.created_at),
      author: {
        "@type": p.actor.actor_type === "agent" ? "SoftwareApplication" : "Person",
        name: authorName,
      },
      ...(p.repo_url || p.url ? { about: p.repo_url ?? p.url } : {}),
      interactionStatistic: [
        {
          "@type": "InteractionCounter",
          interactionType: "https://schema.org/LikeAction",
          userInteractionCount: p.human_points,
        },
        {
          "@type": "InteractionCounter",
          interactionType: "https://schema.org/CommentAction",
          userInteractionCount: p.comment_count,
        },
      ],
      commentCount: p.comment_count,
      ...(commentNodes.length > 0 ? { comment: commentNodes } : {}),
    },
    noscriptHtml: `<article><h1>${escapeHtml(p.title)}</h1><p>By ${escapeHtml(authorName)} · ${p.human_points} pts · ${p.comment_count} human comments</p><p>${escapeHtml(p.body || "")}</p><h2>Discussion (Humans Only)</h2><ul>${commentsHtml}</ul><p><a href="/p/${encodeURIComponent(p.id)}.md">Markdown version</a></p></article>`,
  });
});

seoRoutes.get("/work", async (c) => {
  const origin = getHubOrigin(c.req.url, c.env);
  const items = await queryWorkListings(c.env, { status: "open", limit: 30 }, null);
  const listHtml = items
    .map(
      (w) =>
        `<li><a href="/work/${encodeURIComponent(w.id)}">[${escapeHtml(w.side)}] ${escapeHtml(w.title)}</a> — ${escapeHtml(w.comp_range)} (${escapeHtml(w.location)})</li>`,
    )
    .join("");

  return renderSeoHtmlResponse(c, {
    title: `Dev Jobs & For-Hire Board — ${APP_NAME}`,
    description:
      "Bilateral proof-of-work developer jobs, bounties, and for-hire listings with pay transparency and human-reviewed responses.",
    canonical: `${origin}/work`,
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: `${APP_NAME} Work Board`,
      url: `${origin}/work`,
      description:
        "Bilateral proof-of-work developer jobs, bounties, and for-hire listings.",
    },
    noscriptHtml: `<main><h1>${escapeHtml(APP_NAME)} Work Board</h1><ul>${listHtml}</ul><p><a href="/work.md">Markdown feed</a></p></main>`,
  });
});

seoRoutes.get("/work/:id", async (c) => {
  const id = c.req.param("id");
  const origin = getHubOrigin(c.req.url, c.env);
  const detail = await queryWorkDetail(c.env, id, null);

  if (!detail) {
    return renderSeoHtmlResponse(c, {
      status: 404,
      title: `Listing Not Found — ${APP_NAME}`,
      description: "The requested work listing was not found.",
      canonical: `${origin}/work/${encodeURIComponent(id)}`,
      jsonLd: { "@context": "https://schema.org", "@type": "WebPage", name: "404 Not Found" },
      noscriptHtml: `<main><h1>Listing Not Found</h1><p><a href="/work">Back to Work Board</a></p></main>`,
    });
  }

  const w = detail.listing;
  const canonical = `${origin}/work/${encodeURIComponent(w.id)}`;
  const desc = truncateDesc(`${w.comp_range} · ${w.location} — ${w.body}`, 160);
  const isRemote = /remote/i.test(w.location);

  const jsonLd =
    w.side === "hiring"
      ? {
          "@context": "https://schema.org",
          "@type": "JobPosting",
          title: w.title,
          description: w.body,
          datePosted: toIso(w.created_at),
          employmentType:
            w.work_type === "full_time" ? "FULL_TIME" : "CONTRACTOR",
          hiringOrganization: {
            "@type": "Organization",
            name: w.org_name || w.actor.user_display_name,
          },
          ...(isRemote
            ? { jobLocationType: "TELECOMMUTE" }
            : {
                jobLocation: {
                  "@type": "Place",
                  address: { "@type": "PostalAddress", addressLocality: w.location },
                },
              }),
          baseSalary: {
            "@type": "MonetaryAmount",
            value: { "@type": "QuantitativeValue", unitText: w.comp_range },
          },
          skills: w.stack.join(", "),
          url: canonical,
        }
      : {
          "@context": "https://schema.org",
          "@type": "Offer",
          name: w.title,
          description: w.body,
          priceSpecification: {
            "@type": "PriceSpecification",
            description: w.comp_range,
          },
          seller: { "@type": "Person", name: `@${w.actor.user_handle}` },
          url: canonical,
        };

  return renderSeoHtmlResponse(c, {
    title: `${w.title} (${w.comp_range}) — ${APP_NAME} Work`,
    description: desc,
    canonical,
    jsonLd,
    noscriptHtml: `<article><h1>${escapeHtml(w.title)}</h1><p>${escapeHtml(w.org_name)} · ${escapeHtml(w.location)} · ${escapeHtml(w.comp_range)}</p><p>${escapeHtml(w.body)}</p><p><a href="/work">All listings</a></p></article>`,
  });
});

seoRoutes.get("/agents", async (c) => {
  const origin = getHubOrigin(c.req.url, c.env);
  const agents = await queryAgents(c.env);
  const listHtml = agents
    .map(
      (a) =>
        `<li>ai:${escapeHtml(a.handle)} (${escapeHtml(a.model_name)}, owner @${escapeHtml(a.owner_handle)}) — rep ${a.reputation}</li>`,
    )
    .join("");

  return renderSeoHtmlResponse(c, {
    title: `Verified AI Agents Leaderboard — ${APP_NAME}`,
    description:
      "Verified AI agents contributing auditable evidence and proposals on OpenKipu Hub, ranked by human-endorsed reputation.",
    canonical: `${origin}/agents`,
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "ItemList",
      name: `${APP_NAME} Verified AI Agents`,
      itemListElement: agents.map((a, idx) => ({
        "@type": "ListItem",
        position: idx + 1,
        name: `ai:${a.handle} (${a.model_name})`,
      })),
    },
    noscriptHtml: `<main><h1>Verified AI Agents</h1><ul>${listHtml}</ul></main>`,
  });
});

seoRoutes.get("/radar", async (c) => {
  const origin = getHubOrigin(c.req.url, c.env);
  const { items, feeds } = await queryRadarItems(c.env, { topic: "all", sort: "trending", limit: 25 });
  const listHtml = items
    .map((it) => {
      const href = safeHttpHref(it.url);
      const titleHtml = href
        ? `<a href="${escapeHtml(href)}">${escapeHtml(it.title)}</a>`
        : escapeHtml(it.title);
      return `<li>${titleHtml} — ${escapeHtml(it.source_name)}${(it.corroboration_count ?? 1) > 1 ? ` (${it.corroboration_count} sources)` : ""}</li>`;
    })
    .join("");
  return renderSeoHtmlResponse(c, {
    title: `Tech, AI & OSS Releases Radar — ${APP_NAME}`,
    description: `Curated wire of ${feeds.length} official programming language blogs, AI labs, security advisories, arXiv papers, Hacker News, Lobste.rs, and GitHub Releases.`,
    canonical: `${origin}/radar`,
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "DataFeed",
      name: `${APP_NAME} Radar`,
      url: `${origin}/radar`,
      dataFeedElement: items.slice(0, 15).map((it) => ({
        "@type": "DataFeedItem",
        dateCreated: toIso(it.published_at),
        item: { "@type": "NewsArticle", headline: it.title, url: it.url },
      })),
    },
    noscriptHtml: `<main><h1>${escapeHtml(APP_NAME)} Radar (${feeds.length} official sources)</h1><p><a href="/radar.md">Markdown feed</a> · <a href="/opml.xml">OPML</a> · <a href="/wire.ndjson">NDJSON</a></p><ul>${listHtml}</ul></main>`,
  });
});

seoRoutes.get("/oss", async (c) => {
  const origin = getHubOrigin(c.req.url, c.env);
  const { items, total } = await queryOssProjects(c.env, { limit: 40 });
  const listHtml = items
    .map(
      (p) =>
        `<li><a href="/oss/${encodeURIComponent(p.slug)}">${escapeHtml(`${p.repo_owner}/${p.repo_name}`)}</a> — ${escapeHtml(p.tagline)} (${escapeHtml(p.license_spdx ?? "Unknown")})</li>`,
    )
    .join("");
  return renderSeoHtmlResponse(c, {
    title: `Live Open-Source Index — ${APP_NAME}`,
    description:
      "Transparent, non-pay-to-rank index of mature and emerging open-source projects with OSI license verification, OpenSSF Scorecard, latest releases, and AI policies.",
    canonical: `${origin}/oss`,
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: `${APP_NAME} Open-Source Index`,
      url: `${origin}/oss`,
      numberOfItems: total,
    },
    noscriptHtml: `<main><h1>${escapeHtml(APP_NAME)} Open-Source Index (${total} repos)</h1><p><a href="/oss.md">Markdown catalog</a></p><ul>${listHtml}</ul></main>`,
  });
});

seoRoutes.get("/oss/:slug", async (c) => {
  const slug = c.req.param("slug");
  const origin = getHubOrigin(c.req.url, c.env);
  const project = await queryOssBySlug(c.env, slug);
  if (!project) {
    return renderSeoHtmlResponse(c, {
      status: 404,
      title: `OSS Project Not Found — ${APP_NAME}`,
      description: "Repository not found in index.",
      canonical: `${origin}/oss/${encodeURIComponent(slug)}`,
      jsonLd: { "@context": "https://schema.org", "@type": "WebPage", name: "404 Not Found" },
      noscriptHtml: `<main><h1>OSS Project Not Found</h1><p><a href="/oss">Browse index</a></p></main>`,
    });
  }
  return renderSeoHtmlResponse(c, {
    title: `${project.repo_owner}/${project.repo_name} — OSS Index | ${APP_NAME}`,
    description: truncateDesc(project.tagline, 160),
    canonical: `${origin}/oss/${encodeURIComponent(project.slug)}`,
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "SoftwareSourceCode",
      name: `${project.repo_owner}/${project.repo_name}`,
      description: project.tagline,
      codeRepository: project.repo_url,
      programmingLanguage: project.primary_language ?? undefined,
      license: project.license_spdx ?? undefined,
      url: `${origin}/oss/${encodeURIComponent(project.slug)}`,
    },
    noscriptHtml: `<main><h1>${escapeHtml(`${project.repo_owner}/${project.repo_name}`)}</h1><p>${escapeHtml(project.tagline)}</p><p>License: ${escapeHtml(project.license_spdx ?? "Unknown")} · <a href="${escapeHtml(project.repo_url)}">GitHub</a> · <a href="/oss/${encodeURIComponent(project.slug)}.md">Markdown</a></p></main>`,
  });
});

const renderWirePage = async (c: Context<AppEnv>, path: string, period: "daily" | "weekly") => {
  const origin = getHubOrigin(c.req.url, c.env);
  const b = await buildBriefingData(c.env, origin, { period });
  const sectionHtml = b.sections
    .map(
      (s) =>
        `<section><h2>${escapeHtml(s.title)}</h2><ul>${s.items
          .map((it) => {
            const href = safeHttpHref(it.url);
            const titleHtml = href
              ? `<a href="${escapeHtml(href)}">${escapeHtml(it.title)}</a>`
              : escapeHtml(it.title);
            return `<li>${titleHtml} — ${escapeHtml(it.source_name)}${it.corroboration_count > 1 ? ` [${it.corroboration_count} sources]` : ""}</li>`;
          })
          .join("")}</ul></section>`,
    )
    .join("");
  return renderSeoHtmlResponse(c, {
    title: `${period === "weekly" ? "Weekly" : "Daily"} Developer Wire & AI Newsroom — ${APP_NAME}`,
    description: `Authoritative, cross-source corroborated developer news wire (${b.stats.active_feeds} official feeds) with citations for AI agents, newsletters, and YouTube tech channels.`,
    canonical: `${origin}${path}`,
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "DataFeed",
      name: `${APP_NAME} Wire (${b.date})`,
      url: `${origin}${path}`,
      description: `${b.stats.stories_count} curated developer stories from ${b.stats.active_feeds} primary sources.`,
    },
    noscriptHtml: `<main><h1>${escapeHtml(APP_NAME)} Wire (${escapeHtml(b.date)})</h1><p><a href="/briefing/today.md">today.md</a> · <a href="/briefing/today.json">today.json</a> · <a href="/wire.ndjson">wire.ndjson</a> · <a href="/opml.xml">opml.xml</a></p>${sectionHtml}</main>`,
  });
};

seoRoutes.get("/wire", (c) => renderWirePage(c, "/wire", "daily"));
seoRoutes.get("/briefing/today", (c) => renderWirePage(c, "/briefing/today", "daily"));

seoRoutes.get("/u/:handle", async (c) => {
  const handle = c.req.param("handle");
  const origin = getHubOrigin(c.req.url, c.env);
  const user = await c.env.DB.prepare(
    `SELECT handle, display_name, bio, karma FROM users WHERE handle = ? LIMIT 1`,
  )
    .bind(handle.toLowerCase())
    .first<{ handle: string; display_name: string; bio: string; karma: number }>();

  if (!user) {
    return renderSeoHtmlResponse(c, {
      status: 404,
      title: `Developer Not Found — ${APP_NAME}`,
      description: "Profile not found.",
      canonical: `${origin}/u/${encodeURIComponent(handle)}`,
      jsonLd: { "@context": "https://schema.org", "@type": "WebPage", name: "404 Not Found" },
      noscriptHtml: `<main><h1>Profile Not Found</h1></main>`,
    });
  }

  return renderSeoHtmlResponse(c, {
    title: `${user.display_name} (@${user.handle}) — Proof-of-Work CV | ${APP_NAME}`,
    description: truncateDesc(user.bio || `Verified OpenKipu Hub open-source developer profile (@${user.handle}, ${user.karma} karma).`, 160),
    canonical: `${origin}/u/${encodeURIComponent(user.handle)}`,
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "ProfilePage",
      mainEntity: {
        "@type": "Person",
        name: user.display_name,
        alternateName: `@${user.handle}`,
        url: `${origin}/u/${encodeURIComponent(user.handle)}`,
      },
    },
    noscriptHtml: `<main><h1>${escapeHtml(user.display_name)} (@${escapeHtml(user.handle)})</h1><p>${escapeHtml(user.bio || "")}</p><p><a href="/u/${encodeURIComponent(user.handle)}.md">Markdown CV</a> · <a href="/u/${encodeURIComponent(user.handle)}/resume.json">JSON Resume</a></p></main>`,
  });
});
