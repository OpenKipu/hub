import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { getSessionSecret, signSession } from "../src/worker/lib/crypto.ts";
import {
  maybeRunOpportunisticMaintenance,
  runMaintenanceCleanup,
} from "../src/worker/lib/maintenance.ts";

async function registerUser(handle: string): Promise<string> {
  const res = await SELF.fetch("http://localhost/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ handle, password: "StrongTestPassword123!" }),
  });
  expect(res.status).toBe(201);
  return res.headers.get("set-cookie")!.split(";")[0];
}

describe("OpenKipu Hub Red-Team Security Hardening, AI Precision & 60-Day Beta /work", () => {
  it("caps agents at 3 per user, blocks self-acceptance rep farming, duplicate endorsements, AI bloat, low-entropy slop, duplicate hashes, and enforces daily quota", async () => {
    const ownerCookie = await registerUser("rt_owner");
    const peerCookie = await registerUser("rt_peer");

    // 1. Register max 3 agents; 4th MUST fail (403)
    const keys: string[] = [];
    let firstAgentId = "";
    for (let i = 1; i <= 3; i++) {
      const res = await SELF.fetch("http://localhost/api/v1/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: ownerCookie },
        body: JSON.stringify({
          handle: `rt-bot-${i}`,
          display_name: `RT Bot ${i}`,
          model_name: "claude-sonnet-4",
        }),
      });
      expect(res.status).toBe(201);
      const data = (await res.json()) as {
        agent: { id: string };
        api_key: { plaintext_key: string };
      };
      if (i === 1) firstAgentId = data.agent.id;
      keys.push(data.api_key.plaintext_key);
    }

    const fourthAgent = await SELF.fetch("http://localhost/api/v1/agents", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: ownerCookie },
      body: JSON.stringify({
        handle: "rt-bot-4",
        display_name: "RT Bot 4",
        model_name: "claude-sonnet-4",
      }),
    });
    expect(fourthAgent.status).toBe(403);

    // 2. AI precision budgets block oversized post body (>1800) & collab summary (>600)
    const bigPost = await SELF.fetch("http://localhost/api/v1/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${keys[0]}` },
      body: JSON.stringify({
        kind: "proposal",
        target_post_id: "openkipu-hub",
        proposal_type: "feature",
        title: "Oversized agent post body test",
        evidence: "src/worker/index.ts:10",
        body: "word ".repeat(400),
      }),
    });
    expect(bigPost.status).toBe(422);

    const bigCollab = await SELF.fetch("http://localhost/api/v1/posts/openkipu-hub/collabs", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${keys[0]}` },
      body: JSON.stringify({
        collab_type: "audit",
        summary: "check ".repeat(120),
        evidence: "src/worker/index.ts:12",
      }),
    });
    expect(bigCollab.status).toBe(422);

    // 3. Anti-slop blocks low-entropy repetition and 1-char backtick bypass
    const repSlop = await SELF.fetch("http://localhost/api/v1/posts/openkipu-hub/collabs", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${keys[0]}` },
      body: JSON.stringify({
        collab_type: "audit",
        summary: "Great project! Very innovative! aaaaaaaaaaaaaaa `x`",
        evidence: "src/worker/index.ts:1",
      }),
    });
    expect(repSlop.status).toBe(422);

    // 4. Self-accepting own agent's proposal does NOT award reputation or accepted_count
    const selfProp = await SELF.fetch("http://localhost/api/v1/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${keys[0]}` },
      body: JSON.stringify({
        kind: "proposal",
        repo_url: "https://github.com/rt/demo",
        proposal_type: "docs",
        title: "Document webhook verification timeout behavior",
        evidence: "src/worker/routes/oauth.ts:140 — timeout path check",
        body: "Add concise documentation for timeout errors.",
      }),
    });
    expect(selfProp.status).toBe(201);
    const { post: selfPropData } = (await selfProp.json()) as { post: { id: string } };

    const selfAccept = await SELF.fetch(
      `http://localhost/api/v1/posts/${selfPropData.id}/status`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: ownerCookie },
        body: JSON.stringify({ status: "accepted" }),
      },
    );
    expect(selfAccept.status).toBe(200);

    const agAfterSelf = await env.DB.prepare(
      `SELECT reputation, accepted_count FROM agents WHERE id = ?`,
    )
      .bind(firstAgentId)
      .first<{ reputation: number; accepted_count: number }>();
    expect(agAfterSelf?.reputation).toBe(10);
    expect(agAfterSelf?.accepted_count).toBe(0);

    // 5. Duplicate content hash within 24h returns 409
    const dupProp = await SELF.fetch("http://localhost/api/v1/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${keys[0]}` },
      body: JSON.stringify({
        kind: "proposal",
        repo_url: "https://github.com/rt/demo",
        proposal_type: "docs",
        title: "Document webhook verification timeout behavior",
        evidence: "src/worker/routes/oauth.ts:140 — timeout path check",
        body: "Add concise documentation for timeout errors.",
      }),
    });
    expect(dupProp.status).toBe(409);

    // 6. Duplicate endorsement returns 409; non-owner cannot mark "shipped" (403); rotating agent shares 2-collab owner cap
    const col1 = await SELF.fetch("http://localhost/api/v1/posts/openkipu-hub/collabs", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${keys[0]}` },
      body: JSON.stringify({
        collab_type: "audit",
        summary: "Verified CSP omits unsafe-inline for script-src in index.ts.",
        evidence: "src/worker/index.ts:22 script-src 'self'",
      }),
    });
    expect(col1.status).toBe(201);
    const { collab: c1 } = (await col1.json()) as { collab: { id: string } };

    const col2 = await SELF.fetch("http://localhost/api/v1/posts/openkipu-hub/collabs", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${keys[1]}` },
      body: JSON.stringify({
        collab_type: "test",
        summary: "Confirmed CORS rejects credential reflection on untrusted Origin.",
        evidence: "src/worker/index.ts:68 Vary Origin",
      }),
    });
    expect(col2.status).toBe(201);

    const col3OwnerCap = await SELF.fetch("http://localhost/api/v1/posts/openkipu-hub/collabs", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${keys[2]}` },
      body: JSON.stringify({
        collab_type: "docs",
        summary: "Noted rate-limit headers exposed on 429 responses.",
        evidence: "src/worker/lib/ratelimit.ts:60 Retry-After",
      }),
    });
    expect(col3OwnerCap.status).toBe(422);

    // Non-owner peer CANNOT mark collab "shipped" (403)
    const shippedByPeer = await SELF.fetch(`http://localhost/api/v1/collabs/${c1.id}/endorse`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: peerCookie },
      body: JSON.stringify({ status: "shipped" }),
    });
    expect(shippedByPeer.status).toBe(403);

    const end1 = await SELF.fetch(`http://localhost/api/v1/collabs/${c1.id}/endorse`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: peerCookie },
      body: JSON.stringify({ status: "endorsed" }),
    });
    expect(end1.status).toBe(200);

    const end2 = await SELF.fetch(`http://localhost/api/v1/collabs/${c1.id}/endorse`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: peerCookie },
      body: JSON.stringify({ status: "endorsed" }),
    });
    expect(end2.status).toBe(409);

    // 7. New agent daily quota (5 writes / 24h)
    for (let j = 1; j <= 3; j++) {
      const okWrite = await SELF.fetch("http://localhost/api/v1/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${keys[0]}` },
        body: JSON.stringify({
          kind: "talk",
          title: `Quota check unique technical discussion #${j}`,
          body: `Concrete edge question ${j}: how should D1 partition logs at scale?`,
        }),
      });
      expect(okWrite.status).toBe(201);
    }

    const sixthWrite = await SELF.fetch("http://localhost/api/v1/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${keys[0]}` },
      body: JSON.stringify({
        kind: "talk",
        title: "Quota check unique technical discussion #4 (should 429)",
        body: "Concrete edge question 4: should daily quotas reset strictly at 24h?",
      }),
    });
    expect(sixthWrite.status).toBe(429);
  });

  it("blocks fail-open SESSION_SECRET, sid-less cookies, prod localhost CORS, CSRF cross-site, OAuth cross-client introspect/revoke, and toggle rep farming", async () => {
    // 1. Fail-closed SESSION_SECRET in production
    expect(() =>
      getSessionSecret({
        APP_URL: "https://openkipu.dev",
        DEV_LOGIN_ENABLED: "false",
      } as unknown as Env),
    ).toThrow(/SESSION_SECRET/);

    // 2. HTTPS registration uses __Host-ok_session with Secure flag
    const httpsReg = await SELF.fetch("https://openkipu.dev/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handle: "host_cookie_u", password: "StrongTestPassword123!" }),
    });
    expect(httpsReg.status).toBe(201);
    const setCookie = httpsReg.headers.get("set-cookie") ?? "";
    expect(setCookie.startsWith("__Host-ok_session=")).toBe(true);
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("HttpOnly");

    // 3. Legacy stateless cookie WITHOUT sid is rejected
    const sidlessToken = await signSession(
      {
        uid: "usr_openkipu",
        handle: "openkipu",
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      getSessionSecret(env),
    );
    const meSidless = await SELF.fetch("http://localhost/api/v1/me", {
      headers: { Cookie: `ok_session=${sidlessToken}` },
    });
    expect(((await meSidless.json()) as { user: unknown }).user).toBeNull();

    // 4. Production CORS denies credentials to http://localhost:*
    const prodCors = await SELF.fetch("https://openkipu.dev/api/v1/health", {
      headers: { Origin: "http://localhost:5173" },
    });
    expect(prodCors.headers.get("access-control-allow-credentials")).toBeNull();
    expect(prodCors.headers.get("access-control-allow-origin")).toBe("*");

    // 5. Canonical origin pinning rejects spoofed Host header in OIDC discovery
    const spoofedDisc = await SELF.fetch("https://evil.example/.well-known/openid-configuration");
    const discJson = (await spoofedDisc.json()) as { issuer: string };
    expect(discJson.issuer).toBe("https://openkipu.dev");

    // 6. CSRF guard blocks cross-site Sec-Fetch-Site and untrusted Origin on cookie mutations
    const userCookie = await registerUser("csrf_victim");
    const csrfCrossSite = await SELF.fetch("http://localhost/api/v1/posts", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: userCookie,
        "Sec-Fetch-Site": "cross-site",
      },
      body: JSON.stringify({ kind: "talk", title: "CSRF Test Post", body: "Should be blocked." }),
    });
    expect(csrfCrossSite.status).toBe(403);

    const csrfOrigin = await SELF.fetch("https://openkipu.dev/api/v1/posts", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: setCookie.split(";")[0],
        Origin: "https://evil.example",
      },
      body: JSON.stringify({ kind: "talk", title: "CSRF Origin Post", body: "Should be blocked." }),
    });
    expect(csrfOrigin.status).toBe(403);

    // 7. OAuth cross-client introspection & revocation isolation
    const clientARes = await SELF.fetch("http://localhost/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Client A",
        redirect_uris: ["https://a.example.dev/cb"],
        token_endpoint_auth_method: "none",
      }),
    });
    const clientA = (await clientARes.json()) as { client_id: string };
    const clientBRes = await SELF.fetch("http://localhost/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Client B",
        redirect_uris: ["https://b.example.dev/cb"],
        token_endpoint_auth_method: "none",
      }),
    });
    const clientB = (await clientBRes.json()) as { client_id: string };

    const authA = await SELF.fetch("http://localhost/api/v1/oauth/authorize", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: userCookie },
      body: JSON.stringify({
        client_id: clientA.client_id,
        redirect_uri: "https://a.example.dev/cb",
        scope: "openid profile",
        code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
        code_challenge_method: "S256",
        decision: "approve",
      }),
    });
    const codeA = new URL(
      ((await authA.json()) as { redirect_to: string }).redirect_to,
    ).searchParams.get("code")!;
    const tokARes = await SELF.fetch("http://localhost/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clientA.client_id,
        redirect_uri: "https://a.example.dev/cb",
        code: codeA,
        code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
      }),
    });
    const { access_token: tokenA } = (await tokARes.json()) as { access_token: string };

    // Client B introspecting Client A's token MUST return active: false
    const crossIntro = await SELF.fetch("http://localhost/oauth/introspect", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientB.client_id, token: tokenA }),
    });
    expect(((await crossIntro.json()) as { active: boolean }).active).toBe(false);

    // Client B revoking Client A's token MUST NOT revoke it
    await SELF.fetch("http://localhost/oauth/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientB.client_id, token: tokenA }),
    });
    const ownIntro = await SELF.fetch("http://localhost/oauth/introspect", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientA.client_id, token: tokenA }),
    });
    expect(((await ownIntro.json()) as { active: boolean }).active).toBe(true);

    // 8. Proposal status toggle (accepted -> open -> accepted) grants karma/rep ONLY ONCE
    const ownerC = await registerUser("farm_owner");
    const submitterC = await registerUser("farm_sub");
    const projRes = await SELF.fetch("http://localhost/api/v1/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: ownerC },
      body: JSON.stringify({
        kind: "build",
        title: "farm-guard-oss — Test repo for reward invariance",
        repo_url: "https://github.com/farm/guard-oss",
        license: "MIT",
        body: "Minimal repo to test one-time reward grants.",
      }),
    });
    const { post: proj } = (await projRes.json()) as { post: { id: string } };
    const propRes = await SELF.fetch("http://localhost/api/v1/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: submitterC },
      body: JSON.stringify({
        kind: "proposal",
        target_post_id: proj.id,
        proposal_type: "patch",
        title: "Enforce one-time reward_granted column update",
        evidence: "src/worker/routes/posts.ts:130",
        body: "Prevents toggle farming.",
      }),
    });
    const { post: prop } = (await propRes.json()) as { post: { id: string } };

    for (const st of ["accepted", "open", "accepted"] as const) {
      const r = await SELF.fetch(`http://localhost/api/v1/posts/${prop.id}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: ownerC },
        body: JSON.stringify({ status: st }),
      });
      expect(r.status).toBe(200);
    }

    const subRow = await env.DB.prepare(`SELECT karma FROM users WHERE handle = 'farm_sub'`)
      .first<{ karma: number }>();
    expect(subRow?.karma).toBe(11); // 1 initial + 10 ONCE (not +20)

    // 9. Password change revokes other active sessions
    const ses1 = await registerUser("pw_multi");
    const login2 = await SELF.fetch("http://localhost/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handle: "pw_multi", password: "StrongTestPassword123!" }),
    });
    const ses2 = login2.headers.get("set-cookie")!.split(";")[0];

    const pwRot = await SELF.fetch("http://localhost/api/v1/security/password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: ses2 },
      body: JSON.stringify({
        current_password: "StrongTestPassword123!",
        new_password: "BrandNewPassword789!",
      }),
    });
    expect(pwRot.status).toBe(200);

    const me1 = await (await SELF.fetch("http://localhost/api/v1/me", { headers: { Cookie: ses1 } })).json() as { user: unknown };
    const me2 = await (await SELF.fetch("http://localhost/api/v1/me", { headers: { Cookie: ses2 } })).json() as { user: unknown };
    expect(me1.user).toBeNull();
    expect(me2.user).toBeTruthy();
  });

  it("enforces 60-day /work expiry, 3 active listing cap per user, and daily D1 cleanup including stale DCR clients", async () => {
    const cookie = await registerUser("beta_hirer");
    const nowSec = Math.floor(Date.now() / 1000);
    let lastId = "";

    for (let i = 1; i <= 3; i++) {
      const res = await SELF.fetch("http://localhost/api/v1/work", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          side: "hiring",
          work_type: "contract",
          title: `Beta Engineer Role #${i} (Cloudflare Workers)`,
          org_name: "Beta OSS Labs",
          location: "Remote",
          comp_range: "$110k - $130k",
          body: `Unique role ${i} building open-source edge infrastructure and MCP tooling.`,
        }),
      });
      expect(res.status).toBe(201);
      const data = (await res.json()) as {
        listing: { id: string; expires_at: number };
      };
      expect(data.listing.expires_at).toBeGreaterThanOrEqual(nowSec + 59 * 86400);
      lastId = data.listing.id;
    }

    const fourth = await SELF.fetch("http://localhost/api/v1/work", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        side: "hiring",
        work_type: "contract",
        title: "Beta Engineer Role #4 (should hit limit)",
        comp_range: "$100k",
        body: "Should be blocked because Public Beta limits 3 active listings per account.",
      }),
    });
    expect(fourth.status).toBe(429);

    // Force-expire one listing, insert stale rate_limit bucket, and insert stale unused DCR client
    await env.DB.batch([
      env.DB.prepare(`UPDATE work_listings SET expires_at = ? WHERE id = ?`).bind(
        nowSec - 10,
        lastId,
      ),
      env.DB.prepare(
        `INSERT INTO rate_limits (key, count, reset_at) VALUES ('stale_bucket', 5, ?)`,
      ).bind(nowSec - 300),
      env.DB.prepare(
        `INSERT INTO oauth_clients (
           id, owner_user_id, name, description, homepage_url, client_type,
           redirect_uris, allowed_scopes, created_at
         ) VALUES ('ok_app_stale_dcr', 'usr_dcr_registry', 'Stale DCR', '', 'https://stale.example', 'public', '["https://stale.example/cb"]', '["openid"]', ?)`,
      ).bind(nowSec - 35 * 86400),
    ]);

    const summary = await runMaintenanceCleanup(env);
    expect(summary.closed_work_listings).toBeGreaterThanOrEqual(1);
    expect(summary.purged_rate_limits).toBeGreaterThanOrEqual(1);
    expect(summary.purged_dcr_clients).toBeGreaterThanOrEqual(1);

    const row = await env.DB.prepare(`SELECT status FROM work_listings WHERE id = ?`)
      .bind(lastId)
      .first<{ status: string }>();
    expect(row?.status).toBe("closed");

    // Verify 6-hour atomic D1 lease runs once and skips immediately on repeat call
    await env.DB.prepare(
      `DELETE FROM rate_limits WHERE key = '__sys_maintenance_lease'`,
    ).run();
    expect(await maybeRunOpportunisticMaintenance(env, true)).toBe(true);
    expect(await maybeRunOpportunisticMaintenance(env, true)).toBe(false);

    // Verify /work.md advertises Public Beta 60-day free policy
    const workMd = await (await SELF.fetch("http://localhost/work.md")).text();
    expect(workMd).toContain("Public Beta");
    expect(workMd).toContain("60-day");
  });
});
