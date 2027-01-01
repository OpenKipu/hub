import type { RadarCategory } from "../../shared/types.ts";
import { randomId } from "./crypto.ts";
import { syncStaleOssProjects } from "./oss.ts";
import { sanitizeText } from "./sanitize.ts";
import { hashNormalizedUrl, parseGitHubRepoUrl } from "./urls.ts";

const USER_AGENT = "OpenKipuBot/1.0 (+https://openkipu.dev)";

export interface ParsedFeedEntry {
  title: string;
  url: string;
  summary: string;
  publishedAt: number;
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, "&");
}

function stripTagsAndTruncate(raw: string, maxLen: number): string {
  const unwrapped = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  const stripped = unwrapped.replace(/<\/?[a-zA-Z][^>]*>/g, " ");
  const decoded = decodeXmlEntities(stripped);
  const plain = sanitizeText(decoded.replace(/\s+/g, " "));
  if (plain.length <= maxLen) return plain;
  return `${plain.slice(0, maxLen - 1).trimEnd()}…`;
}

function extractTag(block: string, tag: string): string | null {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i");
  const m = block.match(re);
  return m ? m[1] : null;
}

export function parseFeedXml(xml: string, fallbackSiteUrl: string): ParsedFeedEntry[] {
  const nowSec = Math.floor(Date.now() / 1000);
  const entries: ParsedFeedEntry[] = [];

  // RSS 2.0 <item>
  const rssItems = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) ?? [];
  if (rssItems.length > 0) {
    for (const item of rssItems.slice(0, 15)) {
      const rawTitle = extractTag(item, "title");
      const rawLink = extractTag(item, "link") ?? extractTag(item, "guid");
      const rawDesc = extractTag(item, "description") ?? extractTag(item, "content:encoded") ?? "";
      const rawDate = extractTag(item, "pubDate") ?? extractTag(item, "dc:date");
      const title = rawTitle ? stripTagsAndTruncate(rawTitle, 180) : "";
      let link = rawLink ? decodeXmlEntities(rawLink).trim() : fallbackSiteUrl;
      if (!/^https?:\/\//i.test(link)) {
        try {
          link = new URL(link, fallbackSiteUrl).toString();
        } catch {
          continue;
        }
      }
      if (!title) continue;
      const parsedTs = rawDate ? Math.floor(Date.parse(decodeXmlEntities(rawDate).trim()) / 1000) : NaN;
      entries.push({
        title,
        url: link,
        summary: stripTagsAndTruncate(rawDesc, 220),
        publishedAt: Number.isFinite(parsedTs) ? parsedTs : nowSec,
      });
    }
    return entries;
  }

  // Atom 1.0 <entry> (including GitHub releases.atom)
  const atomEntries = xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) ?? [];
  for (const entry of atomEntries.slice(0, 15)) {
    const rawTitle = extractTag(entry, "title");
    const altLink =
      entry.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["'][^>]*\/?>/i) ??
      entry.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
    const rawContent = extractTag(entry, "summary") ?? extractTag(entry, "content") ?? "";
    const rawDate = extractTag(entry, "published") ?? extractTag(entry, "updated");
    const title = rawTitle ? stripTagsAndTruncate(rawTitle, 180) : "";
    let link = altLink ? decodeXmlEntities(altLink[1]).trim() : fallbackSiteUrl;
    if (!/^https?:\/\//i.test(link)) {
      try {
        link = new URL(link, fallbackSiteUrl).toString();
      } catch {
        continue;
      }
    }
    if (!title) continue;
    const parsedTs = rawDate ? Math.floor(Date.parse(decodeXmlEntities(rawDate).trim()) / 1000) : NaN;
    entries.push({
      title,
      url: link,
      summary: stripTagsAndTruncate(rawContent, 220),
      publishedAt: Number.isFinite(parsedTs) ? parsedTs : nowSec,
    });
  }

  return entries;
}

