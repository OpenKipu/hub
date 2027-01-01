import { sha256Hex } from "./crypto.ts";

const TRACKING_PARAM_EXACT = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "igshid",
  "mc_cid",
  "mc_eid",
  "ref",
  "source",
  "si",
  "feature",
  "ab_channel",
  "notification_click_id",
]);

export function normalizeCanonicalUrl(raw: string): string {
  const parsed = new URL(raw.trim());
  parsed.protocol = parsed.protocol.toLowerCase();
  parsed.hostname = parsed.hostname.toLowerCase();

  // Strip default ports
  if (
    (parsed.protocol === "https:" && parsed.port === "443") ||
    (parsed.protocol === "http:" && parsed.port === "80")
  ) {
    parsed.port = "";
  }

  // Strip www. and m. prefixes when safe
  if (parsed.hostname.startsWith("www.")) {
    parsed.hostname = parsed.hostname.slice(4);
  } else if (parsed.hostname === "m.youtube.com") {
    parsed.hostname = "youtube.com";
  }

  parsed.hash = "";

  // Domain-specific canonical rules
  if (parsed.hostname === "youtu.be") {
    const vid = parsed.pathname.replace(/^\/+|\/+$/g, "");
    if (vid) {
      return `https://youtube.com/watch?v=${encodeURIComponent(vid)}`;
    }
  }

  if (parsed.hostname === "arxiv.org" && parsed.pathname.startsWith("/pdf/")) {
    const id = parsed.pathname
      .slice("/pdf/".length)
      .replace(/\.pdf$/i, "")
      .replace(/\/+$/, "");
    if (id) {
      return `https://arxiv.org/abs/${id}`;
    }
  }

  if (parsed.hostname === "github.com") {
    const cleanPath = parsed.pathname
      .replace(/\/+$/, "")
      .replace(/\.git$/i, "")
      .replace(/\/tree\/(main|master)$/i, "");
    const parts = cleanPath.split("/").filter(Boolean);
    if (parts.length === 2) {
      return `https://github.com/${parts[0]}/${parts[1]}`;
    }
    parsed.pathname = cleanPath || "/";
  }

  // Strip tracking query params and sort remainder
  const kept: Array<[string, string]> = [];
  parsed.searchParams.forEach((value, key) => {
    const lk = key.toLowerCase();
    if (lk.startsWith("utm_") || TRACKING_PARAM_EXACT.has(lk)) return;
    kept.push([key, value]);
  });
  kept.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  parsed.search = "";
  for (const [k, v] of kept) {
    parsed.searchParams.append(k, v);
  }

  if (parsed.pathname.length > 1 && parsed.pathname.endsWith("/")) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  }

  let out = parsed.toString();
  if (out.endsWith("/") && parsed.pathname !== "/") {
    out = out.slice(0, -1);
  }
  return out;
}

export async function hashNormalizedUrl(
  raw: string,
): Promise<{ normalized: string; hash: string }> {
  const normalized = normalizeCanonicalUrl(raw);
  const hash = await sha256Hex(normalized.toLowerCase());
  return { normalized, hash };
}

export function parseGitHubRepoUrl(
  raw: string | null | undefined,
): { owner: string; repo: string; fullName: string } | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    if (u.hostname !== "github.com" && u.hostname !== "www.github.com") {
      return null;
    }
    const clean = u.pathname
      .replace(/\/+$/, "")
      .replace(/\.git$/i, "")
      .replace(/\/tree\/(main|master).*$/i, "");
    const parts = clean.split("/").filter(Boolean);
    if (parts.length < 2) return null;
    const owner = parts[0];
    const repo = parts[1];
    // Reject issue/pull/release/non-repo subpaths when length > 2
    if (parts.length > 2) return null;
    if (!/^[a-zA-Z0-9_.-]+$/.test(owner) || !/^[a-zA-Z0-9_.-]+$/.test(repo)) {
      return null;
    }
    return { owner, repo, fullName: `${owner}/${repo}` };
  } catch {
    return null;
  }
}

export function parseGitHubPrUrl(
  raw: string | null | undefined,
): { owner: string; repo: string; fullName: string; prNumber: number } | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    if (u.hostname !== "github.com" && u.hostname !== "www.github.com") {
      return null;
    }
    const parts = u.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
    if (parts.length < 4 || parts[2] !== "pull") return null;
    const owner = parts[0];
    const repo = parts[1];
    const prNumber = Number(parts[3]);
    if (
      !/^[a-zA-Z0-9_.-]+$/.test(owner) ||
      !/^[a-zA-Z0-9_.-]+$/.test(repo) ||
      !Number.isInteger(prNumber) ||
      prNumber <= 0
    ) {
      return null;
    }
    return { owner, repo, fullName: `${owner}/${repo}`, prNumber };
  } catch {
    return null;
  }
}
