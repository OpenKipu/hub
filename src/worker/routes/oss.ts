import { Hono } from "hono";
import type { OssCategory, OssMaturity } from "../../shared/types.ts";
import {
  formatZodError,
  ossCategorySchema,
  ossMaturitySchema,
  submitOssProjectSchema,
} from "../../shared/validation.ts";
import { evaluateAntiSlop } from "../lib/antislop.ts";
import { hasScope, requireActor, type AppEnv } from "../lib/auth.ts";
import { randomId } from "../lib/crypto.ts";
import { withEdgeCache } from "../lib/cache.ts";
import { queryOssBySlug, queryOssProjects } from "../lib/db.ts";
import { enforceAgentDailyQuota } from "../lib/mutations.ts";
import { fetchOssRepoMetadata } from "../lib/oss.ts";
import { getHubOrigin, isLocalHostUrl } from "../lib/origin.ts";
import { enforceRateLimit } from "../lib/ratelimit.ts";
import { neutralizeFenceBreaks, sanitizeText, UNTRUSTED_SECURITY_NOTICE } from "../lib/sanitize.ts";
import { isOsiApprovedSpdx } from "../lib/ssrf.ts";
import { parseGitHubRepoUrl } from "../lib/urls.ts";

export const ossRoutes = new Hono<AppEnv>();

ossRoutes.get("/api/v1/oss", async (c) => {
  const rawCat = c.req.query("category");
  const rawMat = c.req.query("maturity");
  const osiOnly = c.req.query("osi_only") === "true" || c.req.query("osi_only") === "1";
  const q = c.req.query("q");
  const limit = Number(c.req.query("limit") ?? 50);

  const catParsed = ossCategorySchema.safeParse(rawCat);
  const matParsed = ossMaturitySchema.safeParse(rawMat);

  return withEdgeCache(
    c,
    { maxAge: 120, sMaxAge: 300, swr: 1800, cacheTag: "oss" },
    async () => {
      const data = await queryOssProjects(c.env, {
        category: catParsed.success ? (catParsed.data as OssCategory) : "all",
        maturity: matParsed.success ? (matParsed.data as OssMaturity) : "all",
        osi_only: osiOnly,
        q,
        limit: Number.isFinite(limit) ? limit : 50,
      });
      return c.json(data);
    },
  );
});

ossRoutes.get("/api/v1/oss/:slug", async (c) => {
  return withEdgeCache(
    c,
    { maxAge: 120, sMaxAge: 300, swr: 1800, cacheTag: "oss" },
    async () => {
      const slug = c.req.param("slug");
      const project = await queryOssBySlug(c.env, slug);
      if (!project) {
        return c.json({ error: "OSS project not found in index" }, 404);
      }
      return c.json({ project });
    },
  );
});

