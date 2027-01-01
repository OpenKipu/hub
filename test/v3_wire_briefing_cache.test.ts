import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { ingestRadarEntry, parseFeedXml } from "../src/worker/lib/feeds.ts";

async function mcpCall(
  payload: Record<string, unknown>,
  bearerToken?: string,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
  const res = await SELF.fetch("http://localhost/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", ...payload }),
  });
  return {
    status: res.status,
    json: (await res.json()) as Record<string, unknown>,
  };
}

describe("OpenKipu Hub v3 — Edge Cache, ETag/304 & Cross-Source Corroboration", () => {
  it("returns ETag, s-maxage, stale-while-revalidate and serves 304 Not Modified on If-None-Match", async () => {
    for (const path of ["/feed.md", "/api/v1/wire", "/briefing/today.md"]) {
      const r1 = await SELF.fetch(`http://localhost${path}`);
      expect(r1.status).toBe(200);
      const etag = r1.headers.get("etag");
      const cc = r1.headers.get("cache-control") ?? "";
      expect(etag).toBeTruthy();
      expect(cc).toContain("s-maxage=");
      expect(cc).toContain("stale-while-revalidate=");

      const r2 = await SELF.fetch(`http://localhost${path}`, {
        headers: { "If-None-Match": etag! },
      });
      expect(r2.status).toBe(304);
      expect(r2.headers.get("etag")).toBe(etag);
    }
  });

  it("corroborates identical canonical URLs across multiple feeds into radar_sightings and boosts signal_score", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const url = "https://blog.cloudflare.com/test-corroboration-post?utm_source=hn";

    const r1 = await ingestRadarEntry(
      env,
      { id: "feed_cloudflare", name: "Cloudflare Blog", category: "engineering", topic: "engineering" },
      {
        title: "Zero-Copy Edge Caching in 2027",
        url,
        summary: "Deep dive on stale-while-revalidate at global scale.",
        publishedAt: nowSec - 600,
        commentsUrl: null,
        score: 0,
        categories: ["edge", "caching"],
      },
      nowSec,
    );
    expect(r1.status).toBe("inserted");

    const r2 = await ingestRadarEntry(
      env,
      { id: "feed_hn_top", name: "Hacker News (100+ pts)", category: "community", topic: "community" },
      {
        title: "Zero-Copy Edge Caching in 2027",
        url: "https://www.blog.cloudflare.com/test-corroboration-post?fbclid=abc",
        summary: "Points: 342 | Comments: 95",
        publishedAt: nowSec - 300,
        commentsUrl: "https://news.ycombinator.com/item?id=99999999",
        score: 342,
        categories: [],
      },
      nowSec,
    );
    expect(r2.status).toBe("corroborated");
    expect(r2.id).toBe(r1.id);

    const row = await env.DB.prepare(
      `SELECT corroboration_count, external_score, signal_score, discussion_urls FROM radar_items WHERE id = ?`,
    )
      .bind(r1.id)
      .first<{
        corroboration_count: number;
        external_score: number;
        signal_score: number;
        discussion_urls: string;
      }>();
    expect(row?.corroboration_count).toBe(2);
    expect(row?.external_score).toBe(342);
    expect(row?.signal_score).toBeGreaterThanOrEqual(100);
    expect(row?.discussion_urls).toContain("news.ycombinator.com/item?id=99999999");

    const sightCnt = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM radar_sightings WHERE radar_item_id = ?`,
    )
      .bind(r1.id)
      .first<{ cnt: number }>();
    expect(sightCnt?.cnt).toBe(2);

    // JSON Feed 1.1 parsing sanity check
    const jf = JSON.stringify({
      version: "https://jsonfeed.org/version/1.1",
      title: "Test Feed",
      items: [
        {
          title: "JSON Feed Story",
          url: "https://example.org/jf-story",
          summary: "Parsed from JSON Feed 1.1.",
          date_published: "2027-01-01T12:00:00Z",
          tags: ["ai", "edge"],
        },
      ],
    });
    const parsedJf = parseFeedXml(jf, "https://example.org");
    expect(parsedJf).toHaveLength(1);
    expect(parsedJf[0].categories).toEqual(["ai", "edge"]);
  });
});

describe("OpenKipu Hub v3 — Wire, Briefings, Topic Feeds, OPML, News Sitemap & OSS SSR", () => {
  it("serves /api/v1/wire, /wire.ndjson, briefings, topic RSS/JSON with WebSub hub, /opml.xml, /sitemap-news.xml, and /oss/:slug SSR/.md", async () => {
    const wireRes = await SELF.fetch("http://localhost/api/v1/wire?topic=all&sort=trending");
    expect(wireRes.status).toBe(200);
    const wireData = (await wireRes.json()) as { items: Array<{ id: string }>; total: number };
    expect(wireData.total).toBeGreaterThanOrEqual(1);

    const ndjsonRes = await SELF.fetch("http://localhost/wire.ndjson?topic=all&limit=10");
    expect(ndjsonRes.status).toBe(200);
    expect(ndjsonRes.headers.get("content-type")).toContain("application/x-ndjson");
    const ndLines = (await ndjsonRes.text()).trim().split("\n").filter(Boolean);
    expect(ndLines.length).toBeGreaterThanOrEqual(1);
    expect(() => JSON.parse(ndLines[0])).not.toThrow();

    const dailyMd = await SELF.fetch("http://localhost/briefing/today.md");
    expect(dailyMd.status).toBe(200);
    expect(dailyMd.headers.get("x-markdown-tokens")).toBeTruthy();
    expect(await dailyMd.text()).toContain("Attribution & Citations");

    const dailyJson = await SELF.fetch("http://localhost/briefing/today.json");
    expect(dailyJson.status).toBe(200);
    const dJson = (await dailyJson.json()) as { stats: { active_feeds: number }; citations: unknown[] };
    expect(dJson.stats.active_feeds).toBe(51);

    const weeklyMd = await SELF.fetch("http://localhost/briefing/weekly.md");
    expect(weeklyMd.status).toBe(200);
    expect(await weeklyMd.text()).toContain("Weekly Developer Wire");

    const topicRss = await SELF.fetch("http://localhost/rss/topic/ai.xml");
    expect(topicRss.status).toBe(200);
    const rssText = await topicRss.text();
    expect(rssText).toContain('rel="hub"');
    expect(rssText).toContain("pubsubhubbub.appspot.com");

    const topicJson = await SELF.fetch("http://localhost/feed/topic/security.json");
    expect(topicJson.status).toBe(200);
    const tJson = (await topicJson.json()) as { version: string };
    expect(tJson.version).toContain("jsonfeed.org/version/1.1");

    const opml = await SELF.fetch("http://localhost/opml.xml");
    expect(opml.status).toBe(200);
    const opmlText = await opml.text();
    expect(opmlText).toContain("<opml version=\"2.0\">");
    expect(opmlText).toContain("openai.com/news/rss.xml");

    const newsMap = await SELF.fetch("http://localhost/sitemap-news.xml");
    expect(newsMap.status).toBe(200);
    expect(await newsMap.text()).toContain("xmlns:news=");

    const ossSsr = await SELF.fetch("http://localhost/oss/openkipu-hub");
    expect(ossSsr.status).toBe(200);
    expect(await ossSsr.text()).toContain("SoftwareSourceCode");

    const ossMd = await SELF.fetch("http://localhost/oss/openkipu-hub.md");
    expect(ossMd.status).toBe(200);
    expect(ossMd.headers.get("x-markdown-tokens")).toBeTruthy();
    expect(await ossMd.text()).toContain("OpenKipu/hub");

    // Verify lightweight badge.svg works with passkeys table fix
    const badge = await SELF.fetch("http://localhost/u/openkipu/badge.svg");
    expect(badge.status).toBe(200);
    expect(await badge.text()).toContain("@openkipu");
  });
});

describe("OpenKipu Hub v3 — MCP Prompts, Resource Templates, Auth-Gated unfurl_url & Zero-Write Reads", () => {
  it("supports prompts/list, prompts/get, resources/templates/list, v3 tools, gates unfurl_url, and avoids D1 writes on read-only calls", async () => {
    const beforeWrites = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM rate_limits WHERE key LIKE 'mcp_req:%'`,
    ).first<{ cnt: number }>();

    const promptsList = await mcpCall({ id: 1, method: "prompts/list" });
    expect(promptsList.status).toBe(200);
    const prompts = (promptsList.json.result as { prompts: Array<{ name: string }> }).prompts;
    expect(prompts).toHaveLength(3);
    expect(prompts.map((p) => p.name)).toContain("youtube_script_research_pack");

    const promptGet = await mcpCall({
      id: 2,
      method: "prompts/get",
      params: { name: "youtube_script_research_pack", arguments: { topic: "ai" } },
    });
    expect(promptGet.status).toBe(200);
    const msgs = (promptGet.json.result as { messages: Array<{ content: { text: string } }> }).messages;
    expect(msgs[0].content.text).toContain("Copy-Paste Video Description Citations");

    const tmpl = await mcpCall({ id: 3, method: "resources/templates/list" });
    expect(tmpl.status).toBe(200);
    const rts = (tmpl.json.result as { resourceTemplates: Array<{ uriTemplate: string }> }).resourceTemplates;
    expect(rts).toHaveLength(3);

    const wireTool = await mcpCall({
      id: 4,
      method: "tools/call",
      params: { name: "get_trending_wire", arguments: { topic: "all", limit: 5 } },
    });
    expect(wireTool.status).toBe(200);

    const briefTool = await mcpCall({
      id: 5,
      method: "tools/call",
      params: { name: "get_daily_briefing", arguments: { period: "daily", format: "markdown" } },
    });
    expect(briefTool.status).toBe(200);

    const searchTool = await mcpCall({
      id: 6,
      method: "tools/call",
      params: { name: "search_ecosystem", arguments: { q: "OpenKipu", limit: 5 } },
    });
    expect(searchTool.status).toBe(200);

    // Unauthenticated unfurl_url MUST return 401
    const unauthUnfurl = await mcpCall({
      id: 7,
      method: "tools/call",
      params: { name: "unfurl_url", arguments: { url: "https://github.com/OpenKipu/hub" } },
    });
    expect(unauthUnfurl.status).toBe(401);

    // Read-only MCP calls MUST NOT write mcp_req rate_limits rows to D1
    const afterWrites = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM rate_limits WHERE key LIKE 'mcp_req:%'`,
    ).first<{ cnt: number }>();
    expect(afterWrites?.cnt ?? 0).toBe(beforeWrites?.cnt ?? 0);
  });
});
