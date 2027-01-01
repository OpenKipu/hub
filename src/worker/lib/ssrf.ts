import type { UnfurlResult } from "../../shared/types.ts";
import { sanitizeText } from "./sanitize.ts";
import { hashNormalizedUrl, parseGitHubRepoUrl } from "./urls.ts";

const USER_AGENT = "OpenKipuBot/1.0 (+https://openkipu.dev)";

const OSI_APPROVED_LICENSES = new Set([
  "MIT",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "MPL-2.0",
  "GPL-2.0",
  "GPL-2.0-only",
  "GPL-2.0-or-later",
  "GPL-3.0",
  "GPL-3.0-only",
  "GPL-3.0-or-later",
  "LGPL-2.1",
  "LGPL-2.1-only",
  "LGPL-2.1-or-later",
  "LGPL-3.0",
  "LGPL-3.0-only",
  "LGPL-3.0-or-later",
  "AGPL-3.0",
  "AGPL-3.0-only",
  "AGPL-3.0-or-later",
  "Unlicense",
  "0BSD",
  "Zlib",
  "BSL-1.0",
  "CC0-1.0",
  "EPL-2.0",
  "Python-2.0",
]);

export function isOsiApprovedSpdx(spdx: string | null | undefined): boolean {
  if (!spdx) return false;
  const trimmed = spdx.trim();
  if (OSI_APPROVED_LICENSES.has(trimmed)) return true;
  if (trimmed.includes(" OR ")) {
    return trimmed.split(" OR ").some((part) => OSI_APPROVED_LICENSES.has(part.trim()));
  }
  return false;
}

