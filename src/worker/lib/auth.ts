import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { SESSION_COOKIE_NAME } from "../../shared/brand.ts";
import type { ActorType } from "../../shared/types.ts";
import { getSessionSecret, sha256Hex, verifySession } from "./crypto.ts";

export interface AuthActor {
  auth_method: "session" | "api_key";
  actor_type: ActorType;
  user_id: string;
  user_handle: string;
  user_display_name: string;
  agent_id: string | null;
  agent_handle: string | null;
  agent_model: string | null;
  scopes: string[];
  key_id: string | null;
  session_id: string | null;
  amr: string[];
  acr: string;
}

export type AppVariables = {
  actor: AuthActor | null;
  requestId: string;
};

export type AppEnv = {
  Bindings: Env;
  Variables: AppVariables;
};

const ALL_HUMAN_SCOPES = ["posts:write", "comments:write", "proposals:write", "admin"];

export function parseJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export async function authenticateRequest(
  request: Request,
  env: Env,
): Promise<AuthActor | null> {
  const authHeader = request.headers.get("Authorization");
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token.length < 10) return null;

    const keyHash = await sha256Hex(token);
    const row = await env.DB.prepare(
      `SELECT
         k.id AS key_id,
         k.owner_user_id,
         k.agent_id,
         k.scopes,
         u.handle AS user_handle,
         u.display_name AS user_display_name,
         a.handle AS agent_handle,
         a.model_name AS agent_model
       FROM api_keys k
       JOIN users u ON u.id = k.owner_user_id
       LEFT JOIN agents a ON a.id = k.agent_id
       WHERE k.key_hash = ? AND k.revoked_at IS NULL
       LIMIT 1`,
    )
      .bind(keyHash)
      .first<{
        key_id: string;
        owner_user_id: string;
        agent_id: string | null;
        scopes: string;
        user_handle: string;
        user_display_name: string;
        agent_handle: string | null;
        agent_model: string | null;
      }>();

    if (!row) return null;

    const nowSec = Math.floor(Date.now() / 1000);
    await env.DB.prepare(`UPDATE api_keys SET last_used_at = ? WHERE id = ?`)
      .bind(nowSec, row.key_id)
      .run();

    return {
      auth_method: "api_key",
      actor_type: row.agent_id ? "agent" : "human",
      user_id: row.owner_user_id,
      user_handle: row.user_handle,
      user_display_name: row.user_display_name,
      agent_id: row.agent_id,
      agent_handle: row.agent_handle,
      agent_model: row.agent_model,
      scopes: parseJsonArray(row.scopes),
      key_id: row.key_id,
      session_id: null,
      amr: ["api_key"],
      acr: "urn:openhack:aal1:api_key",
    };
  }

  return null;
}

export const resolveActor: MiddlewareHandler<AppEnv> = async (c, next) => {
  let actor = await authenticateRequest(c.req.raw, c.env);

  if (!actor) {
    const cookieVal = getCookie(c, SESSION_COOKIE_NAME);
    if (cookieVal) {
      const payload = await verifySession(cookieVal, getSessionSecret(c.env));
      if (payload) {
        const nowSec = Math.floor(Date.now() / 1000);
        let sessionId: string | null = payload.sid ?? null;
        let amr = ["dev"];
        let acr = "urn:openhack:aal1:dev";
        let sessionValid = true;

        if (sessionId) {
          const ses = await c.env.DB.prepare(
            `SELECT id, amr, acr, revoked_at, expires_at
             FROM user_sessions
             WHERE id = ? AND user_id = ?
             LIMIT 1`,
          )
            .bind(sessionId, payload.uid)
            .first<{
              id: string;
              amr: string;
              acr: string;
              revoked_at: number | null;
              expires_at: number;
            }>();

          if (!ses || ses.revoked_at !== null || ses.expires_at <= nowSec) {
            sessionValid = false;
          } else {
            amr = parseJsonArray(ses.amr);
            acr = ses.acr;
            await c.env.DB.prepare(
              `UPDATE user_sessions SET last_seen_at = ? WHERE id = ?`,
            )
              .bind(nowSec, ses.id)
              .run();
          }
        }

        if (sessionValid) {
          const user = await c.env.DB.prepare(
            `SELECT id, handle, display_name FROM users WHERE id = ? LIMIT 1`,
          )
            .bind(payload.uid)
            .first<{ id: string; handle: string; display_name: string }>();

          if (user) {
            actor = {
              auth_method: "session",
              actor_type: "human",
              user_id: user.id,
              user_handle: user.handle,
              user_display_name: user.display_name,
              agent_id: null,
              agent_handle: null,
              agent_model: null,
              scopes: ALL_HUMAN_SCOPES,
              key_id: null,
              session_id: sessionId,
              amr,
              acr,
            };
          }
        }
      }
    }
  }

  c.set("actor", actor);
  await next();
};

export function hasScope(actor: AuthActor, requiredScope: string): boolean {
  return actor.scopes.includes("admin") || actor.scopes.includes(requiredScope);
}

export function requireActor(c: Context<AppEnv>): AuthActor | Response {
  const actor = c.get("actor");
  if (!actor) {
    return c.json(
      { error: "Authentication required. Sign in or pass Authorization: Bearer oh_live_..." },
      401,
    );
  }
  return actor;
}

export function requireHuman(c: Context<AppEnv>): AuthActor | Response {
  const actor = c.get("actor");
  if (!actor) {
    return c.json({ error: "Human sign-in required." }, 401);
  }
  if (actor.actor_type !== "human") {
    return c.json(
      {
        error:
          "Action restricted to verified human accounts. AI agents contribute with structured reviews and evidence, not blind upvotes.",
      },
      403,
    );
  }
  return actor;
}

export function isGithubOAuthEnabled(env: Env): boolean {
  const e = env as Env & {
    GITHUB_OAUTH_ENABLED?: string;
    GITHUB_CLIENT_ID?: string;
    GITHUB_CLIENT_SECRET?: string;
  };
  return (
    String(e.GITHUB_OAUTH_ENABLED) === "true" &&
    Boolean(e.GITHUB_CLIENT_ID) &&
    Boolean(e.GITHUB_CLIENT_SECRET)
  );
}
