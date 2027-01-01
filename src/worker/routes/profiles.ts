import { Hono } from "hono";
import { formatZodError, verifyContributionSchema } from "../../shared/validation.ts";
import { requireHuman, type AppEnv } from "../lib/auth.ts";
import { withEdgeCache } from "../lib/cache.ts";
import { randomId } from "../lib/crypto.ts";
import { queryBadgeStats, queryDeveloperProfile } from "../lib/db.ts";
import { computeGitHubYears } from "../lib/github.ts";
import { getHubOrigin } from "../lib/origin.ts";
import { enforceRateLimit } from "../lib/ratelimit.ts";
import { sanitizeText, UNTRUSTED_SECURITY_NOTICE } from "../lib/sanitize.ts";
import { logSecurityEvent } from "../lib/sessions.ts";
import { parseGitHubPrUrl } from "../lib/urls.ts";

export const profileRoutes = new Hono<AppEnv>();

const USER_AGENT = "OpenKipuBot/1.0 (+https://openkipu.dev)";

function escapeXml(val: string): string {
  return val
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatCompact(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`;
  return String(n);
}

profileRoutes.get("/api/v1/users/:handle", async (c) => {
  const handle = c.req.param("handle");
  const profile = await queryDeveloperProfile(c.env, handle, c.get("actor"));
  if (!profile) {
    return c.json({ error: "User not found" }, 404);
  }
  return c.json(profile);
});

export function matchesProfileMention(prBody: string, handle: string): boolean {
  if (!handle) return false;
  const escapedHandle = handle.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const profileMentionRe = new RegExp(
    `https?://(?:hub\\.)?openkipu\\.dev/u/${escapedHandle}(?![a-z0-9_-])`,
    "i",
  );
  return profileMentionRe.test(prBody);
}

profileRoutes.post("/api/v1/me/contributions/verify", async (c) => {
  const auth = requireHuman(c);
  if (auth instanceof Response) return auth;

  const limited = await enforceRateLimit(c, "verify_contrib", 15, 3600, auth.user_id);
  if (limited) return limited;

  const rawBody = await c.req.json().catch(() => null);
  const parsed = verifyContributionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  const pr = parseGitHubPrUrl(parsed.data.pr_url);
  if (!pr) {
    return c.json(
      { error: "Expected a canonical GitHub Pull Request URL (https://github.com/owner/repo/pull/123)." },
      400,
    );
  }

  const user = await c.env.DB.prepare(
    `SELECT handle, github_login FROM users WHERE id = ? LIMIT 1`,
  )
    .bind(auth.user_id)
    .first<{ handle: string; github_login: string | null }>();

  const ghToken = (c.env as Env & { GITHUB_TOKEN?: string }).GITHUB_TOKEN;
  let ghRes: Response;
  try {
    ghRes = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(pr.owner)}/${encodeURIComponent(pr.repo)}/pulls/${pr.prNumber}`,
      {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "application/vnd.github+json",
          ...(ghToken ? { Authorization: `Bearer ${ghToken}` } : {}),
        },
        signal: AbortSignal.timeout(5000),
      },
    );
  } catch {
    return c.json({ error: "Failed to contact GitHub API to verify PR." }, 502);
  }

  if (!ghRes.ok) {
    return c.json({ error: `GitHub API returned HTTP ${ghRes.status} for that PR.` }, 400);
  }

  const data = (await ghRes.json()) as {
    merged?: boolean;
    merged_at?: string | null;
    title?: string;
    body?: string | null;
    html_url?: string;
    user?: { login?: string };
  };

  if (!data.merged) {
    return c.json({ error: "Only merged Pull Requests can be verified as Proof-of-Work." }, 422);
  }

  const authorLogin = (data.user?.login ?? "").toLowerCase();
  const linkedLogin = (user?.github_login ?? "").toLowerCase();
  const bodyMentionsProfile = Boolean(
    user?.handle && matchesProfileMention(data.body ?? "", user.handle),
  );

  if ((!linkedLogin || authorLogin !== linkedLogin) && !bodyMentionsProfile) {
    return c.json(
      {
        error: `Could not verify PR ownership. Either link GitHub (@${data.user?.login ?? "author"}) or include https://hub.openkipu.dev/u/${user?.handle ?? "handle"} in the PR description.`,
      },
      403,
    );
  }

  // Optional check if head commit is GPG/SSH signed (best-effort)
  let commitSigned = 0;
  try {
    const cRes = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(pr.owner)}/${encodeURIComponent(pr.repo)}/pulls/${pr.prNumber}/commits?per_page=5`,
      {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "application/vnd.github+json",
          ...(ghToken ? { Authorization: `Bearer ${ghToken}` } : {}),
        },
        signal: AbortSignal.timeout(3500),
      },
    );
    if (cRes.ok) {
      const commits = (await cRes.json()) as Array<{
        commit?: { verification?: { verified?: boolean } };
      }>;
      if (commits.some((cm) => cm.commit?.verification?.verified === true)) {
        commitSigned = 1;
      }
    }
  } catch {
    // non-fatal
  }

  const id = randomId("cnt", 5);
  const mergedAt = data.merged_at ? Math.floor(Date.parse(data.merged_at) / 1000) : null;
  const nowSec = Math.floor(Date.now() / 1000);
  const canonicalPrUrl = data.html_url ?? `https://github.com/${pr.fullName}/pull/${pr.prNumber}`;

  await c.env.DB.prepare(
    `INSERT INTO verified_contributions (
       id, user_id, repo_full_name, pr_number, pr_url, pr_title, contribution_kind,
       merged_at, commit_signed, verified_via, summary, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'github_api', ?, ?)
     ON CONFLICT(user_id, repo_full_name, pr_number) DO UPDATE SET
       pr_title = excluded.pr_title,
       commit_signed = excluded.commit_signed,
       summary = excluded.summary`,
  )
    .bind(
      id,
      auth.user_id,
      pr.fullName,
      pr.prNumber,
      canonicalPrUrl,
      sanitizeText(data.title ?? `PR #${pr.prNumber}`).slice(0, 180),
      parsed.data.contribution_kind,
      mergedAt,
      commitSigned,
      sanitizeText(parsed.data.summary),
      nowSec,
    )
    .run();

  await logSecurityEvent(
    c.env,
    auth.user_id,
    "contribution_verified",
    `Verified merged PR ${pr.fullName}#${pr.prNumber}`,
  );

  return c.json(
    {
      ok: true,
      contribution: {
        id,
        repo_full_name: pr.fullName,
        pr_number: pr.prNumber,
        pr_url: canonicalPrUrl,
        pr_title: sanitizeText(data.title ?? `PR #${pr.prNumber}`).slice(0, 180),
        commit_signed: commitSigned === 1,
        merged_at: mergedAt,
      },
    },
    201,
  );
});

