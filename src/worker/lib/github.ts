import type { GitHubTopRepo } from "../../shared/types.ts";
import { randomId } from "./crypto.ts";
import { sanitizeText } from "./sanitize.ts";
import { parseGitHubPrUrl } from "./urls.ts";

const USER_AGENT = "OpenKipuBot/1.0 (+https://openkipu.dev)";
const FETCH_TIMEOUT_MS = 4500;

export interface GitHubApiUser {
  id: number;
  login: string;
  name?: string | null;
  bio?: string | null;
  avatar_url?: string | null;
  company?: string | null;
  location?: string | null;
  blog?: string | null;
  public_repos?: number | null;
  followers?: number | null;
  created_at?: string | null;
}

interface GitHubApiRepo {
  full_name?: string;
  html_url?: string;
  description?: string | null;
  language?: string | null;
  stargazers_count?: number;
  forks_count?: number;
  fork?: boolean;
  private?: boolean;
  topics?: string[];
  pushed_at?: string | null;
  updated_at?: string | null;
}

interface GitHubSearchIssuesResponse {
  total_count?: number;
  items?: Array<{
    html_url?: string;
    title?: string;
    closed_at?: string | null;
    pull_request?: {
      html_url?: string;
      merged_at?: string | null;
    };
  }>;
}

export interface GitHubDiscoveredPr {
  repo_full_name: string;
  pr_number: number;
  pr_url: string;
  pr_title: string;
  merged_at: number | null;
}

export interface GitHubDeveloperSnapshot {
  github_id: string | null;
  github_login: string;
  display_name: string | null;
  bio: string | null;
  github_avatar_url: string | null;
  github_company: string;
  github_location: string;
  github_blog: string;
  github_public_repos: number;
  github_followers: number;
  github_created_at: number | null;
  repos_fetched: boolean;
  github_total_stars: number;
  github_top_languages: string[];
  github_top_repos: GitHubTopRepo[];
  prs_fetched: boolean;
  github_merged_prs: number;
  discovered_prs: GitHubDiscoveredPr[];
}

export function sanitizeGitHubAvatarUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:") return null;
    if (u.hostname !== "avatars.githubusercontent.com") return null;
    if (u.username || u.password) return null;
    return u.toString().slice(0, 400);
  } catch {
    return null;
  }
}

export function sanitizeGitHubUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:") return null;
    if (u.hostname !== "github.com" && u.hostname !== "www.github.com") return null;
    if (u.username || u.password) return null;
    u.hostname = "github.com";
    return u.toString().slice(0, 400);
  } catch {
    return null;
  }
}

export function sanitizeOptionalBlogUrl(raw: string | null | undefined): string {
  if (!raw || typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return "";
  const candidate =
    trimmed.startsWith("https://") || trimmed.startsWith("http://")
      ? trimmed
      : /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/.*)?$/i.test(trimmed)
        ? `https://${trimmed}`
        : "";
  if (!candidate) return "";
  try {
    const u = new URL(candidate);
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    if (u.username || u.password) return "";
    return u.toString().slice(0, 240);
  } catch {
    return "";
  }
}

export function computeGitHubYears(createdAtSec: number | null | undefined): number | null {
  if (typeof createdAtSec !== "number" || !Number.isFinite(createdAtSec) || createdAtSec <= 0) {
    return null;
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (createdAtSec > nowSec) return 0;
  return Math.max(0, Math.floor((nowSec - createdAtSec) / (365.25 * 86400)));
}

export function parseGitHubTopRepos(raw: string | null | undefined): GitHubTopRepo[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: GitHubTopRepo[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      const url = sanitizeGitHubUrl(typeof r.url === "string" ? r.url : null);
      if (!url || typeof r.full_name !== "string") continue;
      out.push({
        full_name: sanitizeText(r.full_name).slice(0, 120),
        url,
        description: sanitizeText(typeof r.description === "string" ? r.description : "").slice(0, 220),
        language:
          typeof r.language === "string" && r.language.trim()
            ? sanitizeText(r.language).slice(0, 40)
            : null,
        stars: typeof r.stars === "number" && Number.isFinite(r.stars) ? Math.max(0, Math.floor(r.stars)) : 0,
        forks: typeof r.forks === "number" && Number.isFinite(r.forks) ? Math.max(0, Math.floor(r.forks)) : 0,
        topics: Array.isArray(r.topics)
          ? r.topics
              .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
              .slice(0, 5)
              .map((t) => sanitizeText(t).slice(0, 32))
          : [],
        updated_at:
          typeof r.updated_at === "number" && Number.isFinite(r.updated_at)
            ? Math.floor(r.updated_at)
            : null,
      });
    }
    return out.slice(0, 6);
  } catch {
    return [];
  }
}

