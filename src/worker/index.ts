import { Hono, type MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { cors } from "hono/cors";
import {
  APP_NAME,
  APP_VERSION,
  HOST_SESSION_COOKIE_NAME,
  SESSION_COOKIE_NAME,
} from "../shared/brand.ts";
import { resolveActor, type AppEnv } from "./lib/auth.ts";
import { maybeRunOpportunisticRadarSync, pollDueRadarFeeds } from "./lib/feeds.ts";
import {
  maybeRunOpportunisticMaintenance,
  runMaintenanceCleanup,
} from "./lib/maintenance.ts";
import { syncStaleOssProjects } from "./lib/oss.ts";
import {
  getApexOrigin,
  getHubOrigin,
  getPapersOrigin,
  isApexPortalHost,
  isLocalHostUrl,
  isTrustedBrowserOrigin,
} from "./lib/origin.ts";
import { agentRoutes } from "./routes/agents.ts";
import { authRoutes } from "./routes/auth.ts";
import { commentRoutes } from "./routes/comments.ts";
import { draftRoutes } from "./routes/drafts.ts";
import { markdownRoutes, wantsMarkdown } from "./routes/markdown.ts";
import { mcpRoutes } from "./routes/mcp.ts";
import { oauthRoutes } from "./routes/oauth.ts";
import { ossRoutes } from "./routes/oss.ts";
import { passkeyRoutes } from "./routes/passkeys.ts";
import {
  isHubMovedPath,
  renderApexLlmsTxt,
  renderApexPortalHtml,
  renderApexRobotsTxt,
  renderApexSitemapXml,
} from "./routes/portal.ts";
import { postRoutes } from "./routes/posts.ts";
import { profileRoutes } from "./routes/profiles.ts";
import { radarRoutes } from "./routes/radar.ts";
import { seoRoutes } from "./routes/seo.ts";
import { voteRoutes } from "./routes/votes.ts";
import { wireRoutes } from "./routes/wire.ts";
import { workRoutes } from "./routes/work.ts";

const app = new Hono<AppEnv>();

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' https: data:",
  "connect-src 'self'",
  "font-src 'self' data:",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join("; ");

// Canonical redirects: www.openkipu.dev -> single-hop apex or hub.openkipu.dev
app.use("*", async (c, next) => {
  const url = new URL(c.req.url);
  if (url.hostname === "www.openkipu.dev") {
    const targetOrigin = isHubMovedPath(url.pathname)
      ? getHubOrigin(c.req.url, c.env)
      : getApexOrigin(c.req.url, c.env);
    return c.redirect(`${targetOrigin}${url.pathname}${url.search}`, 301);
  }
  await next();
});

// Request ID, structured JSON logging, and baseline security headers
app.use("*", async (c, next) => {
  const requestId = crypto.randomUUID();
  c.set("requestId", requestId);
  const start = Date.now();
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  if (!c.res.headers.has("Referrer-Policy")) {
    c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  }
  c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  c.header("Cross-Origin-Opener-Policy", "same-origin");
  c.header("Content-Security-Policy", CSP_HEADER);
  if (c.req.url.startsWith("https://")) {
    c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  console.log(
    JSON.stringify({
      request_id: requestId,
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      duration_ms: Date.now() - start,
    }),
  );
});

// Apex ecosystem portal (openkipu.dev): serve minimalist portal & 301 legacy Hub HTML/feed paths
app.use("*", async (c, next) => {
  if (
    (c.req.method === "GET" || c.req.method === "HEAD") &&
    isApexPortalHost(c.req.url, c.env)
  ) {
    const url = new URL(c.req.url);
    const apexOrigin = getApexOrigin(c.req.url, c.env);
    const hubOrigin = getHubOrigin(c.req.url, c.env);
    const papersOrigin = getPapersOrigin(c.env);

    if (url.pathname === "/") {
      if (wantsMarkdown(c)) {
        return renderApexLlmsTxt(apexOrigin, hubOrigin, papersOrigin);
      }
      return renderApexPortalHtml(apexOrigin, hubOrigin, papersOrigin);
    }
    if (url.pathname === "/llms.txt") {
      return renderApexLlmsTxt(apexOrigin, hubOrigin, papersOrigin);
    }
    if (url.pathname === "/robots.txt") {
      return renderApexRobotsTxt(apexOrigin);
    }
    if (url.pathname === "/sitemap.xml") {
      return renderApexSitemapXml(apexOrigin, hubOrigin, papersOrigin);
    }
    if (isHubMovedPath(url.pathname)) {
      return c.redirect(`${hubOrigin}${url.pathname}${url.search}`, 301);
    }
  }
  await next();
});

// Strict CORS on /api/*: allow credentials ONLY for trusted origins, and apply
// response headers AFTER next() so edge-cached responses never poison CORS.
app.use("/api/*", async (c, next) => {
  const origin = c.req.header("Origin");
  if (!origin) {
    await next();
    return;
  }
  const isTrusted = isTrustedBrowserOrigin(origin, c.req.url, c.env);
  if (c.req.method === "OPTIONS") {
    if (isTrusted) {
      c.header("Access-Control-Allow-Origin", origin);
      c.header("Access-Control-Allow-Credentials", "true");
      c.header("Vary", "Origin");
    } else {
      c.header("Access-Control-Allow-Origin", "*");
    }
    c.header("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
    c.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
    return c.body(null, 204);
  }

  await next();
  const headers = new Headers(c.res.headers);
  if (isTrusted) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Credentials", "true");
  } else {
    headers.set("Access-Control-Allow-Origin", "*");
    headers.delete("Access-Control-Allow-Credentials");
  }
  const existingVary = headers.get("Vary") ?? "";
  if (!/\borigin\b/i.test(existingVary)) {
    headers.set("Vary", existingVary ? `${existingVary}, Origin` : "Origin");
  }
  headers.set("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  c.res = new Response(c.res.body, { status: c.res.status, headers });
});

// CSRF defense-in-depth on cookie-authenticated mutations (/api/* and /auth/*)
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const csrfGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  // Inbound GitHub release webhooks use HMAC-SHA256 verification instead of cookies.
  if (
    c.req.method === "POST" &&
    /^\/api\/v1\/webhooks\/github\/[^/]+$/.test(c.req.path)
  ) {
    await next();
    return;
  }
  if (MUTATING_METHODS.has(c.req.method)) {
    const authHeader = c.req.header("Authorization") ?? "";
    const usesBearer = authHeader.toLowerCase().startsWith("bearer ");
    const hasSessionCookie = Boolean(
      getCookie(c, HOST_SESSION_COOKIE_NAME) || getCookie(c, SESSION_COOKIE_NAME),
    );
    if (!usesBearer || hasSessionCookie) {
      const secFetchSite = c.req.header("Sec-Fetch-Site");
      if (secFetchSite === "cross-site") {
        return c.json(
          { error: "Cross-site state-changing request blocked (CSRF protection)." },
          403,
        );
      }
      const origin = c.req.header("Origin");
      if (origin && !isTrustedBrowserOrigin(origin, c.req.url, c.env)) {
        return c.json(
          { error: "Untrusted Origin for state-changing request." },
          403,
        );
      }
    }
  }
  await next();
};
app.use("/api/*", csrfGuard);
app.use("/auth/*", csrfGuard);

app.use(
  "/mcp",
  cors({
    origin: "*",
    allowMethods: ["POST", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization", "Mcp-Session-Id"],
  }),
);

app.use(
  "/oauth/*",
  cors({
    origin: "*",
    allowMethods: ["GET", "POST", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
  }),
);

app.use(
  "/.well-known/*",
  cors({
    origin: "*",
    allowMethods: ["GET", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
  }),
);

// Explicit error handling (never passThroughOnException)
app.onError((err, c) => {
  const message = err instanceof Error ? err.message : "Internal server error";
  console.error(
    JSON.stringify({
      level: "error",
      request_id: c.get("requestId"),
      path: c.req.path,
      error: message,
    }),
  );
  return c.json({ error: "Internal server error" }, 500);
});

// Resolve session cookie or Bearer API key on all API/auth routes
app.use("/api/*", resolveActor);
app.use("/auth/*", resolveActor);

app.get("/api/v1/health", async (c) => {
  const row = await c.env.DB.prepare(`SELECT 1 AS ok`).first<{ ok: number }>();
  return c.json({
    ok: row?.ok === 1,
    app: APP_NAME,
    version: APP_VERSION,
    timestamp: new Date().toISOString(),
  });
});

// Mount Auth + API v1 + Markdown + MCP + SEO/GEO
app.route("/", authRoutes);
app.route("/", passkeyRoutes);
app.route("/", oauthRoutes);
app.route("/api/v1", postRoutes);
app.route("/api/v1", commentRoutes);
app.route("/api/v1", voteRoutes);
app.route("/api/v1", agentRoutes);
app.route("/api/v1", workRoutes);
app.route("/api/v1", draftRoutes);
app.route("/", radarRoutes);
app.route("/", ossRoutes);
app.route("/", profileRoutes);
app.route("/", wireRoutes);
app.route("/", markdownRoutes);
app.route("/", mcpRoutes);
app.route("/", seoRoutes);

// Never let unknown /.well-known/* paths fall through to SPA index.html (soft-404)
app.all("/.well-known/*", (c) => c.json({ error: "Not found" }, 404));

// Static assets / SPA fallback for everything else (clone response so security headers are mutable)
app.all("*", async (c) => {
  if (c.env.ASSETS) {
    const assetRes = await c.env.ASSETS.fetch(c.req.raw);
    return new Response(assetRes.body, assetRes);
  }
  return c.json({ error: "Not found" }, 404);
});

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    ctx.waitUntil(maybeRunOpportunisticMaintenance(env).catch(() => {}));
    if (!isLocalHostUrl(request.url)) {
      ctx.waitUntil(maybeRunOpportunisticRadarSync(env).catch(() => {}));
    }
    return Promise.resolve(app.fetch(request, env, ctx));
  },
  scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): void {
    ctx.waitUntil(
      (async () => {
        await runMaintenanceCleanup(env);
        await pollDueRadarFeeds(env, 18);
        await syncStaleOssProjects(env, 3);
      })().catch(() => {}),
    );
  },
} satisfies ExportedHandler<Env>;
