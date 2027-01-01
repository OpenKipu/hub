import { isOsiApprovedSpdx, readResponseTextCapped } from "./ssrf.ts";

const USER_AGENT = "OpenKipuBot/1.0 (+https://openkipu.dev)";

export interface EnrichedOssMetadata {
  tagline?: string;
  homepage_url?: string | null;
  license_spdx?: string | null;
  is_osi_approved?: boolean;
  primary_language?: string | null;
  stack?: string[];
  topics?: string[];
  stars?: number;
  open_issues?: number;
  latest_release_tag?: string | null;
  latest_release_at?: number | null;
  latest_release_url?: string | null;
  scorecard_score?: number | null;
}

export function extractLatestReleaseFromAtom(xml: string): {
  tag: string | null;
  publishedAt: number | null;
  url: string | null;
} {
  const entryMatch = xml.match(/<entry[\s\S]*?<\/entry>/i);
  if (!entryMatch) return { tag: null, publishedAt: null, url: null };
  const entry = entryMatch[0];
  const titleMatch = entry.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const updatedMatch = entry.match(/<(?:updated|published)[^>]*>([\s\S]*?)<\/(?:updated|published)>/i);
  const linkMatch = entry.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
  const rawTitle = titleMatch ? titleMatch[1].replace(/<[^>]+>/g, "").trim() : null;
  const rawDate = updatedMatch ? updatedMatch[1].trim() : null;
  const ts = rawDate ? Math.floor(Date.parse(rawDate) / 1000) : NaN;
  let safeUrl: string | null = null;
  if (linkMatch) {
    try {
      const u = new URL(linkMatch[1].trim());
      if (u.protocol === "http:" || u.protocol === "https:") safeUrl = u.toString();
    } catch {
      safeUrl = null;
    }
  }
  return {
    tag: rawTitle ? rawTitle.slice(0, 60) : null,
    publishedAt: Number.isFinite(ts) ? ts : null,
    url: safeUrl,
  };
}