export function isPrivateOrReservedIp(ipRaw: string): boolean {
  const ip = ipRaw.trim().toLowerCase().replace(/^\[|\]$/g, "");
  // IPv4 check
  const v4Parts = ip.split(".");
  if (v4Parts.length === 4 && v4Parts.every((p) => /^\d{1,3}$/.test(p))) {
    const nums = v4Parts.map(Number);
    if (nums.some((n) => n < 0 || n > 255)) return true;
    const [a, b] = nums;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  // IPv6 check
  if (ip.includes(":")) {
    if (ip === "::" || ip === "::1") return true;
    if (ip.startsWith("fc") || ip.startsWith("fd")) return true; // ULA fc00::/7
    if (ip.startsWith("fe8") || ip.startsWith("fe9") || ip.startsWith("fea") || ip.startsWith("feb")) {
      return true; // link-local fe80::/10
    }
    if (ip.startsWith("::ffff:")) {
      const mapped = ip.slice("::ffff:".length);
      if (mapped.includes(".")) return isPrivateOrReservedIp(mapped);
      return true;
    }
    return false;
  }

  return false;
}

async function resolveDnsIps(hostname: string, type: "A" | "AAAA"): Promise<string[]> {
  try {
    const res = await fetch(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=${type}`,
      {
        headers: { Accept: "application/dns-json" },
        signal: AbortSignal.timeout(3000),
      },
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      Answer?: Array<{ type: number; data: string }>;
    };
    const expectedType = type === "A" ? 1 : 28;
    return (data.Answer ?? [])
      .filter((a) => a.type === expectedType && typeof a.data === "string")
      .map((a) => a.data);
  } catch {
    return [];
  }
}

export async function assertSafePublicUrl(
  rawUrl: string,
  opts?: { skipDns?: boolean },
): Promise<URL> {
  const url = new URL(rawUrl.trim());
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Only http:// and https:// URLs are allowed.");
  }
  if (url.username || url.password) {
    throw new Error("URLs with embedded credentials are not allowed.");
  }
  if (url.port && url.port !== "80" && url.port !== "443") {
    throw new Error("Only standard ports (80, 443) are allowed.");
  }

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    isPrivateOrReservedIp(host)
  ) {
    throw new Error("Private, loopback, or internal hostnames are blocked (SSRF protection).");
  }

  if (!opts?.skipDns) {
    const [v4, v6] = await Promise.all([
      resolveDnsIps(host, "A"),
      resolveDnsIps(host, "AAAA"),
    ]);
    for (const ip of [...v4, ...v6]) {
      if (isPrivateOrReservedIp(ip)) {
        throw new Error("Target hostname resolves to a private or reserved IP address.");
      }
    }
  }

  return url;
}

export async function safeFetchFollowingRedirects(
  rawUrl: string,
  headers?: Record<string, string>,
  timeoutMs = 5000,
): Promise<{ response: Response; finalUrl: string }> {
  let current = rawUrl;
  for (let hop = 0; hop < 4; hop++) {
    const safeUrl = await assertSafePublicUrl(current);
    const res = await fetch(safeUrl.toString(), {
      redirect: "manual",
      headers: {
        "User-Agent": USER_AGENT,
        ...(headers ?? {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("Location");
      if (!loc) return { response: res, finalUrl: safeUrl.toString() };
      current = new URL(loc, safeUrl).toString();
      continue;
    }

    return { response: res, finalUrl: safeUrl.toString() };
  }
  throw new Error("Too many redirects while fetching target URL.");
}

export async function unfurlPublicUrl(rawUrl: string, env: Env): Promise<UnfurlResult> {
  // Validate SSRF safety before doing anything
  const safeInitial = await assertSafePublicUrl(rawUrl, { skipDns: true });
  const { normalized, hash } = await hashNormalizedUrl(safeInitial.toString());

  // Check if canonical URL already has an active published thread
  const existing = await env.DB.prepare(
    `SELECT id, title FROM posts
     WHERE normalized_url_hash = ? AND status = 'published' AND merged_into_post_id IS NULL
     ORDER BY created_at DESC LIMIT 1`,
  )
    .bind(hash)
    .first<{ id: string; title: string }>();

  // Fast path: GitHub repository via ecosyste.ms (zero GitHub rate limit cost) + fallback
  const ghRepo = parseGitHubRepoUrl(normalized);
  if (ghRepo) {
    let title = `${ghRepo.owner}/${ghRepo.repo}`;
    let description = "";
    let homepageUrl: string | null = null;
    let license: string | null = null;
    let stack: string[] = [];
    let tags: string[] = [];
    let stars: number | null = null;
    let latestReleaseTag: string | null = null;

    try {
      const ecoRes = await fetch(
        `https://repos.ecosyste.ms/api/v1/hosts/GitHub/repositories/${encodeURIComponent(ghRepo.owner)}/${encodeURIComponent(ghRepo.repo)}?mailto=ops@openkipu.dev`,
        {
          headers: { "User-Agent": USER_AGENT },
          signal: AbortSignal.timeout(4500),
        },
      );
      if (ecoRes.ok) {
        const eco = (await ecoRes.json()) as {
          description?: string | null;
          homepage?: string | null;
          license?: string | null;
          language?: string | null;
          topics?: string[];
          stargazers_count?: number;
        };
        if (eco.description) {
          description = sanitizeText(eco.description).slice(0, 220);
          title = `${ghRepo.repo} — ${description}`.slice(0, 140);
        }
        if (eco.homepage && /^https?:\/\//i.test(eco.homepage)) {
          homepageUrl = eco.homepage;
        }
        if (eco.license) license = eco.license;
        if (eco.language) stack.push(eco.language);
        if (Array.isArray(eco.topics)) {
          tags = eco.topics.slice(0, 5).map((t) => String(t).toLowerCase());
        }
        if (typeof eco.stargazers_count === "number") {
          stars = eco.stargazers_count;
        }
      }
    } catch {
      // fall through to GitHub REST fallback
    }

    if (!description) {
      try {
        const ghToken = (env as Env & { GITHUB_TOKEN?: string }).GITHUB_TOKEN;
        const ghRes = await fetch(
          `https://api.github.com/repos/${encodeURIComponent(ghRepo.owner)}/${encodeURIComponent(ghRepo.repo)}`,
          {
            headers: {
              "User-Agent": USER_AGENT,
              Accept: "application/vnd.github+json",
              ...(ghToken ? { Authorization: `Bearer ${ghToken}` } : {}),
            },
            signal: AbortSignal.timeout(4500),
          },
        );
        if (ghRes.ok) {
          const repo = (await ghRes.json()) as {
            description?: string | null;
            homepage?: string | null;
            license?: { spdx_id?: string | null } | null;
            language?: string | null;
            topics?: string[];
            stargazers_count?: number;
          };
          if (repo.description) {
            description = sanitizeText(repo.description).slice(0, 220);
            title = `${ghRepo.repo} — ${description}`.slice(0, 140);
          }
          if (repo.homepage && /^https?:\/\//i.test(repo.homepage)) {
            homepageUrl = repo.homepage;
          }
          if (repo.license?.spdx_id && repo.license.spdx_id !== "NOASSERTION") {
            license = repo.license.spdx_id;
          }
          if (repo.language) stack = [repo.language];
          if (Array.isArray(repo.topics)) {
            tags = repo.topics.slice(0, 5).map((t) => String(t).toLowerCase());
          }
          if (typeof repo.stargazers_count === "number") stars = repo.stargazers_count;
        }
      } catch {
        // leave basic repo fields
      }
    }

    return {
      url: rawUrl,
      normalized_url: normalized,
      normalized_url_hash: hash,
      suggested_kind: "build",
      title,
      description,
      repo_url: normalized,
      homepage_url: homepageUrl,
      license,
      is_osi_approved: license ? isOsiApprovedSpdx(license) : null,
      stack,
      tags,
      stars,
      latest_release_tag: latestReleaseTag,
      existing_post_id: existing?.id ?? null,
      existing_post_title: existing?.title ?? null,
    };
  }

  // Generic article path: SSRF-safe fetch + streaming HTMLRewriter metadata extraction
  const { response, finalUrl } = await safeFetchFollowingRedirects(
    safeInitial.toString(),
    { Accept: "text/html,application/xhtml+xml" },
  );

  if (response.headers.get("TDM-Reservation") === "1") {
    return {
      url: finalUrl,
      normalized_url: normalized,
      normalized_url_hash: hash,
      suggested_kind: "news",
      title: new URL(finalUrl).hostname,
      description: "",
      repo_url: null,
      homepage_url: finalUrl,
      license: null,
      is_osi_approved: null,
      stack: [],
      tags: [],
      stars: null,
      latest_release_tag: null,
      existing_post_id: existing?.id ?? null,
      existing_post_title: existing?.title ?? null,
    };
  }

  const ct = (response.headers.get("Content-Type") ?? "").toLowerCase();
  if (!response.ok || !ct.includes("text/html")) {
    return {
      url: finalUrl,
      normalized_url: normalized,
      normalized_url_hash: hash,
      suggested_kind: "news",
      title: new URL(finalUrl).hostname,
      description: "",
      repo_url: null,
      homepage_url: finalUrl,
      license: null,
      is_osi_approved: null,
      stack: [],
      tags: [],
      stars: null,
      latest_release_tag: null,
      existing_post_id: existing?.id ?? null,
      existing_post_title: existing?.title ?? null,
    };
  }

  let pageTitle = "";
  let ogTitle = "";
  let ogDesc = "";
  let metaDesc = "";
  let robotsMeta = "";

  const transformed = new HTMLRewriter()
    .on("title", {
      text(chunk) {
        if (pageTitle.length < 220) pageTitle += chunk.text;
      },
    })
    .on('meta[property="og:title"]', {
      element(el) {
        const content = el.getAttribute("content");
        if (content && !ogTitle) ogTitle = content;
      },
    })
    .on('meta[property="og:description"]', {
      element(el) {
        const content = el.getAttribute("content");
        if (content && !ogDesc) ogDesc = content;
      },
    })
    .on('meta[name="description"]', {
      element(el) {
        const content = el.getAttribute("content");
        if (content && !metaDesc) metaDesc = content;
      },
    })
    .on('meta[name="robots"]', {
      element(el) {
        const content = el.getAttribute("content");
        if (content) robotsMeta = content.toLowerCase();
      },
    })
    .transform(response);

  // Drain only up to 96 KB to avoid buffering huge HTML bodies
  if (transformed.body) {
    const reader = transformed.body.getReader();
    let total = 0;
    try {
      while (total < 96 * 1024) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value?.byteLength ?? 0;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }

  const nosnippet = robotsMeta.includes("nosnippet") || robotsMeta.includes("noindex");
  const title = sanitizeText(ogTitle || pageTitle || new URL(finalUrl).hostname).slice(0, 180);
  const description = nosnippet
    ? ""
    : sanitizeText(ogDesc || metaDesc || "").slice(0, 200);

  return {
    url: finalUrl,
    normalized_url: normalized,
    normalized_url_hash: hash,
    suggested_kind: "news",
    title,
    description,
    repo_url: null,
    homepage_url: finalUrl,
    license: null,
    is_osi_approved: null,
    stack: [],
    tags: [],
    stars: null,
    latest_release_tag: null,
    existing_post_id: existing?.id ?? null,
    existing_post_title: existing?.title ?? null,
  };
}
