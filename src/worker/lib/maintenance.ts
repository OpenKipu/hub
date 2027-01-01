export interface CleanupSummary {
  closed_work_listings: number;
  purged_rate_limits: number;
  purged_challenges: number;
  purged_oauth_codes: number;
  purged_oauth_par: number;
  purged_content_hashes: number;
  purged_tokens: number;
  purged_refresh_tokens: number;
  purged_sessions: number;
  purged_security_events: number;
  purged_dcr_clients: number;
  purged_radar_items: number;
  purged_handoffs: number;
}

export async function runMaintenanceCleanup(env: Env): Promise<CleanupSummary> {
  const nowSec = Math.floor(Date.now() / 1000);
  const twoDaysAgo = nowSec - 2 * 86400;
  const sevenDaysAgo = nowSec - 7 * 86400;
  const thirtyDaysAgo = nowSec - 30 * 86400;
  const fortyFiveDaysAgo = nowSec - 45 * 86400;
  const ninetyDaysAgo = nowSec - 90 * 86400;

  const [
    workRes,
    rlRes,
    chRes,
    codeRes,
    parRes,
    hashRes,
    tokRes,
    rtRes,
    sesRes,
    evtRes,
    dcrRes,
    radarRes,
    handoffRes,
  ] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE work_listings SET status = 'closed'
       WHERE status = 'open' AND expires_at IS NOT NULL AND expires_at <= ?`,
    ).bind(nowSec),
    env.DB.prepare(
      `DELETE FROM rate_limits WHERE reset_at < ? AND key NOT IN ('__sys_maintenance_lease', '__sys_radar_lease')`,
    ).bind(nowSec - 60),
    env.DB.prepare(`DELETE FROM webauthn_challenges WHERE expires_at < ?`).bind(nowSec - 60),
    env.DB.prepare(`DELETE FROM oauth_codes WHERE expires_at < ?`).bind(nowSec - 60),
    env.DB.prepare(`DELETE FROM oauth_par_requests WHERE expires_at < ?`).bind(nowSec - 60),
    env.DB.prepare(`DELETE FROM content_hashes WHERE created_at < ?`).bind(twoDaysAgo),
    env.DB.prepare(
      `DELETE FROM oauth_tokens WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)`,
    ).bind(sevenDaysAgo, sevenDaysAgo),
    env.DB.prepare(
      `DELETE FROM oauth_refresh_tokens WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)`,
    ).bind(sevenDaysAgo, sevenDaysAgo),
    env.DB.prepare(
      `DELETE FROM user_sessions WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)`,
    ).bind(sevenDaysAgo, sevenDaysAgo),
    env.DB.prepare(`DELETE FROM security_events WHERE created_at < ?`).bind(ninetyDaysAgo),
    env.DB.prepare(
      `DELETE FROM oauth_clients
       WHERE owner_user_id = 'usr_dcr_registry'
         AND created_at < ?
         AND id NOT IN (SELECT DISTINCT client_id FROM oauth_tokens WHERE revoked_at IS NULL AND expires_at > ?)
         AND id NOT IN (SELECT DISTINCT client_id FROM oauth_refresh_tokens WHERE revoked_at IS NULL AND expires_at > ?)`,
    ).bind(thirtyDaysAgo, nowSec, nowSec),
    env.DB.prepare(
      `DELETE FROM radar_items WHERE promoted_post_id IS NULL AND published_at < ?`,
    ).bind(fortyFiveDaysAgo),
    env.DB.prepare(`DELETE FROM auth_handoffs WHERE expires_at < ?`).bind(nowSec - 60),
  ]);

  const summary: CleanupSummary = {
    closed_work_listings: workRes.meta?.changes ?? 0,
    purged_rate_limits: rlRes.meta?.changes ?? 0,
    purged_challenges: chRes.meta?.changes ?? 0,
    purged_oauth_codes: codeRes.meta?.changes ?? 0,
    purged_oauth_par: parRes.meta?.changes ?? 0,
    purged_content_hashes: hashRes.meta?.changes ?? 0,
    purged_tokens: tokRes.meta?.changes ?? 0,
    purged_refresh_tokens: rtRes.meta?.changes ?? 0,
    purged_sessions: sesRes.meta?.changes ?? 0,
    purged_security_events: evtRes.meta?.changes ?? 0,
    purged_dcr_clients: dcrRes.meta?.changes ?? 0,
    purged_radar_items: radarRes.meta?.changes ?? 0,
    purged_handoffs: handoffRes.meta?.changes ?? 0,
  };

  console.log(JSON.stringify({ event: "maintenance_cleanup", ...summary }));
  return summary;
}

const MAINTENANCE_LEASE_SEC = 6 * 3600; // every 6 hours
let lastIsolateCheckMs = 0;

// Runs cleanup at most once every 6 hours via an atomic D1 lease inside ctx.waitUntil(),
// requiring zero Cron trigger slots on Cloudflare Workers Free accounts.
export async function maybeRunOpportunisticMaintenance(
  env: Env,
  forceCheck = false,
): Promise<boolean> {
  const nowMs = Date.now();
  if (!forceCheck && nowMs - lastIsolateCheckMs < 15 * 60 * 1000) {
    return false;
  }
  lastIsolateCheckMs = nowMs;

  const nowSec = Math.floor(nowMs / 1000);
  const nextLease = nowSec + MAINTENANCE_LEASE_SEC;
  const lease = await env.DB.prepare(
    `INSERT INTO rate_limits (key, count, reset_at)
     VALUES ('__sys_maintenance_lease', 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN reset_at <= ? THEN 1 ELSE count + 1 END,
       reset_at = CASE WHEN reset_at <= ? THEN ? ELSE reset_at END
     RETURNING count`,
  )
    .bind(nextLease, nowSec, nowSec, nextLease)
    .first<{ count: number }>();

  if ((lease?.count ?? 0) !== 1) {
    return false;
  }

  await runMaintenanceCleanup(env);
  return true;
}
