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

function parseIpv4ToInt(ip: string): number | null {
  const v4Parts = ip.split(".");
  if (v4Parts.length !== 4 || !v4Parts.every((p) => /^\d{1,3}$/.test(p))) {
    return null;
  }
  const nums = v4Parts.map(Number);
  if (nums.some((n) => n < 0 || n > 255)) return null;
  return (((nums[0] << 24) | (nums[1] << 16) | (nums[2] << 8) | nums[3]) >>> 0);
}

function isPrivateIpv4Int(n: number): boolean {
  const inCidr = (base: number, bits: number): boolean => {
    const mask = bits === 0 ? 0 : ((0xffffffff << (32 - bits)) >>> 0);
    return (n & mask) === (base & mask);
  };
  return (
    inCidr(0x00000000, 8) || // 0.0.0.0/8
    inCidr(0x0a000000, 8) || // 10.0.0.0/8
    inCidr(0x64400000, 10) || // 100.64.0.0/10 (CGNAT)
    inCidr(0x7f000000, 8) || // 127.0.0.0/8 (loopback)
    inCidr(0xa9fe0000, 16) || // 169.254.0.0/16 (link-local / metadata)
    inCidr(0xac100000, 12) || // 172.16.0.0/12
    inCidr(0xc0000000, 24) || // 192.0.0.0/24
    inCidr(0xc0000200, 24) || // 192.0.2.0/24 (TEST-NET-1)
    inCidr(0xc0a80000, 16) || // 192.168.0.0/16
    inCidr(0xc6120000, 15) || // 198.18.0.0/15 (benchmark)
    inCidr(0xc6336400, 24) || // 198.51.100.0/24 (TEST-NET-2)
    inCidr(0xcb007100, 24) || // 203.0.113.0/24 (TEST-NET-3)
    inCidr(0xe0000000, 3) // 224.0.0.0/3 (multicast + reserved)
  );
}

function parseIpv6ToBigInt(ipRaw: string): bigint | null {
  let ip = ipRaw.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx);
  if (!ip.includes(":")) return null;

  // Convert trailing embedded IPv4 dotted-quad into two hex groups
  const lastColon = ip.lastIndexOf(":");
  const tail = ip.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4Int = parseIpv4ToInt(tail);
    if (v4Int === null) return null;
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const dblIdx = ip.indexOf("::");
  if (dblIdx !== -1 && ip.indexOf("::", dblIdx + 1) !== -1) {
    return null; // multiple :: forbidden
  }

  let groups: string[];
  if (dblIdx !== -1) {
    const left = ip.slice(0, dblIdx).split(":").filter(Boolean);
    const right = ip.slice(dblIdx + 2).split(":").filter(Boolean);
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...Array(missing).fill("0"), ...right];
  } else {
    groups = ip.split(":");
    if (groups.length !== 8) return null;
  }

  let val = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    val = (val << 16n) | BigInt(parseInt(g, 16));
  }
  return val;
}

function inIpv6Cidr(val: bigint, prefixHex: string, bits: number): boolean {
  const prefix = BigInt(prefixHex);
  const shift = BigInt(128 - bits);
  return (val >> shift) === (prefix >> shift);
}

export function isPrivateOrReservedIp(ipRaw: string): boolean {
  const ip = ipRaw.trim().toLowerCase().replace(/^\[|\]$/g, "");
  // Only run IPv4 check when string looks like a dotted-numeric IPv4 literal
  if (/^\d+(?:\.\d+)*$/.test(ip)) {
    const v4 = parseIpv4ToInt(ip);
    if (v4 === null) return true;
    return isPrivateIpv4Int(v4);
  }

  if (ip.includes(":")) {
    const v6 = parseIpv6ToBigInt(ip);
    if (v6 === null) return true; // malformed IPv6 fails closed
    // Unspecified (::) and loopback (::1) and deprecated IPv4-compatible (::/96)
    if (v6 === 0n || v6 === 1n) return true;
    if (inIpv6Cidr(v6, "0x0", 96)) return true;
    // IPv4-mapped (::ffff:0:0/96)
    if (inIpv6Cidr(v6, "0x00000000000000000000ffff00000000", 96)) {
      const embeddedV4 = Number(v6 & 0xffffffffn) >>> 0;
      return isPrivateIpv4Int(embeddedV4);
    }
    // NAT64 well-known (64:ff9b::/96) and local-use (64:ff9b:1::/48)
    if (inIpv6Cidr(v6, "0x0064ff9b000000000000000000000000", 96)) {
      const embeddedV4 = Number(v6 & 0xffffffffn) >>> 0;
      return isPrivateIpv4Int(embeddedV4);
    }
    if (inIpv6Cidr(v6, "0x0064ff9b000100000000000000000000", 48)) return true;
    // Discard-only (100::/64)
    if (inIpv6Cidr(v6, "0x01000000000000000000000000000000", 64)) return true;
    // Teredo (2001:0000::/32)
    if (inIpv6Cidr(v6, "0x20010000000000000000000000000000", 32)) return true;
    // Documentation (2001:db8::/32)
    if (inIpv6Cidr(v6, "0x20010db8000000000000000000000000", 32)) return true;
    // 6to4 (2002::/16) — extract embedded IPv4 in bits 16..47
    if (inIpv6Cidr(v6, "0x20020000000000000000000000000000", 16)) {
      const embeddedV4 = Number((v6 >> 80n) & 0xffffffffn) >>> 0;
      return isPrivateIpv4Int(embeddedV4);
    }
    // ULA (fc00::/7)
    if (inIpv6Cidr(v6, "0xfc000000000000000000000000000000", 7)) return true;
    // Link-local (fe80::/10)
    if (inIpv6Cidr(v6, "0xfe800000000000000000000000000000", 10)) return true;
    // Deprecated site-local (fec0::/10)
    if (inIpv6Cidr(v6, "0xfec00000000000000000000000000000", 10)) return true;
    // Multicast (ff00::/8)
    if (inIpv6Cidr(v6, "0xff000000000000000000000000000000", 8)) return true;
    return false;
  }

  return false;
}

