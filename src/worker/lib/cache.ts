import type { Context } from "hono";
import type { AppEnv } from "./auth.ts";
import { isLocalHostUrl } from "./origin.ts";

async function etagFromBytes(buf: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", buf);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < 8; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return `W/"${hex}"`;
}

export interface EdgeCacheOptions {
  maxAge: number;
  sMaxAge?: number;
  swr?: number;
  varyAccept?: boolean;
  cacheTag?: string;
}

function wantsMdFromRequest(req: Request): boolean {
  const accept = req.headers.get("Accept") ?? "";
  if (!accept.includes("text/markdown")) return false;
  const mdIdx = accept.indexOf("text/markdown");
  const htmlIdx = accept.indexOf("text/html");
  if (htmlIdx !== -1 && htmlIdx < mdIdx) return false;
  return true;
}

function buildCacheControl(opts: EdgeCacheOptions): string {
  const sMax = opts.sMaxAge ?? opts.maxAge;
  const swr = opts.swr ?? Math.max(60, sMax * 4);
  return `public, max-age=${opts.maxAge}, s-maxage=${sMax}, stale-while-revalidate=${swr}`;
}

function etagMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  const norm = (val: string) => val.trim().replace(/^W\//, "");
  const target = norm(etag);
  return header.split(",").some((part) => norm(part) === target);
}

function getEdgeCache(): Cache | null {
  try {
    const c = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
    return c ?? null;
  } catch {
    return null;
  }
}

export async function withEdgeCache(
  c: Context<AppEnv>,
  opts: EdgeCacheOptions,
  producer: () => Promise<Response>,
): Promise<Response> {
  const req = c.req.raw;
  const isAnon = !req.headers.get("Cookie") && !req.headers.get("Authorization");
  if (!isAnon) {
    const fresh = await producer();
    const headers = new Headers(fresh.headers);
    headers.set("Cache-Control", "private, no-store");
    const existingVary = headers.get("Vary") ?? "";
    const varyParts = existingVary
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const token of ["Cookie", "Authorization"]) {
      if (!varyParts.some((v) => v.toLowerCase() === token.toLowerCase())) {
        varyParts.push(token);
      }
    }
    headers.set("Vary", varyParts.join(", "));
    headers.set("X-Edge-Cache", "BYPASS");
    return new Response(fresh.body, { status: fresh.status, headers });
  }
  const isLocal = isLocalHostUrl(req.url);
  const canUseEdgeCache = req.method === "GET" && isAnon && !isLocal;
  const ifNoneMatch = req.headers.get("If-None-Match");
  const cacheControl = buildCacheControl(opts);

  let cacheKey: Request | null = null;
  const edgeCache = canUseEdgeCache ? getEdgeCache() : null;

  if (edgeCache) {
    const keyUrl = new URL(req.url);
    if (opts.varyAccept) {
      keyUrl.searchParams.set("__fmt", wantsMdFromRequest(req) ? "md" : "html");
    }
    cacheKey = new Request(keyUrl.toString(), { method: "GET" });
    try {
      const cached = await edgeCache.match(cacheKey);
      if (cached) {
        const cachedEtag = cached.headers.get("ETag");
        if (cachedEtag && etagMatches(ifNoneMatch, cachedEtag)) {
          return new Response(null, {
            status: 304,
            headers: {
              ETag: cachedEtag,
              "Cache-Control": cached.headers.get("Cache-Control") ?? cacheControl,
              ...(opts.varyAccept ? { Vary: "Accept" } : {}),
            },
          });
        }
        const headers = new Headers(cached.headers);
        headers.set("X-Edge-Cache", "HIT");
        return new Response(cached.body, {
          status: cached.status,
          headers,
        });
      }
    } catch {
      // Cache lookup failed; fall through to producer
    }
  }

  const fresh = await producer();
  if (fresh.status !== 200) {
    return fresh;
  }

  const buf = await fresh.arrayBuffer();
  const etag = await etagFromBytes(buf);

  const headers = new Headers(fresh.headers);
  headers.set("ETag", etag);
  headers.set("Cache-Control", cacheControl);
  if (opts.cacheTag) {
    headers.set("Cache-Tag", opts.cacheTag);
  }
  if (opts.varyAccept) {
    const existingVary = headers.get("Vary");
    if (!existingVary) headers.set("Vary", "Accept");
    else if (!/\baccept\b/i.test(existingVary)) headers.set("Vary", `${existingVary}, Accept`);
  }

  // Never persist origin-specific CORS headers in the shared edge cache.
  const cacheHeaders = new Headers(headers);
  cacheHeaders.delete("Access-Control-Allow-Origin");
  cacheHeaders.delete("Access-Control-Allow-Credentials");
  cacheHeaders.delete("Access-Control-Allow-Methods");
  cacheHeaders.delete("Access-Control-Allow-Headers");
  const responseForCache = new Response(buf, { status: 200, headers: cacheHeaders });

  if (edgeCache && cacheKey) {
    try {
      const putPromise = edgeCache.put(cacheKey, responseForCache.clone());
      try {
        c.executionCtx.waitUntil(putPromise.catch(() => {}));
      } catch {
        putPromise.catch(() => {});
      }
    } catch {
      // ignore cache store failures
    }
  }

  if (etagMatches(ifNoneMatch, etag)) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        "Cache-Control": cacheControl,
        ...(opts.varyAccept ? { Vary: "Accept" } : {}),
      },
    });
  }

  headers.set("X-Edge-Cache", canUseEdgeCache ? "MISS" : "BYPASS");
  return new Response(buf, { status: 200, headers });
}