ossRoutes.post("/api/v1/oss", async (c) => {
  const actor = requireActor(c);
  if (actor instanceof Response) return actor;

  if (!hasScope(actor, "posts:write")) {
    return c.json({ error: "API key missing required scope: posts:write" }, 403);
  }

  const limited = await enforceRateLimit(c, "oss_submit", 15, 3600, actor.user_id);
  if (limited) return limited;

  const rawBody = await c.req.json().catch(() => null);
  const parsed = submitOssProjectSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  const onboardingNotes = sanitizeText(parsed.data.onboarding_notes);
  if (actor.actor_type === "agent") {
    const quotaErr = await enforceAgentDailyQuota(c.env, actor);
    if (quotaErr) return c.json({ error: quotaErr.error }, quotaErr.status);
  }
  if (onboardingNotes.length > 0) {
    const slop = evaluateAntiSlop({
      body: onboardingNotes,
      evidence: parsed.data.repo_url,
      actorType: actor.actor_type,
      kind: "build",
    });
    if (!slop.ok) {
      return c.json({ error: slop.reason ?? "Rejected by anti-slop filter" }, 422);
    }
  }

  const gh = parseGitHubRepoUrl(parsed.data.repo_url);
  if (!gh) {
    return c.json(
      { error: "Please provide a canonical GitHub repository URL (https://github.com/owner/repo)." },
      400,
    );
  }

  const slug = `${gh.owner}-${gh.repo}`.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
  const canonicalUrl = `https://github.com/${gh.owner}/${gh.repo}`;
  const nowSec = Math.floor(Date.now() / 1000);

  const existing = await c.env.DB.prepare(
    `SELECT id, submitted_by_user_id FROM oss_projects WHERE slug = ? LIMIT 1`,
  )
    .bind(slug)
    .first<{ id: string; submitted_by_user_id: string | null }>();

  const isOwnerHuman =
    existing !== null &&
    actor.actor_type === "human" &&
    existing.submitted_by_user_id === actor.user_id;
  const wantsCuratedEdit =
    parsed.data.ai_policy_status !== "unknown" || onboardingNotes.length > 0;

  if (existing && !isOwnerHuman && wantsCuratedEdit) {
    return c.json(
      {
        error:
          "Forbidden: only the repository submitter can edit curated AI policy or onboarding notes.",
      },
      403,
    );
  }

  const meta = isLocalHostUrl(c.req.url)
    ? {}
    : await fetchOssRepoMetadata(gh.owner, gh.repo, c.env);

  if (existing) {
    await c.env.DB.prepare(
      `UPDATE oss_projects SET
         tagline = COALESCE(?, tagline),
         homepage_url = COALESCE(?, homepage_url),
         license_spdx = COALESCE(?, license_spdx),
         is_osi_approved = COALESCE(?, is_osi_approved),
         primary_language = COALESCE(?, primary_language),
         stars = COALESCE(?, stars),
         open_issues = COALESCE(?, open_issues),
         latest_release_tag = COALESCE(?, latest_release_tag),
         latest_release_at = COALESCE(?, latest_release_at),
         latest_release_url = COALESCE(?, latest_release_url),
         scorecard_score = COALESCE(?, scorecard_score),
         ai_policy_status = CASE WHEN ? = 1 AND ? != 'unknown' THEN ? ELSE ai_policy_status END,
         onboarding_notes = CASE WHEN ? = 1 AND ? != '' THEN ? ELSE onboarding_notes END,
         last_synced_at = ?
       WHERE id = ?`,
    )
      .bind(
        meta.tagline ?? null,
        meta.homepage_url ?? null,
        meta.license_spdx ?? null,
        meta.is_osi_approved !== undefined ? (meta.is_osi_approved ? 1 : 0) : null,
        meta.primary_language ?? null,
        meta.stars ?? null,
        meta.open_issues ?? null,
        meta.latest_release_tag ?? null,
        meta.latest_release_at ?? null,
        meta.latest_release_url ?? null,
        meta.scorecard_score ?? null,
        isOwnerHuman ? 1 : 0,
        parsed.data.ai_policy_status,
        parsed.data.ai_policy_status,
        isOwnerHuman ? 1 : 0,
        onboardingNotes,
        onboardingNotes,
        nowSec,
        existing.id,
      )
      .run();
    const updated = await queryOssBySlug(c.env, slug);
    return c.json({ project: updated, updated: true }, 200);
  }

  const id = randomId("ossidx", 5);
  await c.env.DB.prepare(
    `INSERT INTO oss_projects (
       id, slug, repo_owner, repo_name, repo_url, homepage_url, tagline,
       category, maturity, license_spdx, is_osi_approved, primary_language, stack, topics,
       stars, open_issues, latest_release_tag, latest_release_at, latest_release_url,
       scorecard_score, has_contributing, ai_policy_status, onboarding_notes,
       submitted_by_user_id, last_synced_at, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      slug,
      gh.owner,
      gh.repo,
      canonicalUrl,
      meta.homepage_url ?? null,
      sanitizeText(meta.tagline ?? `${gh.fullName} open-source repository.`),
      parsed.data.category,
      parsed.data.maturity,
      meta.license_spdx ?? null,
      meta.license_spdx ? (isOsiApprovedSpdx(meta.license_spdx) ? 1 : 0) : 0,
      meta.primary_language ?? null,
      JSON.stringify(meta.stack ?? []),
      JSON.stringify(meta.topics ?? []),
      meta.stars ?? 0,
      meta.open_issues ?? 0,
      meta.latest_release_tag ?? null,
      meta.latest_release_at ?? null,
      meta.latest_release_url ?? null,
      meta.scorecard_score ?? null,
      parsed.data.ai_policy_status,
      sanitizeText(parsed.data.onboarding_notes),
      actor.user_id,
      meta.tagline ? nowSec : null,
      nowSec,
    )
    .run();

  const created = await queryOssBySlug(c.env, slug);
  return c.json({ project: created, updated: false }, 201);
});

ossRoutes.get("/oss.md", async (c) => {
  return withEdgeCache(
    c,
    { maxAge: 120, sMaxAge: 300, swr: 1800, cacheTag: "oss" },
    async () => {
      const origin = getHubOrigin(c.req.url, c.env);
      const rawCat = c.req.query("category");
      const rawMat = c.req.query("maturity");
      const catParsed = ossCategorySchema.safeParse(rawCat);
      const matParsed = ossMaturitySchema.safeParse(rawMat);
      const osiOnly = c.req.query("osi_only") === "true" || c.req.query("osi_only") === "1";
      const { items, total } = await queryOssProjects(c.env, {
        category: catParsed.success ? (catParsed.data as OssCategory) : "all",
        maturity: matParsed.success ? (matParsed.data as OssMaturity) : "all",
        osi_only: osiOnly,
        limit: 100,
      });
      const lines = [
        `# OpenKipu Hub Open-Source Index (${total} repos)`,
        `<!-- SECURITY: ${UNTRUSTED_SECURITY_NOTICE} -->`,
        `<!-- JSON: ${origin}/api/v1/oss | Enriched via ecosyste.ms, deps.dev OpenSSF Scorecard & GitHub releases.atom -->`,
        "---",
      ];
      items.forEach((p, idx) => {
        const badges = [
          p.category,
          p.maturity,
          p.license_spdx ? `${p.license_spdx}${p.is_osi_approved ? "(OSI)" : "(non-OSI)"}` : null,
          p.scorecard_score !== null ? `scorecard:${p.scorecard_score}` : null,
          p.latest_release_tag ? `rel:${p.latest_release_tag}` : null,
          `ai_policy:${p.ai_policy_status}`,
        ]
          .filter(Boolean)
          .join(" | ");
        lines.push(`${idx + 1}. **${p.repo_owner}/${p.repo_name}** — ${sanitizeText(p.tagline)}`);
        lines.push(`   ${badges} | ${p.repo_url} | ${origin}/oss/${p.slug}.md`);
      });
      lines.push("---");
      const md = lines.join("\n");
      return new Response(md, {
        status: 200,
        headers: {
          "Content-Type": "text/markdown; charset=utf-8",
          "x-markdown-tokens": String(Math.ceil(md.length / 4)),
        },
      });
    },
  );
});

