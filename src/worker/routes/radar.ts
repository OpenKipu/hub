import { Hono } from "hono";
import type { RadarCategory, WireTopic } from "../../shared/types.ts";
import { requireHuman, type AppEnv } from "../lib/auth.ts";
import { withEdgeCache } from "../lib/cache.ts";
import { randomId } from "../lib/crypto.ts";
import { queryPostDetail, queryRadarItems } from "../lib/db.ts";
import { syncExternalDiscussionsForPost } from "../lib/feeds.ts";
import { getCanonicalOrigin, isLocalHostUrl } from "../lib/origin.ts";
import { enforceRateLimit } from "../lib/ratelimit.ts";
import { sanitizeText, UNTRUSTED_SECURITY_NOTICE } from "../lib/sanitize.ts";
import { notifyIndexNow, notifyWebSubHub } from "../lib/syndication.ts";

export const radarRoutes = new Hono<AppEnv>();

const VALID_CATEGORIES = new Set<RadarCategory>([
  "languages",
  "ai",
  "engineering",
  "oss_releases",
  "community",
]);
const VALID_TOPICS = new Set<WireTopic>([
  "all",
  "ai",
  "languages",
  "engineering",
  "security",
  "oss_releases",
  "community",
]);

radarRoutes.get("/api/v1/radar", async (c) => {
  return withEdgeCache(
    c,
    { maxAge: 60, sMaxAge: 120, swr: 600, cacheTag: "radar" },
    async () => {
      const rawCat = c.req.query("category");
      const rawTopic = c.req.query("topic");
      const category =
        rawCat && VALID_CATEGORIES.has(rawCat as RadarCategory)
          ? (rawCat as RadarCategory)
          : "all";
      const topic =
        rawTopic && VALID_TOPICS.has(rawTopic as WireTopic)
          ? (rawTopic as WireTopic)
          : undefined;
      const sort = c.req.query("sort") === "latest" ? "latest" : "trending";
      const since = Number(c.req.query("since") ?? 0);
      const q = c.req.query("q");
      const limit = Number(c.req.query("limit") ?? 50);
      const data = await queryRadarItems(c.env, {
        category,
        topic,
        sort,
        since: Number.isFinite(since) && since > 0 ? since : undefined,
        q,
        limit: Number.isFinite(limit) ? limit : 50,
      });
      return c.json(data);
    },
  );
});

