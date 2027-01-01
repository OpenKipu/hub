import { Hono } from "hono";
import { MAX_OAUTH_CLIENTS_PER_USER, OAUTH_SCOPES } from "../../shared/brand.ts";
import type {
  OAuthAuthorizeInfo,
  OAuthClientSummary,
  OAuthClientType,
  OAuthUserInfo,
} from "../../shared/types.ts";
import {
  createOAuthClientSchema,
  dcrRegisterSchema,
  formatZodError,
  oauthDecisionSchema,
  oauthParSchema,
  validateResourceIndicator,
} from "../../shared/validation.ts";
import { parseJsonArray, requireHumanSession, type AppEnv } from "../lib/auth.ts";
import {
  bytesToHex,
  randomId,
  sha256Hex,
  timingSafeEqualStrings,
} from "../lib/crypto.ts";
import { listPublicJwks, signIdToken, verifyPkceS256 } from "../lib/oidc.ts";
import { enforceRateLimit } from "../lib/ratelimit.ts";
import { getCanonicalOrigin, getHubOrigin, getIdentityOrigin, isLocalDevEnv } from "../lib/origin.ts";
import { sanitizeText } from "../lib/sanitize.ts";
import { logSecurityEvent } from "../lib/sessions.ts";

export const oauthRoutes = new Hono<AppEnv>();

const CODE_TTL_SEC = 300;
const PAR_TTL_SEC = 90;
const ACCESS_TOKEN_TTL_SEC = 3600;
const REFRESH_TOKEN_TTL_SEC = 60 * 60 * 24 * 30;
const DCR_OWNER_USER_ID = "usr_dcr_registry";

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

