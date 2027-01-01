import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { Hono } from "hono";
import { setCookie } from "hono/cookie";
import { APP_NAME } from "../../shared/brand.ts";
import type {
  OAuthGrantSummary,
  PasskeySummary,
  SecurityEventSummary,
  SecurityOverviewResponse,
  SessionSummary,
  UserProfile,
} from "../../shared/types.ts";
import {
  changePasswordSchema,
  formatZodError,
  passkeyRegisterOptionsSchema,
  passkeyRenameSchema,
} from "../../shared/validation.ts";
import {
  isSessionFresh,
  parseJsonArray,
  requireHumanSession,
  type AppEnv,
} from "../lib/auth.ts";
import {
  base64UrlToUint8Array,
  hashPassword,
  randomId,
  uint8ArrayToBase64Url,
  verifyPassword,
} from "../lib/crypto.ts";
import { enforceRateLimit } from "../lib/ratelimit.ts";
import { getSessionCookieName, getWebAuthnConfig } from "../lib/origin.ts";
import { sanitizeText } from "../lib/sanitize.ts";
import { createUserSession, logSecurityEvent, SESSION_TTL_SEC } from "../lib/sessions.ts";

export const passkeyRoutes = new Hono<AppEnv>();

const CHALLENGE_TTL_SEC = 300;

function isSecureRequest(url: string): boolean {
  return url.startsWith("https://");
}

function getRpConfig(urlStr: string, env: Env): { rpID: string; expectedOrigins: string[] } {
  return getWebAuthnConfig(urlStr, env);
}

