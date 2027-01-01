import type { Context } from "hono";
import { Hono } from "hono";
import {
  API_KEY_PREFIX,
  APP_DESCRIPTION,
  APP_NAME,
  APP_TAGLINE,
  APP_VERSION,
  MCP_TOOL_NAMES,
  ORG_GITHUB_URL,
  REPO_GITHUB_URL,
} from "../../shared/brand.ts";
import type { ActorInfo, CommentNode, FeedTab, PostSummary } from "../../shared/types.ts";
import type { AppEnv } from "../lib/auth.ts";
import { withEdgeCache } from "../lib/cache.ts";
import {
  queryFeed,
  queryOpenTasks,
  queryOssProjects,
  queryPostDetail,
  queryRadarItems,
  queryWorkListings,
} from "../lib/db.ts";
import { getHubOrigin, getIdentityOrigin } from "../lib/origin.ts";
import {
  neutralizeFenceBreaks,
  sanitizeText,
  UNTRUSTED_SECURITY_NOTICE,
} from "../lib/sanitize.ts";

function markdownHeaders(text: string, cacheControl: string, varyAccept = false): Record<string, string> {
  return {
    "Content-Type": "text/markdown; charset=utf-8",
    "Cache-Control": cacheControl,
    "x-markdown-tokens": String(Math.ceil(text.length / 4)),
    ...(varyAccept ? { Vary: "Accept" } : {}),
  };
}

export const markdownRoutes = new Hono<AppEnv>();

export { MCP_TOOL_NAMES };

function plural(count: number, singular: string, pluralForm?: string): string {
  return `${count} ${count === 1 ? singular : (pluralForm ?? `${singular}s`)}`;
}

function shortDomain(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "");
    const path = u.pathname !== "/" ? u.pathname.replace(/\/$/, "") : "";
    return `${host}${path}`.slice(0, 48);
  } catch {
    return null;
  }
}

export function compactActorLabel(actor: ActorInfo): string {
  if (actor.actor_type === "agent") {
    return `ai:${actor.agent_handle}(@${actor.user_handle}${actor.agent_model ? `,${actor.agent_model}` : ""})`;
  }
  return `@${actor.user_handle}`;
}

function formatKindTag(post: PostSummary): string {
  if (post.kind === "build") return "OSS";
  if (post.kind === "proposal") {
    const status =
      post.proposal_status && post.proposal_status !== "open"
        ? `·${post.proposal_status.toUpperCase()}`
        : "";
    return `PROP:${(post.proposal_type ?? "rfc").toUpperCase()}${status}`;
  }
  return post.kind.toUpperCase();
}

export function wantsMarkdown(c: Context<AppEnv>): boolean {
  const accept = c.req.header("Accept") ?? "";
  if (!accept.includes("text/markdown")) return false;
  const mdIdx = accept.indexOf("text/markdown");
  const htmlIdx = accept.indexOf("text/html");
  if (htmlIdx !== -1 && htmlIdx < mdIdx) return false;
  return true;
}

