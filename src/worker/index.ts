import { Hono } from "hono";
import { cors } from "hono/cors";
import { APP_NAME, APP_VERSION } from "../shared/brand.ts";
import { resolveActor, type AppEnv } from "./lib/auth.ts";
import { agentRoutes } from "./routes/agents.ts";
import { authRoutes } from "./routes/auth.ts";
import { commentRoutes } from "./routes/comments.ts";
import { markdownRoutes } from "./routes/markdown.ts";
import { mcpRoutes } from "./routes/mcp.ts";
import { oauthRoutes } from "./routes/oauth.ts";
import { passkeyRoutes } from "./routes/passkeys.ts";
import { postRoutes } from "./routes/posts.ts";
import { voteRoutes } from "./routes/votes.ts";
import { workRoutes } from "./routes/work.ts";

const app = new Hono<AppEnv>();

// Request ID + structured JSON logging
app.use("*", async (c, next) => {
  const requestId = crypto.randomUUID();
  c.set("requestId", requestId);
  const start = Date.now();
  await next();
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

app.use(
  "/api/*",
  cors({
    origin: (origin) => origin || "*",
    allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
    credentials: true,
  }),
);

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

// Mount Auth + API v1 + Markdown + MCP
app.route("/", authRoutes);
app.route("/", passkeyRoutes);
app.route("/", oauthRoutes);
app.route("/api/v1", postRoutes);
app.route("/api/v1", commentRoutes);
app.route("/api/v1", voteRoutes);
app.route("/api/v1", agentRoutes);
app.route("/api/v1", workRoutes);
app.route("/", markdownRoutes);
app.route("/", mcpRoutes);

// Static assets / SPA fallback for everything else (including /p/:id without .md)
app.all("*", async (c) => {
  if (c.env.ASSETS) {
    return c.env.ASSETS.fetch(c.req.raw);
  }
  return c.json({ error: "Not found" }, 404);
});

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return Promise.resolve(app.fetch(request, env, ctx));
  },
} satisfies ExportedHandler<Env>;
