import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import {
  HOST_SESSION_COOKIE_NAME,
  LEGACY_SESSION_COOKIE_NAME,
  SESSION_COOKIE_NAME,
} from "../../shared/brand.ts";
import type { ApiKeySummary, MeResponse, UserProfile } from "../../shared/types.ts";
import {
  devLoginSchema,
  formatZodError,
  passwordLoginSchema,
  registerSchema,
  updateProfileSchema,
} from "../../shared/validation.ts";
import {
  isDevLoginEnabled,
  isGithubOAuthEnabled,
  isSessionFresh,
  isSessionFreshAal2,
  parseJsonArray,
  requireHumanSession,
  type AppEnv,
} from "../lib/auth.ts";
import {
  DUMMY_PASSWORD_HASH,
  getSessionSecret,
  hashPassword,
  randomId,
  sha256Hex,
  signSession,
  timingSafeEqualStrings,
  verifyPassword,
  verifySession,
} from "../lib/crypto.ts";
import {
  mapUserProfile,
  USER_PROFILE_SELECT_COLS,
  type UserProfileDbRow,
} from "../lib/db.ts";
import {
  fetchGitHubDeveloperSnapshot,
  persistGitHubSnapshot,
  type GitHubApiUser,
} from "../lib/github.ts";
import {
  getHubOrigin,
  getIdentityOrigin,
  getSessionCookieName,
  isApexPortalHost,
  isLocalHostUrl,
} from "../lib/origin.ts";
import { enforceRateLimit, getClientIp } from "../lib/ratelimit.ts";
import { sanitizeText } from "../lib/sanitize.ts";
import { createUserSession, logSecurityEvent, SESSION_TTL_SEC } from "../lib/sessions.ts";

export const authRoutes = new Hono<AppEnv>();

const OAUTH_STATE_COOKIE = "ok_oauth_state";
const HANDOFF_TTL_SEC = 30;
const LINK_INTENT_TTL_SEC = 600;

interface GitHubOAuthState {
  n: string;
  h: "hub" | "apex";
  r: string;
  l?: string;
}

function resolveTargetBase(reqUrl: string, env: Env, host: "hub" | "apex"): string {
  if (isLocalHostUrl(reqUrl)) {
    return new URL(reqUrl).origin;
  }
  return host === "hub" ? getHubOrigin(reqUrl, env) : getIdentityOrigin(reqUrl, env);
}

function appendQueryParam(base: string, path: string, key: string, value: string): string {
  const u = new URL(path, base);
  u.searchParams.set(key, value);
  return u.toString();
}

function isSecureRequest(url: string): boolean {
  return url.startsWith("https://");
}

function sanitizeReturnTo(raw: string | undefined): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) {
    return "/";
  }
  return raw;
}

function clearAllSessionCookies(c: Context<AppEnv>) {
  deleteCookie(c, HOST_SESSION_COOKIE_NAME, { path: "/", secure: true });
  deleteCookie(c, SESSION_COOKIE_NAME, { path: "/" });
  deleteCookie(c, LEGACY_SESSION_COOKIE_NAME, { path: "/" });
}