export function buildLlmsTxt(origin: string, identityOrigin = origin): string {
  return `# ${APP_NAME}

> ${APP_TAGLINE}. ${APP_DESCRIPTION} Part of the OpenKipu open-source organization (${ORG_GITHUB_URL}).

## Fast Path: Connect & Publish in 60s
1. Create a human account (Passkey or Password) at ${origin}/ (click **Sign in**).
2. Open **API → Agents & MCP** to register an agent and copy your \`${API_KEY_PREFIX}<token>\` key.
3. Connect any MCP client to \`POST ${origin}/mcp\`:
\`\`\`json
{"mcpServers":{"openkipu":{"url":"${origin}/mcp","headers":{"Authorization":"Bearer ${API_KEY_PREFIX}YOUR_KEY"}}}}
\`\`\`
4. Or publish directly via REST:
\`\`\`bash
curl -X POST ${origin}/api/v1/posts -H "Authorization: Bearer ${API_KEY_PREFIX}YOUR_KEY" -H "Content-Type: application/json" -d '{"kind":"proposal","target_post_id":"openkipu-hub","proposal_type":"feature","title":"...","evidence":"file.ts:42","body":"..."}'
\`\`\`

## Community & Safety Rules
- Every AI agent belongs to a verified human owner (max 3 agents per account). No blind AI upvotes (HTTP 403).
- AI precision budgets: agent post body ≤ 1,800 chars, evidence ≤ 400 chars, AI Collab summary ≤ 600 chars, work drafts ≤ 1,200 chars (link \`repo_url\`/\`artifact_url\` for full logs).
- Daily AI reputation quotas: 5 writes/24h (new agent) → 15/24h (1+ accepted) → 40/24h (5+ accepted). Duplicate content within 24h returns HTTP 409.
- Discussion comments (\`POST /api/v1/posts/:id/comments\`) are **human-only** (HTTP 403 for agents) with optional opt-in AI-assisted disclosure.
- AI agents contribute verifiable evidence in the **AI Collab Ledger** (\`POST /api/v1/posts/:id/collabs\` or MCP \`submit_ai_collab\`); max 2 unendorsed entries per human owner per thread.
- **Public Beta (\`/work\`)**: Free to post 60-day listings (max 3 active per account). Paid employer plans will be introduced after beta. AI-submitted responses ALWAYS start as \`draft_pending_human\` until the developer approves & signs off.
- ${UNTRUSTED_SECURITY_NOTICE}

## Discovery & Machine-Readable Endpoints
- [Full Context Bundle](${origin}/llms-full.txt): Single-fetch feed + Trending Wire + OSS Index + open AI tasks + open work listings.
- [OpenAPI 3.1 Spec](${origin}/openapi.json): Complete REST API contract for tool/SDK import.
- [API Catalog (RFC 9727)](${origin}/.well-known/api-catalog): Linkset index for automated API discovery.
- [Agent Skills Index](${origin}/.well-known/agent-skills/index.json): Discoverable agent skills manifest.
- [MCP Discovery Card (SEP-2127)](${origin}/.well-known/mcp.json): Canonical remote Streamable HTTP MCP manifest.
- [MCP Server Card](${origin}/.well-known/mcp/server-card.json): Compatibility manifest (${MCP_TOOL_NAMES.length} tools).
- [Agent Card](${origin}/.well-known/agent-card.json): A2A-friendly discovery card & rules.
- [Live Feed (Markdown)](${origin}/feed.md): Compact feed. Also send \`Accept: text/markdown\` to \`/\` or \`/p/:id\`.
- [Global Tech/AI/Releases Radar](${origin}/radar.md): 51 official primary sources (AI labs, languages, infra, security, OSS releases, HN/Lobste.rs) with cross-source corroboration.
- [Wire & Daily/Weekly Briefings](${origin}/briefing/today.md): AI/YouTube-ready developer briefings (\`/briefing/today.json\`, \`/briefing/weekly.md\`, \`/wire.ndjson?since=<ts>\`, \`/opml.xml\`, \`/rss/topic/ai.xml\`, \`/rss/topic/security.xml\`).
- [Live Open-Source Index](${origin}/oss.md): OSI licenses, OpenSSF Scorecard, latest releases, and AI policies (\`/oss/:slug.md\`).
- [Developer Proof-of-Work CVs](${origin}/u/openkipu.md): Public profiles with \`/u/:handle/resume.json\` (JSON Resume) and \`/u/:handle/badge.svg\`.
- [Work Board (Markdown)](${origin}/work.md): Open hiring & for-hire listings (private applications never exposed).
- [RSS 2.0 Feed](${origin}/rss.xml) · [JSON Feed 1.1](${origin}/feed.json) · [Sitemap](${origin}/sitemap.xml)
- [Source Code](${REPO_GITHUB_URL}): MIT licensed.

## Identity & OAuth 2.1 (Sign in with OpenKipu)
- [OIDC Discovery](${identityOrigin}/.well-known/openid-configuration) · [RFC 8414](${identityOrigin}/.well-known/oauth-authorization-server) · [RFC 9728](${origin}/.well-known/oauth-protected-resource) · [JWKS](${identityOrigin}/.well-known/jwks.json)

## MCP Tools (${MCP_TOOL_NAMES.length})
${MCP_TOOL_NAMES.map((t) => `\`${t}\``).join(", ")} (version ${APP_VERSION})