export async function fetchOssRepoMetadata(
  owner: string,
  repo: string,
  env: Env,
): Promise<EnrichedOssMetadata> {
  const out: EnrichedOssMetadata = {};
  const encOwner = encodeURIComponent(owner);
  const encRepo = encodeURIComponent(repo);

  const [ecoRes, depsRes, atomRes] = await Promise.allSettled([
    fetch(
      `https://repos.ecosyste.ms/api/v1/hosts/GitHub/repositories/${encOwner}/${encRepo}?mailto=ops@openkipu.dev`,
      { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(4500) },
    ),
    fetch(
      `https://api.deps.dev/v3/projects/${encodeURIComponent(`github.com/${owner}/${repo}`)}`,
      { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(4500) },
    ),
    fetch(`https://github.com/${encOwner}/${encRepo}/releases.atom`, {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(4000),
    }),
  ]);

  if (ecoRes.status === "fulfilled" && ecoRes.value.ok) {
    const eco = (await ecoRes.value.json()) as {
      description?: string | null;
      homepage?: string | null;
      license?: string | null;
      language?: string | null;
      topics?: string[];
      stargazers_count?: number;
      open_issues_count?: number;
    };
    if (eco.description) out.tagline = eco.description.slice(0, 260);
    if (eco.homepage && /^https?:\/\//i.test(eco.homepage)) out.homepage_url = eco.homepage;
    if (eco.license) {
      out.license_spdx = eco.license;
      out.is_osi_approved = isOsiApprovedSpdx(eco.license);
    }
    if (eco.language) {
      out.primary_language = eco.language;
      out.stack = [eco.language];
    }
    if (Array.isArray(eco.topics)) {
      out.topics = eco.topics.slice(0, 6).map((t) => String(t).toLowerCase());
    }
    if (typeof eco.stargazers_count === "number") out.stars = eco.stargazers_count;
    if (typeof eco.open_issues_count === "number") out.open_issues = eco.open_issues_count;
  }

  if (depsRes.status === "fulfilled" && depsRes.value.ok) {
    const deps = (await depsRes.value.json()) as {
      scorecard?: { overallScore?: number };
      starsCount?: number;
      openIssuesCount?: number;
      license?: string;
    };
    if (typeof deps.scorecard?.overallScore === "number") {
      out.scorecard_score = Number(deps.scorecard.overallScore.toFixed(1));
    }
    if (out.stars === undefined && typeof deps.starsCount === "number") {
      out.stars = deps.starsCount;
    }
    if (out.open_issues === undefined && typeof deps.openIssuesCount === "number") {
      out.open_issues = deps.openIssuesCount;
    }
    if (!out.license_spdx && deps.license) {
      out.license_spdx = deps.license;
      out.is_osi_approved = isOsiApprovedSpdx(deps.license);
    }
  }

  if (atomRes.status === "fulfilled" && atomRes.value.ok) {
    const xml = await readResponseTextCapped(atomRes.value, 512 * 1024);
    const rel = extractLatestReleaseFromAtom(xml);
    if (rel.tag) out.latest_release_tag = rel.tag;
    if (rel.publishedAt) out.latest_release_at = rel.publishedAt;
    if (rel.url) out.latest_release_url = rel.url;
  } else if (atomRes.status === "fulfilled") {
    await atomRes.value.body?.cancel().catch(() => {});
  }

  // Fallback to GitHub REST if ecosyste.ms missed tagline
  if (!out.tagline) {
    try {
      const ghToken = (env as Env & { GITHUB_TOKEN?: string }).GITHUB_TOKEN;
      const ghRes = await fetch(`https://api.github.com/repos/${encOwner}/${encRepo}`, {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "application/vnd.github+json",
          ...(ghToken ? { Authorization: `Bearer ${ghToken}` } : {}),
        },
        signal: AbortSignal.timeout(4000),
      });
      if (ghRes.ok) {
        const gh = (await ghRes.json()) as {
          description?: string | null;
          homepage?: string | null;
          license?: { spdx_id?: string | null } | null;
          language?: string | null;
          topics?: string[];
          stargazers_count?: number;
          open_issues_count?: number;
        };
        if (gh.description) out.tagline = gh.description.slice(0, 260);
        if (!out.homepage_url && gh.homepage && /^https?:\/\//i.test(gh.homepage)) {
          out.homepage_url = gh.homepage;
        }
        if (!out.license_spdx && gh.license?.spdx_id && gh.license.spdx_id !== "NOASSERTION") {
          out.license_spdx = gh.license.spdx_id;
          out.is_osi_approved = isOsiApprovedSpdx(gh.license.spdx_id);
        }
        if (!out.primary_language && gh.language) {
          out.primary_language = gh.language;
          out.stack = [gh.language];
        }
        if (!out.topics && Array.isArray(gh.topics)) {
          out.topics = gh.topics.slice(0, 6).map((t) => String(t).toLowerCase());
        }
        if (out.stars === undefined && typeof gh.stargazers_count === "number") {
          out.stars = gh.stargazers_count;
        }
        if (out.open_issues === undefined && typeof gh.open_issues_count === "number") {
          out.open_issues = gh.open_issues_count;
        }
      }
    } catch {
      // ignore offline/rate-limit errors
    }
  }

  return out;
}

export async function syncStaleOssProjects(env: Env, maxRepos = 2): Promise<number> {
  const nowSec = Math.floor(Date.now() / 1000);
  const cutoff = nowSec - 86400;
  const rows = await env.DB.prepare(
    `SELECT id, repo_owner, repo_name FROM oss_projects
     WHERE last_synced_at IS NULL OR last_synced_at < ?
     ORDER BY COALESCE(last_synced_at, 0) ASC
     LIMIT ?`,
  )
    .bind(cutoff, maxRepos)
    .all<{ id: string; repo_owner: string; repo_name: string }>();

  let synced = 0;
  for (const row of rows.results ?? []) {
    try {
      const meta = await fetchOssRepoMetadata(row.repo_owner, row.repo_name, env);
      await env.DB.prepare(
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
          nowSec,
          row.id,
        )
        .run();
      synced += 1;
    } catch {
      await env.DB.prepare(`UPDATE oss_projects SET last_synced_at = ? WHERE id = ?`)
        .bind(nowSec - 43200, row.id)
        .run();
    }
  }
  return synced;
}
