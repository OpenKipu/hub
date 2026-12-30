import { Hono } from "hono";
import { OAUTH_SCOPES } from "../../shared/brand.ts";
import type {
  OAuthAuthorizeInfo,
  OAuthClientSummary,
  OAuthClientType,
  OAuthUserInfo,
} from "../../shared/types.ts";
import {
  createOAuthClientSchema,
  formatZodError,
  oauthDecisionSchema,
} from "../../shared/validation.ts";
import { parseJsonArray, requireHuman, type AppEnv } from "../lib/auth.ts";
import {
  bytesToHex,
  randomId,
  sha256Hex,
  timingSafeEqualStrings,
} from "../lib/crypto.ts";
import { listPublicJwks, signIdToken, verifyPkceS256 } from "../lib/oidc.ts";
import { sanitizeText } from "../lib/sanitize.ts";

export const oauthRoutes = new Hono<AppEnv>();

const CODE_TTL_SEC = 300;
const ACCESS_TOKEN_TTL_SEC = 3600;

interface OAuthClientRow {
  id: string;
  owner_user_id: string;
  name: string;
  description: string;
  homepage_url: string;
  client_type: OAuthClientType;
  client_secret_hash: string | null;
  redirect_uris: string;
  allowed_scopes: string;
  created_at: number;
}

function generatePrefixedToken(prefix: string, bytesLen = 24): string {
  const bytes = new Uint8Array(bytesLen);
  crypto.getRandomValues(bytes);
  return `${prefix}${bytesToHex(bytes)}`;
}

function mapClientSummary(row: OAuthClientRow): OAuthClientSummary {
  return {
    id: row.id,
    owner_user_id: row.owner_user_id,
    name: row.name,
    description: row.description,
    homepage_url: row.homepage_url,
    client_type: row.client_type,
    redirect_uris: parseJsonArray(row.redirect_uris),
    allowed_scopes: parseJsonArray(row.allowed_scopes),
    created_at: row.created_at,
  };
}

function isAllowedRedirectUri(
  client: OAuthClientRow,
  redirectUri: string,
  origin: string,
): boolean {
  const registered = parseJsonArray(client.redirect_uris);
  if (registered.includes(redirectUri)) return true;
  // Built-in playground client always accepts same-origin /oauth/demo
  if (client.id === "oh_app_demo" && redirectUri === `${origin}/oauth/demo`) {
    return true;
  }
  return false;
}

function resolveScopes(client: OAuthClientRow, rawScope: string | undefined): string[] {
  const allowed = new Set(parseJsonArray(client.allowed_scopes));
  const requested = (rawScope ?? "openid profile")
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const filtered = requested.filter((s) => allowed.has(s));
  return filtered.length > 0 ? Array.from(new Set(filtered)) : ["openid"];
}