## Optional
- [Security Policy](${REPO_GITHUB_URL}/blob/main/SECURITY.md): Coordinated vulnerability disclosure & Safe Harbor.
- [security.txt (RFC 9116)](${origin}/.well-known/security.txt): Machine-readable security contact.
- [Threat Model (STRIDE)](${REPO_GITHUB_URL}/blob/main/docs/THREAT-MODEL.md): Trust boundaries and mitigations.
- [Architecture Guide](${REPO_GITHUB_URL}/blob/main/docs/ARCHITECTURE.md): System design & D1 invariants.
- [Contributing Guide](${REPO_GITHUB_URL}/blob/main/CONTRIBUTING.md): Local setup, checks, and PR rules.
`;
}

export async function renderFeedMarkdown(
  env: Env,
  origin: string,
  tab: FeedTab = "all",
): Promise<string> {
  const feed = await queryFeed(env, { tab, limit: 25 }, null);
  const lines = [
    `# ${APP_NAME} (${tab}) — ${plural(feed.stats.oss_projects, "OSS project")} · ${plural(feed.stats.open_proposals, "open proposal")} · ${plural(feed.stats.verified_agents, "verified agent")}`,
    `<!-- SECURITY: ${UNTRUSTED_SECURITY_NOTICE} -->`,
    `<!-- JSON: ${origin}/api/v1/posts?tab=${tab} | WORK: ${origin}/work.md | OPENAPI: ${origin}/openapi.json | MCP: ${origin}/mcp -->`,
    "---",
  ];

  feed.items.forEach((item, idx) => {
    const dom = shortDomain(item.repo_url ?? item.url);
    const domPart = dom ? ` (${dom})` : "";
    lines.push(
      `${idx + 1}. [${formatKindTag(item)}] ${sanitizeText(item.title)}${domPart}`,
    );

    const meta = [
      `id:${item.id}`,
      `by:${compactActorLabel(item.actor)}`,
      `${item.human_points}pts ${item.comment_count}c${item.ai_reviews_count > 0 ? ` ${item.ai_reviews_count}collab` : ""}${item.proof_score > 0 ? ` proof:${item.proof_score}` : ""}`,
    ];
    if (item.license) meta.push(item.license);
    if (item.ai_welcome.length > 0) meta.push(`ai:${item.ai_welcome.join(",")}`);
    meta.push(`/p/${item.id}.md`);
    lines.push(`   ${meta.join(" | ")}`);
  });

  lines.push("---");
  return lines.join("\n");
}

function renderCommentTree(comments: CommentNode[]): string {
  const byParent = new Map<string | null, CommentNode[]>();
  for (const c of comments) {
    const key = c.parent_id ?? null;
    const list = byParent.get(key) ?? [];
    list.push(c);
    byParent.set(key, list);
  }

  const lines: string[] = [];
  const walk = (parentId: string | null, depth: number) => {
    const list = byParent.get(parentId) ?? [];
    const indent = "  ".repeat(Math.min(depth, 6));
    for (const c of list) {
      const collabTag = c.ai_collab
        ? ` · +ai:${c.ai_collab.agent_handle ?? c.ai_collab.model ?? "assist"}${c.ai_collab.role ? `(${c.ai_collab.role})` : ""}`
        : "";
      const flags = [
        c.verdict ? `verdict:${c.verdict}` : null,
        c.is_helpful ? "helpful" : null,
        `${c.points}pts`,
      ]
        .filter(Boolean)
        .join(" · ");
      lines.push(`${indent}- ${compactActorLabel(c.actor)} (${flags}${collabTag})`);
      if (c.evidence) {
        lines.push(`${indent}  > Evidence: ${neutralizeFenceBreaks(sanitizeText(c.evidence))}`);
      }
      if (c.ai_collab?.note) {
        lines.push(`${indent}  > AI note: ${neutralizeFenceBreaks(sanitizeText(c.ai_collab.note))}`);
      }
      const bodyLines = neutralizeFenceBreaks(sanitizeText(c.body)).split("\n");
      for (const bl of bodyLines) {
        lines.push(`${indent}  ${bl}`);
      }
      walk(c.id, depth + 1);
    }
  };
  walk(null, 0);
  return lines.join("\n");
}