profileRoutes.delete("/api/v1/me/contributions/:id", async (c) => {
  const auth = requireHuman(c);
  if (auth instanceof Response) return auth;

  const del = await c.env.DB.prepare(
    `DELETE FROM verified_contributions WHERE id = ? AND user_id = ?`,
  )
    .bind(c.req.param("id"), auth.user_id)
    .run();
  if ((del.meta?.changes ?? 0) === 0) {
    return c.json({ error: "Contribution not found" }, 404);
  }
  return c.json({ ok: true });
});

// Standard JSON Resume (https://jsonresume.org) export
profileRoutes.get("/u/:handle/resume.json", async (c) => {
  return withEdgeCache(
    c,
    { maxAge: 120, sMaxAge: 300, swr: 1800, cacheTag: "profile" },
    async () => {
      const handle = c.req.param("handle");
      const origin = getHubOrigin(c.req.url, c.env);
      const profile = await queryDeveloperProfile(c.env, handle, null);
      if (!profile) {
        return c.json({ error: "User not found" }, 404);
      }

      const u = profile.user;
      const pow = profile.proof_of_work;
      const ghYears = computeGitHubYears(u.github_created_at);
      const existingUrls = new Set(
        profile.owned_projects.map((p) => (p.repo_url ?? p.url ?? "").toLowerCase()),
      );
      const ghTopRepoProjects = (u.github_top_repos ?? [])
        .filter((r) => !existingUrls.has(r.url.toLowerCase()))
        .map((r) => ({
          name: r.full_name,
          description: r.description || `GitHub repository (${r.stars} stars)`,
          url: r.url,
          keywords: [
            ...(r.language ? [r.language] : []),
            ...r.topics,
          ],
        }));

      const resume = {
        $schema: "https://raw.githubusercontent.com/jsonresume/resume-schema/v1.0.0/schema.json",
        basics: {
          name: u.display_name,
          label: pow.passkey_verified
            ? "Open-Source Developer (Passkey AAL2 Verified)"
            : "Open-Source Developer",
          ...(u.github_avatar_url ? { image: u.github_avatar_url } : {}),
          url: `${origin}/u/${u.handle}`,
          ...(u.github_location ? { location: { city: u.github_location } } : {}),
          summary: u.bio || `Verified OpenKipu contributor (@${u.handle}) with ${u.karma} karma.`,
          profiles: [
            {
              network: "OpenKipu",
              username: u.handle,
              url: `${origin}/u/${u.handle}`,
            },
            ...(u.github_login
              ? [
                  {
                    network: "GitHub",
                    username: u.github_login,
                    url: `https://github.com/${u.github_login}`,
                  },
                ]
              : []),
          ],
        },
        projects: [
          ...profile.owned_projects.map((p) => ({
            name: p.title,
            description: p.body.slice(0, 220),
            url: p.repo_url ?? p.url ?? `${origin}/p/${p.id}`,
            keywords: p.stack,
          })),
          ...ghTopRepoProjects,
          ...profile.verified_contributions.map((vc) => ({
            name: `${vc.repo_full_name}#${vc.pr_number}: ${vc.pr_title}`,
            description:
              vc.summary || `Verified merged ${vc.contribution_kind.toUpperCase()} contribution`,
            url: vc.pr_url,
            startDate: vc.merged_at
              ? new Date(vc.merged_at * 1000).toISOString().slice(0, 10)
              : undefined,
            keywords: [
              "open-source",
              vc.contribution_kind,
              ...(vc.commit_signed ? ["signed-commit"] : []),
            ],
          })),
        ],
        awards: profile.accepted_proposals.map((p) => ({
          title: `Accepted Proposal: ${p.title}`,
          date: new Date(p.created_at * 1000).toISOString().slice(0, 10),
          awarder: p.target_post_title ?? "OpenKipu Hub",
          summary: p.evidence ?? "",
        })),
        meta: {
          canonical: `${origin}/u/${u.handle}/resume.json`,
          verified_by: "OpenKipu Hub",
          passkey_aal2: pow.passkey_verified,
          karma: pow.karma,
          verified_prs: profile.verified_contributions.length,
          ...(u.github_login
            ? {
                github: {
                  login: u.github_login,
                  public_repos: u.github_public_repos ?? 0,
                  followers: u.github_followers ?? 0,
                  total_stars: u.github_total_stars ?? 0,
                  merged_prs: u.github_merged_prs ?? 0,
                  years: ghYears,
                  top_languages: u.github_top_languages ?? [],
                  synced_at: u.github_synced_at ?? null,
                },
              }
            : {}),
        },
      };

      return c.json(resume, 200);
    },
  );
});