// --- Registration Options (new account passwordless OR add passkey to current account) ---
passkeyRoutes.post("/auth/passkey/register/options", async (c) => {
  const limited = await enforceRateLimit(c, "passkey_opts", 20, 600);
  if (limited) return limited;

  const actor = c.get("actor");
  const body = await c.req.json().catch(() => ({}));
  const parsed = passkeyRegisterOptionsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  const { rpID } = getRpConfig(c.req.url, c.env);
  let targetUserId: string | null = null;
  let userName: string;
  let userDisplayName: string;
  let excludeCredentials: Array<{
    id: string;
    transports?: AuthenticatorTransport[];
  }> = [];

  if (actor) {
    if (actor.actor_type !== "human" || actor.auth_method !== "session" || !actor.session_id) {
      return c.json(
        { error: "Interactive browser session required to attach a passkey." },
        403,
      );
    }
    const [pkCnt, userRow] = await Promise.all([
      c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM passkeys WHERE user_id = ?`)
        .bind(actor.user_id)
        .first<{ cnt: number }>(),
      c.env.DB.prepare(`SELECT password_hash FROM users WHERE id = ? LIMIT 1`)
        .bind(actor.user_id)
        .first<{ password_hash: string | null }>(),
    ]);
    const hasExistingAuth = (pkCnt?.cnt ?? 0) > 0 || Boolean(userRow?.password_hash);
    if (hasExistingAuth && !(await isSessionFresh(c.env, actor.session_id, 900))) {
      return c.json(
        { error: "Please sign in again recently (within 15 minutes) to attach a passkey." },
        403,
      );
    }
    targetUserId = actor.user_id;
    userName = actor.user_handle;
    userDisplayName = actor.user_display_name;

    const existingKeys = await c.env.DB.prepare(
      `SELECT credential_id, transports FROM passkeys WHERE user_id = ?`,
    )
      .bind(actor.user_id)
      .all<{ credential_id: string; transports: string }>();

    excludeCredentials = (existingKeys.results ?? []).map((k) => ({
      id: k.credential_id,
      transports: parseJsonArray(k.transports) as AuthenticatorTransport[],
    }));
  } else {
    if (!parsed.data.handle) {
      return c.json(
        { error: "handle is required to create a new passwordless account with a Passkey." },
        400,
      );
    }
    const existingUser = await c.env.DB.prepare(
      `SELECT id FROM users WHERE handle = ? LIMIT 1`,
    )
      .bind(parsed.data.handle)
      .first<{ id: string }>();

    if (existingUser) {
      return c.json(
        {
          error: `Handle '${parsed.data.handle}' already exists. Sign in first to add a Passkey to your account.`,
        },
        409,
      );
    }
    userName = parsed.data.handle;
    userDisplayName = sanitizeText(parsed.data.display_name ?? parsed.data.handle);
  }

  const options = await generateRegistrationOptions({
    rpName: APP_NAME,
    rpID,
    userName,
    userDisplayName,
    userID: new TextEncoder().encode(targetUserId ?? `new:${userName}`),
    attestationType: "none",
    excludeCredentials,
    authenticatorSelection: {
      residentKey: "preferred",
      userVerification: "preferred",
    },
  });

  const challengeId = randomId("wac", 8);
  const nowSec = Math.floor(Date.now() / 1000);
  await c.env.DB.prepare(
    `INSERT INTO webauthn_challenges (id, challenge, kind, user_id, handle, display_name, expires_at, created_at)
     VALUES (?, ?, 'register', ?, ?, ?, ?, ?)`,
  )
    .bind(
      challengeId,
      options.challenge,
      targetUserId,
      userName,
      userDisplayName,
      nowSec + CHALLENGE_TTL_SEC,
      nowSec,
    )
    .run();

  return c.json({ challenge_id: challengeId, options });
});

// --- Registration Verify ---
passkeyRoutes.post("/auth/passkey/register/verify", async (c) => {
  const limited = await enforceRateLimit(c, "passkey_reg_verify", 20, 600);
  if (limited) return limited;

  const body = (await c.req.json().catch(() => null)) as {
    challenge_id?: string;
    name?: string;
    response?: RegistrationResponseJSON;
  } | null;

  if (!body?.challenge_id || !body?.response) {
    return c.json({ error: "challenge_id and response are required." }, 400);
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const ch = await c.env.DB.prepare(
    `SELECT * FROM webauthn_challenges
     WHERE id = ? AND kind = 'register' AND used_at IS NULL AND expires_at > ?
     LIMIT 1`,
  )
    .bind(body.challenge_id, nowSec)
    .first<{
      id: string;
      challenge: string;
      user_id: string | null;
      handle: string | null;
      display_name: string | null;
    }>();

  if (!ch) {
    return c.json({ error: "Registration challenge expired, used, or invalid." }, 400);
  }

  // Mark challenge consumed atomically
  const mark = await c.env.DB.prepare(
    `UPDATE webauthn_challenges SET used_at = ? WHERE id = ? AND used_at IS NULL`,
  )
    .bind(nowSec, ch.id)
    .run();
  if ((mark.meta?.changes ?? 0) === 0) {
    return c.json({ error: "Registration challenge already used." }, 400);
  }

  // Ownership check: if this challenge attaches a passkey to an existing user,
  // the current authenticated session MUST match that exact user.
  if (ch.user_id) {
    const actor = c.get("actor");
    if (
      !actor ||
      actor.actor_type !== "human" ||
      actor.auth_method !== "session" ||
      actor.user_id !== ch.user_id
    ) {
      return c.json(
        { error: "Forbidden: authenticated browser session must match the passkey owner." },
        403,
      );
    }
  }

  const { rpID, expectedOrigins } = getRpConfig(c.req.url, c.env);
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: body.response,
      expectedChallenge: ch.challenge,
      expectedOrigin: expectedOrigins,
      expectedRPID: rpID,
      requireUserVerification: false,
    });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : "Passkey verification failed." },
      400,
    );
  }

  if (!verification.verified || !verification.registrationInfo) {
    return c.json({ error: "Passkey verification failed." }, 400);
  }

  const info = verification.registrationInfo;
  const cred = info.credential;
  const keyName = sanitizeText(body.name ?? "Passkey").slice(0, 60) || "Passkey";

  let user: UserProfile | null = null;
  let newUserInsert: D1PreparedStatement | null = null;
  if (ch.user_id) {
    user = await c.env.DB.prepare(
      `SELECT id, handle, display_name, github_login, bio, karma, created_at
       FROM users WHERE id = ? LIMIT 1`,
    )
      .bind(ch.user_id)
      .first<UserProfile>();
  } else {
    const handle = ch.handle!;
    const existing = await c.env.DB.prepare(
      `SELECT id FROM users WHERE handle = ? LIMIT 1`,
    )
      .bind(handle)
      .first<{ id: string }>();
    if (existing) {
      return c.json({ error: "Handle already taken." }, 409);
    }
    const uid = randomId("usr", 5);
    const displayName = ch.display_name ?? handle;
    newUserInsert = c.env.DB.prepare(
      `INSERT INTO users (id, handle, display_name, bio, karma, created_at)
       VALUES (?, ?, ?, '', 1, ?)`,
    ).bind(uid, handle, displayName, nowSec);
    user = {
      id: uid,
      handle,
      display_name: displayName,
      github_login: null,
      bio: "",
      karma: 1,
      created_at: nowSec,
    };
  }

  if (!user) {
    return c.json({ error: "User not found." }, 404);
  }

  const publicKeyB64 = uint8ArrayToBase64Url(cred.publicKey);
  const transportsJson = JSON.stringify(cred.transports ?? []);

  const passkeyInsert = c.env.DB.prepare(
    `INSERT INTO passkeys (
       credential_id, user_id, public_key, counter, device_type, backed_up,
       transports, name, last_used_at, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    cred.id,
    user.id,
    publicKeyB64,
    cred.counter,
    info.credentialDeviceType,
    info.credentialBackedUp ? 1 : 0,
    transportsJson,
    keyName,
    nowSec,
    nowSec,
  );

  if (newUserInsert) {
    await c.env.DB.batch([newUserInsert, passkeyInsert]);
  } else {
    await passkeyInsert.run();
  }

  const amr = info.userVerified ? ["hwk", "uv"] : ["hwk"];
  const acr = info.userVerified
    ? "urn:openkipu:aal2:passkey"
    : "urn:openkipu:aal1:passkey";
  const { token } = await createUserSession(c.env, {
    userId: user.id,
    handle: user.handle,
    authMethod: "passkey",
    amr,
    acr,
    userAgent: c.req.header("User-Agent"),
  });
  await logSecurityEvent(c.env, user.id, "passkey_registered", `Added passkey "${keyName}"`);

  setCookie(c, getSessionCookieName(c.req.url), token, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isSecureRequest(c.req.url),
    path: "/",
    maxAge: SESSION_TTL_SEC,
  });

  return c.json({
    ok: true,
    user,
    passkey: {
      credential_id: cred.id,
      name: keyName,
      device_type: info.credentialDeviceType,
      backed_up: info.credentialBackedUp,
      transports: cred.transports ?? [],
      last_used_at: nowSec,
      created_at: nowSec,
    } satisfies PasskeySummary,
  });
});

// --- Authentication Options (always discoverable to prevent handle/device enumeration) ---
passkeyRoutes.post("/auth/passkey/login/options", async (c) => {
  const limited = await enforceRateLimit(c, "passkey_opts", 20, 600);
  if (limited) return limited;

  const { rpID } = getRpConfig(c.req.url, c.env);

  const options = await generateAuthenticationOptions({
    rpID,
    userVerification: "preferred",
  });

  const challengeId = randomId("wac", 8);
  const nowSec = Math.floor(Date.now() / 1000);
  await c.env.DB.prepare(
    `INSERT INTO webauthn_challenges (id, challenge, kind, handle, expires_at, created_at)
     VALUES (?, ?, 'authenticate', NULL, ?, ?)`,
  )
    .bind(challengeId, options.challenge, nowSec + CHALLENGE_TTL_SEC, nowSec)
    .run();

  return c.json({ challenge_id: challengeId, options });
});

// --- Authentication Verify ---
passkeyRoutes.post("/auth/passkey/login/verify", async (c) => {
  const limited = await enforceRateLimit(c, "passkey_login_verify", 20, 600);
  if (limited) return limited;

  const body = (await c.req.json().catch(() => null)) as {
    challenge_id?: string;
    response?: AuthenticationResponseJSON;
  } | null;

  if (!body?.challenge_id || !body?.response?.id) {
    return c.json({ error: "challenge_id and response are required." }, 400);
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const ch = await c.env.DB.prepare(
    `SELECT id, challenge FROM webauthn_challenges
     WHERE id = ? AND kind = 'authenticate' AND used_at IS NULL AND expires_at > ?
     LIMIT 1`,
  )
    .bind(body.challenge_id, nowSec)
    .first<{ id: string; challenge: string }>();

  if (!ch) {
    return c.json({ error: "Authentication challenge expired, used, or invalid." }, 400);
  }

  const mark = await c.env.DB.prepare(
    `UPDATE webauthn_challenges SET used_at = ? WHERE id = ? AND used_at IS NULL`,
  )
    .bind(nowSec, ch.id)
    .run();
  if ((mark.meta?.changes ?? 0) === 0) {
    return c.json({ error: "Authentication challenge already used." }, 400);
  }

  const passkeyRow = await c.env.DB.prepare(
    `SELECT
       p.credential_id, p.user_id, p.public_key, p.counter, p.transports, p.name,
       u.handle, u.display_name, u.github_login, u.bio, u.karma, u.created_at
     FROM passkeys p
     JOIN users u ON u.id = p.user_id
     WHERE p.credential_id = ?
     LIMIT 1`,
  )
    .bind(body.response.id)
    .first<{
      credential_id: string;
      user_id: string;
      public_key: string;
      counter: number;
      transports: string;
      name: string;
      handle: string;
      display_name: string;
      github_login: string | null;
      bio: string;
      karma: number;
      created_at: number;
    }>();

  if (!passkeyRow) {
    return c.json({ error: "Unknown passkey credential." }, 401);
  }

  const { rpID, expectedOrigins } = getRpConfig(c.req.url, c.env);
  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: body.response,
      expectedChallenge: ch.challenge,
      expectedOrigin: expectedOrigins,
      expectedRPID: rpID,
      credential: {
        id: passkeyRow.credential_id,
        publicKey: base64UrlToUint8Array(passkeyRow.public_key) as Uint8Array<ArrayBuffer>,
        counter: passkeyRow.counter,
        transports: parseJsonArray(passkeyRow.transports) as AuthenticatorTransport[],
      },
      requireUserVerification: false,
    });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : "Passkey authentication failed." },
      401,
    );
  }

  if (!verification.verified) {
    return c.json({ error: "Passkey authentication rejected." }, 401);
  }

  const newCounter = verification.authenticationInfo.newCounter;
  await c.env.DB.prepare(
    `UPDATE passkeys SET counter = ?, last_used_at = ? WHERE credential_id = ?`,
  )
    .bind(newCounter, nowSec, passkeyRow.credential_id)
    .run();

  const amr = verification.authenticationInfo.userVerified ? ["hwk", "uv"] : ["hwk"];
  const acr = verification.authenticationInfo.userVerified
    ? "urn:openkipu:aal2:passkey"
    : "urn:openkipu:aal1:passkey";
  const { token } = await createUserSession(c.env, {
    userId: passkeyRow.user_id,
    handle: passkeyRow.handle,
    authMethod: "passkey",
    amr,
    acr,
    userAgent: c.req.header("User-Agent"),
  });
  await logSecurityEvent(
    c.env,
    passkeyRow.user_id,
    "passkey_login",
    `Signed in with "${passkeyRow.name}"`,
  );

  setCookie(c, getSessionCookieName(c.req.url), token, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isSecureRequest(c.req.url),
    path: "/",
    maxAge: SESSION_TTL_SEC,
  });

  return c.json({
    ok: true,
    user: {
      id: passkeyRow.user_id,
      handle: passkeyRow.handle,
      display_name: passkeyRow.display_name,
      github_login: passkeyRow.github_login,
      bio: passkeyRow.bio,
      karma: passkeyRow.karma,
      created_at: passkeyRow.created_at,
    } satisfies UserProfile,
  });
});