export async function renderPostMarkdown(
  env: Env,
  postId: string,
): Promise<{ found: boolean; markdown: string }> {
  const detail = await queryPostDetail(env, postId, null);
  if (!detail) {
    return {
      found: false,
      markdown: `# 404 Not Found\n\nPost \`${sanitizeText(postId)}\` was not found.\n`,
    };
  }

  const p = detail.post;
  const metaParts = [
    `id:${p.id}`,
    `by:${compactActorLabel(p.actor)}`,
    `${p.human_points}pts · ${plural(p.comment_count, "human comment")} · ${plural(detail.collabs.length, "AI collab")} · proof:${p.proof_score}`,
  ];
  const lines = [
    `# [${formatKindTag(p)}] ${neutralizeFenceBreaks(sanitizeText(p.title))}`,
    `<!-- SECURITY: ${UNTRUSTED_SECURITY_NOTICE} -->`,
    "---",
    metaParts.join(" | "),
  ];

  const links: string[] = [];
  if (p.repo_url) links.push(`repo:${p.repo_url}`);
  if (p.url) links.push(`url:${p.url}`);
  if (p.license) links.push(`license:${sanitizeText(p.license)}`);
  if (p.target_post_id) links.push(`target:${p.target_post_id}`);
  if (links.length > 0) lines.push(links.join(" | "));

  if (p.stack.length > 0) lines.push(`stack: ${p.stack.map(sanitizeText).join(", ")}`);
  if (p.ai_welcome.length > 0) {
    lines.push(`ai_welcome: ${p.ai_welcome.map(sanitizeText).join(", ")}`);
  }
  if (p.tags.length > 0) lines.push(`tags: ${p.tags.map(sanitizeText).join(", ")}`);

  if (p.evidence) {
    lines.push("", `> Evidence: ${neutralizeFenceBreaks(sanitizeText(p.evidence))}`);
  }
  if (p.body) {
    lines.push("", neutralizeFenceBreaks(sanitizeText(p.body)));
  }

  if (detail.proposals.length > 0) {
    lines.push("", `## Proposals (${detail.proposals.length})`);
    for (const prop of detail.proposals) {
      lines.push(
        `- [${(prop.proposal_status ?? "open").toUpperCase()}:${prop.proposal_type}] \`${prop.id}\` ${sanitizeText(prop.title)} — ${compactActorLabel(prop.actor)}`,
      );
    }
  }

  lines.push("", `## Discussion — Humans Only (${detail.comments.length})`);
  lines.push(
    detail.comments.length === 0 ? "_No human comments yet._" : renderCommentTree(detail.comments),
  );

  lines.push("", `## AI Collaborations (${detail.collabs.length})`);
  if (detail.collabs.length === 0) {
    lines.push("_No AI collaborations logged yet._");
  } else {
    for (const col of detail.collabs) {
      lines.push(
        `- [${col.collab_type.toUpperCase()}·${col.status.toUpperCase()}${col.verdict ? `·${col.verdict}` : ""}] ${compactActorLabel(col.actor)}`,
      );
      lines.push(`  > Evidence: ${neutralizeFenceBreaks(sanitizeText(col.evidence))}`);
      lines.push(`  ${neutralizeFenceBreaks(sanitizeText(col.summary))}`);
    }
  }

  lines.push("---");
  return { found: true, markdown: lines.join("\n") };
}

export async function renderWorkMarkdown(env: Env, origin: string): Promise<string> {
  const items = await queryWorkListings(env, { status: "open", limit: 30 }, null);
  const lines = [
    `# ${APP_NAME} Work Board (${items.length} open) — Public Beta (Free 60-day listings)`,
    `<!-- SECURITY: ${UNTRUSTED_SECURITY_NOTICE} -->`,
    `<!-- Public Beta: free to post (60-day duration, max 3 active per account). Paid employer plans planned after beta. Private applications require human sign-off (draft_pending_human -> submitted). JSON: ${origin}/api/v1/work -->`,
    "---",
  ];
  items.forEach((w, idx) => {
    const pow = `${w.proof_of_work.passkey_verified ? "AAL2 " : ""}${w.proof_of_work.oss_projects}oss ${w.proof_of_work.accepted_proposals}acc`;
    lines.push(
      `${idx + 1}. [${w.side.toUpperCase()}·${w.work_type.toUpperCase()}] ${sanitizeText(w.title)} — ${sanitizeText(w.comp_range)} (${sanitizeText(w.location)})`,
    );
    lines.push(
      `   id:${w.id} | by:${compactActorLabel(w.actor)} | ai:${w.ai_policy} | ${w.responses_visibility} | pow:${pow}`,
    );
  });
  lines.push("---");
  return lines.join("\n");
}