// --- Password Registration (Production) ---
authRoutes.post("/auth/register", async (c) => {
  const limited = await enforceRateLimit(c, "auth_register", 20, 600);
  if (limited) return limited;

  const body = await c.req.json().catch(() => null);
  const parsed = registerSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  const handle = parsed.data.handle;
  if (handle === "openkipu" || handle === "dcr_registry") {
    return c.json({ error: "System account handles cannot use dev-login." }, 403);
  }
  const displayName = sanitizeText(parsed.data.display_name ?? handle);

  const existing = await c.env.DB.prepare(`SELECT id FROM users WHERE handle = ? LIMIT 1`)
    .bind(handle)
    .first<{ id: string }>();

  if (existing) {
    return c.json({ error: `Handle '${handle}' is already registered.` }, 409);
  }

  const id = randomId("usr", 5);
  const nowSec = Math.floor(Date.now() / 1000);
  const passwordHash = await hashPassword(parsed.data.password);

  await c.env.DB.prepare(
    `INSERT INTO users (id, handle, display_name, bio, karma, password_hash, created_at)
     VALUES (?, ?, ?, '', 1, ?, ?)`,
  )
    .bind(id, handle, displayName, passwordHash, nowSec)
    .run();

  const user: UserProfile = {
    id,
    handle,
    display_name: displayName,
    github_login: null,
    bio: "",
    karma: 1,
    created_at: nowSec,
  };

  const { token } = await createUserSession(c.env, {
    userId: user.id,
    handle: user.handle,
    authMethod: "password",
    amr: ["pwd"],
    acr: "urn:openkipu:aal1:password",
    userAgent: c.req.header("User-Agent"),
  });
  await logSecurityEvent(c.env, user.id, "password_register", `Created account @${user.handle}`);

  setCookie(c, getSessionCookieName(c.req.url), token, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isSecureRequest(c.req.url),
    path: "/",
    maxAge: SESSION_TTL_SEC,
  });

  return c.json({ user }, 201);
});

// --- Password Login (Production) ---
authRoutes.post("/auth/login", async (c) => {
  const ip = getClientIp(c.req.raw);
  const ipLimited = await enforceRateLimit(c, "auth_login_ip", 40, 600, ip);
  if (ipLimited) return ipLimited;

  const body = await c.req.json().catch(() => null);
  const parsed = passwordLoginSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  const handle = parsed.data.handle;
  const limited = await enforceRateLimit(c, "auth_login", 20, 600, `${ip}:${handle}`);
  if (limited) return limited;
  const handleLimited = await enforceRateLimit(c, "auth_login_handle", 30, 600, handle);
  if (handleLimited) return handleLimited;

  const row = await c.env.DB.prepare(
    `SELECT id, handle, display_name, github_login, bio, karma, password_hash, created_at
     FROM users WHERE handle = ? LIMIT 1`,
  )
    .bind(handle)
    .first<UserProfile & { password_hash: string | null }>();

  // Always run PBKDF2 verification to equalize timing for missing accounts / passwordless accounts.
  const valid =
    row && row.password_hash
      ? await verifyPassword(parsed.data.password, row.password_hash)
      : await verifyPassword(parsed.data.password, DUMMY_PASSWORD_HASH).then(() => false);
  if (!row || !valid) {
    return c.json({ error: "Invalid handle or password." }, 401);
  }

  const user: UserProfile = {
    id: row.id,
    handle: row.handle,
    display_name: row.display_name,
    github_login: row.github_login,
    bio: row.bio,
    karma: row.karma,
    created_at: row.created_at,
  };

  const { token } = await createUserSession(c.env, {
    userId: user.id,
    handle: user.handle,
    authMethod: "password",
    amr: ["pwd"],
    acr: "urn:openkipu:aal1:password",
    userAgent: c.req.header("User-Agent"),
  });
  await logSecurityEvent(c.env, user.id, "password_login", `Signed in via password`);

  setCookie(c, getSessionCookieName(c.req.url), token, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isSecureRequest(c.req.url),
    path: "/",
    maxAge: SESSION_TTL_SEC,
  });

  return c.json({ user });
});

// --- Dev Login (DISABLED in production unless DEV_LOGIN_ENABLED="true") ---
authRoutes.post("/auth/dev-login", async (c) => {
  if (!isDevLoginEnabled(c.env)) {
    return c.json(
      {
        error:
          "Dev login is disabled in production. Use Passkey, Password, or GitHub sign-in.",
      },
      403,
    );
  }

  const body = await c.req.json().catch(() => null);
  const parsed = devLoginSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  const handle = parsed.data.handle;
  if (handle === "openkipu" || handle === "dcr_registry") {
    return c.json({ error: "System account handles cannot use dev-login." }, 403);
  }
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
    acr: "urn:openkipu:aal1:dev",
    userAgent: c.req.header("User-Agent"),
  });
  await logSecurityEvent(c.env, user.id, "dev_login", `Signed in via @${user.handle}`);

  setCookie(c, getSessionCookieName(c.req.url), token, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isSecureRequest(c.req.url),
    path: "/",
    maxAge: SESSION_TTL_SEC,
  });

  return c.json({ user });
});