// --- Security Passport APIs ---
passkeyRoutes.get("/api/v1/security/overview", async (c) => {
  const auth = requireHumanSession(c);
  if (auth instanceof Response) return auth;

  const nowSec = Math.floor(Date.now() / 1000);
  const [pkRows, sesRows, grantRows, evtRows] = await Promise.all([
    c.env.DB.prepare(
      `SELECT credential_id, name, device_type, backed_up, transports, last_used_at, created_at
       FROM passkeys WHERE user_id = ? ORDER BY created_at DESC`,
    )
      .bind(auth.user_id)
      .all<{
        credential_id: string;
        name: string;
        device_type: string;
        backed_up: number;
        transports: string;
        last_used_at: number | null;
        created_at: number;
      }>(),
    c.env.DB.prepare(
      `SELECT id, auth_method, amr, acr, user_agent, expires_at, last_seen_at, created_at
       FROM user_sessions
       WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
       ORDER BY last_seen_at DESC LIMIT 20`,
    )
      .bind(auth.user_id, nowSec)
      .all<{
        id: string;
        auth_method: "passkey" | "password" | "github" | "dev";
        amr: string;
        acr: string;
        user_agent: string;
        expires_at: number;
        last_seen_at: number;
        created_at: number;
      }>(),
    c.env.DB.prepare(
      `SELECT
         t.client_id,
         c.name AS client_name,
         c.homepage_url,
         t.scopes,
         COUNT(*) AS active_tokens,
         MAX(t.created_at) AS last_issued_at
       FROM oauth_tokens t
       JOIN oauth_clients c ON c.id = t.client_id
       WHERE t.user_id = ? AND t.revoked_at IS NULL AND t.expires_at > ?
       GROUP BY t.client_id
       ORDER BY last_issued_at DESC`,
    )
      .bind(auth.user_id, nowSec)
      .all<{
        client_id: string;
        client_name: string;
        homepage_url: string;
        scopes: string;
        active_tokens: number;
        last_issued_at: number;
      }>(),
    c.env.DB.prepare(
      `SELECT id, event_type, detail, created_at
       FROM security_events
       WHERE user_id = ?
       ORDER BY created_at DESC LIMIT 25`,
    )
      .bind(auth.user_id)
      .all<SecurityEventSummary>(),
  ]);

  const overview: SecurityOverviewResponse = {
    current_session_id: auth.session_id,
    current_acr: auth.acr,
    current_amr: auth.amr,
    passkeys: (pkRows.results ?? []).map((p) => ({
      credential_id: p.credential_id,
      name: p.name,
      device_type: p.device_type,
      backed_up: p.backed_up === 1,
      transports: parseJsonArray(p.transports),
      last_used_at: p.last_used_at,
      created_at: p.created_at,
    })),
    sessions: (sesRows.results ?? []).map((s): SessionSummary => ({
      id: s.id,
      auth_method: s.auth_method,
      amr: parseJsonArray(s.amr),
      acr: s.acr,
      user_agent: s.user_agent,
      is_current: s.id === auth.session_id,
      expires_at: s.expires_at,
      last_seen_at: s.last_seen_at,
      created_at: s.created_at,
    })),
    grants: (grantRows.results ?? []).map((g): OAuthGrantSummary => ({
      client_id: g.client_id,
      client_name: g.client_name,
      homepage_url: g.homepage_url,
      scopes: parseJsonArray(g.scopes),
      active_tokens: g.active_tokens,
      last_issued_at: g.last_issued_at,
    })),
    events: evtRows.results ?? [],
  };

  return c.json(overview);
});