function parseIsoSec(raw: string | null | undefined): number | null {
  if (!raw || typeof raw !== "string") return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function buildGitHubHeaders(token?: string | null): Record<string, string> {
  return {
    "User-Agent": USER_AGENT,
    Accept: "application/vnd.github+json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

export async function fetchGitHubDeveloperSnapshot(
  login: string,
  token?: string | null,
  preloadedUser?: GitHubApiUser | null,
): Promise<GitHubDeveloperSnapshot | null> {
  const cleanLogin = login.trim();
  if (!cleanLogin || !/^[a-z0-9](?:[a-z0-9-]{0,38})$/i.test(cleanLogin)) {
    return null;
  }

  const headers = buildGitHubHeaders(token);
  const prQuery = `type:pr is:merged author:${cleanLogin} -user:${cleanLogin}`;

  const [userRes, reposRes, prsRes] = await Promise.allSettled([
    preloadedUser
      ? Promise.resolve(preloadedUser)
      : fetch(`https://api.github.com/users/${encodeURIComponent(cleanLogin)}`, {
          headers,
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        }).then(async (r) => (r.ok ? ((await r.json()) as GitHubApiUser) : null)),
    fetch(
      `https://api.github.com/users/${encodeURIComponent(cleanLogin)}/repos?type=owner&sort=updated&per_page=100`,
      {
        headers,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
    ).then(async (r) => (r.ok ? ((await r.json()) as GitHubApiRepo[]) : null)),
    fetch(
      `https://api.github.com/search/issues?q=${encodeURIComponent(prQuery)}&sort=updated&per_page=10`,
      {
        headers,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
    ).then(async (r) => (r.ok ? ((await r.json()) as GitHubSearchIssuesResponse) : null)),
  ]);

  const user = userRes.status === "fulfilled" ? userRes.value : null;
  if (!user || !user.login) {
    return null;
  }

  const reposRaw = reposRes.status === "fulfilled" ? reposRes.value : null;
  const reposFetched = Array.isArray(reposRaw);
  let totalStars = 0;
  let topLanguages: string[] = [];
  let topRepos: GitHubTopRepo[] = [];

  if (reposFetched) {
    const langCounts = new Map<string, { count: number; stars: number }>();
    const owned: GitHubTopRepo[] = [];

    for (const r of reposRaw) {
      if (r.fork || r.private) continue;
      const safeUrl = sanitizeGitHubUrl(r.html_url);
      if (!safeUrl || !r.full_name) continue;
      const stars = Math.max(0, Math.floor(r.stargazers_count ?? 0));
      const forks = Math.max(0, Math.floor(r.forks_count ?? 0));
      totalStars += stars;

      const lang =
        typeof r.language === "string" && r.language.trim()
          ? sanitizeText(r.language).slice(0, 40)
          : null;
      if (lang) {
        const cur = langCounts.get(lang) ?? { count: 0, stars: 0 };
        cur.count += 1;
        cur.stars += stars;
        langCounts.set(lang, cur);
      }

      owned.push({
        full_name: sanitizeText(r.full_name).slice(0, 120),
        url: safeUrl,
        description: sanitizeText(r.description ?? "").slice(0, 220),
        language: lang,
        stars,
        forks,
        topics: Array.isArray(r.topics)
          ? r.topics
              .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
              .slice(0, 5)
              .map((t) => sanitizeText(t).slice(0, 32))
          : [],
        updated_at: parseIsoSec(r.pushed_at ?? r.updated_at),
      });
    }

    topLanguages = Array.from(langCounts.entries())
      .sort((a, b) => b[1].count - a[1].count || b[1].stars - a[1].stars)
      .slice(0, 4)
      .map(([lang]) => lang);

    topRepos = owned
      .sort((a, b) => b.stars - a.stars || (b.updated_at ?? 0) - (a.updated_at ?? 0))
      .slice(0, 6);
  }

  const prsRaw = prsRes.status === "fulfilled" ? prsRes.value : null;
  const prsFetched = Boolean(prsRaw && typeof prsRaw.total_count === "number");
  const mergedPrCount = prsFetched ? Math.max(0, Math.floor(prsRaw!.total_count!)) : 0;
  const discoveredPrs: GitHubDiscoveredPr[] = [];

  if (prsFetched && Array.isArray(prsRaw?.items)) {
    for (const item of prsRaw!.items!.slice(0, 10)) {
      const candidateUrl = item.pull_request?.html_url ?? item.html_url ?? "";
      const parsed = parseGitHubPrUrl(candidateUrl);
      if (!parsed) continue;
      // Only keep external PRs (not authored on user's own account)
      if (parsed.owner.toLowerCase() === user.login.toLowerCase()) continue;
      const canonicalUrl = `https://github.com/${parsed.fullName}/pull/${parsed.prNumber}`;
      discoveredPrs.push({
        repo_full_name: parsed.fullName,
        pr_number: parsed.prNumber,
        pr_url: canonicalUrl,
        pr_title: sanitizeText(item.title ?? `PR #${parsed.prNumber}`).slice(0, 180),
        merged_at: parseIsoSec(item.pull_request?.merged_at ?? item.closed_at),
      });
    }
  }

  return {
    github_id: Number.isFinite(user.id) ? String(user.id) : null,
    github_login: sanitizeText(user.login).slice(0, 40),
    display_name: user.name ? sanitizeText(user.name).slice(0, 60) : null,
    bio: user.bio ? sanitizeText(user.bio).slice(0, 400) : null,
    github_avatar_url: sanitizeGitHubAvatarUrl(user.avatar_url),
    github_company: sanitizeText(user.company ?? "").slice(0, 80),
    github_location: sanitizeText(user.location ?? "").slice(0, 80),
    github_blog: sanitizeOptionalBlogUrl(user.blog),
    github_public_repos: Math.max(0, Math.floor(user.public_repos ?? 0)),
    github_followers: Math.max(0, Math.floor(user.followers ?? 0)),
    github_created_at: parseIsoSec(user.created_at),
    repos_fetched: reposFetched,
    github_total_stars: totalStars,
    github_top_languages: topLanguages,
    github_top_repos: topRepos,
    prs_fetched: prsFetched,
    github_merged_prs: mergedPrCount,
    discovered_prs: discoveredPrs,
  };
}

export async function persistGitHubSnapshot(
  env: Env,
  userId: string,
  snapshot: GitHubDeveloperSnapshot,
  opts?: { updateBioIfEmpty?: boolean },
): Promise<number> {
  const nowSec = Math.floor(Date.now() / 1000);

  const updates: string[] = [
    `github_login = ?`,
    `github_avatar_url = ?`,
    `github_company = ?`,
    `github_location = ?`,
    `github_blog = ?`,
    `github_public_repos = ?`,
    `github_followers = ?`,
    `github_created_at = COALESCE(?, github_created_at)`,
    `github_synced_at = ?`,
  ];
  const binds: (string | number | null)[] = [
    snapshot.github_login,
    snapshot.github_avatar_url,
    snapshot.github_company,
    snapshot.github_location,
    snapshot.github_blog,
    snapshot.github_public_repos,
    snapshot.github_followers,
    snapshot.github_created_at,
    nowSec,
  ];

  if (snapshot.repos_fetched) {
    updates.push(`github_total_stars = ?`, `github_top_languages = ?`, `github_top_repos = ?`);
    binds.push(
      snapshot.github_total_stars,
      JSON.stringify(snapshot.github_top_languages),
      JSON.stringify(snapshot.github_top_repos),
    );
  }

  if (snapshot.prs_fetched) {
    updates.push(`github_merged_prs = ?`);
    binds.push(snapshot.github_merged_prs);
  }

  if (opts?.updateBioIfEmpty && snapshot.bio) {
    updates.push(`bio = CASE WHEN TRIM(bio) = '' THEN ? ELSE bio END`);
    binds.push(snapshot.bio);
  }

  binds.push(userId);
  await env.DB.prepare(`UPDATE users SET ${updates.join(", ")} WHERE id = ?`)
    .bind(...binds)
    .run();

  let imported = 0;
  if (snapshot.discovered_prs.length > 0) {
    const stmts = snapshot.discovered_prs.map((pr) =>
      env.DB.prepare(
        `INSERT INTO verified_contributions (
           id, user_id, repo_full_name, pr_number, pr_url, pr_title, contribution_kind,
           merged_at, commit_signed, verified_via, summary, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'pr', ?, 0, 'github_api', 'Imported from public GitHub merged PR history', ?)
         ON CONFLICT(user_id, repo_full_name, pr_number) DO UPDATE SET
           pr_title = excluded.pr_title,
           merged_at = COALESCE(excluded.merged_at, verified_contributions.merged_at)`,
      ).bind(
        randomId("cnt", 5),
        userId,
        pr.repo_full_name,
        pr.pr_number,
        pr.pr_url,
        pr.pr_title,
        pr.merged_at,
        nowSec,
      ),
    );
    const results = await env.DB.batch(stmts);
    for (const r of results) {
      imported += r.meta?.changes ?? 0;
    }
  }

  return imported;
}