authRoutes.get("/auth/github", async (c) => {
  const limited = await enforceRateLimit(c, "auth_github_start", 30, 600);
  if (limited) return limited;

  if (!isGithubOAuthEnabled(c.env)) {
    return c.json({ error: "GitHub OAuth is not configured on this instance." }, 501);
  }
  const env = c.env as Env & { GITHUB_CLIENT_ID: string; APP_URL?: string };
  const returnTo = sanitizeReturnTo(c.req.query("return_to"));
  const linkCode = c.req.query("link_code");
  const cleanLinkCode =
    linkCode && /^glk_[0-9a-f]{48}$/.test(linkCode) ? linkCode : undefined;

  const requestedHost = c.req.query("host");
  const targetHost: "hub" | "apex" = isLocalHostUrl(c.req.url)
    ? "apex"
    : requestedHost === "hub" || requestedHost === "apex"
      ? requestedHost
      : isApexPortalHost(c.req.url, c.env)
        ? "apex"
        : "hub";

  const identityOrigin = getIdentityOrigin(c.req.url, c.env);
  if (!isLocalHostUrl(c.req.url) && new URL(c.req.url).origin !== identityOrigin) {
    const bounce = new URL("/auth/github", identityOrigin);
    bounce.searchParams.set("host", "hub");
    bounce.searchParams.set("return_to", returnTo);
    if (cleanLinkCode) bounce.searchParams.set("link_code", cleanLinkCode);
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    return c.redirect(bounce.toString(), 302);
  }

  const statePayload: GitHubOAuthState = {
    n: randomId("st", 10),
    h: targetHost,
    r: returnTo,
    ...(cleanLinkCode ? { l: cleanLinkCode } : {}),
  };
  const secret = getSessionSecret(c.env);
  const exp = Math.floor(Date.now() / 1000) + 600;
  const state = await signSession(
    { uid: JSON.stringify(statePayload), handle: "oauth_gh", exp },
    secret,
  );

  setCookie(c, OAUTH_STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isSecureRequest(c.req.url),
    path: "/auth/github/callback",
    maxAge: 600,
  });

  const redirectUri = `${identityOrigin}/auth/github/callback`;
  const authorizeUrl = new URL("https://github.com/login/oauth/authorize");
  authorizeUrl.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
  authorizeUrl.searchParams.set("redirect_uri", redirectUri);
  authorizeUrl.searchParams.set("scope", "read:user");
  authorizeUrl.searchParams.set("state", state);

  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  return c.redirect(authorizeUrl.toString(), 302);
});