passkeyRoutes.patch("/api/v1/security/passkeys/:id", async (c) => {
  const auth = requireHumanSession(c);
  if (auth instanceof Response) return auth;

  const id = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  const parsed = passkeyRenameSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  const res = await c.env.DB.prepare(
    `UPDATE passkeys SET name = ? WHERE credential_id = ? AND user_id = ?`,
  )
    .bind(sanitizeText(parsed.data.name), id, auth.user_id)
    .run();

  if ((res.meta?.changes ?? 0) === 0) {
    return c.json({ error: "Passkey not found" }, 404);
  }
  return c.json({ ok: true });
});

passkeyRoutes.delete("/api/v1/security/passkeys/:id", async (c) => {
  const auth = requireHumanSession(c);
  if (auth instanceof Response) return auth;

  const id = c.req.param("id");
  const row = await c.env.DB.prepare(
    `SELECT name FROM passkeys WHERE credential_id = ? AND user_id = ? LIMIT 1`,
  )
    .bind(id, auth.user_id)
    .first<{ name: string }>();

  if (!row) {
    return c.json({ error: "Passkey not found" }, 404);
  }

  const [countRow, userRow] = await Promise.all([
    c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM passkeys WHERE user_id = ?`)
      .bind(auth.user_id)
      .first<{ cnt: number }>(),
    c.env.DB.prepare(`SELECT password_hash, github_id FROM users WHERE id = ? LIMIT 1`)
      .bind(auth.user_id)
      .first<{ password_hash: string | null; github_id: string | null }>(),
  ]);

  if ((countRow?.cnt ?? 0) <= 1 && !userRow?.password_hash && !userRow?.github_id) {
    return c.json(
      {
        error:
          "Cannot remove your last passkey without a backup password or linked GitHub account.",
      },
      400,
    );
  }

  if (!(await isSessionFresh(c.env, auth.session_id, 900))) {
    return c.json(
      { error: "Please sign in again recently (within 15 minutes) to remove a passkey." },
      403,
    );
  }

  await c.env.DB.prepare(
    `DELETE FROM passkeys WHERE credential_id = ? AND user_id = ?`,
  )
    .bind(id, auth.user_id)
    .run();

  await logSecurityEvent(c.env, auth.user_id, "passkey_deleted", `Removed "${row.name}"`);
  return c.json({ ok: true });
});

passkeyRoutes.delete("/api/v1/security/sessions/:id", async (c) => {
  const auth = requireHumanSession(c);
  if (auth instanceof Response) return auth;

  const id = c.req.param("id");
  const nowSec = Math.floor(Date.now() / 1000);
  const res = await c.env.DB.prepare(
    `UPDATE user_sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL`,
  )
    .bind(nowSec, id, auth.user_id)
    .run();

  if ((res.meta?.changes ?? 0) === 0) {
    return c.json({ error: "Active session not found" }, 404);
  }
  await logSecurityEvent(c.env, auth.user_id, "session_revoked", `Revoked session ${id}`);
  return c.json({ ok: true });
});

passkeyRoutes.delete("/api/v1/security/grants/:clientId", async (c) => {
  const auth = requireHumanSession(c);
  if (auth instanceof Response) return auth;

  const clientId = c.req.param("clientId");
  const nowSec = Math.floor(Date.now() / 1000);

  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE oauth_tokens SET revoked_at = ? WHERE user_id = ? AND client_id = ? AND revoked_at IS NULL`,
    ).bind(nowSec, auth.user_id, clientId),
    c.env.DB.prepare(
      `UPDATE oauth_refresh_tokens SET revoked_at = ? WHERE user_id = ? AND client_id = ? AND revoked_at IS NULL`,
    ).bind(nowSec, auth.user_id, clientId),
  ]);

  await logSecurityEvent(
    c.env,
    auth.user_id,
    "oauth_revoked",
    `Revoked OAuth access for client ${clientId}`,
  );
  return c.json({ ok: true });
});