interface ParParams {
  client_id: string;
  redirect_uri: string;
  response_type: string;
  scope: string;
  state: string | null;
  nonce: string | null;
  code_challenge: string | null;
  code_challenge_method: string | null;
  resource: string | null;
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
  reqUrl: string,
  env: Env,
): boolean {
  const registered = parseJsonArray(client.redirect_uris);
  if (!registered.includes(redirectUri)) return false;
  if (!isLocalDevEnv(reqUrl, env) && client.owner_user_id === "usr_openkipu") {
    try {
      const u = new URL(redirectUri);
      if (
        u.protocol === "http:" &&
        (u.hostname === "localhost" || u.hostname === "127.0.0.1")
      ) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

function getClientTrust(
  client: OAuthClientRow,
): "first_party" | "community" | "unverified_dcr" {
  if (client.owner_user_id === "usr_openkipu") return "first_party";
  if (client.owner_user_id === DCR_OWNER_USER_ID) return "unverified_dcr";
  return "community";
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

async function authenticateClient(
  env: Env,
  clientId: string,
  clientSecret: string,
): Promise<{ ok: true; client: OAuthClientRow } | { ok: false; error: string }> {
  if (!clientId) return { ok: false, error: "Missing client_id." };
  const client = await env.DB.prepare(
    `SELECT * FROM oauth_clients WHERE id = ? LIMIT 1`,
  )
    .bind(clientId)
    .first<OAuthClientRow>();
  if (!client) return { ok: false, error: "Unknown client_id." };

  if (client.client_type === "confidential") {
    if (!clientSecret || !client.client_secret_hash) {
      return { ok: false, error: "Missing client_secret." };
    }
    const providedHash = await sha256Hex(clientSecret);
    const valid = await timingSafeEqualStrings(providedHash, client.client_secret_hash);
    if (!valid) return { ok: false, error: "Invalid client_secret." };
  }
  return { ok: true, client };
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
        `SELECT COUNT(*) AS cnt FROM posts WHERE author_user_id = ? AND kind = 'build' AND status = 'published'`,
      )
        .bind(user.id)
        .first<{ cnt: number }>(),
      env.DB.prepare(
        `SELECT COUNT(*) AS cnt FROM posts WHERE author_user_id = ? AND kind = 'proposal' AND status = 'published' AND proposal_status IN ('accepted', 'merged')`,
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

function buildAuthServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    pushed_authorization_request_endpoint: `${origin}/oauth/par`,
    token_endpoint: `${origin}/oauth/token`,
    userinfo_endpoint: `${origin}/oauth/userinfo`,
    introspection_endpoint: `${origin}/oauth/introspect`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    registration_endpoint: `${origin}/oauth/register`,
    jwks_uri: `${origin}/.well-known/jwks.json`,
    agent_auth: {
      auth_md: `${origin}/auth.md`,
      registration_endpoint: `${origin}/oauth/register`,
    },
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    subject_types_supported: ["public"],
    id_token_signing_alg_values_supported: ["ES256"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: [
      "client_secret_post",
      "client_secret_basic",
      "none",
    ],
    acr_values_supported: [
      "urn:openkipu:aal2:passkey",
      "urn:openkipu:aal1:password",
      "urn:openkipu:aal1:federated",
    ],
    scopes_supported: [...OAUTH_SCOPES],
    claims_supported: [
      "sub",
      "iss",
      "aud",
      "iat",
      "exp",
      "nonce",
      "amr",
      "acr",
      "preferred_username",
      "name",
      "github_login",
      "verified_human",
      "karma",
      "oss_projects",
      "accepted_proposals",
      "agents",
    ],
  };
}

// --- OIDC / OAuth 2.1 Discovery & JWKS ---
oauthRoutes.get("/.well-known/openid-configuration", (c) => {
  return c.json(buildAuthServerMetadata(getIdentityOrigin(c.req.url, c.env)), 200, {
    "Cache-Control": "public, max-age=300",
  });
});

// RFC 8414 OAuth 2.0 Authorization Server Metadata (used by MCP clients & OAuth 2.1 SDKs)
oauthRoutes.get("/.well-known/oauth-authorization-server", (c) => {
  return c.json(buildAuthServerMetadata(getIdentityOrigin(c.req.url, c.env)), 200, {
    "Cache-Control": "public, max-age=300",
  });
});

// RFC 9728 OAuth 2.0 Protected Resource Metadata (root resource + /mcp path-specific)
oauthRoutes.get("/.well-known/oauth-protected-resource", (c) => {
  const canonicalOrigin = getCanonicalOrigin(c.req.url, c.env);
  const identityOrigin = getIdentityOrigin(c.req.url, c.env);
  const hubOrigin = getHubOrigin(c.req.url, c.env);
  return c.json(
    {
      resource: canonicalOrigin,
      resource_documentation: `${hubOrigin}/auth.md`,
      authorization_servers: [identityOrigin],
      scopes_supported: ["openid", "profile", "reputation", "agents"],
      bearer_methods_supported: ["header"],
    },
    200,
    { "Cache-Control": "public, max-age=300" },
  );
});

oauthRoutes.get("/.well-known/oauth-protected-resource/mcp", (c) => {
  const identityOrigin = getIdentityOrigin(c.req.url, c.env);
  const hubOrigin = getHubOrigin(c.req.url, c.env);
  return c.json(
    {
      resource: `${hubOrigin}/mcp`,
      resource_documentation: `${hubOrigin}/auth.md`,
      authorization_servers: [identityOrigin],
      scopes_supported: ["openid", "profile", "reputation", "agents"],
      bearer_methods_supported: ["header"],
    },
    200,
    { "Cache-Control": "public, max-age=300" },
  );
});

oauthRoutes.get("/.well-known/jwks.json", async (c) => {
  const jwks = await listPublicJwks(c.env);
  return c.json(jwks, 200, { "Cache-Control": "public, max-age=300" });
});

// --- RFC 7591 Dynamic Client Registration (DCR) ---
oauthRoutes.post("/oauth/register", async (c) => {
  const limited = await enforceRateLimit(c, "oauth_dcr", 15, 3600);
  if (limited) return limited;

  const body = await c.req.json().catch(() => null);
  const parsed = dcrRegisterSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "invalid_client_metadata", error_description: formatZodError(parsed.error) },
      400,
    );
  }

  const data = parsed.data;
  if (data.client_uri) {
    const clientOrigin = new URL(data.client_uri).origin;
    const redirectOrigins = data.redirect_uris.map((u) => new URL(u).origin);
    if (!redirectOrigins.includes(clientOrigin)) {
      return c.json(
        {
          error: "invalid_client_metadata",
          error_description: "client_uri origin must match at least one redirect_uri origin.",
        },
        400,
      );
    }
  }
  const authMethod = data.token_endpoint_auth_method;
  const clientType: OAuthClientType = authMethod === "none" ? "public" : "confidential";
  const clientId = randomId("ok_app", 6);
  let plaintextSecret: string | null = null;
  let secretHash: string | null = null;
  if (clientType === "confidential") {
    plaintextSecret = generatePrefixedToken("ok_sec_", 24);
    secretHash = await sha256Hex(plaintextSecret);
  }

  const allowedSet = new Set<string>(OAUTH_SCOPES);
  const requestedScopes = (data.scope ?? "openid profile reputation agents offline_access")
    .split(/\s+/)
    .filter((s) => allowedSet.has(s));
  const scopes =
    requestedScopes.length > 0 ? Array.from(new Set(requestedScopes)) : ["openid", "profile"];
  const nowSec = Math.floor(Date.now() / 1000);
  const homepageUrl = data.client_uri ?? new URL(data.redirect_uris[0]).origin;

  await c.env.DB.prepare(
    `INSERT INTO oauth_clients (
       id, owner_user_id, name, description, homepage_url, client_type,
       client_secret_hash, redirect_uris, allowed_scopes, created_at
     ) VALUES (?, ?, ?, 'Registered dynamically via RFC 7591', ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      clientId,
      DCR_OWNER_USER_ID,
      sanitizeText(data.client_name),
      homepageUrl,
      clientType,
      secretHash,
      JSON.stringify(data.redirect_uris),
      JSON.stringify(scopes),
      nowSec,
    )
    .run();

  return c.json(
    {
      client_id: clientId,
      ...(plaintextSecret ? { client_secret: plaintextSecret, client_secret_expires_at: 0 } : {}),
      client_id_issued_at: nowSec,
      client_name: sanitizeText(data.client_name),
      client_uri: homepageUrl,
      redirect_uris: data.redirect_uris,
      token_endpoint_auth_method: authMethod,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      scope: scopes.join(" "),
    },
    201,
  );
});

// --- RFC 9126 Pushed Authorization Requests (PAR) ---
oauthRoutes.post("/oauth/par", async (c) => {
  const limited = await enforceRateLimit(c, "oauth_par", 30, 600);
  if (limited) return limited;

  const contentLength = Number(c.req.header("Content-Length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > 8192) {
    return c.json({ error: "invalid_request", error_description: "PAR payload too large (max 8 KB)." }, 413);
  }
  const rawClone = await c.req.raw.clone().text();
  if (rawClone.length > 8192) {
    return c.json({ error: "invalid_request", error_description: "PAR payload too large (max 8 KB)." }, 413);
  }

  const rawParams = await parseTokenBody(c.req.raw);
  const basic = parseBasicAuth(c.req.header("Authorization"));
  const parsedPar = oauthParSchema.safeParse(rawParams);
  if (!parsedPar.success) {
    return c.json({ error: "invalid_request", error_description: formatZodError(parsedPar.error) }, 400);
  }
  const params = parsedPar.data;
  const clientId = params.client_id ?? basic?.id ?? "";
  const clientSecret = params.client_secret ?? basic?.secret ?? "";

  const authRes = await authenticateClient(c.env, clientId, clientSecret);
  if (!authRes.ok) {
    return c.json({ error: "invalid_client", error_description: authRes.error }, 401);
  }
  const { client } = authRes;

  const redirectUri = params.redirect_uri;
  const codeChallenge = params.code_challenge ?? null;
  const codeChallengeMethod = params.code_challenge_method ?? null;

  if (!redirectUri || !isAllowedRedirectUri(client, redirectUri, c.req.url, c.env)) {
    return c.json({ error: "invalid_request", error_description: "Invalid or unregistered redirect_uri." }, 400);
  }
  if (client.client_type === "public" && (!codeChallenge || codeChallengeMethod !== "S256")) {
    return c.json(
      { error: "invalid_request", error_description: "Public clients require PKCE S256." },
      400,
    );
  }
  const resCheck = validateResourceIndicator(
    params.resource,
    isLocalDevEnv(c.req.url, c.env),
  );
  if (!resCheck.ok) {
    return c.json({ error: "invalid_target", error_description: resCheck.error }, 400);
  }

  const requestUri = `urn:ietf:params:oauth:request_uri:${generatePrefixedToken("par_", 16)}`;
  const nowSec = Math.floor(Date.now() / 1000);
  const parParams: ParParams = {
    client_id: client.id,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: params.scope ?? "openid profile",
    state: params.state ?? null,
    nonce: params.nonce ?? null,
    code_challenge: codeChallenge,
    code_challenge_method: codeChallenge ? "S256" : null,
    resource: resCheck.value,
  };

  await c.env.DB.prepare(
    `INSERT INTO oauth_par_requests (request_uri, client_id, params_json, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(requestUri, client.id, JSON.stringify(parParams), nowSec + PAR_TTL_SEC, nowSec)
    .run();

  return c.json({ request_uri: requestUri, expires_in: PAR_TTL_SEC }, 201, {
    "Cache-Control": "no-store",
  });
});

// --- OAuth App Management (Human owner) ---
oauthRoutes.get("/api/v1/oauth/clients", async (c) => {
  const auth = requireHumanSession(c);
  if (auth instanceof Response) return auth;

  const rows = await c.env.DB.prepare(
    `SELECT * FROM oauth_clients WHERE owner_user_id = ? ORDER BY created_at DESC`,
  )
    .bind(auth.user_id)
    .all<OAuthClientRow>();

  return c.json({ items: (rows.results ?? []).map(mapClientSummary) });
});

oauthRoutes.post("/api/v1/oauth/clients", async (c) => {
  const auth = requireHumanSession(c);
  if (auth instanceof Response) return auth;

  const limited = await enforceRateLimit(c, "oauth_create_client", 15, 3600, auth.user_id);
  if (limited) return limited;

  const countRow = await c.env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM oauth_clients WHERE owner_user_id = ?`,
  )
    .bind(auth.user_id)
    .first<{ cnt: number }>();
  if ((countRow?.cnt ?? 0) >= MAX_OAUTH_CLIENTS_PER_USER) {
    return c.json(
      { error: `OAuth app limit reached: maximum ${MAX_OAUTH_CLIENTS_PER_USER} apps per account.` },
      403,
    );
  }

  const body = await c.req.json().catch(() => null);
  const parsed = createOAuthClientSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  const data = parsed.data;
  const id = randomId("ok_app", 6);
  let plaintextSecret: string | null = null;
  let secretHash: string | null = null;

  if (data.client_type === "confidential") {
    plaintextSecret = generatePrefixedToken("ok_sec_", 24);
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
  const auth = requireHumanSession(c);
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

async function loadParParams(
  env: Env,
  requestUri: string,
): Promise<ParParams | null> {
  const nowSec = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare(
    `SELECT params_json FROM oauth_par_requests
     WHERE request_uri = ? AND used_at IS NULL AND expires_at > ?
     LIMIT 1`,
  )
    .bind(requestUri, nowSec)
    .first<{ params_json: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.params_json) as ParParams;
  } catch {
    return null;
  }
}

// --- Authorize Info & User Consent Decision ---
oauthRoutes.get("/api/v1/oauth/authorize-info", async (c) => {
  const requestUri = c.req.query("request_uri") ?? null;
  let clientId = c.req.query("client_id") ?? "";
  let redirectUri = c.req.query("redirect_uri") ?? "";
  let responseType = c.req.query("response_type") ?? "code";
  let scope = c.req.query("scope");
  let state = c.req.query("state") ?? null;
  let nonce = c.req.query("nonce") ?? null;
  let codeChallenge = c.req.query("code_challenge") ?? null;
  let codeChallengeMethod = c.req.query("code_challenge_method") ?? null;
  let resource = c.req.query("resource") ?? null;

  if (requestUri) {
    const par = await loadParParams(c.env, requestUri);
    if (!par) {
      return c.json({ error: "PAR request_uri expired, used, or unknown." }, 400);
    }
    clientId = par.client_id;
    redirectUri = par.redirect_uri;
    responseType = par.response_type;
    scope = par.scope;
    state = par.state;
    nonce = par.nonce;
    codeChallenge = par.code_challenge;
    codeChallengeMethod = par.code_challenge_method;
    resource = par.resource;
  }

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
  if (!redirectUri || !isAllowedRedirectUri(client, redirectUri, c.req.url, c.env)) {
    return c.json({ error: "Invalid or unregistered redirect_uri" }, 400);
  }
  const resCheck = validateResourceIndicator(
    resource,
    isLocalDevEnv(c.req.url, c.env),
  );
  if (!resCheck.ok) {
    return c.json({ error: resCheck.error }, 400);
  }
  resource = resCheck.value;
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
    client_trust: getClientTrust(client),
    redirect_uri: redirectUri,
    scopes: resolveScopes(client, scope),
    state,
    nonce,
    code_challenge: codeChallenge,
    code_challenge_method: codeChallenge ? "S256" : null,
    resource,
    request_uri: requestUri,
    signed_in: actor !== null && actor.actor_type === "human",
  };
  return c.json(info);
});

oauthRoutes.post("/api/v1/oauth/authorize", async (c) => {
  const auth = requireHumanSession(c);
  if (auth instanceof Response) return auth;

  const body = await c.req.json().catch(() => null);
  const parsed = oauthDecisionSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  const nowSec = Math.floor(Date.now() / 1000);
  let data = parsed.data;
  let clientId = data.client_id ?? "";
  let redirectUri = data.redirect_uri ?? "";
  let scope = data.scope;
  let state = data.state;
  let nonce = data.nonce;
  let codeChallenge = data.code_challenge;
  let codeChallengeMethod = data.code_challenge_method;
  let resource = data.resource;

  if (data.request_uri) {
    const par = await loadParParams(c.env, data.request_uri);
    if (!par) {
      return c.json({ error: "PAR request_uri expired, used, or unknown." }, 400);
    }
    const consumePar = await c.env.DB.prepare(
      `UPDATE oauth_par_requests SET used_at = ? WHERE request_uri = ? AND used_at IS NULL`,
    )
      .bind(nowSec, data.request_uri)
      .run();
    if ((consumePar.meta?.changes ?? 0) === 0) {
      return c.json({ error: "PAR request_uri already used." }, 400);
    }
    clientId = par.client_id;
    redirectUri = par.redirect_uri;
    scope = par.scope;
    state = par.state;
    nonce = par.nonce;
    codeChallenge = par.code_challenge;
    codeChallengeMethod = par.code_challenge_method;
    resource = par.resource;
  }

  const client = await c.env.DB.prepare(
    `SELECT * FROM oauth_clients WHERE id = ? LIMIT 1`,
  )
    .bind(clientId)
    .first<OAuthClientRow>();

  if (!client) {
    return c.json({ error: "Unknown client_id" }, 404);
  }
  if (!redirectUri || !isAllowedRedirectUri(client, redirectUri, c.req.url, c.env)) {
    return c.json({ error: "Invalid or unregistered redirect_uri" }, 400);
  }
  const decisionResCheck = validateResourceIndicator(
    resource,
    isLocalDevEnv(c.req.url, c.env),
  );
  if (!decisionResCheck.ok) {
    return c.json({ error: decisionResCheck.error }, 400);
  }
  resource = decisionResCheck.value;
  if (
    client.client_type === "public" &&
    (!codeChallenge || codeChallengeMethod !== "S256")
  ) {
    return c.json(
      { error: "Public OAuth clients must use PKCE (code_challenge with S256)." },
      400,
    );
  }

  const redirect = new URL(redirectUri);
  if (state) redirect.searchParams.set("state", state);

  if (data.decision === "deny") {
    redirect.searchParams.set("error", "access_denied");
    return c.json({ redirect_to: redirect.toString() });
  }

  const scopes = resolveScopes(client, scope);
  const code = generatePrefixedToken("ok_code_", 24);
  const codeHash = await sha256Hex(code);

  await c.env.DB.prepare(
    `INSERT INTO oauth_codes (
       code_hash, client_id, user_id, redirect_uri, scopes,
       code_challenge, code_challenge_method, nonce, resource, amr, acr, expires_at, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      codeHash,
      client.id,
      auth.user_id,
      redirectUri,
      JSON.stringify(scopes),
      codeChallenge,
      codeChallenge ? "S256" : null,
      nonce,
      resource,
      JSON.stringify(auth.amr),
      auth.acr,
      nowSec + CODE_TTL_SEC,
      nowSec,
    )
    .run();

  await logSecurityEvent(
    c.env,
    auth.user_id,
    "oauth_approved",
    `Authorized "${client.name}" (${scopes.join(" ")})`,
  );

  redirect.searchParams.set("code", code);
  return c.json({ redirect_to: redirect.toString() });
});

async function issueTokenSet(
  env: Env,
  origin: string,
  opts: {
    clientId: string;
    userId: string;
    scopes: string[];
    resource: string | null;
    amr: string[];
    acr: string;
    nonce?: string | null;
    familyId: string;
    issueRefresh: boolean;
  },
): Promise<Record<string, unknown>> {
  const nowSec = Math.floor(Date.now() / 1000);
  const accessToken = generatePrefixedToken("ok_oat_", 24);
  const accessHash = await sha256Hex(accessToken);

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO oauth_tokens (token_hash, client_id, user_id, scopes, resource, family_id, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      accessHash,
      opts.clientId,
      opts.userId,
      JSON.stringify(opts.scopes),
      opts.resource,
      opts.familyId,
      nowSec + ACCESS_TOKEN_TTL_SEC,
      nowSec,
    ),
  ];

  let refreshToken: string | null = null;
  if (opts.issueRefresh) {
    refreshToken = generatePrefixedToken("ok_rt_", 24);
    const rtHash = await sha256Hex(refreshToken);
    stmts.push(
      env.DB.prepare(
        `INSERT INTO oauth_refresh_tokens (
           token_hash, family_id, client_id, user_id, scopes, resource, amr, acr, expires_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        rtHash,
        opts.familyId,
        opts.clientId,
        opts.userId,
        JSON.stringify(opts.scopes),
        opts.resource,
        JSON.stringify(opts.amr),
        opts.acr,
        nowSec + REFRESH_TOKEN_TTL_SEC,
        nowSec,
      ),
    );
  }

  await env.DB.batch(stmts);

  const payload: Record<string, unknown> = {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_TTL_SEC,
    scope: opts.scopes.join(" "),
    ...(refreshToken ? { refresh_token: refreshToken } : {}),
  };

  if (opts.scopes.includes("openid")) {
    const userClaims = await loadUserClaims(env, opts.userId, opts.scopes);
    // OIDC Core 1.0 §2: NEVER merge RFC 8707 `resource` into id_token `aud` (prevents cross-client confusion).
    const idTokenClaims: Record<string, unknown> = {
      ...(userClaims ?? { sub: opts.userId }),
      iss: origin,
      aud: opts.clientId,
      iat: nowSec,
      exp: nowSec + ACCESS_TOKEN_TTL_SEC,
      amr: opts.amr,
      acr: opts.acr,
      ...(opts.nonce ? { nonce: opts.nonce } : {}),
    };
    payload.id_token = await signIdToken(env, idTokenClaims);
  }

  return payload;
}

// --- Token Exchange (authorization_code + refresh_token with rotation & reuse detection) ---
oauthRoutes.post("/oauth/token", async (c) => {
  const limited = await enforceRateLimit(c, "oauth_token", 60, 600);
  if (limited) return limited;

  const params = await parseTokenBody(c.req.raw);
  const basic = parseBasicAuth(c.req.header("Authorization"));

  const grantType = params.grant_type;
  const clientId = params.client_id ?? basic?.id ?? "";
  const clientSecret = params.client_secret ?? basic?.secret ?? "";
  const origin = getIdentityOrigin(c.req.url, c.env);

  c.header("Cache-Control", "no-store");
  c.header("Pragma", "no-cache");

  if (grantType === "authorization_code") {
    const code = params.code ?? "";
    const redirectUri = params.redirect_uri ?? "";
    const codeVerifier = params.code_verifier ?? "";

    if (!code || !clientId || !redirectUri) {
      return c.json(
        { error: "invalid_request", error_description: "Missing code, client_id, or redirect_uri." },
        400,
      );
    }

    const authRes = await authenticateClient(c.env, clientId, clientSecret);
    if (!authRes.ok) {
      return c.json({ error: "invalid_client", error_description: authRes.error }, 401);
    }
    const { client } = authRes;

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
        resource: string | null;
        amr: string;
        acr: string;
        expires_at: number;
        used_at: number | null;
      }>();

    if (!codeRow || codeRow.expires_at <= nowSec) {
      return c.json(
        { error: "invalid_grant", error_description: "Authorization code invalid or expired." },
        400,
      );
    }
    if (codeRow.used_at !== null) {
      // OAuth 2.1 §4.1.2: revoke tokens issued from replayed authorization code
      const windowStart = codeRow.used_at - 2;
      await c.env.DB.batch([
        c.env.DB.prepare(
          `UPDATE oauth_tokens SET revoked_at = ?
           WHERE client_id = ? AND user_id = ? AND created_at >= ? AND revoked_at IS NULL`,
        ).bind(nowSec, codeRow.client_id, codeRow.user_id, windowStart),
        c.env.DB.prepare(
          `UPDATE oauth_refresh_tokens SET revoked_at = ?
           WHERE client_id = ? AND user_id = ? AND created_at >= ? AND revoked_at IS NULL`,
        ).bind(nowSec, codeRow.client_id, codeRow.user_id, windowStart),
      ]);
      await logSecurityEvent(
        c.env,
        codeRow.user_id,
        "oauth_code_replay",
        `Revoked tokens after authorization code replay for client ${codeRow.client_id}`,
      );
      return c.json(
        { error: "invalid_grant", error_description: "Authorization code already used; associated tokens revoked." },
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
    const familyId = randomId("fam", 8);
    const payload = await issueTokenSet(c.env, origin, {
      clientId: client.id,
      userId: codeRow.user_id,
      scopes,
      resource: codeRow.resource,
      amr: parseJsonArray(codeRow.amr),
      acr: codeRow.acr,
      nonce: codeRow.nonce,
      familyId,
      issueRefresh: scopes.includes("offline_access"),
    });
    return c.json(payload, 200);
  }

  if (grantType === "refresh_token") {
    const rawRt = params.refresh_token ?? "";
    if (!rawRt || !clientId) {
      return c.json(
        { error: "invalid_request", error_description: "Missing refresh_token or client_id." },
        400,
      );
    }

    const authRes = await authenticateClient(c.env, clientId, clientSecret);
    if (!authRes.ok) {
      return c.json({ error: "invalid_client", error_description: authRes.error }, 401);
    }
    const { client } = authRes;

    const rtHash = await sha256Hex(rawRt);
    const nowSec = Math.floor(Date.now() / 1000);
    const rtRow = await c.env.DB.prepare(
      `SELECT * FROM oauth_refresh_tokens WHERE token_hash = ? LIMIT 1`,
    )
      .bind(rtHash)
      .first<{
        token_hash: string;
        family_id: string;
        client_id: string;
        user_id: string;
        scopes: string;
        resource: string | null;
        amr: string;
        acr: string;
        rotated_at: number | null;
        revoked_at: number | null;
        expires_at: number;
      }>();

    if (!rtRow || rtRow.client_id !== client.id) {
      return c.json(
        { error: "invalid_grant", error_description: "Refresh token invalid." },
        400,
      );
    }

    // Reuse detection: revoke entire token family immediately!
    if (rtRow.rotated_at !== null || rtRow.revoked_at !== null) {
      await c.env.DB.batch([
        c.env.DB.prepare(
          `UPDATE oauth_refresh_tokens SET revoked_at = ? WHERE family_id = ?`,
        ).bind(nowSec, rtRow.family_id),
        c.env.DB.prepare(
          `UPDATE oauth_tokens SET revoked_at = ? WHERE family_id = ?`,
        ).bind(nowSec, rtRow.family_id),
      ]);
      await logSecurityEvent(
        c.env,
        rtRow.user_id,
        "refresh_reuse_detected",
        `Revoked token family ${rtRow.family_id} for client ${client.id}`,
      );
      return c.json(
        {
          error: "invalid_grant",
          error_description: "Refresh token reuse detected; session family revoked.",
        },
        400,
      );
    }

    if (rtRow.expires_at <= nowSec) {
      return c.json(
        { error: "invalid_grant", error_description: "Refresh token expired." },
        400,
      );
    }

    const mark = await c.env.DB.prepare(
      `UPDATE oauth_refresh_tokens SET rotated_at = ?
       WHERE token_hash = ? AND rotated_at IS NULL AND revoked_at IS NULL`,
    )
      .bind(nowSec, rtHash)
      .run();
    if ((mark.meta?.changes ?? 0) === 0) {
      return c.json(
        { error: "invalid_grant", error_description: "Refresh token already rotated." },
        400,
      );
    }

    const scopes = parseJsonArray(rtRow.scopes);
    const payload = await issueTokenSet(c.env, origin, {
      clientId: client.id,
      userId: rtRow.user_id,
      scopes,
      resource: rtRow.resource,
      amr: parseJsonArray(rtRow.amr),
      acr: rtRow.acr,
      familyId: rtRow.family_id,
      issueRefresh: true,
    });
    return c.json(payload, 200);
  }

  return c.json(
    {
      error: "unsupported_grant_type",
      error_description: "Supported grants: authorization_code, refresh_token.",
    },
    400,
  );
});

// --- RFC 7662 Token Introspection ---
oauthRoutes.post("/oauth/introspect", async (c) => {
  const limited = await enforceRateLimit(c, "oauth_introspect", 60, 600);
  if (limited) return limited;

  const params = await parseTokenBody(c.req.raw);
  const basic = parseBasicAuth(c.req.header("Authorization"));
  const clientId = params.client_id ?? basic?.id ?? "";
  const clientSecret = params.client_secret ?? basic?.secret ?? "";

  const authRes = await authenticateClient(c.env, clientId, clientSecret);
  if (!authRes.ok) {
    return c.json({ error: "invalid_client", error_description: authRes.error }, 401);
  }

  const token = params.token ?? "";
  if (!token) {
    return c.json({ active: false }, 200);
  }

  const tokenHash = await sha256Hex(token);
  const nowSec = Math.floor(Date.now() / 1000);
  const row = await c.env.DB.prepare(
    `SELECT t.client_id, t.user_id, t.scopes, t.resource, t.expires_at, t.created_at, u.handle
     FROM oauth_tokens t
     JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = ? AND t.revoked_at IS NULL AND t.expires_at > ?
     LIMIT 1`,
  )
    .bind(tokenHash, nowSec)
    .first<{
      client_id: string;
      user_id: string;
      scopes: string;
      resource: string | null;
      expires_at: number;
      created_at: number;
      handle: string;
    }>();

  // Prevent cross-client token introspection leaks.
  if (!row || row.client_id !== authRes.client.id) {
    return c.json({ active: false }, 200);
  }

  return c.json({
    active: true,
    sub: row.user_id,
    username: row.handle,
    scope: parseJsonArray(row.scopes).join(" "),
    client_id: row.client_id,
    aud: row.resource ?? row.client_id,
    iat: row.created_at,
    exp: row.expires_at,
    token_type: "Bearer",
  });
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
  const limited = await enforceRateLimit(c, "oauth_revoke", 60, 600);
  if (limited) return limited;

  const params = await parseTokenBody(c.req.raw);
  const basic = parseBasicAuth(c.req.header("Authorization"));
  const clientId = params.client_id ?? basic?.id ?? "";
  const clientSecret = params.client_secret ?? basic?.secret ?? "";

  const authRes = await authenticateClient(c.env, clientId, clientSecret);
  if (!authRes.ok) {
    return c.json({ error: "invalid_client", error_description: authRes.error }, 401);
  }

  const token = params.token ?? "";
  if (token) {
    const tokenHash = await sha256Hex(token);
    const nowSec = Math.floor(Date.now() / 1000);
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE oauth_tokens SET revoked_at = ? WHERE token_hash = ? AND client_id = ?`,
      ).bind(nowSec, tokenHash, authRes.client.id),
      c.env.DB.prepare(
        `UPDATE oauth_refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND client_id = ?`,
      ).bind(nowSec, tokenHash, authRes.client.id),
    ]);
  }
  return c.json({ revoked: true }, 200);
});

// SPA passthrough for browser pages under /oauth/*
oauthRoutes.get("/oauth/authorize", async (_c, next) => {
  await next();
});
oauthRoutes.get("/oauth/demo", (c) => {
  return c.json({ error: "Not found" }, 404);
});