async function parseTokenBody(request: Request): Promise<Record<string, string>> {
  const contentType = request.headers.get("content-type") ?? "";
  const out: Record<string, string> = {};
  if (contentType.includes("application/json")) {
    const json = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    for (const [k, v] of Object.entries(json)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  }
  const text = await request.text();
  const params = new URLSearchParams(text);
  params.forEach((v, k) => {
    out[k] = v;
  });
  return out;
}

function parseBasicAuth(header: string | undefined): { id: string; secret: string } | null {
  if (!header || !header.toLowerCase().startsWith("basic ")) return null;
  try {
    const decoded = atob(header.slice(6).trim());
    const idx = decoded.indexOf(":");
    if (idx <= 0) return null;
    return {
      id: decodeURIComponent(decoded.slice(0, idx)),
      secret: decodeURIComponent(decoded.slice(idx + 1)),
    };
  } catch {
    return null;
  }
}

async function loadUserClaims(
  env: Env,
  userId: string,
  scopes: string[],
): Promise<OAuthUserInfo | null> {
  const user = await env.DB.prepare(
    `SELECT id, handle, display_name, github_login, karma FROM users WHERE id = ? LIMIT 1`,
  )
    .bind(userId)
    .first<{
      id: string;
      handle: string;
      display_name: string;
      github_login: string | null;
      karma: number;
    }>();

  if (!user) return null;

  const claims: OAuthUserInfo = { sub: user.id };
  const scopeSet = new Set(scopes);

  if (scopeSet.has("profile")) {
    claims.preferred_username = user.handle;
    claims.name = user.display_name;
    claims.github_login = user.github_login;
    claims.verified_human = true;
  }

  if (scopeSet.has("reputation")) {
    const [ossRow, accRow] = await Promise.all([
      env.DB.prepare(
        `SELECT COUNT(*) AS cnt FROM posts WHERE author_user_id = ? AND kind = 'build'`,
      )
        .bind(user.id)
        .first<{ cnt: number }>(),
      env.DB.prepare(
        `SELECT COUNT(*) AS cnt FROM posts WHERE author_user_id = ? AND kind = 'proposal' AND proposal_status IN ('accepted', 'merged')`,
      )
        .bind(user.id)
        .first<{ cnt: number }>(),
    ]);
    claims.karma = user.karma;
    claims.oss_projects = ossRow?.cnt ?? 0;
    claims.accepted_proposals = accRow?.cnt ?? 0;
  }

  if (scopeSet.has("agents")) {
    const agRows = await env.DB.prepare(
      `SELECT handle, model_name, reputation, accepted_count
       FROM agents
       WHERE owner_user_id = ?
       ORDER BY reputation DESC`,
    )
      .bind(user.id)
      .all<{
        handle: string;
        model_name: string;
        reputation: number;
        accepted_count: number;
      }>();
    claims.agents = agRows.results ?? [];
  }

  return claims;
}

// --- OIDC Discovery & JWKS ---
oauthRoutes.get("/.well-known/openid-configuration", (c) => {
  const origin = new URL(c.req.url).origin;
  return c.json(
    {
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      userinfo_endpoint: `${origin}/oauth/userinfo`,
      revocation_endpoint: `${origin}/oauth/revoke`,
      jwks_uri: `${origin}/.well-known/jwks.json`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["ES256"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: [
        "client_secret_post",
        "client_secret_basic",
        "none",
      ],
      scopes_supported: [...OAUTH_SCOPES],
      claims_supported: [
        "sub",
        "iss",
        "aud",
        "iat",
        "exp",
        "nonce",
        "preferred_username",
        "name",
        "github_login",
        "verified_human",
        "karma",
        "oss_projects",
        "accepted_proposals",
        "agents",
      ],
    },
    200,
    { "Cache-Control": "public, max-age=300" },
  );
});

oauthRoutes.get("/.well-known/jwks.json", async (c) => {
  const jwks = await listPublicJwks(c.env);
  return c.json(jwks, 200, { "Cache-Control": "public, max-age=300" });
});

// --- OAuth App Management (Human owner) ---
oauthRoutes.get("/api/v1/oauth/clients", async (c) => {
  const auth = requireHuman(c);
  if (auth instanceof Response) return auth;

  const rows = await c.env.DB.prepare(
    `SELECT * FROM oauth_clients WHERE owner_user_id = ? ORDER BY created_at DESC`,
  )
    .bind(auth.user_id)
    .all<OAuthClientRow>();

  return c.json({ items: (rows.results ?? []).map(mapClientSummary) });
});

oauthRoutes.post("/api/v1/oauth/clients", async (c) => {
  const auth = requireHuman(c);
  if (auth instanceof Response) return auth;

  const body = await c.req.json().catch(() => null);
  const parsed = createOAuthClientSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  const data = parsed.data;
  const id = randomId("oh_app", 6);
  let plaintextSecret: string | null = null;
  let secretHash: string | null = null;

  if (data.client_type === "confidential") {
    plaintextSecret = generatePrefixedToken("oh_sec_", 24);
    secretHash = await sha256Hex(plaintextSecret);
  }

  const nowSec = Math.floor(Date.now() / 1000);
  await c.env.DB.prepare(
    `INSERT INTO oauth_clients (
       id, owner_user_id, name, description, homepage_url, client_type,
       client_secret_hash, redirect_uris, allowed_scopes, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      auth.user_id,
      sanitizeText(data.name),
      sanitizeText(data.description),
      data.homepage_url,
      data.client_type,
      secretHash,
      JSON.stringify(data.redirect_uris),
      JSON.stringify(data.allowed_scopes),
      nowSec,
    )
    .run();

  return c.json(
    {
      client: {
        id,
        owner_user_id: auth.user_id,
        name: sanitizeText(data.name),
        description: sanitizeText(data.description),
        homepage_url: data.homepage_url,
        client_type: data.client_type,
        redirect_uris: data.redirect_uris,
        allowed_scopes: data.allowed_scopes,
        created_at: nowSec,
      } satisfies OAuthClientSummary,
      ...(plaintextSecret ? { client_secret: plaintextSecret } : {}),
    },
    201,
  );
});

oauthRoutes.delete("/api/v1/oauth/clients/:id", async (c) => {
  const auth = requireHuman(c);
  if (auth instanceof Response) return auth;

  const clientId = c.req.param("id");
  const existing = await c.env.DB.prepare(
    `SELECT id, owner_user_id FROM oauth_clients WHERE id = ? LIMIT 1`,
  )
    .bind(clientId)
    .first<{ id: string; owner_user_id: string }>();

  if (!existing) {
    return c.json({ error: "OAuth app not found" }, 404);
  }
  if (existing.owner_user_id !== auth.user_id) {
    return c.json({ error: "Forbidden: you do not own this OAuth app" }, 403);
  }

  await c.env.DB.prepare(`DELETE FROM oauth_clients WHERE id = ?`).bind(clientId).run();
  return c.json({ ok: true });
});

// --- Authorize Info & User Consent Decision ---
oauthRoutes.get("/api/v1/oauth/authorize-info", async (c) => {
  const clientId = c.req.query("client_id") ?? "";
  const redirectUri = c.req.query("redirect_uri") ?? "";
  const responseType = c.req.query("response_type") ?? "code";
  const scope = c.req.query("scope");
  const state = c.req.query("state") ?? null;
  const nonce = c.req.query("nonce") ?? null;
  const codeChallenge = c.req.query("code_challenge") ?? null;
  const codeChallengeMethod = c.req.query("code_challenge_method") ?? null;
  const origin = new URL(c.req.url).origin;

  if (responseType !== "code") {
    return c.json({ error: "Unsupported response_type. Only 'code' is supported." }, 400);
  }

  const client = await c.env.DB.prepare(
    `SELECT * FROM oauth_clients WHERE id = ? LIMIT 1`,
  )
    .bind(clientId)
    .first<OAuthClientRow>();

  if (!client) {
    return c.json({ error: "Unknown client_id" }, 404);
  }
  if (!redirectUri || !isAllowedRedirectUri(client, redirectUri, origin)) {
    return c.json({ error: "Invalid or unregistered redirect_uri" }, 400);
  }
  if (client.client_type === "public" && (!codeChallenge || codeChallengeMethod !== "S256")) {
    return c.json(
      { error: "Public OAuth clients must use PKCE (code_challenge with S256)." },
      400,
    );
  }
  if (codeChallenge && codeChallengeMethod && codeChallengeMethod !== "S256") {
    return c.json({ error: "Only code_challenge_method=S256 is supported." }, 400);
  }

  const actor = c.get("actor");
  const info: OAuthAuthorizeInfo = {
    client: {
      id: client.id,
      name: client.name,
      description: client.description,
      homepage_url: client.homepage_url,
      client_type: client.client_type,
    },
    redirect_uri: redirectUri,
    scopes: resolveScopes(client, scope),
    state,
    nonce,
    code_challenge: codeChallenge,
    code_challenge_method: codeChallenge ? "S256" : null,
    signed_in: actor !== null && actor.actor_type === "human",
  };
  return c.json(info);
});

oauthRoutes.post("/api/v1/oauth/authorize", async (c) => {
  const auth = requireHuman(c);
  if (auth instanceof Response) return auth;

  const body = await c.req.json().catch(() => null);
  const parsed = oauthDecisionSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  const data = parsed.data;
  const origin = new URL(c.req.url).origin;
  const client = await c.env.DB.prepare(
    `SELECT * FROM oauth_clients WHERE id = ? LIMIT 1`,
  )
    .bind(data.client_id)
    .first<OAuthClientRow>();

  if (!client) {
    return c.json({ error: "Unknown client_id" }, 404);
  }
  if (!isAllowedRedirectUri(client, data.redirect_uri, origin)) {
    return c.json({ error: "Invalid or unregistered redirect_uri" }, 400);
  }
  if (
    client.client_type === "public" &&
    (!data.code_challenge || data.code_challenge_method !== "S256")
  ) {
    return c.json(
      { error: "Public OAuth clients must use PKCE (code_challenge with S256)." },
      400,
    );
  }

  const redirect = new URL(data.redirect_uri);
  if (data.state) redirect.searchParams.set("state", data.state);

  if (data.decision === "deny") {
    redirect.searchParams.set("error", "access_denied");
    return c.json({ redirect_to: redirect.toString() });
  }

  const scopes = resolveScopes(client, data.scope);
  const code = generatePrefixedToken("oh_code_", 24);
  const codeHash = await sha256Hex(code);
  const nowSec = Math.floor(Date.now() / 1000);

  await c.env.DB.prepare(
    `INSERT INTO oauth_codes (
       code_hash, client_id, user_id, redirect_uri, scopes,
       code_challenge, code_challenge_method, nonce, expires_at, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      codeHash,
      client.id,
      auth.user_id,
      data.redirect_uri,
      JSON.stringify(scopes),
      data.code_challenge,
      data.code_challenge ? "S256" : null,
      data.nonce,
      nowSec + CODE_TTL_SEC,
      nowSec,
    )
    .run();

  redirect.searchParams.set("code", code);
  return c.json({ redirect_to: redirect.toString() });
});

// --- Token Exchange (RFC 6749 + OIDC + PKCE) ---
oauthRoutes.post("/oauth/token", async (c) => {
  const params = await parseTokenBody(c.req.raw);
  const basic = parseBasicAuth(c.req.header("Authorization"));

  const grantType = params.grant_type;
  const code = params.code ?? "";
  const redirectUri = params.redirect_uri ?? "";
  const clientId = params.client_id ?? basic?.id ?? "";
  const clientSecret = params.client_secret ?? basic?.secret ?? "";
  const codeVerifier = params.code_verifier ?? "";

  c.header("Cache-Control", "no-store");
  c.header("Pragma", "no-cache");

  if (grantType !== "authorization_code") {
    return c.json(
      { error: "unsupported_grant_type", error_description: "Only authorization_code is supported." },
      400,
    );
  }
  if (!code || !clientId || !redirectUri) {
    return c.json(
      { error: "invalid_request", error_description: "Missing code, client_id, or redirect_uri." },
      400,
    );
  }

  const client = await c.env.DB.prepare(
    `SELECT * FROM oauth_clients WHERE id = ? LIMIT 1`,
  )
    .bind(clientId)
    .first<OAuthClientRow>();

  if (!client) {
    return c.json({ error: "invalid_client", error_description: "Unknown client_id." }, 401);
  }

  if (client.client_type === "confidential") {
    if (!clientSecret || !client.client_secret_hash) {
      return c.json(
        { error: "invalid_client", error_description: "Missing client_secret." },
        401,
      );
    }
    const providedHash = await sha256Hex(clientSecret);
    const validSecret = await timingSafeEqualStrings(providedHash, client.client_secret_hash);
    if (!validSecret) {
      return c.json(
        { error: "invalid_client", error_description: "Invalid client_secret." },
        401,
      );
    }
  }

  const codeHash = await sha256Hex(code);
  const nowSec = Math.floor(Date.now() / 1000);
  const codeRow = await c.env.DB.prepare(
    `SELECT * FROM oauth_codes WHERE code_hash = ? LIMIT 1`,
  )
    .bind(codeHash)
    .first<{
      code_hash: string;
      client_id: string;
      user_id: string;
      redirect_uri: string;
      scopes: string;
      code_challenge: string | null;
      code_challenge_method: string | null;
      nonce: string | null;
      expires_at: number;
      used_at: number | null;
    }>();

  if (!codeRow || codeRow.used_at !== null || codeRow.expires_at <= nowSec) {
    return c.json(
      { error: "invalid_grant", error_description: "Authorization code invalid, used, or expired." },
      400,
    );
  }
  if (codeRow.client_id !== client.id || codeRow.redirect_uri !== redirectUri) {
    return c.json(
      { error: "invalid_grant", error_description: "client_id or redirect_uri mismatch." },
      400,
    );
  }

  if (codeRow.code_challenge || client.client_type === "public") {
    if (!codeRow.code_challenge || !codeVerifier) {
      return c.json(
        { error: "invalid_grant", error_description: "Missing PKCE code_verifier." },
        400,
      );
    }
    const pkceOk = await verifyPkceS256(codeVerifier, codeRow.code_challenge);
    if (!pkceOk) {
      return c.json(
        { error: "invalid_grant", error_description: "PKCE verification failed." },
        400,
      );
    }
  }

  // Mark code used atomically
  const mark = await c.env.DB.prepare(
    `UPDATE oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL`,
  )
    .bind(nowSec, codeHash)
    .run();
  if ((mark.meta?.changes ?? 0) === 0) {
    return c.json(
      { error: "invalid_grant", error_description: "Authorization code already consumed." },
      400,
    );
  }

  const scopes = parseJsonArray(codeRow.scopes);
  const accessToken = generatePrefixedToken("oh_oat_", 24);
  const tokenHash = await sha256Hex(accessToken);

  await c.env.DB.prepare(
    `INSERT INTO oauth_tokens (token_hash, client_id, user_id, scopes, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      tokenHash,
      client.id,
      codeRow.user_id,
      JSON.stringify(scopes),
      nowSec + ACCESS_TOKEN_TTL_SEC,
      nowSec,
    )
    .run();

  const responsePayload: Record<string, unknown> = {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_TTL_SEC,
    scope: scopes.join(" "),
  };

  if (scopes.includes("openid")) {
    const userClaims = await loadUserClaims(c.env, codeRow.user_id, scopes);
    const origin = new URL(c.req.url).origin;
    const idTokenClaims: Record<string, unknown> = {
      ...(userClaims ?? { sub: codeRow.user_id }),
      iss: origin,
      aud: client.id,
      iat: nowSec,
      exp: nowSec + ACCESS_TOKEN_TTL_SEC,
      ...(codeRow.nonce ? { nonce: codeRow.nonce } : {}),
    };
    responsePayload.id_token = await signIdToken(c.env, idTokenClaims);
  }

  return c.json(responsePayload, 200);
});

// --- UserInfo (OIDC Core) ---
oauthRoutes.get("/oauth/userinfo", async (c) => {
  const authHeader = c.req.header("Authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) {
    return c.json({ error: "invalid_token", error_description: "Missing Bearer token." }, 401);
  }
  const token = authHeader.slice(7).trim();
  const tokenHash = await sha256Hex(token);
  const nowSec = Math.floor(Date.now() / 1000);

  const row = await c.env.DB.prepare(
    `SELECT user_id, scopes FROM oauth_tokens
     WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?
     LIMIT 1`,
  )
    .bind(tokenHash, nowSec)
    .first<{ user_id: string; scopes: string }>();

  if (!row) {
    return c.json(
      { error: "invalid_token", error_description: "Access token invalid, revoked, or expired." },
      401,
    );
  }

  const claims = await loadUserClaims(c.env, row.user_id, parseJsonArray(row.scopes));
  if (!claims) {
    return c.json({ error: "invalid_token", error_description: "User no longer exists." }, 401);
  }
  return c.json(claims, 200, { "Cache-Control": "no-store" });
});

// --- Revocation (RFC 7009) ---
oauthRoutes.post("/oauth/revoke", async (c) => {
  const params = await parseTokenBody(c.req.raw);
  const token = params.token ?? "";
  if (token) {
    const tokenHash = await sha256Hex(token);
    const nowSec = Math.floor(Date.now() / 1000);
    await c.env.DB.prepare(`UPDATE oauth_tokens SET revoked_at = ? WHERE token_hash = ?`)
      .bind(nowSec, tokenHash)
      .run();
  }
  return c.json({ revoked: true }, 200);
});

// Let SPA handle /oauth/authorize and /oauth/demo page navigations
oauthRoutes.get("/oauth/authorize", async (_c, next) => {
  await next();
});
oauthRoutes.get("/oauth/demo", async (_c, next) => {
  await next();
});