function isLiteralIp(host: string): boolean {
  const clean = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return parseIpv4ToInt(clean) !== null || clean.includes(":");
}

async function resolveDnsIps(
  hostname: string,
  type: "A" | "AAAA",
): Promise<{ ok: boolean; ips: string[] }> {
  try {
    const res = await fetch(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=${type}`,
      {
        headers: { Accept: "application/dns-json" },
        signal: AbortSignal.timeout(3000),
      },
    );
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return { ok: false, ips: [] };
    }
    const data = (await res.json()) as {
      Answer?: Array<{ type: number; data: string }>;
    };
    const expectedType = type === "A" ? 1 : 28;
    const ips = (data.Answer ?? [])
      .filter((a) => a.type === expectedType && typeof a.data === "string")
      .map((a) => a.data);
    return { ok: true, ips };
  } catch {
    return { ok: false, ips: [] };
  }
}

export async function readResponseTextCapped(
  res: Response,
  maxBytes = 512 * 1024,
): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const remaining = maxBytes - total;
        if (value.byteLength > remaining) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
          break;
        }
        chunks.push(value);
        total += value.byteLength;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const ch of chunks) {
    merged.set(ch, offset);
    offset += ch.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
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
    host === "openkipu.dev" ||
    host.endsWith(".openkipu.dev") ||
    isPrivateOrReservedIp(host)
  ) {
    throw new Error("Private, loopback, or internal hostnames are blocked (SSRF protection).");
  }

  if (!opts?.skipDns && !isLiteralIp(host)) {
    const [v4, v6] = await Promise.all([
      resolveDnsIps(host, "A"),
      resolveDnsIps(host, "AAAA"),
    ]);
    const allIps = [...v4.ips, ...v6.ips];
    if ((!v4.ok && !v6.ok) || allIps.length === 0) {
      throw new Error("Unable to verify public DNS resolution for target host.");
    }
    for (const ip of allIps) {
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
      await res.body?.cancel().catch(() => {});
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

  // Recompute canonical URL & dedupe check if redirects changed the final URL
  let finalNormalized = normalized;
  let finalHash = hash;
  let finalExisting = existing;
  if (finalUrl !== safeInitial.toString()) {
    const hFinal = await hashNormalizedUrl(finalUrl);
    finalNormalized = hFinal.normalized;
    finalHash = hFinal.hash;
    finalExisting = await env.DB.prepare(
      `SELECT id, title FROM posts
       WHERE normalized_url_hash = ? AND status = 'published' AND merged_into_post_id IS NULL
       ORDER BY created_at DESC LIMIT 1`,
    )
      .bind(finalHash)
      .first<{ id: string; title: string }>();
  }

  if (response.headers.get("TDM-Reservation") === "1") {
    await response.body?.cancel().catch(() => {});
    return {
      url: finalUrl,
      normalized_url: finalNormalized,
      normalized_url_hash: finalHash,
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
      existing_post_id: finalExisting?.id ?? null,
      existing_post_title: finalExisting?.title ?? null,
    };
  }

  const ct = (response.headers.get("Content-Type") ?? "").toLowerCase();
  if (!response.ok || !ct.includes("text/html")) {
    await response.body?.cancel().catch(() => {});
    return {
      url: finalUrl,
      normalized_url: finalNormalized,
      normalized_url_hash: finalHash,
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
      existing_post_id: finalExisting?.id ?? null,
      existing_post_title: finalExisting?.title ?? null,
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
    normalized_url: finalNormalized,
    normalized_url_hash: finalHash,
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
    existing_post_id: finalExisting?.id ?? null,
    existing_post_title: finalExisting?.title ?? null,
  };
}
