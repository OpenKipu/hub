import { getSessionSecret, randomId, signSession } from "./crypto.ts";

export const SESSION_TTL_SEC = 60 * 60 * 24 * 14;

export async function logSecurityEvent(
  env: Env,
  userId: string,
  eventType: string,
  detail = "",
): Promise<void> {
  const id = randomId("evt", 6);
  const nowSec = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    `INSERT INTO security_events (id, user_id, event_type, detail, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(id, userId, eventType, detail.slice(0, 300), nowSec)
    .run();
}

export async function createUserSession(
  env: Env,
  opts: {
    userId: string;
    handle: string;
    authMethod: "passkey" | "password" | "github" | "dev";
    amr: string[];
    acr: string;
    userAgent?: string | null;
  },
): Promise<{ sessionId: string; token: string; exp: number }> {
  const sessionId = randomId("ses", 8);
  const nowSec = Math.floor(Date.now() / 1000);
  const exp = nowSec + SESSION_TTL_SEC;
  const ua = (opts.userAgent ?? "").slice(0, 200);

  await env.DB.prepare(
    `INSERT INTO user_sessions (
       id, user_id, auth_method, amr, acr, user_agent, expires_at, last_seen_at, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      sessionId,
      opts.userId,
      opts.authMethod,
      JSON.stringify(opts.amr),
      opts.acr,
      ua,
      exp,
      nowSec,
      nowSec,
    )
    .run();

  const token = await signSession(
    { uid: opts.userId, handle: opts.handle, sid: sessionId, exp },
    getSessionSecret(env),
  );

  return { sessionId, token, exp };
}
