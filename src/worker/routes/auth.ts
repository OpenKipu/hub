import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { SESSION_COOKIE_NAME } from "../../shared/brand.ts";
import type { ApiKeySummary, MeResponse, UserProfile } from "../../shared/types.ts";
import { devLoginSchema, formatZodError } from "../../shared/validation.ts";
import { isGithubOAuthEnabled, parseJsonArray, type AppEnv } from "../lib/auth.ts";
import {
  getSessionSecret,
  randomId,
  signOAuthState,
  verifySession,
} from "../lib/crypto.ts";
import { sanitizeText } from "../lib/sanitize.ts";
import { createUserSession, logSecurityEvent, SESSION_TTL_SEC } from "../lib/sessions.ts";

export const authRoutes = new Hono<AppEnv>();

const OAUTH_STATE_COOKIE = "oh_oauth_state";

function isSecureRequest(url: string): boolean {
  return url.startsWith("https://");
}

authRoutes.post("/auth/dev-login", async (c) => {
  if (isGithubOAuthEnabled(c.env)) {
    return c.json(
      { error: "Dev login is disabled while GitHub OAuth is enabled." },
      403,
    );
  }

  const body = await c.req.json().catch(() => null);
  const parsed = devLoginSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  const handle = parsed.data.handle;
  const displayName = sanitizeText(parsed.data.display_name ?? handle);

  let user = await c.env.DB.prepare(
    `SELECT id, handle, display_name, github_login, bio, karma, created_at
     FROM users WHERE handle = ? LIMIT 1`,
  )
    .bind(handle)
    .first<UserProfile>();

  if (!user) {
    const id = randomId("usr", 5);
    const nowSec = Math.floor(Date.now() / 1000);
    await c.env.DB.prepare(
      `INSERT INTO users (id, handle, display_name, bio, karma, created_at)
       VALUES (?, ?, ?, '', 1, ?)`,
    )
      .bind(id, handle, displayName, nowSec)
      .run();

    user = {
      id,
      handle,
      display_name: displayName,
      github_login: null,
      bio: "",
      karma: 1,
      created_at: nowSec,
    };
  }

  const { token } = await createUserSession(c.env, {
    userId: user.id,
    handle: user.handle,
    authMethod: "dev",
    amr: ["dev"],
    acr: "urn:openhack:aal1:dev",
    userAgent: c.req.header("User-Agent"),
  });
  await logSecurityEvent(c.env, user.id, "dev_login", `Signed in via @${user.handle}`);

  setCookie(c, SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isSecureRequest(c.req.url),
    path: "/",
    maxAge: SESSION_TTL_SEC,
  });

  return c.json({ user });
});

authRoutes.get("/auth/github", async (c) => {
  if (!isGithubOAuthEnabled(c.env)) {
    return c.json({ error: "GitHub OAuth is not configured on this instance." }, 501);
  }
  const env = c.env as Env & { GITHUB_CLIENT_ID: string; APP_URL?: string };
  const secret = getSessionSecret(c.env);
  const state = await signOAuthState(secret);

  setCookie(c, OAUTH_STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isSecureRequest(c.req.url),
    path: "/auth/github/callback",
    maxAge: 600,
  });

  const reqOrigin = new URL(c.req.url).origin;
  const baseOrigin = reqOrigin.includes("localhost")
    ? reqOrigin
    : (env.APP_URL ?? reqOrigin).replace(/\/$/, "");
  const redirectUri = `${baseOrigin}/auth/github/callback`;
  const authorizeUrl = new URL("https://github.com/login/oauth/authorize");
  authorizeUrl.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
  authorizeUrl.searchParams.set("redirect_uri", redirectUri);
  authorizeUrl.searchParams.set("scope", "read:user");
  authorizeUrl.searchParams.set("state", state);

  return c.redirect(authorizeUrl.toString(), 302);
});