radarRoutes.post("/api/v1/radar/:id/promote", async (c) => {
  const auth = requireHuman(c);
  if (auth instanceof Response) return auth;

  const limited = await enforceRateLimit(c, "radar_promote", 20, 600, auth.user_id);
  if (limited) return limited;

  const id = c.req.param("id");
  const item = await c.env.DB.prepare(
    `SELECT id, title, url, normalized_url, normalized_url_hash, source_name, category, summary, tags, promoted_post_id
     FROM radar_items WHERE id = ? LIMIT 1`,
  )
    .bind(id)
    .first<{
      id: string;
      title: string;
      url: string;
      normalized_url: string;
      normalized_url_hash: string;
      source_name: string;
      category: string;
      summary: string;
      tags: string;
      promoted_post_id: string | null;
    }>();

  if (!item) {
    return c.json({ error: "Radar item not found" }, 404);
  }

  if (item.promoted_post_id) {
    const existing = await queryPostDetail(c.env, item.promoted_post_id, auth);
    return c.json({ post: existing?.post ?? null, already_promoted: true });
  }

  // If canonical URL already exists as an active published post, link to it idempotently
  const existingPost = await c.env.DB.prepare(
    `SELECT id FROM posts WHERE normalized_url_hash = ? AND status = 'published' AND merged_into_post_id IS NULL LIMIT 1`,
  )
    .bind(item.normalized_url_hash)
    .first<{ id: string }>();

  if (existingPost) {
    await c.env.DB.prepare(`UPDATE radar_items SET promoted_post_id = ? WHERE id = ?`)
      .bind(existingPost.id, id)
      .run();
    const detail = await queryPostDetail(c.env, existingPost.id, auth);
    return c.json({ post: detail?.post ?? null, already_promoted: true });
  }

  const postId = randomId("p", 5);
  const nowSec = Math.floor(Date.now() / 1000);
  const body = `${sanitizeText(item.summary)}\n\nSource: ${sanitizeText(item.source_name)}`.trim();
  const isGh = /^https:\/\/github\.com\/[^/]+\/[^/]+/i.test(item.normalized_url);

  await c.env.DB.prepare(
    `INSERT INTO posts (
       id, kind, title, url, repo_url, body, tags,
       author_user_id, actor_type, human_points, proof_score,
       status, normalized_url, normalized_url_hash, source_kind, human_approved_at, created_at
     ) VALUES (?, 'news', ?, ?, ?, ?, ?, ?, 'human', 1, 1, 'published', ?, ?, 'radar_promoted', ?, ?)`,
  )
    .bind(
      postId,
      sanitizeText(item.title),
      item.url,
      isGh ? item.normalized_url.split("/releases")[0] : null,
      body,
      item.tags,
      auth.user_id,
      item.normalized_url,
      item.normalized_url_hash,
      nowSec,
      nowSec,
    )
    .run();

  await c.env.DB.prepare(
    `UPDATE radar_items SET promoted_post_id = ? WHERE id = ? AND promoted_post_id IS NULL`,
  )
    .bind(postId, id)
    .run();

  if (!isLocalHostUrl(c.req.url)) {
    const origin = getCanonicalOrigin(c.req.url, c.env);
    c.executionCtx.waitUntil(
      Promise.allSettled([
        syncExternalDiscussionsForPost(c.env, postId, item.url, null),
        notifyWebSubHub(origin, ["/rss.xml", `/rss/topic/${item.category}.xml`]),
        notifyIndexNow(c.env, origin, [`${origin}/p/${postId}`, `${origin}/wire`]),
      ]),
    );
  }

  const detail = await queryPostDetail(c.env, postId, auth);
  return c.json({ post: detail?.post ?? null, already_promoted: false }, 201);
});

radarRoutes.get("/radar.md", async (c) => {
  return withEdgeCache(
    c,
    { maxAge: 60, sMaxAge: 180, swr: 900, cacheTag: "radar" },
    async () => {
      const origin = getCanonicalOrigin(c.req.url, c.env);
      const rawTopic = c.req.query("topic") ?? c.req.query("category");
      const topic =
        rawTopic && VALID_TOPICS.has(rawTopic as WireTopic)
          ? (rawTopic as WireTopic)
          : "all";
      const sort = c.req.query("sort") === "latest" ? "latest" : "trending";
      const { items, feeds } = await queryRadarItems(c.env, {
        topic,
        sort,
        limit: 40,
      });
      const lines = [
        `# OpenKipu Hub Radar (${topic}, ${sort}) — ${items.length} curated items from ${feeds.length} official feeds`,
        `<!-- SECURITY: ${UNTRUSTED_SECURITY_NOTICE} -->`,
        `<!-- JSON: ${origin}/api/v1/radar | WIRE: ${origin}/api/v1/wire | BRIEFING: ${origin}/briefing/today.md | OPML: ${origin}/opml.xml -->`,
        "---",
      ];
      if (items.length === 0) {
        lines.push("_No radar items ingested yet. Active feeds are polled automatically every 30 minutes._");
      } else {
        items.forEach((it, idx) => {
          const corr = (it.corroboration_count ?? 1) > 1 ? ` [${it.corroboration_count} sources]` : "";
          const score = (it.external_score ?? 0) > 0 ? ` (${it.external_score} pts)` : "";
          lines.push(
            `${idx + 1}. [${(it.topic || it.category).toUpperCase()}] ${sanitizeText(it.title)}${corr}${score} — ${sanitizeText(it.source_name)}`,
          );
          lines.push(`   ${it.url}${it.promoted_post_id ? ` | thread:/p/${it.promoted_post_id}.md` : ""}`);
          if (it.summary) lines.push(`   > ${sanitizeText(it.summary)}`);
        });
      }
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
