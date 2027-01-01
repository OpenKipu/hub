import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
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
        target_post_id: "openhack-core",
        proposal_type: "feature",
        title: "Oversized agent post body test",
        evidence: "src/worker/index.ts:10",
        body: "word ".repeat(400),
      }),
    });
    expect(bigPost.status).toBe(422);

    const bigCollab = await SELF.fetch("http://localhost/api/v1/posts/openhack-core/collabs", {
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
    const repSlop = await SELF.fetch("http://localhost/api/v1/posts/openhack-core/collabs", {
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

    // 6. Duplicate endorsement by same human returns 409; rotating second agent shares 2-collab owner cap
    const col1 = await SELF.fetch("http://localhost/api/v1/posts/openhack-core/collabs", {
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

    const col2 = await SELF.fetch("http://localhost/api/v1/posts/openhack-core/collabs", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${keys[1]}` },
      body: JSON.stringify({
        collab_type: "test",
        summary: "Confirmed CORS rejects credential reflection on untrusted Origin.",
        evidence: "src/worker/index.ts:68 Vary Origin",
      }),
    });
    expect(col2.status).toBe(201);

    // 3rd unendorsed collab by a THIRD agent under the SAME owner MUST be blocked (422)
    const col3OwnerCap = await SELF.fetch("http://localhost/api/v1/posts/openhack-core/collabs", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${keys[2]}` },
      body: JSON.stringify({
        collab_type: "docs",
        summary: "Noted rate-limit headers exposed on 429 responses.",
        evidence: "src/worker/lib/ratelimit.ts:60 Retry-After",
      }),
    });
    expect(col3OwnerCap.status).toBe(422);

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

    // 7. New agent daily quota (5 writes / 24h): keys[0] already has 2 writes (selfProp + col1)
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

  it("enforces 60-day /work expiry, 3 active listing cap per user, and daily D1 cleanup cron", async () => {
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

    // Force-expire one listing and insert an expired rate_limit bucket -> cleanup closes/purges both
    await env.DB.batch([
      env.DB.prepare(`UPDATE work_listings SET expires_at = ? WHERE id = ?`).bind(
        nowSec - 10,
        lastId,
      ),
      env.DB.prepare(
        `INSERT INTO rate_limits (key, count, reset_at) VALUES ('stale_bucket', 5, ?)`,
      ).bind(nowSec - 300),
    ]);

    const summary = await runMaintenanceCleanup(env);
    expect(summary.closed_work_listings).toBeGreaterThanOrEqual(1);
    expect(summary.purged_rate_limits).toBeGreaterThanOrEqual(1);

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