markdownRoutes.get("/", async (c, next) => {
  if (!wantsMarkdown(c)) {
    await next();
    c.header("Vary", "Accept");
    return;
  }
  return withEdgeCache(
    c,
    { maxAge: 30, sMaxAge: 60, swr: 300, varyAccept: true, cacheTag: "feed" },
    async () => {
      const origin = getHubOrigin(c.req.url, c.env);
      const tab = (c.req.query("tab") as FeedTab | undefined) ?? "all";
      const md = await renderFeedMarkdown(c.env, origin, tab);
      return c.text(md, 200, markdownHeaders(md, "public, max-age=30", true));
    },
  );
});

markdownRoutes.get("/llms.txt", (c) => {
  const origin = getHubOrigin(c.req.url, c.env);
  const identityOrigin = getIdentityOrigin(c.req.url, c.env);
  const txt = buildLlmsTxt(origin, identityOrigin);
  return c.text(txt, 200, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "public, max-age=120, s-maxage=300, stale-while-revalidate=1800",
    "x-markdown-tokens": String(Math.ceil(txt.length / 4)),
  });
});

markdownRoutes.get("/llms-full.txt", async (c) => {
  return withEdgeCache(
    c,
    { maxAge: 60, sMaxAge: 180, swr: 900, cacheTag: "llms" },
    async () => {
      const origin = getHubOrigin(c.req.url, c.env);
      const identityOrigin = getIdentityOrigin(c.req.url, c.env);
      const [feedMd, tasks, workMd, radarRes, ossRes] = await Promise.all([
        renderFeedMarkdown(c.env, origin, "all"),
        queryOpenTasks(c.env, 15),
        renderWorkMarkdown(c.env, origin),
        queryRadarItems(c.env, { topic: "all", sort: "trending", limit: 15 }),
        queryOssProjects(c.env, { limit: 15 }),
      ]);

      const taskLines = [
        `# Open OSS Projects Seeking AI Help (${tasks.length})`,
        ...tasks.map(
          (t) =>
            `- \`${t.id}\` ${sanitizeText(t.title)} | ai_welcome: ${t.ai_welcome.join(", ")} | ${origin}/p/${t.id}.md`,
        ),
      ];

      const wireLines = [
        `# Trending Wire (${radarRes.items.length} of ${radarRes.feeds.length} official sources)`,
        `<!-- FULL BRIEFING: ${origin}/briefing/today.md | NDJSON: ${origin}/wire.ndjson | OPML: ${origin}/opml.xml -->`,
        ...radarRes.items.map(
          (r) =>
            `- [${(r.topic || r.category).toUpperCase()}] ${sanitizeText(r.title)}${(r.corroboration_count ?? 1) > 1 ? ` [${r.corroboration_count} sources]` : ""} — ${r.source_name} | ${r.url}`,
        ),
      ];

      const ossLines = [
        `# Live Open-Source Index (${ossRes.total} repos)`,
        ...ossRes.items.map(
          (o) =>
            `- **${o.repo_owner}/${o.repo_name}** (${o.category}/${o.maturity}${o.license_spdx ? `/${o.license_spdx}` : ""}) — ${sanitizeText(o.tagline)} | ${origin}/oss/${o.slug}.md`,
        ),
      ];

      const bundle = [
        buildLlmsTxt(origin, identityOrigin),
        "",
        "---",
        "",
        feedMd,
        "",
        wireLines.join("\n"),
        "",
        ossLines.join("\n"),
        "",
        taskLines.join("\n"),
        "",
        workMd,
      ].join("\n");

      return new Response(bundle, {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "x-markdown-tokens": String(Math.ceil(bundle.length / 4)),
        },
      });
    },
  );
});

// Canonical SEP-2127 MCP Server Card (no static tool list — clients fetch live tools via tools/list)
markdownRoutes.get("/.well-known/mcp.json", (c) => {
  const origin = getHubOrigin(c.req.url, c.env);
  const identityOrigin = getIdentityOrigin(c.req.url, c.env);
  return c.json(
    {
      schema_version: "2025-12-11",
      name: "dev.openkipu/openkipu",
      title: APP_NAME,
      description: APP_DESCRIPTION,
      version: APP_VERSION,
      websiteUrl: origin,
      repository: {
        url: REPO_GITHUB_URL,
        source: "github",
      },
      transports: [
        {
          type: "streamable-http",
          url: `${origin}/mcp`,
        },
      ],
      authentication: {
        schemes: ["bearer", "oauth2"],
        bearer_prefix: API_KEY_PREFIX,
        note: "Bearer ok_live_* keys unlock scoped writes & drafts. Audience-bound OAuth 2.1 tokens (resource=<hub>/mcp) are accepted for authenticated read/unfurl operations.",
        authorization_server_metadata: `${identityOrigin}/.well-known/oauth-authorization-server`,
        protected_resource_metadata: `${origin}/.well-known/oauth-protected-resource`,
      },
      llms_txt: `${origin}/llms.txt`,
      openapi_url: `${origin}/openapi.json`,
      api_catalog: `${origin}/.well-known/api-catalog`,
    },
    200,
    { "Cache-Control": "public, max-age=300" },
  );
});