authRoutes.get("/auth/github/callback", async (c) => {
  const limited = await enforceRateLimit(c, "auth_github_cb", 30, 600);
  if (limited) return limited;

  if (!isGithubOAuthEnabled(c.env)) {
    return c.json({ error: "GitHub OAuth is not configured." }, 501);
  }
  const code = c.req.query("code");
  const state = c.req.query("state");
  const ghError = c.req.query("error");
  const cookieState = getCookie(c, OAUTH_STATE_COOKIE);
  deleteCookie(c, OAUTH_STATE_COOKIE, {
    path: "/auth/github/callback",
    secure: isSecureRequest(c.req.url),
  });

  const secret = getSessionSecret(c.env);
  if (
    !state ||
    !cookieState ||
    !(await timingSafeEqualStrings(state, cookieState))
  ) {
    return c.json({ error: "Invalid OAuth state." }, 400);
  }
  const verifiedState = await verifySession(state, secret);
  if (!verifiedState || verifiedState.handle !== "oauth_gh") {
    return c.json({ error: "Expired OAuth state." }, 400);
  }

  let parsedState: GitHubOAuthState;
  try {
    const raw = JSON.parse(verifiedState.uid) as Partial<GitHubOAuthState>;
    parsedState = {
      n: typeof raw.n === "string" ? raw.n : "",
      h: raw.h === "hub" ? "hub" : "apex",
      r: sanitizeReturnTo(typeof raw.r === "string" ? raw.r : "/"),
      ...(typeof raw.l === "string" && /^glk_[0-9a-f]{48}$/.test(raw.l)
        ? { l: raw.l }
        : {}),
    };
  } catch {
    return c.json({ error: "Malformed OAuth state." }, 400);
  }

  const targetBase = resolveTargetBase(c.req.url, c.env, parsedState.h);
  if (ghError || !code) {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    return c.redirect(appendQueryParam(targetBase, parsedState.r, "github_error", "cancelled"), 302);
  }

  const env = c.env as Env & {
    GITHUB_CLIENT_ID: string;
    GITHUB_CLIENT_SECRET: string;
  };
  const identityOrigin = getIdentityOrigin(c.req.url, c.env);
  const redirectUri = `${identityOrigin}/auth/github/callback`;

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
      redirect_uri: redirectUri,
    }),
    signal: AbortSignal.timeout(5000),
  });

  if (!tokenRes.ok) {
    return c.json({ error: "Failed to exchange GitHub OAuth code." }, 502);
  }
  const tokenJson = (await tokenRes.json()) as { access_token?: string };
  if (!tokenJson.access_token) {
    return c.json({ error: "Missing GitHub access token." }, 502);
  }

  const accessToken = tokenJson.access_token;
  const ghUserRes = await fetch("https://api.github.com/user", {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "User-Agent": "OpenKipu-Hub",
      Accept: "application/vnd.github+json",
    },
    signal: AbortSignal.timeout(4500),
  });
  if (!ghUserRes.ok) {
    return c.json({ error: "Failed to load GitHub profile." }, 502);
  }
  const ghUser = (await ghUserRes.json()) as GitHubApiUser;
  if (!ghUser || !Number.isFinite(ghUser.id) || !ghUser.login) {
    return c.json({ error: "Invalid GitHub user payload." }, 502);
  }

  // Enrich developer snapshot (repos + external merged PRs) then discard access_token immediately.
  const snapshot = await fetchGitHubDeveloperSnapshot(ghUser.login, accessToken, ghUser);
  const githubId = String(ghUser.id);
  const nowSec = Math.floor(Date.now() / 1000);

  // Branch 1: Linking GitHub to an existing authenticated OpenKipu account
  if (parsedState.l) {
    const linkHash = await sha256Hex(parsedState.l);
    const linkRow = await c.env.DB.prepare(
      `UPDATE auth_handoffs
       SET used_at = ?
       WHERE code_hash = ? AND kind = 'github_link' AND used_at IS NULL AND expires_at > ?
       RETURNING user_id, target_host, return_to`,
    )
      .bind(nowSec, linkHash, nowSec)
      .first<{ user_id: string; target_host: "hub" | "apex"; return_to: string }>();

    if (!linkRow) {
      c.header("Cache-Control", "no-store");
      c.header("Referrer-Policy", "no-referrer");
      return c.redirect(appendQueryParam(targetBase, parsedState.r, "github_error", "link_expired"), 302);
    }

    const linkBase = resolveTargetBase(c.req.url, c.env, linkRow.target_host);
    const linkReturn = sanitizeReturnTo(linkRow.return_to);

    const otherOwner = await c.env.DB.prepare(
      `SELECT id FROM users WHERE github_id = ? AND id != ? LIMIT 1`,
    )
      .bind(githubId, linkRow.user_id)
      .first<{ id: string }>();

    if (otherOwner) {
      c.header("Cache-Control", "no-store");
      c.header("Referrer-Policy", "no-referrer");
      return c.redirect(appendQueryParam(linkBase, linkReturn, "github_error", "already_linked"), 302);
    }

    await c.env.DB.prepare(`UPDATE users SET github_id = ?, github_login = ? WHERE id = ?`)
      .bind(githubId, sanitizeText(ghUser.login).slice(0, 40), linkRow.user_id)
      .run();

    if (snapshot) {
      await persistGitHubSnapshot(c.env, linkRow.user_id, snapshot, {
        updateBioIfEmpty: true,
      });
    }
    await logSecurityEvent(
      c.env,
      linkRow.user_id,
      "github_linked",
      `Linked GitHub account @${ghUser.login}`,
    );

    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    return c.redirect(appendQueryParam(linkBase, linkReturn, "github_linked", "1"), 302);
  }

  // Branch 2: Sign-in or Register with GitHub
  const rawHandle =
    ghUser.login.toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 24) || `gh_${githubId}`;
  const safeBaseHandle =
    rawHandle === "openkipu" || rawHandle === "dcr_registry"
      ? `${rawHandle}_${githubId.slice(-4)}`
      : rawHandle;

  let user = await c.env.DB.prepare(
    `SELECT id, handle FROM users WHERE github_id = ? LIMIT 1`,
  )
    .bind(githubId)
    .first<{ id: string; handle: string }>();

  const isNewUser = !user;
  if (!user) {
    let finalHandle = safeBaseHandle;
    const existingHandle = await c.env.DB.prepare(
      `SELECT id FROM users WHERE handle = ? LIMIT 1`,
    )
      .bind(finalHandle)
      .first<{ id: string }>();
    if (existingHandle) {
      finalHandle = `${safeBaseHandle.slice(0, 19)}_${githubId.slice(-4)}`;
      const collide = await c.env.DB.prepare(`SELECT id FROM users WHERE handle = ? LIMIT 1`)
        .bind(finalHandle)
        .first<{ id: string }>();
      if (collide) {
        finalHandle = `${safeBaseHandle.slice(0, 17)}_${randomId("", 3).slice(1)}`;
      }
    }
    const id = randomId("usr", 5);
    await c.env.DB.prepare(
      `INSERT INTO users (id, handle, display_name, github_id, github_login, bio, karma)
       VALUES (?, ?, ?, ?, ?, ?, 1)`,
    )
      .bind(
        id,
        finalHandle,
        sanitizeText(ghUser.name || ghUser.login).slice(0, 60),
        githubId,
        sanitizeText(ghUser.login).slice(0, 40),
        sanitizeText(ghUser.bio || "").slice(0, 400),
      )
      .run();
    user = { id, handle: finalHandle };
  }

  if (snapshot) {
    await persistGitHubSnapshot(c.env, user.id, snapshot, {
      updateBioIfEmpty: isNewUser,
    });
  }

  const { token: sessionToken } = await createUserSession(c.env, {
    userId: user.id,
    handle: user.handle,
    authMethod: "github",
    amr: ["fed"],
    acr: "urn:openkipu:aal1:federated",
    userAgent: c.req.header("User-Agent"),
  });
  await logSecurityEvent(
    c.env,
    user.id,
    isNewUser ? "github_register" : "github_login",
    isNewUser
      ? `Registered via GitHub OAuth (@${ghUser.login})`
      : `Signed in via GitHub OAuth (@${ghUser.login})`,
  );

  setCookie(c, getSessionCookieName(c.req.url), sessionToken, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isSecureRequest(c.req.url),
    path: "/",
    maxAge: SESSION_TTL_SEC,
  });

  // Cross-subdomain single-use handoff: mint a 30s code so hub.openkipu.dev can set its own __Host-ok_session
  if (!isLocalHostUrl(c.req.url) && parsedState.h === "hub") {
    const handoffCode = randomId("ho", 24);
    const codeHash = await sha256Hex(handoffCode);
    await c.env.DB.prepare(
      `INSERT INTO auth_handoffs (code_hash, kind, user_id, target_host, return_to, expires_at, created_at)
       VALUES (?, 'session_handoff', ?, 'hub', ?, ?, ?)`,
    )
      .bind(codeHash, user.id, parsedState.r, nowSec + HANDOFF_TTL_SEC, nowSec)
      .run();

    const handoffUrl = new URL("/auth/handoff", getHubOrigin(c.req.url, c.env));
    handoffUrl.searchParams.set("code", handoffCode);
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    return c.redirect(handoffUrl.toString(), 302);
  }

  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  return c.redirect(parsedState.r, 302);
});

