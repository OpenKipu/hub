import type { RadarCategory } from "../../shared/types.ts";
import { randomId } from "./crypto.ts";
import { syncStaleOssProjects } from "./oss.ts";
import { sanitizeText } from "./sanitize.ts";
import { readResponseTextCapped, safeFetchFollowingRedirects } from "./ssrf.ts";
import { hashNormalizedUrl, parseGitHubRepoUrl } from "./urls.ts";

const USER_AGENT = "OpenKipuBot/1.0 (+https://openkipu.dev)";

export interface ParsedFeedEntry {
  title: string;
  url: string;
  summary: string;
  publishedAt: number;
  commentsUrl: string | null;
  score: number;
  categories: string[];
}

export interface RadarFeedRecord {
  id: string;
  name: string;
  feed_url: string;
  site_url: string;
  category: RadarCategory;
  topic: string;
  poll_interval_sec: number;
  last_etag: string | null;
  last_modified: string | null;
}

export function computeRadarSignalScore(input: {
  corroborationCount: number;
  externalScore: number;
  isOfficial: boolean;
  promoted: boolean;
}): number {
  const corr = Math.max(1, input.corroborationCount) * 30;
  const ext = Math.min(
    40,
    Math.round(Math.log2(1 + Math.max(0, input.externalScore)) * 5),
  );
  return corr + ext + (input.isOfficial ? 10 : 0) + (input.promoted ? 25 : 0);
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const cp = parseInt(hex, 16);
      if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
        return "";
      }
      return String.fromCodePoint(cp);
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const cp = parseInt(dec, 10);
      if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
        return "";
      }
      return String.fromCodePoint(cp);
    })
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

