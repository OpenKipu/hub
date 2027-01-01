import { Hono } from "hono";
import { APP_NAME, APP_TAGLINE } from "../../shared/brand.ts";
import type {
  BriefingResponse,
  BriefingSection,
  RadarItemSummary,
  WireItem,
  WireResponse,
  WireTopic,
} from "../../shared/types.ts";
import type { AppEnv } from "../lib/auth.ts";
import { withEdgeCache } from "../lib/cache.ts";
import { queryFeed, queryOssProjects, queryRadarItems } from "../lib/db.ts";
import { getCanonicalOrigin } from "../lib/origin.ts";
import { sanitizeText, UNTRUSTED_SECURITY_NOTICE } from "../lib/sanitize.ts";
import { getIndexNowKey, WEBSUB_HUB_URL } from "../lib/syndication.ts";

export const wireRoutes = new Hono<AppEnv>();

const VALID_TOPICS = new Set<WireTopic>([
  "all",
  "ai",
  "languages",
  "engineering",
  "security",
  "oss_releases",
  "community",
]);

function parseTopic(raw: string | undefined): WireTopic {
  if (raw && VALID_TOPICS.has(raw as WireTopic)) return raw as WireTopic;
  return "all";
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function radarToWireItem(r: RadarItemSummary, origin: string): WireItem {
  return {
    id: r.id,
    kind: "radar",
    topic: r.topic || r.category,
    title: sanitizeText(r.title),
    url: r.url,
    summary: sanitizeText(r.summary),
    source_name: r.source_name,
    published_at: r.published_at,
    corroboration_count: r.corroboration_count ?? 1,
    external_score: r.external_score ?? 0,
    signal_score: r.signal_score ?? 10,
    discussion_urls: r.discussion_urls ?? [],
    hub_thread_url: r.promoted_post_id ? `${origin}/p/${r.promoted_post_id}` : null,
    tags: r.tags,
    sightings: r.sightings ?? [],
  };
}

export async function buildWireData(
  env: Env,
  origin: string,
  opts: {
    topic?: WireTopic;
    sort?: "trending" | "latest";
    since?: number;
    minCorroboration?: number;
    limit?: number;
  },
): Promise<WireResponse> {
  const topic = opts.topic ?? "all";
  const sort = opts.sort ?? "trending";
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 150);

  const [radarRes, feedRes] = await Promise.all([
    queryRadarItems(env, {
      topic,
      sort,
      since: opts.since,
      minCorroboration: opts.minCorroboration,
      limit,
    }),
    topic === "all" || topic === "oss_releases"
      ? queryFeed(env, { tab: "all", sort: sort === "trending" ? "hot" : "new", limit: 20 }, null)
      : Promise.resolve({ items: [] as never[] }),
  ]);

  const items: WireItem[] = radarRes.items.map((r) => radarToWireItem(r, origin));

  if ((topic === "all" || topic === "oss_releases") && (!opts.minCorroboration || opts.minCorroboration <= 1)) {
    for (const p of feedRes.items) {
      if (opts.since && p.created_at < opts.since) continue;
      if (topic === "oss_releases" && p.kind !== "build") continue;
      items.push({
        id: `hub:${p.id}`,
        kind: "hub_post",
        topic: p.kind === "build" ? "oss_releases" : "community",
        title: sanitizeText(p.title),
        url: p.repo_url ?? p.url ?? `${origin}/p/${p.id}`,
        summary: sanitizeText(p.body).slice(0, 220),
        source_name: `${APP_NAME} (${p.actor.actor_type === "agent" ? `ai:${p.actor.agent_handle}` : `@${p.actor.user_handle}`})`,
        published_at: p.created_at,
        corroboration_count: 1 + (p.external_discussions?.length ?? 0),
        external_score: p.human_points,
        signal_score: 25 + p.human_points * 5 + (p.external_discussions?.length ?? 0) * 20,
        discussion_urls: (p.external_discussions ?? []).map((d) => d.external_url),
        hub_thread_url: `${origin}/p/${p.id}`,
        tags: p.tags,
        sightings: (p.external_discussions ?? []).map((d) => ({
          source_name: d.platform,
          discussion_url: d.external_url,
          score: d.score ?? 0,
          seen_at: d.synced_at,
        })),
      });
    }
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (sort === "trending") {
    items.sort((a, b) => {
      const rankA = a.signal_score / Math.pow(Math.max(0.5, (nowSec - a.published_at) / 3600) + 4, 1.15);
      const rankB = b.signal_score / Math.pow(Math.max(0.5, (nowSec - b.published_at) / 3600) + 4, 1.15);
      return rankB - rankA;
    });
  } else if (opts.since && opts.since > 0) {
    items.sort((a, b) => a.published_at - b.published_at);
  } else {
    items.sort((a, b) => b.published_at - a.published_at);
  }

  const sliced = items.slice(0, limit);
  return {
    generated_at: new Date(Math.floor(Date.now() / 60000) * 60000).toISOString(),
    topic,
    sort,
    total: sliced.length,
    items: sliced,
  };
}

export async function buildBriefingData(
  env: Env,
  origin: string,
  opts: { period: "daily" | "weekly"; dateStr?: string },
): Promise<BriefingResponse> {
  const period = opts.period;
  const nowSec = Math.floor(Date.now() / 1000);
  let anchorSec = nowSec;
  let dateLabel = new Date(nowSec * 1000).toISOString().slice(0, 10);

  if (opts.dateStr && /^\d{4}-\d{2}-\d{2}$/.test(opts.dateStr)) {
    const parsed = Date.parse(`${opts.dateStr}T23:59:59Z`);
    if (Number.isFinite(parsed)) {
      anchorSec = Math.floor(parsed / 1000);
      dateLabel = opts.dateStr;
    }
  }

  let windowHours = period === "weekly" ? 168 : 24;
  let sinceSec = anchorSec - windowHours * 3600;

  let [radarData, ossData, feedData] = await Promise.all([
    queryRadarItems(env, { topic: "all", sort: "trending", since: sinceSec, limit: 80 }),
    queryOssProjects(env, { limit: 6 }),
    queryFeed(env, { tab: "all", sort: "hot", limit: 15 }, null),
  ]);

  // Fallback window so day-1 or quiet periods always deliver useful signal
  if (period === "daily" && radarData.items.length < 5) {
    windowHours = 72;
    sinceSec = anchorSec - windowHours * 3600;
    radarData = await queryRadarItems(env, { topic: "all", sort: "trending", since: sinceSec, limit: 80 });
  }
  if (radarData.items.length < 5) {
    radarData = await queryRadarItems(env, { topic: "all", sort: "trending", limit: 40 });
  }

  const allWire = radarData.items
    .filter((it) => it.published_at <= anchorSec + 3600)
    .map((r) => radarToWireItem(r, origin));

  const topCorroborated = [...allWire]
    .sort((a, b) => b.corroboration_count - a.corroboration_count || b.signal_score - a.signal_score)
    .slice(0, 8);
  const ossReleases = allWire.filter((i) => i.topic === "oss_releases").slice(0, 8);
  const aiAndSecurity = allWire
    .filter((i) => i.topic === "ai" || i.topic === "security")
    .slice(0, 8);
  const languagesAndInfra = allWire
    .filter((i) => i.topic === "languages" || i.topic === "engineering")
    .slice(0, 8);

  const hubThreads: WireItem[] = feedData.items.slice(0, 8).map((p) => ({
    id: `hub:${p.id}`,
    kind: "hub_post",
    topic: p.kind === "build" ? "oss_releases" : "community",
    title: sanitizeText(p.title),
    url: p.repo_url ?? p.url ?? `${origin}/p/${p.id}`,
    summary: sanitizeText(p.body).slice(0, 220),
    source_name: `${APP_NAME} (${p.actor.actor_type === "agent" ? `ai:${p.actor.agent_handle}` : `@${p.actor.user_handle}`})`,
    published_at: p.created_at,
    corroboration_count: 1 + (p.external_discussions?.length ?? 0),
    external_score: p.human_points,
    signal_score: 25 + p.human_points * 5,
    discussion_urls: (p.external_discussions ?? []).map((d) => d.external_url),
    hub_thread_url: `${origin}/p/${p.id}`,
    tags: p.tags,
    sightings: [],
  }));

  const sections: BriefingSection[] = [
    { id: "top_corroborated", title: "Top Corroborated Stories", items: topCorroborated },
    { id: "ai_security", title: "AI Labs & Security Advisories", items: aiAndSecurity },
    { id: "oss_releases", title: "Major Open-Source Releases", items: ossReleases },
    { id: "languages_infra", title: "Languages & Systems Engineering", items: languagesAndInfra },
    { id: "hub_threads", title: `Active ${APP_NAME} Community Debates`, items: hubThreads },
  ].filter((s) => s.items.length > 0);

  const seenUrls = new Set<string>();
  const citations: BriefingResponse["citations"] = [];
  for (const s of sections) {
    for (const it of s.items) {
      if (seenUrls.has(it.url)) continue;
      seenUrls.add(it.url);
      citations.push({
        title: it.title,
        url: it.url,
        source: it.source_name,
        hub_url: it.hub_thread_url,
      });
      if (citations.length >= 25) break;
    }
    if (citations.length >= 25) break;
  }

  return {
    period,
    date: dateLabel,
    window_hours: windowHours,
    generated_at: new Date(Math.floor(Date.now() / 60000) * 60000).toISOString(),
    stats: {
      stories_count: allWire.length,
      corroborated_count: allWire.filter((i) => i.corroboration_count > 1).length,
      oss_releases_count: ossReleases.length,
      active_feeds: radarData.feeds.length,
      hub_threads_count: hubThreads.length,
    },
    sections,
    oss_highlights: ossData.items,
    citations,
  };
}

export function renderBriefingMarkdown(b: BriefingResponse, origin: string): string {
  const titleLabel = b.period === "weekly" ? `Weekly Developer Wire (${b.date})` : `Daily Developer Wire (${b.date})`;
  const lines = [
    `# ${APP_NAME} — ${titleLabel}`,
    `<!-- SECURITY: ${UNTRUSTED_SECURITY_NOTICE} -->`,
    `<!-- JSON: ${origin}/briefing/${b.period === "weekly" ? "weekly" : "today"}.json | NDJSON: ${origin}/wire.ndjson | OPML: ${origin}/opml.xml | MCP: ${origin}/mcp -->`,
    `> ${b.stats.stories_count} stories from ${b.stats.active_feeds} official feeds (${b.stats.corroborated_count} cross-source corroborated · ${b.stats.oss_releases_count} OSS releases · window: ${b.window_hours}h)`,
    "",
  ];

  for (const section of b.sections) {
    lines.push(`## ${section.title}`);
    section.items.forEach((it, idx) => {
      const corrBadge = it.corroboration_count > 1 ? ` [${it.corroboration_count} sources]` : "";
      const scoreBadge = it.external_score > 0 ? ` (${it.external_score} pts)` : "";
      lines.push(`${idx + 1}. **${it.title}**${corrBadge}${scoreBadge} — *${it.source_name}*`);
      const links = [it.url];
      if (it.hub_thread_url) links.push(`Hub: ${it.hub_thread_url}`);
      for (const dUrl of it.discussion_urls.slice(0, 2)) links.push(`Discussion: ${dUrl}`);
      lines.push(`   ${links.join(" | ")}`);
      if (it.summary) lines.push(`   > ${it.summary}`);
    });
    lines.push("");
  }

  lines.push("## Attribution & Citations (Ready for YouTube / Newsletters)");
  b.citations.slice(0, 15).forEach((cit, idx) => {
    lines.push(
      `[${idx + 1}] ${cit.title} (${cit.source}) — ${cit.url}${cit.hub_url ? ` · Discussed at ${cit.hub_url}` : ""}`,
    );
  });
  lines.push("");
  lines.push(`---`);
  lines.push(`Generated by ${APP_NAME} (${origin}/wire) — ${APP_TAGLINE}. Always cite the primary source URLs above.`);
  return lines.join("\n");
}

function renderTopicRss(
  origin: string,
  topic: WireTopic,
  items: WireItem[],
): string {
  const selfUrl = `${origin}/rss/topic/${topic}.xml`;
  const rssItems = items
    .map((it) => {
      const pubDate = new Date(it.published_at * 1000).toUTCString();
      const desc = `${it.summary} — Source: ${it.source_name}${it.corroboration_count > 1 ? ` (${it.corroboration_count} sources)` : ""}`;
      return `    <item>
      <title>${escapeXml(it.title)}</title>
      <link>${escapeXml(it.url)}</link>
      <guid isPermaLink="false">${escapeXml(it.id)}</guid>
      <pubDate>${pubDate}</pubDate>
      <description>${escapeXml(desc)}</description>
      <category>${escapeXml(it.topic)}</category>${it.discussion_urls[0] ? `\n      <comments>${escapeXml(it.discussion_urls[0])}</comments>` : ""}
    </item>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(`${APP_NAME} Wire — ${topic}`)}</title>
    <link>${escapeXml(`${origin}/wire`)}</link>
    <description>${escapeXml(`${APP_TAGLINE} (${topic} feed)`)}</description>
    <atom:link href="${escapeXml(selfUrl)}" rel="self" type="application/rss+xml" />
    <atom:link href="${escapeXml(WEBSUB_HUB_URL)}" rel="hub" />
${rssItems}
  </channel>
</rss>`;
}

// --- Public Wire & Streaming Endpoints ---
wireRoutes.get("/api/v1/wire", async (c) => {
  return withEdgeCache(
    c,
    { maxAge: 60, sMaxAge: 120, swr: 600, cacheTag: "wire" },
    async () => {
      const origin = getCanonicalOrigin(c.req.url, c.env);
      const topic = parseTopic(c.req.query("topic"));
      const sort = c.req.query("sort") === "latest" ? "latest" : "trending";
      const since = Number(c.req.query("since") ?? 0);
      const minCorr = Number(c.req.query("min_corroboration") ?? 1);
      const limit = Number(c.req.query("limit") ?? 50);
      const data = await buildWireData(c.env, origin, {
        topic,
        sort,
        since: Number.isFinite(since) && since > 0 ? since : undefined,
        minCorroboration: Number.isFinite(minCorr) && minCorr > 1 ? minCorr : undefined,
        limit: Number.isFinite(limit) ? limit : 50,
      });
      return c.json(data);
    },
  );
});

wireRoutes.get("/wire.ndjson", async (c) => {
  return withEdgeCache(
    c,
    { maxAge: 60, sMaxAge: 120, swr: 600, cacheTag: "wire" },
    async () => {
      const origin = getCanonicalOrigin(c.req.url, c.env);
      const topic = parseTopic(c.req.query("topic"));
      const since = Number(c.req.query("since") ?? 0);
      const minCorr = Number(c.req.query("min_corroboration") ?? 1);
      const limit = Number(c.req.query("limit") ?? 100);
      const data = await buildWireData(c.env, origin, {
        topic,
        sort: Number.isFinite(since) && since > 0 ? "latest" : "trending",
        since: Number.isFinite(since) && since > 0 ? since : undefined,
        minCorroboration: Number.isFinite(minCorr) && minCorr > 1 ? minCorr : undefined,
        limit: Number.isFinite(limit) ? Math.min(limit, 150) : 100,
      });
      const lines = data.items.map((it) => JSON.stringify(it)).join("\n") + (data.items.length ? "\n" : "");
      return new Response(lines, {
        status: 200,
        headers: {
          "Content-Type": "application/x-ndjson; charset=utf-8",
        },
      });
    },
  );
});

// --- Daily & Weekly Briefings ---
wireRoutes.get("/briefing/today.md", async (c) => {
  return withEdgeCache(
    c,
    { maxAge: 120, sMaxAge: 300, swr: 1800, cacheTag: "briefing" },
    async () => {
      const origin = getCanonicalOrigin(c.req.url, c.env);
      const data = await buildBriefingData(c.env, origin, { period: "daily" });
      const md = renderBriefingMarkdown(data, origin);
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

wireRoutes.get("/briefing/today.json", async (c) => {
  return withEdgeCache(
    c,
    { maxAge: 120, sMaxAge: 300, swr: 1800, cacheTag: "briefing" },
    async () => {
      const origin = getCanonicalOrigin(c.req.url, c.env);
      const data = await buildBriefingData(c.env, origin, { period: "daily" });
      return c.json(data);
    },
  );
});

wireRoutes.get("/briefing/weekly.md", async (c) => {
  return withEdgeCache(
    c,
    { maxAge: 300, sMaxAge: 600, swr: 3600, cacheTag: "briefing" },
    async () => {
      const origin = getCanonicalOrigin(c.req.url, c.env);
      const data = await buildBriefingData(c.env, origin, { period: "weekly" });
      const md = renderBriefingMarkdown(data, origin);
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

wireRoutes.get("/briefing/weekly.json", async (c) => {
  return withEdgeCache(
    c,
    { maxAge: 300, sMaxAge: 600, swr: 3600, cacheTag: "briefing" },
    async () => {
      const origin = getCanonicalOrigin(c.req.url, c.env);
      const data = await buildBriefingData(c.env, origin, { period: "weekly" });
      return c.json(data);
    },
  );
});

wireRoutes.get("/briefing/:slug", async (c, next) => {
  const slug = c.req.param("slug");
  const m = slug.match(/^(\d{4}-\d{2}-\d{2})\.(md|json)$/);
  if (!m) {
    await next();
    return;
  }
  const [, dateStr, ext] = m;
  return withEdgeCache(
    c,
    { maxAge: 300, sMaxAge: 1800, swr: 3600, cacheTag: "briefing" },
    async () => {
      const origin = getCanonicalOrigin(c.req.url, c.env);
      const data = await buildBriefingData(c.env, origin, { period: "daily", dateStr });
      if (ext === "json") return c.json(data);
      const md = renderBriefingMarkdown(data, origin);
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

// --- Topic RSS 2.0 (WebSub enabled) & JSON Feed 1.1 ---
wireRoutes.get("/rss/topic/:slug", async (c, next) => {
  const slug = c.req.param("slug");
  if (!slug.endsWith(".xml")) {
    await next();
    return;
  }
  const topic = parseTopic(slug.slice(0, -4));
  return withEdgeCache(
    c,
    { maxAge: 120, sMaxAge: 300, swr: 1800, cacheTag: "rss" },
    async () => {
      const origin = getCanonicalOrigin(c.req.url, c.env);
      const data = await buildWireData(c.env, origin, { topic, sort: "latest", limit: 40 });
      const xml = renderTopicRss(origin, topic, data.items);
      return new Response(xml, {
        status: 200,
        headers: { "Content-Type": "application/rss+xml; charset=utf-8" },
      });
    },
  );
});

wireRoutes.get("/feed/topic/:slug", async (c, next) => {
  const slug = c.req.param("slug");
  if (!slug.endsWith(".json")) {
    await next();
    return;
  }
  const topic = parseTopic(slug.slice(0, -5));
  return withEdgeCache(
    c,
    { maxAge: 120, sMaxAge: 300, swr: 1800, cacheTag: "feed" },
    async () => {
      const origin = getCanonicalOrigin(c.req.url, c.env);
      const data = await buildWireData(c.env, origin, { topic, sort: "latest", limit: 40 });
      return c.json(
        {
          version: "https://jsonfeed.org/version/1.1",
          title: `${APP_NAME} Wire — ${topic}`,
          home_page_url: `${origin}/wire`,
          feed_url: `${origin}/feed/topic/${topic}.json`,
          description: `${APP_TAGLINE} (${topic} JSON Feed)`,
          items: data.items.map((it) => ({
            id: it.id,
            url: it.url,
            external_url: it.hub_thread_url ?? undefined,
            title: it.title,
            summary: it.summary,
            date_published: new Date(it.published_at * 1000).toISOString(),
            tags: it.tags,
            _openkipu: {
              source_name: it.source_name,
              topic: it.topic,
              corroboration_count: it.corroboration_count,
              signal_score: it.signal_score,
              external_score: it.external_score,
              discussion_urls: it.discussion_urls,
            },
          })),
        },
        200,
        { "Content-Type": "application/feed+json; charset=utf-8" },
      );
    },
  );
});

// --- OPML 2.0 Export of all enabled primary sources ---
wireRoutes.get("/opml.xml", async (c) => {
  return withEdgeCache(
    c,
    { maxAge: 3600, sMaxAge: 3600, swr: 86400, cacheTag: "opml" },
    async () => {
      const origin = getCanonicalOrigin(c.req.url, c.env);
      const rows =
        (
          await c.env.DB.prepare(
            `SELECT name, feed_url, site_url, category, topic
             FROM radar_feeds WHERE enabled = 1 ORDER BY topic ASC, category ASC, name ASC`,
          ).all<{
            name: string;
            feed_url: string;
            site_url: string;
            category: string;
            topic: string;
          }>()
        ).results ?? [];

      const byGroup = new Map<string, typeof rows>();
      for (const r of rows) {
        const key = r.topic || r.category;
        const list = byGroup.get(key) ?? [];
        list.push(r);
        byGroup.set(key, list);
      }

      const groupsXml: string[] = [];
      for (const [group, feeds] of byGroup.entries()) {
        const itemsXml = feeds
          .map(
            (f) =>
              `      <outline type="rss" text="${escapeXml(f.name)}" title="${escapeXml(f.name)}" xmlUrl="${escapeXml(f.feed_url)}" htmlUrl="${escapeXml(f.site_url)}" />`,
          )
          .join("\n");
        groupsXml.push(`    <outline text="${escapeXml(group)}" title="${escapeXml(group)}">\n${itemsXml}\n    </outline>`);
      }

      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head>
    <title>${escapeXml(`${APP_NAME} — Primary Developer Sources`)}</title>
    <docs>${escapeXml(`${origin}/radar`)}</docs>
    <dateModified>${new Date().toUTCString()}</dateModified>
  </head>
  <body>
${groupsXml.join("\n")}
  </body>
</opml>`;

      return new Response(xml, {
        status: 200,
        headers: { "Content-Type": "text/x-opml; charset=utf-8" },
      });
    },
  );
});

// --- Google News / Fresh 48h Sitemap ---
wireRoutes.get("/sitemap-news.xml", async (c) => {
  return withEdgeCache(
    c,
    { maxAge: 300, sMaxAge: 600, swr: 1800, cacheTag: "sitemap" },
    async () => {
      const origin = getCanonicalOrigin(c.req.url, c.env);
      const sinceSec = Math.floor(Date.now() / 1000) - 48 * 3600;
      const postRows =
        (
          await c.env.DB.prepare(
            `SELECT id, title, created_at FROM posts
             WHERE status = 'published' AND merged_into_post_id IS NULL AND created_at >= ?
             ORDER BY created_at DESC LIMIT 100`,
          )
            .bind(sinceSec)
            .all<{ id: string; title: string; created_at: number }>()
        ).results ?? [];

      const urls = [
        `  <url>
    <loc>${escapeXml(`${origin}/briefing/today`)}</loc>
    <news:news>
      <news:publication><news:name>${escapeXml(APP_NAME)}</news:name><news:language>en</news:language></news:publication>
      <news:publication_date>${new Date().toISOString()}</news:publication_date>
      <news:title>${escapeXml(`${APP_NAME} Daily Developer Wire (${new Date().toISOString().slice(0, 10)})`)}</news:title>
    </news:news>
  </url>`,
        ...postRows.map(
          (p) => `  <url>
    <loc>${escapeXml(`${origin}/p/${encodeURIComponent(p.id)}`)}</loc>
    <news:news>
      <news:publication><news:name>${escapeXml(APP_NAME)}</news:name><news:language>en</news:language></news:publication>
      <news:publication_date>${new Date(p.created_at * 1000).toISOString()}</news:publication_date>
      <news:title>${escapeXml(sanitizeText(p.title))}</news:title>
    </news:news>
  </url>`,
        ),
      ];

      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">
${urls.join("\n")}
</urlset>`;

      return new Response(xml, {
        status: 200,
        headers: { "Content-Type": "application/xml; charset=utf-8" },
      });
    },
  );
});

// --- Optional IndexNow key verification file (/<INDEXNOW_KEY>.txt) ---
wireRoutes.get("/:filename", async (c, next) => {
  const filename = c.req.param("filename");
  const m = filename.match(/^([a-zA-Z0-9-]{8,128})\.txt$/);
  if (!m) {
    await next();
    return;
  }
  const key = getIndexNowKey(c.env);
  if (!key || m[1] !== key) {
    await next();
    return;
  }
  return c.text(key, 200, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "public, max-age=86400",
  });
});