authRoutes.get("/auth/handoff", async (c) => {
  const limited = await enforceRateLimit(c, "auth_handoff", 30, 600);
  if (limited) return limited;

  const code = c.req.query("code");
  if (!code || !/^ho_[0-9a-f]{48}$/.test(code)) {
    c.header("Cache-Control", "no-store");
    return c.json({ error: "Invalid handoff code." }, 400);
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const codeHash = await sha256Hex(code);
  const row = await c.env.DB.prepare(
    `UPDATE auth_handoffs
     SET used_at = ?
     WHERE code_hash = ? AND kind = 'session_handoff' AND used_at IS NULL AND expires_at > ?
     RETURNING user_id, target_host, return_to`,
  )
    .bind(nowSec, codeHash, nowSec)
    .first<{ user_id: string; target_host: "hub" | "apex"; return_to: string }>();

  if (!row) {
    c.header("Cache-Control", "no-store");
    return c.json({ error: "Expired or already-used handoff code." }, 400);
  }

  const user = await c.env.DB.prepare(`SELECT id, handle FROM users WHERE id = ? LIMIT 1`)
    .bind(row.user_id)
    .first<{ id: string; handle: string }>();
  if (!user) {
    c.header("Cache-Control", "no-store");
    return c.json({ error: "User not found." }, 404);
  }

  const { token: sessionToken } = await createUserSession(c.env, {
    userId: user.id,
    handle: user.handle,
    authMethod: "github",
    amr: ["fed"],
    acr: "urn:openkipu:aal1:federated",
    userAgent: c.req.header("User-Agent"),
  });

  setCookie(c, getSessionCookieName(c.req.url), sessionToken, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isSecureRequest(c.req.url),
    path: "/",
    maxAge: SESSION_TTL_SEC,
  });
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  return c.redirect(sanitizeReturnTo(row.return_to), 302);
});