export async function pollDueRadarFeeds(
  env: Env,
  maxFeeds = 6,
): Promise<{ polled: number; inserted: number; skipped304: number }> {
  const nowSec = Math.floor(Date.now() / 1000);
  const due = await env.DB.prepare(
    `SELECT id, name, feed_url, site_url, category, poll_interval_sec, last_etag, last_modified
     FROM radar_feeds
     WHERE enabled = 1 AND next_poll_at <= ?
     ORDER BY next_poll_at ASC
     LIMIT ?`,
  )
    .bind(nowSec, maxFeeds)
    .all<{
      id: string;
      name: string;
      feed_url: string;
      site_url: string;
      category: RadarCategory;
      poll_interval_sec: number;
      last_etag: string | null;
      last_modified: string | null;
    }>();

  let polled = 0;
  let inserted = 0;
  let skipped304 = 0;

  for (const feed of due.results ?? []) {
    polled += 1;
    const headers: Record<string, string> = { "User-Agent": USER_AGENT };
    if (feed.last_etag) headers["If-None-Match"] = feed.last_etag;
    if (feed.last_modified) headers["If-Modified-Since"] = feed.last_modified;

    try {
      const res = await fetch(feed.feed_url, {
        headers,
        signal: AbortSignal.timeout(6000),
      });

      const nextPoll = nowSec + Math.max(feed.poll_interval_sec, 1800);
      if (res.status === 304) {
        skipped304 += 1;
        await env.DB.prepare(
          `UPDATE radar_feeds SET last_polled_at = ?, next_poll_at = ?, last_error = NULL WHERE id = ?`,
        )
          .bind(nowSec, nextPoll, feed.id)
          .run();
        continue;
      }

      if (!res.ok) {
        await env.DB.prepare(
          `UPDATE radar_feeds SET last_polled_at = ?, next_poll_at = ?, last_error = ? WHERE id = ?`,
        )
          .bind(nowSec, nextPoll, `HTTP ${res.status}`, feed.id)
          .run();
        continue;
      }

      const xml = await res.text();
      const entries = parseFeedXml(xml, feed.site_url);
      const stmts: D1PreparedStatement[] = [];
      for (const e of entries) {
        try {
          const { normalized, hash } = await hashNormalizedUrl(e.url);
          const id = randomId("rad", 6);
          stmts.push(
            env.DB.prepare(
              `INSERT OR IGNORE INTO radar_items (
                 id, feed_id, title, url, normalized_url, normalized_url_hash,
                 source_name, category, summary, tags, published_at, created_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            ).bind(
              id,
              feed.id,
              e.title,
              e.url,
              normalized,
              hash,
              feed.name,
              feed.category,
              e.summary,
              JSON.stringify([feed.category]),
              e.publishedAt,
              nowSec,
            ),
          );
        } catch {
          // skip malformed entry URL
        }
      }

      if (stmts.length > 0) {
        const results = await env.DB.batch(stmts);
        for (const r of results) {
          inserted += r.meta?.changes ?? 0;
        }
      }

      await env.DB.prepare(
        `UPDATE radar_feeds SET
           last_etag = ?,
           last_modified = ?,
           last_polled_at = ?,
           next_poll_at = ?,
           last_error = NULL
         WHERE id = ?`,
      )
        .bind(
          res.headers.get("ETag") ?? feed.last_etag,
          res.headers.get("Last-Modified") ?? feed.last_modified,
          nowSec,
          nextPoll,
          feed.id,
        )
        .run();
    } catch (err) {
      const msg = err instanceof Error ? err.message.slice(0, 120) : "fetch failed";
      await env.DB.prepare(
        `UPDATE radar_feeds SET last_polled_at = ?, next_poll_at = ?, last_error = ? WHERE id = ?`,
      )
        .bind(nowSec, nowSec + 3600, msg, feed.id)
        .run();
    }
  }

  console.log(JSON.stringify({ event: "radar_poll", polled, inserted, skipped304 }));
  return { polled, inserted, skipped304 };
}

export async function syncExternalDiscussionsForPost(
  env: Env,
  postId: string,
  url: string | null,
  repoUrl: string | null,
): Promise<number> {
  const nowSec = Math.floor(Date.now() / 1000);
  let linked = 0;

  const targetUrl = url ?? repoUrl;
  if (targetUrl) {
    try {
      const { normalized } = await hashNormalizedUrl(targetUrl);
      const hnRes = await fetch(
        `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(normalized)}&restrictSearchableAttributes=url&tags=story&hitsPerPage=3`,
        { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(4000) },
      );
      if (hnRes.ok) {
        const hn = (await hnRes.json()) as {
          hits?: Array<{
            objectID: string;
            url?: string;
            title?: string;
            points?: number;
            num_comments?: number;
          }>;
        };
        for (const hit of hn.hits ?? []) {
          if (!hit.url) continue;
          try {
            const { normalized: hitNorm } = await hashNormalizedUrl(hit.url);
            if (hitNorm.toLowerCase() === normalized.toLowerCase()) {
              const extUrl = `https://news.ycombinator.com/item?id=${encodeURIComponent(hit.objectID)}`;
              await env.DB.prepare(
                `INSERT INTO external_discussions (
                   id, post_id, platform, external_id, external_url, title, score, comments_count, synced_at
                 ) VALUES (?, ?, 'hackernews', ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(post_id, platform, external_id) DO UPDATE SET
                   score = excluded.score,
                   comments_count = excluded.comments_count,
                   synced_at = excluded.synced_at`,
              )
                .bind(
                  randomId("ext", 5),
                  postId,
                  hit.objectID,
                  extUrl,
                  (hit.title ?? "").slice(0, 180),
                  hit.points ?? null,
                  hit.num_comments ?? null,
                  nowSec,
                )
                .run();
              linked += 1;
            }
          } catch {
            // ignore bad hit URL
          }
        }
      }
    } catch {
      // ignore network error
    }
  }

  const ghRepo = parseGitHubRepoUrl(repoUrl ?? url);
  if (ghRepo) {
    await env.DB.prepare(
      `INSERT OR IGNORE INTO external_discussions (
         id, post_id, platform, external_id, external_url, title, score, comments_count, synced_at
       ) VALUES (?, ?, 'github', ?, ?, ?, NULL, NULL, ?)`,
    )
      .bind(
        randomId("ext", 5),
        postId,
        `${ghRepo.fullName}:releases`,
        `https://github.com/${ghRepo.fullName}/releases`,
        `${ghRepo.fullName} Releases`,
        nowSec,
      )
      .run();
    linked += 1;
  }

  return linked;
}

const RADAR_LEASE_SEC = 30 * 60;
let lastRadarCheckMs = 0;

export async function maybeRunOpportunisticRadarSync(env: Env): Promise<boolean> {
  const nowMs = Date.now();
  if (nowMs - lastRadarCheckMs < 10 * 60 * 1000) return false;
  lastRadarCheckMs = nowMs;

  const nowSec = Math.floor(nowMs / 1000);
  const nextLease = nowSec + RADAR_LEASE_SEC;
  const lease = await env.DB.prepare(
    `INSERT INTO rate_limits (key, count, reset_at)
     VALUES ('__sys_radar_lease', 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN reset_at <= ? THEN 1 ELSE count + 1 END,
       reset_at = CASE WHEN reset_at <= ? THEN ? ELSE reset_at END
     RETURNING count`,
  )
    .bind(nextLease, nowSec, nowSec, nextLease)
    .first<{ count: number }>();

  if ((lease?.count ?? 0) !== 1) return false;

  await pollDueRadarFeeds(env, 6);
  await syncStaleOssProjects(env, 2);
  return true;
}