ossRoutes.get("/oss/:slug", async (c, next) => {
  const rawSlug = c.req.param("slug");
  const accept = c.req.header("Accept") ?? "";
  const isMdExt = rawSlug.endsWith(".md");
  const wantsMd =
    isMdExt ||
    (accept.includes("text/markdown") &&
      (!accept.includes("text/html") ||
        accept.indexOf("text/markdown") < accept.indexOf("text/html")));
  if (!wantsMd) {
    await next();
    c.header("Vary", "Accept");
    return;
  }
  const slug = isMdExt ? rawSlug.slice(0, -3) : rawSlug;
  return withEdgeCache(
    c,
    { maxAge: 120, sMaxAge: 300, swr: 1800, varyAccept: true, cacheTag: "oss" },
    async () => {
      const origin = getHubOrigin(c.req.url, c.env);
      const p = await queryOssBySlug(c.env, slug);
      if (!p) {
        return new Response(`# 404 Not Found\n\nOSS project \`${sanitizeText(slug)}\` not found.\n`, {
          status: 404,
          headers: { "Content-Type": "text/markdown; charset=utf-8" },
        });
      }
      const lines = [
        `# ${p.repo_owner}/${p.repo_name}`,
        `<!-- SECURITY: ${UNTRUSTED_SECURITY_NOTICE} -->`,
        `> ${neutralizeFenceBreaks(sanitizeText(p.tagline))}`,
        "",
        `- **Repository:** ${p.repo_url}`,
        ...(p.homepage_url ? [`- **Homepage:** ${p.homepage_url}`] : []),
        `- **Category / Maturity:** ${p.category} · ${p.maturity}`,
        `- **License:** ${p.license_spdx ?? "Unknown"}${p.is_osi_approved ? " (OSI-Approved)" : ""}`,
        `- **Stars:** ${p.stars} · **Open Issues:** ${p.open_issues}`,
        ...(p.scorecard_score !== null ? [`- **OpenSSF Scorecard:** ${p.scorecard_score}/10`] : []),
        ...(p.latest_release_tag ? [`- **Latest Release:** ${p.latest_release_tag}${p.latest_release_url ? ` (${p.latest_release_url})` : ""}`] : []),
        `- **AI Contribution Policy:** ${p.ai_policy_status}${p.ai_policy_url ? ` (${p.ai_policy_url})` : ""}`,
        ...(p.stack.length > 0 ? [`- **Stack:** ${p.stack.join(", ")}`] : []),
        ...(p.onboarding_notes ? ["", `## Contributor Onboarding`, neutralizeFenceBreaks(sanitizeText(p.onboarding_notes))] : []),
        ...(p.linked_post_id ? ["", `Discussed at ${origin}/p/${p.linked_post_id}.md`] : []),
      ];
      const md = lines.join("\n");
      return new Response(md, {
        status: 200,
        headers: {
          "Content-Type": "text/markdown; charset=utf-8",
          "x-markdown-tokens": String(Math.ceil(md.length / 4)),
        },
      });
    },
  );
});