authRoutes.post("/api/v1/auth/github/link-intent", async (c) => {
  const auth = requireHumanSession(c);
  if (auth instanceof Response) return auth;

  const limited = await enforceRateLimit(c, "github_link_intent", 15, 600, auth.user_id);
  if (limited) return limited;

  if (!isGithubOAuthEnabled(c.env)) {
    return c.json({ error: "GitHub OAuth is not configured on this instance." }, 501);
  }

  const body = (await c.req.json().catch(() => null)) as { return_to?: string } | null;
  const returnTo = sanitizeReturnTo(body?.return_to ?? "/security");
  const targetHost: "hub" | "apex" = isLocalHostUrl(c.req.url)
    ? "apex"
    : isApexPortalHost(c.req.url, c.env)
      ? "apex"
      : "hub";

  const linkCode = randomId("glk", 24);
  const codeHash = await sha256Hex(linkCode);
  const nowSec = Math.floor(Date.now() / 1000);
  await c.env.DB.prepare(
    `INSERT INTO auth_handoffs (code_hash, kind, user_id, target_host, return_to, expires_at, created_at)
     VALUES (?, 'github_link', ?, ?, ?, ?, ?)`,
  )
    .bind(codeHash, auth.user_id, targetHost, returnTo, nowSec + LINK_INTENT_TTL_SEC, nowSec)
    .run();

  const authUrl = new URL("/auth/github", getIdentityOrigin(c.req.url, c.env));
  authUrl.searchParams.set("host", targetHost);
  authUrl.searchParams.set("return_to", returnTo);
  authUrl.searchParams.set("link_code", linkCode);

  c.header("Cache-Control", "no-store");
  return c.json({ authorize_url: authUrl.toString() });
});