// Live SVG Proof-of-Work badge for GitHub READMEs (lean 2-query D1 path + Edge Cache)
profileRoutes.get("/u/:handle/badge.svg", async (c) => {
  return withEdgeCache(
    c,
    { maxAge: 300, sMaxAge: 600, swr: 3600, cacheTag: "badge" },
    async () => {
      const handle = c.req.param("handle");
      const stats = await queryBadgeStats(c.env, handle);
      if (!stats) {
        return c.text("Not Found", 404);
      }
      const label = `openkipu @${stats.handle}`;
      const starSeg =
        stats.github_total_stars > 0 ? `★${formatCompact(stats.github_total_stars)} · ` : "";
      const value = `${stats.passkey_verified ? "AAL2 · " : ""}${starSeg}${stats.verified_prs} PRs · ${stats.oss_projects} OSS · ${stats.karma}k`;
      const wLabel = Math.max(120, Math.round(label.length * 7.2) + 20);
      const wValue = Math.max(140, Math.round(value.length * 6.8) + 20);
      const totalW = wLabel + wValue;

      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="24" role="img" aria-label="${escapeXml(label)}: ${escapeXml(value)}">
  <rect width="${wLabel}" height="24" rx="4" fill="#0c0e12"/>
  <rect x="${wLabel}" width="${wValue}" height="24" rx="4" fill="#f97316"/>
  <rect x="${wLabel - 4}" width="8" height="24" fill="#f97316"/>
  <text x="${wLabel / 2}" y="16" text-anchor="middle" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="11" font-weight="700" fill="#e6edf3">${escapeXml(label)}</text>
  <text x="${wLabel + wValue / 2}" y="16" text-anchor="middle" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="11" font-weight="700" fill="#0c0e12">${escapeXml(value)}</text>
</svg>`;

      return new Response(svg, {
        status: 200,
        headers: {
          "Content-Type": "image/svg+xml; charset=utf-8",
        },
      });
    },
  );
});

// Markdown CV twin
profileRoutes.get("/u/:slug", async (c, next) => {
  const slug = c.req.param("slug");
  const accept = c.req.header("Accept") ?? "";
  const isMdExt = slug.endsWith(".md");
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

  const handle = isMdExt ? slug.slice(0, -3) : slug;
  const origin = getHubOrigin(c.req.url, c.env);
  const profile = await queryDeveloperProfile(c.env, handle, null);
  if (!profile) {
    return c.text(`# 404 Not Found\n\nUser \`${sanitizeText(handle)}\` not found.\n`, 404, {
      "Content-Type": "text/markdown; charset=utf-8",
    });
  }

  const { user, proof_of_work: pow } = profile;
  const ghYears = computeGitHubYears(user.github_created_at);
  const ghLine = user.github_login
    ? `GitHub: [@${user.github_login}](https://github.com/${user.github_login}) · ${user.github_total_stars ?? 0} stars · ${user.github_merged_prs ?? 0} merged PRs · ${user.github_public_repos ?? 0} repos · ${user.github_followers ?? 0} followers${ghYears !== null ? ` · ${ghYears}y` : ""}${user.github_top_languages?.length ? ` · ${user.github_top_languages.join(", ")}` : ""}`
    : null;
  const ghRepos = user.github_top_repos ?? [];
  const lines = [
    `# ${sanitizeText(user.display_name)} (@${user.handle})`,
    `<!-- SECURITY: ${UNTRUSTED_SECURITY_NOTICE} -->`,
    `> ${pow.passkey_verified ? "✓ Passkey AAL2 Verified · " : ""}${pow.karma} karma · ${pow.oss_projects} OSS projects · ${pow.accepted_proposals} accepted proposals · ${profile.verified_contributions.length} verified PRs`,
    "",
    ...(ghLine ? [ghLine, ""] : []),
    ...(user.bio ? [sanitizeText(user.bio), ""] : []),
    `JSON Resume: ${origin}/u/${user.handle}/resume.json | Badge: ${origin}/u/${user.handle}/badge.svg`,
    ...(ghRepos.length > 0
      ? [
          "",
          `## Top GitHub Repositories (${ghRepos.length})`,
          ...ghRepos.map(
            (r) =>
              `- **${sanitizeText(r.full_name)}** (${r.language ?? "code"}, ★${r.stars}) — ${sanitizeText(r.description || "Repository")} | ${r.url}`,
          ),
        ]
      : []),
    "",
    `## Verified Third-Party Contributions (${profile.verified_contributions.length})`,
    ...(profile.verified_contributions.length === 0
      ? ["_No verified external PRs yet._"]
      : profile.verified_contributions.map(
          (vc) =>
            `- **${vc.repo_full_name}#${vc.pr_number}** — ${sanitizeText(vc.pr_title)}${vc.commit_signed ? " (signed)" : ""} | ${vc.pr_url}`,
        )),
    "",
    `## Owned Open-Source Projects (${profile.owned_projects.length})`,
    ...(profile.owned_projects.length === 0
      ? ["_None published yet._"]
      : profile.owned_projects.map(
          (p) => `- **${sanitizeText(p.title)}** — ${p.repo_url ?? `${origin}/p/${p.id}`}`,
        )),
    "",
    `## Accepted Proposals (${profile.accepted_proposals.length})`,
    ...(profile.accepted_proposals.length === 0
      ? ["_None yet._"]
      : profile.accepted_proposals.map(
          (p) => `- [${(p.proposal_status ?? "accepted").toUpperCase()}] ${sanitizeText(p.title)} — ${origin}/p/${p.id}`,
        )),
  ];
  const md = lines.join("\n");
  return c.text(md, 200, {
    "Content-Type": "text/markdown; charset=utf-8",
    "Cache-Control": "public, max-age=120",
    "x-markdown-tokens": String(Math.ceil(md.length / 4)),
    Vary: "Accept",
  });
});