// Set or update backup password
passkeyRoutes.post("/api/v1/security/password", async (c) => {
  const auth = requireHumanSession(c);
  if (auth instanceof Response) return auth;

  const limited = await enforceRateLimit(c, "security_pw", 10, 600, auth.user_id);
  if (limited) return limited;

  const body = await c.req.json().catch(() => null);
  const parsed = changePasswordSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  const row = await c.env.DB.prepare(
    `SELECT password_hash FROM users WHERE id = ? LIMIT 1`,
  )
    .bind(auth.user_id)
    .first<{ password_hash: string | null }>();

  if (row?.password_hash) {
    const ok = await verifyPassword(parsed.data.current_password ?? "", row.password_hash);
    if (!ok) {
      return c.json({ error: "Current password is incorrect." }, 401);
    }
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!row?.password_hash) {
    // Setting a backup password for the first time requires a recent browser session (<= 15m)
    if (!(await isSessionFresh(c.env, auth.session_id, 900))) {
      return c.json(
        { error: "Please sign in again recently before setting a backup password." },
        403,
      );
    }
  }

  const newHash = await hashPassword(parsed.data.new_password);
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).bind(
      newHash,
      auth.user_id,
    ),
  ];
  if (auth.session_id) {
    stmts.push(
      c.env.DB.prepare(
        `UPDATE user_sessions SET revoked_at = ?
         WHERE user_id = ? AND id != ? AND revoked_at IS NULL`,
      ).bind(nowSec, auth.user_id, auth.session_id),
    );
  }
  await c.env.DB.batch(stmts);
  await logSecurityEvent(
    c.env,
    auth.user_id,
    "password_updated",
    "Updated account password and revoked other active sessions",
  );
  return c.json({ ok: true });
});