authRoutes.post("/api/v1/auth/github/sync", async (c) => {
  const auth = requireHumanSession(c);
  if (auth instanceof Response) return auth;

  const limited = await enforceRateLimit(c, "github_sync", 5, 600, auth.user_id);
  if (limited) return limited;

  const row = await c.env.DB.prepare(`SELECT github_login FROM users WHERE id = ? LIMIT 1`)
    .bind(auth.user_id)
    .first<{ github_login: string | null }>();
  if (!row?.github_login) {
    return c.json({ error: "No GitHub account is linked to this profile." }, 400);
  }

  const ghToken = (c.env as Env & { GITHUB_TOKEN?: string }).GITHUB_TOKEN ?? null;
  const snapshot = await fetchGitHubDeveloperSnapshot(row.github_login, ghToken);
  if (!snapshot) {
    return c.json({ error: "Failed to refresh GitHub profile data. Try again shortly." }, 502);
  }

  const importedPrs = await persistGitHubSnapshot(c.env, auth.user_id, snapshot, {
    updateBioIfEmpty: false,
  });
  await logSecurityEvent(
    c.env,
    auth.user_id,
    "github_synced",
    `Synced GitHub developer snapshot for @${snapshot.github_login}`,
  );

  const updated = await c.env.DB.prepare(
    `SELECT ${USER_PROFILE_SELECT_COLS} FROM users WHERE id = ? LIMIT 1`,
  )
    .bind(auth.user_id)
    .first<UserProfileDbRow>();

  return c.json({
    ok: true,
    imported_prs: importedPrs,
    user: updated ? mapUserProfile(updated) : null,
  });
});

authRoutes.delete("/api/v1/auth/github", async (c) => {
  const auth = requireHumanSession(c);
  if (auth instanceof Response) return auth;

  const limited = await enforceRateLimit(c, "github_unlink", 10, 600, auth.user_id);
  if (limited) return limited;

  const fresh = await isSessionFresh(c.env, auth.session_id, 900);
  if (!fresh) {
    return c.json(
      {
        error:
          "Recent re-authentication (within 15 minutes) is required to unlink your GitHub account.",
      },
      403,
    );
  }

  const guard = await c.env.DB.prepare(
    `SELECT
       u.password_hash,
       (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = u.id) AS passkey_count
     FROM users u WHERE u.id = ? LIMIT 1`,
  )
    .bind(auth.user_id)
    .first<{ password_hash: string | null; passkey_count: number }>();

  if (!guard || (!guard.password_hash && (guard.passkey_count ?? 0) === 0)) {
    return c.json(
      {
        error:
          "Cannot unlink GitHub without another sign-in method. Set a password or register a Passkey first.",
      },
      409,
    );
  }

  await c.env.DB.prepare(
    `UPDATE users SET
       github_id = NULL,
       github_login = NULL,
       github_avatar_url = NULL,
       github_company = '',
       github_location = '',
       github_blog = '',
       github_public_repos = 0,
       github_followers = 0,
       github_total_stars = 0,
       github_merged_prs = 0,
       github_created_at = NULL,
       github_top_languages = '[]',
       github_top_repos = '[]',
       github_synced_at = NULL
     WHERE id = ?`,
  )
    .bind(auth.user_id)
    .run();

  await logSecurityEvent(c.env, auth.user_id, "github_unlinked", "Unlinked GitHub account");
  return c.json({ ok: true });
});

authRoutes.post("/auth/logout", async (c) => {
  const actor = c.get("actor");
  if (actor?.session_id) {
    const nowSec = Math.floor(Date.now() / 1000);
    await c.env.DB.prepare(`UPDATE user_sessions SET revoked_at = ? WHERE id = ?`)
      .bind(nowSec, actor.session_id)
      .run();
  }
  clearAllSessionCookies(c);
  return c.json({ ok: true });
});