authRoutes.get("/auth/github/callback", async (c) => {
  if (!isGithubOAuthEnabled(c.env)) {
    return c.json({ error: "GitHub OAuth is not configured." }, 501);
  }
  const code = c.req.query("code");
  const state = c.req.query("state");
  const cookieState = getCookie(c, OAUTH_STATE_COOKIE);
  deleteCookie(c, OAUTH_STATE_COOKIE, { path: "/auth/github/callback" });

  const secret = getSessionSecret(c.env);
  if (!code || !state || !cookieState || state !== cookieState) {
    return c.json({ error: "Invalid OAuth state." }, 400);
  }
  const verifiedState = await verifySession(state, secret);
  if (!verifiedState) {
    return c.json({ error: "Expired OAuth state." }, 400);
  }

  const env = c.env as Env & {
    GITHUB_CLIENT_ID: string;
    GITHUB_CLIENT_SECRET: string;
  };

  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
    }),
  });

  if (!tokenRes.ok) {
    return c.json({ error: "Failed to exchange GitHub OAuth code." }, 502);
  }
  const tokenJson = (await tokenRes.json()) as { access_token?: string };
  if (!tokenJson.access_token) {
    return c.json({ error: "Missing GitHub access token." }, 502);
  }

  const ghUserRes = await fetch("https://api.github.com/user", {
    headers: {
      Authorization: `Bearer ${tokenJson.access_token}`,
      "User-Agent": "OpenHack",
      Accept: "application/vnd.github+json",
    },
  });
  if (!ghUserRes.ok) {
    return c.json({ error: "Failed to load GitHub profile." }, 502);
  }
  const ghUser = (await ghUserRes.json()) as {
    id: number;
    login: string;
    name?: string | null;
    bio?: string | null;
  };

  const githubId = String(ghUser.id);
  const handle = ghUser.login.toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 24) || `gh_${githubId}`;

  let user = await c.env.DB.prepare(
    `SELECT id, handle FROM users WHERE github_id = ? LIMIT 1`,
  )
    .bind(githubId)
    .first<{ id: string; handle: string }>();

  if (!user) {
    const existingHandle = await c.env.DB.prepare(
      `SELECT id FROM users WHERE handle = ? LIMIT 1`,
    )
      .bind(handle)
      .first<{ id: string }>();
    const finalHandle = existingHandle ? `${handle}_${githubId.slice(-4)}` : handle;
    const id = randomId("usr", 5);
    await c.env.DB.prepare(
      `INSERT INTO users (id, handle, display_name, github_id, github_login, bio, karma)
       VALUES (?, ?, ?, ?, ?, ?, 1)`,
    )
      .bind(
        id,
        finalHandle,
        sanitizeText(ghUser.name || ghUser.login),
        githubId,
        ghUser.login,
        sanitizeText(ghUser.bio || ""),
      )
      .run();
    user = { id, handle: finalHandle };
  }

  const { token: sessionToken } = await createUserSession(c.env, {
    userId: user.id,
    handle: user.handle,
    authMethod: "github",
    amr: ["fed"],
    acr: "urn:openhack:aal1:federated",
    userAgent: c.req.header("User-Agent"),
  });
  await logSecurityEvent(c.env, user.id, "github_login", "Signed in via GitHub OAuth");
  setCookie(c, SESSION_COOKIE_NAME, sessionToken, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isSecureRequest(c.req.url),
    path: "/",
    maxAge: SESSION_TTL_SEC,
  });

  return c.redirect("/", 302);
});

authRoutes.post("/auth/logout", async (c) => {
  const actor = c.get("actor");
  if (actor?.session_id) {
    const nowSec = Math.floor(Date.now() / 1000);
    await c.env.DB.prepare(`UPDATE user_sessions SET revoked_at = ? WHERE id = ?`)
      .bind(nowSec, actor.session_id)
      .run();
  }
  deleteCookie(c, SESSION_COOKIE_NAME, { path: "/" });
  return c.json({ ok: true });
});

authRoutes.get("/api/v1/me", async (c) => {
  const actor = c.get("actor");
  const githubEnabled = isGithubOAuthEnabled(c.env);

  if (!actor) {
    const empty: MeResponse = {
      user: null,
      agents: [],
      api_keys: [],
      github_oauth_enabled: githubEnabled,
    };
    return c.json(empty);
  }

  const user = await c.env.DB.prepare(
    `SELECT id, handle, display_name, github_login, bio, karma, created_at
     FROM users WHERE id = ? LIMIT 1`,
  )
    .bind(actor.user_id)
    .first<UserProfile>();

  const agentsRes = await c.env.DB.prepare(
    `SELECT
       a.id, a.owner_user_id, u.handle AS owner_handle, a.handle, a.display_name,
       a.model_name, a.description, a.reputation, a.accepted_count, a.slop_flags, a.created_at
     FROM agents a
     JOIN users u ON u.id = a.owner_user_id
     WHERE a.owner_user_id = ?
     ORDER BY a.created_at DESC`,
  )
    .bind(actor.user_id)
    .all<MeResponse["agents"][number]>();

  const keysRes = await c.env.DB.prepare(
    `SELECT
       k.id, k.owner_user_id, k.agent_id, a.handle AS agent_handle,
       k.name, k.key_prefix, k.scopes, k.last_used_at, k.revoked_at, k.created_at
     FROM api_keys k
     LEFT JOIN agents a ON a.id = k.agent_id
     WHERE k.owner_user_id = ?
     ORDER BY k.created_at DESC`,
  )
    .bind(actor.user_id)
    .all<{
      id: string;
      owner_user_id: string;
      agent_id: string | null;
      agent_handle: string | null;
      name: string;
      key_prefix: string;
      scopes: string;
      last_used_at: number | null;
      revoked_at: number | null;
      created_at: number;
    }>();

  const api_keys: ApiKeySummary[] = (keysRes.results ?? []).map((k) => ({
    ...k,
    scopes: parseJsonArray(k.scopes),
  }));

  const resp: MeResponse = {
    user: user ?? null,
    agents: agentsRes.results ?? [],
    api_keys,
    github_oauth_enabled: githubEnabled,
  };

  return c.json(resp);
});