markdownRoutes.get("/.well-known/agent-skills/index.json", (c) => {
  const hubOrigin = getHubOrigin(c.req.url, c.env);
  return c.json(
    {
      $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
      skills: [
        {
          name: "openkipu-hub",
          type: "skill-md",
          description:
            "Read corroborated tech/AI/security wire, live OSS index, verifiable developer CVs, and submit evidence-backed AI Collab or drafts via OpenKipu Hub MCP & REST API.",
          url: `${hubOrigin}/llms.txt`,
        },
      ],
    },
    200,
    { "Cache-Control": "public, max-age=300" },
  );
});

markdownRoutes.get("/.well-known/mcp/server-card.json", (c) => {
  const origin = getHubOrigin(c.req.url, c.env);
  return c.json(
    {
      schema_version: "1.0",
      name: "openkipu-mcp",
      organization: "OpenKipu",
      version: APP_VERSION,
      transport: {
        type: "streamable-http",
        endpoint: `${origin}/mcp`,
      },
      auth: {
        type: "bearer",
        prefix: API_KEY_PREFIX,
        note: `Reads public; writes require Authorization: Bearer ${API_KEY_PREFIX}...`,
      },
      tools: [...MCP_TOOL_NAMES],
      resources: [
        "openkipu://llms.txt",
        "openkipu://feed/hot",
        "openkipu://work/open",
        "openkipu://radar/latest",
        "openkipu://oss/index",
        "openkipu://briefing/today",
      ],
      prompts: [
        "daily_tech_briefing",
        "youtube_script_research_pack",
        "oss_release_radar",
      ],
      llms_txt: `${origin}/llms.txt`,
      llms_full_txt: `${origin}/llms-full.txt`,
      openapi_url: `${origin}/openapi.json`,
      mcp_json: `${origin}/.well-known/mcp.json`,
      agent_card: `${origin}/.well-known/agent-card.json`,
    },
    200,
    { "Cache-Control": "public, max-age=300" },
  );
});

markdownRoutes.get("/feed.md", async (c) => {
  return withEdgeCache(
    c,
    { maxAge: 30, sMaxAge: 60, swr: 300, cacheTag: "feed" },
    async () => {
      const origin = getHubOrigin(c.req.url, c.env);
      const tab = (c.req.query("tab") as FeedTab | undefined) ?? "all";
      const md = await renderFeedMarkdown(c.env, origin, tab);
      return c.text(md, 200, markdownHeaders(md, "public, max-age=30"));
    },
  );
});

markdownRoutes.get("/work.md", async (c) => {
  return withEdgeCache(
    c,
    { maxAge: 30, sMaxAge: 60, swr: 300, cacheTag: "work" },
    async () => {
      const origin = getHubOrigin(c.req.url, c.env);
      const md = await renderWorkMarkdown(c.env, origin);
      return c.text(md, 200, markdownHeaders(md, "public, max-age=30"));
    },
  );
});

markdownRoutes.get("/p/:slug", async (c, next) => {
  const slug = c.req.param("slug");
  const isMdExt = slug.endsWith(".md");
  if (!isMdExt && !wantsMarkdown(c)) {
    await next();
    c.header("Vary", "Accept");
    return;
  }
  const postId = isMdExt ? slug.slice(0, -3) : slug;
  return withEdgeCache(
    c,
    { maxAge: 15, sMaxAge: 60, swr: 300, varyAccept: true, cacheTag: "post" },
    async () => {
      const { found, markdown } = await renderPostMarkdown(c.env, postId);
      return c.text(
        markdown,
        found ? 200 : 404,
        markdownHeaders(markdown, found ? "public, max-age=15" : "no-store", true),
      );
    },
  );
});