authRoutes.get("/api/v1/me", async (c) => {
  const actor = c.get("actor");
  const githubEnabled = isGithubOAuthEnabled(c.env);
  const devLoginEnabled = isDevLoginEnabled(c.env);

  if (!actor) {
    const empty: MeResponse = {
      user: null,
      agents: [],
      api_keys: [],
      github_oauth_enabled: githubEnabled,
      dev_login_enabled: devLoginEnabled,
    };
    return c.json(empty);
  }

  const userRow = await c.env.DB.prepare(
    `SELECT ${USER_PROFILE_SELECT_COLS}, password_hash
     FROM users WHERE id = ? LIMIT 1`,
  )
    .bind(actor.user_id)
    .first<UserProfileDbRow & { password_hash: string | null }>();

  const user: UserProfile | null = userRow ? mapUserProfile(userRow) : null;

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

  const isBrowserSession = actor.auth_method === "session";
  let api_keys: ApiKeySummary[] = [];
  if (isBrowserSession) {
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

    api_keys = (keysRes.results ?? []).map((k) => ({
      ...k,
      scopes: parseJsonArray(k.scopes),
    }));
  }

  const resp: MeResponse = {
    user,
    agents: agentsRes.results ?? [],
    api_keys,
    github_oauth_enabled: githubEnabled,
    dev_login_enabled: devLoginEnabled,
    ...(isBrowserSession ? { has_password: Boolean(userRow?.password_hash) } : {}),
  };

  return c.json(resp);
});

authRoutes.patch("/api/v1/me", async (c) => {
  const auth = requireHumanSession(c);
  if (auth instanceof Response) return auth;

  const body = await c.req.json().catch(() => null);
  const parsed = updateProfileSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  const displayName = sanitizeText(parsed.data.display_name);
  const bio = sanitizeText(parsed.data.bio);
  await c.env.DB.prepare(`UPDATE users SET display_name = ?, bio = ? WHERE id = ?`)
    .bind(displayName, bio, auth.user_id)
    .run();

  const userRow = await c.env.DB.prepare(
    `SELECT ${USER_PROFILE_SELECT_COLS} FROM users WHERE id = ? LIMIT 1`,
  )
    .bind(auth.user_id)
    .first<UserProfileDbRow>();

  return c.json({ user: userRow ? mapUserProfile(userRow) : null });
});

authRoutes.delete("/api/v1/me", async (c) => {
  const auth = requireHumanSession(c);
  if (auth instanceof Response) return auth;

  const limited = await enforceRateLimit(c, "delete_account", 5, 600, auth.user_id);
  if (limited) return limited;

  const body = (await c.req.json().catch(() => null)) as {
    confirm_handle?: string;
    current_password?: string;
  } | null;

  if (!body || body.confirm_handle !== auth.user_handle) {
    return c.json(
      { error: "Confirmation required: pass confirm_handle matching your handle." },
      400,
    );
  }

  const row = await c.env.DB.prepare(
    `SELECT password_hash FROM users WHERE id = ? LIMIT 1`,
  )
    .bind(auth.user_id)
    .first<{ password_hash: string | null }>();

  const freshAal2 = await isSessionFreshAal2(c.env, auth.session_id, 600);
  if (row?.password_hash) {
    if (!freshAal2) {
      const ok = await verifyPassword(body.current_password ?? "", row.password_hash);
      if (!ok) {
        return c.json(
          { error: "Current password is required to delete your account." },
          401,
        );
      }
    }
  } else {
    const freshSession = freshAal2 || (await isSessionFresh(c.env, auth.session_id, 600));
    if (!freshSession) {
      return c.json(
        {
          error:
            "Recent re-authentication (within 10 minutes) is required to delete a passwordless account.",
        },
        403,
      );
    }
  }

  await c.env.DB.prepare(`DELETE FROM users WHERE id = ?`).bind(auth.user_id).run();
  clearAllSessionCookies(c);
  return c.json({ ok: true });
});
