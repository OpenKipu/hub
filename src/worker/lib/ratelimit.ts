import type { Context } from "hono";
import type { AppEnv } from "./auth.ts";

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
}

export function getClientIp(req: Request): string {
  const cfIp = req.headers.get("CF-Connecting-IP");
  if (cfIp && cfIp.trim()) return cfIp.trim().slice(0, 64);
  const xff = req.headers.get("X-Forwarded-For");
  if (xff && xff.trim()) return xff.split(",")[0].trim().slice(0, 64);
  return "local";
}

export async function checkRateLimit(
  env: Env,
  key: string,
  limit: number,
  windowSec: number,
): Promise<RateLimitResult> {
  const nowSec = Math.floor(Date.now() / 1000);
  const nextReset = nowSec + windowSec;

  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, count, reset_at)
     VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN reset_at <= ? THEN 1 ELSE count + 1 END,
       reset_at = CASE WHEN reset_at <= ? THEN ? ELSE reset_at END
     RETURNING count, reset_at`,
  )
    .bind(key, nextReset, nowSec, nowSec, nextReset)
    .first<{ count: number; reset_at: number }>();

  // Opportunistically clean expired buckets (~2% of calls)
  if (Math.random() < 0.02) {
    await env.DB.prepare(
      `DELETE FROM rate_limits WHERE reset_at < ? AND key NOT IN ('__sys_maintenance_lease', '__sys_radar_lease')`,
    )
      .bind(nowSec - 60)
      .run()
      .catch(() => {});
  }

  const count = row?.count ?? 1;
  const resetAt = row?.reset_at ?? nextReset;
  return {
    allowed: count <= limit,
    limit,
    remaining: Math.max(0, limit - count),
    resetAt,
  };
}

export async function enforceRateLimit(
  c: Context<AppEnv>,
  bucket: string,
  limit: number,
  windowSec: number,
  keyOverride?: string,
): Promise<Response | null> {
  const subject = keyOverride ?? getClientIp(c.req.raw);
  const key = `${bucket}:${subject}`;
  const res = await checkRateLimit(c.env, key, limit, windowSec);
  c.header("X-RateLimit-Limit", String(res.limit));
  c.header("X-RateLimit-Remaining", String(res.remaining));
  c.header("X-RateLimit-Reset", String(res.resetAt));
  if (!res.allowed) {
    const retryAfter = Math.max(1, res.resetAt - Math.floor(Date.now() / 1000));
    c.header("Retry-After", String(retryAfter));
    return c.json(
      { error: `Rate limit exceeded. Try again in ${retryAfter}s.` },
      429,
    );
  }
  return null;
}