function extractCategories(block: string): string[] {
  const out: string[] = [];
  const matches = block.matchAll(/<category[^>]*term=["']([^"']+)["'][^>]*\/?>|<category[^>]*>([\s\S]*?)<\/category>/gi);
  for (const m of matches) {
    const raw = (m[1] ?? m[2] ?? "").trim();
    const clean = stripTagsAndTruncate(raw, 28)
      .toLowerCase()
      .replace(/[^a-z0-9._+-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (clean && !out.includes(clean)) {
      out.push(clean);
      if (out.length >= 4) break;
    }
  }
  return out;
}

function extractHnScore(rawDesc: string): number {
  const m = rawDesc.match(/Points:\s*(\d+)/i);
  if (!m) return 0;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function parseFeedXml(raw: string, fallbackSiteUrl: string): ParsedFeedEntry[] {
  const nowSec = Math.floor(Date.now() / 1000);
  const entries: ParsedFeedEntry[] = [];

  // JSON Feed 1.1 support
  const trimmed = raw.trimStart();
  if (trimmed.startsWith("{")) {
    try {
      const jf = JSON.parse(trimmed) as {
        items?: Array<{
          title?: string;
          url?: string;
          external_url?: string;
          summary?: string;
          content_text?: string;
          content_html?: string;
          date_published?: string;
          date_modified?: string;
          tags?: string[];
        }>;
      };
      if (Array.isArray(jf.items)) {
        for (const it of jf.items.slice(0, 15)) {
          const title = it.title ? stripTagsAndTruncate(it.title, 180) : "";
          const linkRaw = it.url ?? it.external_url ?? fallbackSiteUrl;
          let link = linkRaw.trim();
          try {
            const resolved = new URL(link, fallbackSiteUrl);
            if (resolved.protocol !== "http:" && resolved.protocol !== "https:") continue;
            link = resolved.toString();
          } catch {
            continue;
          }
          if (!title) continue;
          const dateStr = it.date_published ?? it.date_modified;
          const parsedTs = dateStr ? Math.floor(Date.parse(dateStr) / 1000) : NaN;
          const summaryRaw = it.summary ?? it.content_text ?? it.content_html ?? "";
          const categories = Array.isArray(it.tags)
            ? it.tags
                .slice(0, 4)
                .map((t) => String(t).toLowerCase().replace(/[^a-z0-9._+-]+/g, "-").replace(/^-+|-+$/g, ""))
                .filter(Boolean)
            : [];
          entries.push({
            title,
            url: link,
            summary: stripTagsAndTruncate(summaryRaw, 220),
            publishedAt: Number.isFinite(parsedTs) ? parsedTs : nowSec,
            commentsUrl: it.external_url && it.url && it.external_url !== it.url ? it.url : null,
            score: extractHnScore(summaryRaw),
            categories,
          });
        }
        return entries;
      }
    } catch {
      // fall through to XML parsing
    }
  }

  // RSS 2.0 <item>
  const rssItems = raw.match(/<item[\s>][\s\S]*?<\/item>/gi) ?? [];
  if (rssItems.length > 0) {
    for (const item of rssItems.slice(0, 15)) {
      const rawTitle = extractTag(item, "title");
      const rawLink = extractTag(item, "link") ?? extractTag(item, "guid");
      const rawDesc = extractTag(item, "description") ?? extractTag(item, "content:encoded") ?? "";
      const rawDate = extractTag(item, "pubDate") ?? extractTag(item, "dc:date");
      const rawComments = extractTag(item, "comments");
      const title = rawTitle ? stripTagsAndTruncate(rawTitle, 180) : "";
      let link = rawLink ? decodeXmlEntities(rawLink).trim() : fallbackSiteUrl;
      try {
        const resolved = new URL(link, fallbackSiteUrl);
        if (resolved.protocol !== "http:" && resolved.protocol !== "https:") continue;
        link = resolved.toString();
      } catch {
        continue;
      }
      if (!title) continue;
      let commentsUrl: string | null = null;
      if (rawComments) {
        const dec = decodeXmlEntities(rawComments).trim();
        if (/^https?:\/\//i.test(dec)) commentsUrl = dec;
      }
      const parsedTs = rawDate ? Math.floor(Date.parse(decodeXmlEntities(rawDate).trim()) / 1000) : NaN;
      entries.push({
        title,
        url: link,
        summary: stripTagsAndTruncate(rawDesc, 220),
        publishedAt: Number.isFinite(parsedTs) ? parsedTs : nowSec,
        commentsUrl,
        score: extractHnScore(rawDesc),
        categories: extractCategories(item),
      });
    }
    return entries;
  }

  // Atom 1.0 <entry> (including GitHub releases.atom)
  const atomEntries = raw.match(/<entry[\s>][\s\S]*?<\/entry>/gi) ?? [];
  for (const entry of atomEntries.slice(0, 15)) {
    const rawTitle = extractTag(entry, "title");
    const altLink =
      entry.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["'][^>]*\/?>/i) ??
      entry.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
    const rawContent = extractTag(entry, "summary") ?? extractTag(entry, "content") ?? "";
    const rawDate = extractTag(entry, "published") ?? extractTag(entry, "updated");
    const title = rawTitle ? stripTagsAndTruncate(rawTitle, 180) : "";
    let link = altLink ? decodeXmlEntities(altLink[1]).trim() : fallbackSiteUrl;
    try {
      const resolved = new URL(link, fallbackSiteUrl);
      if (resolved.protocol !== "http:" && resolved.protocol !== "https:") continue;
      link = resolved.toString();
    } catch {
      continue;
    }
    if (!title) continue;
    const parsedTs = rawDate ? Math.floor(Date.parse(decodeXmlEntities(rawDate).trim()) / 1000) : NaN;
    entries.push({
      title,
      url: link,
      summary: stripTagsAndTruncate(rawContent, 220),
      publishedAt: Number.isFinite(parsedTs) ? parsedTs : nowSec,
      commentsUrl: null,
      score: extractHnScore(rawContent),
      categories: extractCategories(entry),
    });
  }

  return entries;
}

export async function ingestRadarEntry(
  env: Env,
  feed: Pick<RadarFeedRecord, "id" | "name" | "category" | "topic">,
  entry: ParsedFeedEntry,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<{ status: "inserted" | "corroborated" | "duplicate" | "skipped"; id?: string }> {
  let normalized: string;
  let hash: string;
  try {
    const h = await hashNormalizedUrl(entry.url);
    normalized = h.normalized;
    hash = h.hash;
  } catch {
    return { status: "skipped" };
  }

  const topic = (feed.topic || feed.category).trim();
  const isOfficial = feed.category !== "community";
  const mergedTags = Array.from(new Set([topic, feed.category, ...entry.categories])).slice(0, 6);
  const initialDiscussions = entry.commentsUrl ? [entry.commentsUrl] : [];

  const existing = await env.DB.prepare(
    `SELECT id, external_score, discussion_urls, tags, promoted_post_id, corroboration_count
     FROM radar_items WHERE normalized_url_hash = ? LIMIT 1`,
  )
    .bind(hash)
    .first<{
      id: string;
      external_score: number;
      discussion_urls: string;
      tags: string;
      promoted_post_id: string | null;
      corroboration_count: number;
    }>();

  if (!existing) {
    const id = randomId("rad", 6);
    const signal = computeRadarSignalScore({
      corroborationCount: 1,
      externalScore: entry.score,
      isOfficial,
      promoted: false,
    });
    const ins = await env.DB.prepare(
      `INSERT OR IGNORE INTO radar_items (
         id, feed_id, title, url, normalized_url, normalized_url_hash,
         source_name, category, topic, summary, tags, published_at,
         corroboration_count, external_score, discussion_urls, signal_score, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        feed.id,
        entry.title,
        entry.url,
        normalized,
        hash,
        feed.name,
        feed.category,
        topic,
        entry.summary,
        JSON.stringify(mergedTags),
        entry.publishedAt,
        entry.score,
        JSON.stringify(initialDiscussions),
        signal,
        nowSec,
      )
      .run();

    if ((ins.meta?.changes ?? 0) > 0) {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO radar_sightings (id, radar_item_id, feed_id, source_name, discussion_url, score, seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(randomId("rsg", 5), id, feed.id, feed.name, entry.commentsUrl, entry.score, nowSec)
        .run();
      return { status: "inserted", id };
    }
    return { status: "duplicate" };
  }

  // Cross-source corroboration instead of destructive drop
  const sightIns = await env.DB.prepare(
    `INSERT OR IGNORE INTO radar_sightings (id, radar_item_id, feed_id, source_name, discussion_url, score, seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      randomId("rsg", 5),
      existing.id,
      feed.id,
      feed.name,
      entry.commentsUrl,
      entry.score,
      nowSec,
    )
    .run();

  const addedSighting = (sightIns.meta?.changes ?? 0) > 0;
  if (!addedSighting && entry.score <= existing.external_score) {
    return { status: "duplicate", id: existing.id };
  }

  const countRow = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM radar_sightings WHERE radar_item_id = ?`,
  )
    .bind(existing.id)
    .first<{ cnt: number }>();
  const corroborationCount = Math.max(1, countRow?.cnt ?? 1);
  const nextExternalScore = Math.max(existing.external_score, entry.score);

  let prevDiscussions: string[] = [];
  let prevTags: string[] = [];
  try {
    prevDiscussions = JSON.parse(existing.discussion_urls) as string[];
  } catch {
    prevDiscussions = [];
  }
  try {
    prevTags = JSON.parse(existing.tags) as string[];
  } catch {
    prevTags = [];
  }

  const nextDiscussions = Array.from(
    new Set([...prevDiscussions, ...(entry.commentsUrl ? [entry.commentsUrl] : [])]),
  ).slice(0, 8);
  const nextTags = Array.from(new Set([...prevTags, ...mergedTags])).slice(0, 6);
  const signal = computeRadarSignalScore({
    corroborationCount,
    externalScore: nextExternalScore,
    isOfficial: isOfficial || prevTags.some((t) => t !== "community"),
    promoted: Boolean(existing.promoted_post_id),
  });

  await env.DB.prepare(
    `UPDATE radar_items SET
       corroboration_count = ?,
       external_score = ?,
       discussion_urls = ?,
       tags = ?,
       signal_score = ?
     WHERE id = ?`,
  )
    .bind(
      corroborationCount,
      nextExternalScore,
      JSON.stringify(nextDiscussions),
      JSON.stringify(nextTags),
      signal,
      existing.id,
    )
    .run();

  return { status: addedSighting ? "corroborated" : "duplicate", id: existing.id };
}

export async function pollDueRadarFeeds(
  env: Env,
  maxFeeds = 18,
): Promise<{ polled: number; inserted: number; corroborated: number; skipped304: number }> {
  const nowSec = Math.floor(Date.now() / 1000);
  const due = await env.DB.prepare(
    `SELECT id, name, feed_url, site_url, category, topic, poll_interval_sec, last_etag, last_modified
     FROM radar_feeds
     WHERE enabled = 1 AND next_poll_at <= ?
     ORDER BY next_poll_at ASC
     LIMIT ?`,
  )
    .bind(nowSec, maxFeeds)
    .all<RadarFeedRecord>();

  const feeds = due.results ?? [];
  let polled = 0;
  let inserted = 0;
  let corroborated = 0;
  let skipped304 = 0;

  const pollOne = async (feed: RadarFeedRecord) => {
    polled += 1;
    const headers: Record<string, string> = { "User-Agent": USER_AGENT };
    if (feed.last_etag) headers["If-None-Match"] = feed.last_etag;
    if (feed.last_modified) headers["If-Modified-Since"] = feed.last_modified;

    try {
      const { response: res } = await safeFetchFollowingRedirects(feed.feed_url, headers, 7000);

      const nextPoll = nowSec + Math.max(feed.poll_interval_sec, 1800);
      if (res.status === 304) {
        await res.body?.cancel().catch(() => {});
        skipped304 += 1;
        await env.DB.prepare(
          `UPDATE radar_feeds SET last_polled_at = ?, next_poll_at = ?, last_error = NULL WHERE id = ?`,
        )
          .bind(nowSec, nextPoll, feed.id)
          .run();
        return;
      }

      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        await env.DB.prepare(
          `UPDATE radar_feeds SET last_polled_at = ?, next_poll_at = ?, last_error = ? WHERE id = ?`,
        )
          .bind(nowSec, nextPoll, `HTTP ${res.status}`, feed.id)
          .run();
        return;
      }

      const raw = await readResponseTextCapped(res, 512 * 1024);
      const entries = parseFeedXml(raw, feed.site_url);
      for (const e of entries) {
        const outcome = await ingestRadarEntry(env, feed, e, nowSec);
        if (outcome.status === "inserted") inserted += 1;
        else if (outcome.status === "corroborated") corroborated += 1;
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
  };

  // Concurrent waves of 6 so 51 feeds stay fresh without overwhelming Worker subrequest limits
  for (let i = 0; i < feeds.length; i += 6) {
    await Promise.allSettled(feeds.slice(i, i + 6).map(pollOne));
  }

  console.log(JSON.stringify({ event: "radar_poll", polled, inserted, corroborated, skipped304 }));
  return { polled, inserted, corroborated, skipped304 };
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

  await pollDueRadarFeeds(env, 12);
  await syncStaleOssProjects(env, 2);
  return true;
}
