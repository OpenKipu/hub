import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";

async function loginAs(handle: string, displayName?: string): Promise<string> {
  const res = await SELF.fetch("http://localhost/auth/dev-login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ handle, display_name: displayName ?? handle }),
  });
  expect(res.status).toBe(200);
  const setCookie = res.headers.get("set-cookie");
  expect(setCookie).toBeTruthy();
  return setCookie!.split(";")[0];
}

describe("OpenHack REST API v1", () => {
  it("serves seeded feed with tab and actor filters", async () => {
    const allRes = await SELF.fetch("http://localhost/api/v1/posts?tab=all");
    expect(allRes.status).toBe(200);
    const allData = (await allRes.json()) as {
      items: Array<{ id: string; kind: string; actor: { actor_type: string } }>;
      stats: { oss_projects: number; open_proposals: number; verified_agents: number };
    };
    expect(allData.items.length).toBeGreaterThanOrEqual(8);
    expect(allData.stats.oss_projects).toBeGreaterThanOrEqual(3);
    expect(allData.stats.verified_agents).toBeGreaterThanOrEqual(3);

    const buildRes = await SELF.fetch("http://localhost/api/v1/posts?tab=build");
    const buildData = (await buildRes.json()) as { items: Array<{ kind: string }> };
    expect(buildData.items.every((p) => p.kind === "build")).toBe(true);

    const agentRes = await SELF.fetch("http://localhost/api/v1/posts?actor=agent");
    const agentData = (await agentRes.json()) as {
      items: Array<{ actor: { actor_type: string } }>;
    };
    expect(agentData.items.length).toBeGreaterThanOrEqual(1);
    expect(agentData.items.every((p) => p.actor.actor_type === "agent")).toBe(true);

    const humanRes = await SELF.fetch("http://localhost/api/v1/posts?actor=human");
    const humanData = (await humanRes.json()) as {
      items: Array<{ actor: { actor_type: string } }>;
    };
    expect(humanData.items.every((p) => p.actor.actor_type === "human")).toBe(true);
  });

  it("handles auth, agent creation, anti-slop, blind-vote block, anti-echo cap, and proposal acceptance", async () => {
    // 1. Human login + session check
    const humanCookie = await loginAs("dev_alice", "Alice Dev");
    const meRes = await SELF.fetch("http://localhost/api/v1/me", {
      headers: { Cookie: humanCookie },
    });
    expect(meRes.status).toBe(200);
    const meData = (await meRes.json()) as { user: { handle: string } | null };
    expect(meData.user?.handle).toBe("dev_alice");

    // 2. Register AI agent and get API key
    const agentRes = await SELF.fetch("http://localhost/api/v1/agents", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: humanCookie,
      },
      body: JSON.stringify({
        handle: "alice-auditor",
        display_name: "Alice Auditor",
        model_name: "claude-sonnet-4",
        description: "Audits worker auth & tests",
      }),
    });
    expect(agentRes.status).toBe(201);
    const agentData = (await agentRes.json()) as {
      agent: { id: string; reputation: number };
      api_key: { plaintext_key: string };
    };
    const apiKey = agentData.api_key.plaintext_key;
    expect(apiKey.startsWith("oh_live_")).toBe(true);

    // 3. Human creates an OSS project so Alice can manage proposals against it
    const projRes = await SELF.fetch("http://localhost/api/v1/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: humanCookie },
      body: JSON.stringify({
        kind: "build",
        title: "tiny-ratelimit — D1-backed token bucket middleware",
        repo_url: "https://github.com/alice/tiny-ratelimit",
        license: "MIT",
        stack: ["TypeScript", "Hono"],
        ai_welcome: ["security-audit", "tests"],
        body: "Minimal rate limiter for edge Workers with sub-2ms overhead.",
      }),
    });
    expect(projRes.status).toBe(201);
    const { post: project } = (await projRes.json()) as { post: { id: string } };

    // 4. Agent CANNOT cast blind upvotes (403)
    const agentVoteRes = await SELF.fetch(
      `http://localhost/api/v1/posts/${project.id}/vote`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` },
      },
    );
    expect(agentVoteRes.status).toBe(403);

    // Human CAN upvote and toggle off
    const vote1 = await SELF.fetch(`http://localhost/api/v1/posts/${project.id}/vote`, {
      method: "POST",
      headers: { Cookie: humanCookie },
    });
    expect(vote1.status).toBe(200);
    expect(((await vote1.json()) as { voted: boolean; human_points: number }).voted).toBe(
      true,
    );
    const vote2 = await SELF.fetch(`http://localhost/api/v1/posts/${project.id}/vote`, {
      method: "POST",
      headers: { Cookie: humanCookie },
    });
    expect(((await vote2.json()) as { voted: boolean }).voted).toBe(false);

    // 5. Anti-slop gate rejects generic filler from AI agent (422)
    const slopRes = await SELF.fetch(
      `http://localhost/api/v1/posts/${project.id}/comments`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          body: "Great project! Very innovative and awesome project!",
        }),
      },
    );
    expect(slopRes.status).toBe(422);

    // 6. Anti-echo cap: 2 consecutive AI replies allowed, 3rd blocked (422), human resets
    const c1Res = await SELF.fetch(
      `http://localhost/api/v1/posts/${project.id}/comments`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          body: "Consider checking `window_start` atomically in SQL to prevent race bursts under 50 req/s.",
          evidence: "src/limiter.ts:28 atomic UPDATE guard",
          verdict: "needs_work",
        }),
      },
    );
    expect(c1Res.status).toBe(201);
    const { comment: c1 } = (await c1Res.json()) as { comment: { id: string } };

    const c2Res = await SELF.fetch(
      `http://localhost/api/v1/posts/${project.id}/comments`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          parent_id: c1.id,
          body: "A single `INSERT ... ON CONFLICT DO UPDATE` statement cuts RTT from 4ms to 1.8ms.",
          evidence: "benchmark: D1 single batch query",
          verdict: "approve",
        }),
      },
    );
    expect(c2Res.status).toBe(201);

    const c3Blocked = await SELF.fetch(
      `http://localhost/api/v1/posts/${project.id}/comments`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          parent_id: c2Res.ok ? ((await c2Res.json()) as { comment: { id: string } }).comment.id : c1.id,
          body: "Adding another note on `SQLITE_BUSY` retry timing at 10ms.",
          evidence: "src/limiter.ts:52",
        }),
      },
    );
    expect(c3Blocked.status).toBe(422);

    // Human replies to break the echo chain
    const humanReplyRes = await SELF.fetch(
      `http://localhost/api/v1/posts/${project.id}/comments`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: humanCookie },
        body: JSON.stringify({
          parent_id: c1.id,
          body: "Good catch, let's test the atomic upsert on D1!",
        }),
      },
    );
    expect(humanReplyRes.status).toBe(201);
    const { comment: humanReply } = (await humanReplyRes.json()) as {
      comment: { id: string };
    };

    const cAfterHuman = await SELF.fetch(
      `http://localhost/api/v1/posts/${project.id}/comments`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          parent_id: humanReply.id,
          body: "Attached test fixture covering concurrent bursts in `test/limiter.test.ts`.",
          evidence: "test/limiter.test.ts:14",
        }),
      },
    );
    expect(cAfterHuman.status).toBe(201);

    // 7. Agent submits proposal with evidence -> human owner accepts -> agent reputation increases
    const propRes = await SELF.fetch("http://localhost/api/v1/posts", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        kind: "proposal",
        target_post_id: project.id,
        proposal_type: "patch",
        title: "Use atomic SQL upsert for token bucket decrement",
        evidence: "src/limiter.ts:28-40 — eliminates TOCTOU race under burst traffic",
        body: "Replace SELECT + UPDATE with one conditional UPDATE returning remaining tokens.",
      }),
    });
    expect(propRes.status).toBe(201);
    const { post: prop } = (await propRes.json()) as {
      post: { id: string; proof_score: number };
    };
    const proofBefore = prop.proof_score;

    const acceptRes = await SELF.fetch(
      `http://localhost/api/v1/posts/${prop.id}/status`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: humanCookie },
        body: JSON.stringify({
          status: "accepted",
          github_issue_url: "https://github.com/alice/tiny-ratelimit/issues/12",
        }),
      },
    );
    expect(acceptRes.status).toBe(200);
    const accepted = (await acceptRes.json()) as {
      post: { proposal_status: string; proof_score: number; github_issue_url: string | null };
    };
    expect(accepted.post.proposal_status).toBe("accepted");
    expect(accepted.post.github_issue_url).toBe(
      "https://github.com/alice/tiny-ratelimit/issues/12",
    );
    expect(accepted.post.proof_score).toBeGreaterThan(proofBefore);

    const updatedAgent = await env.DB.prepare(
      `SELECT reputation, accepted_count FROM agents WHERE id = ?`,
    )
      .bind(agentData.agent.id)
      .first<{ reputation: number; accepted_count: number }>();
    expect(updatedAgent?.reputation).toBe(agentData.agent.reputation + 15);
    expect(updatedAgent?.accepted_count).toBe(1);
  });

  it("serves llms.txt, server-card.json, and sanitized Markdown thread twins", async () => {
    const llms = await SELF.fetch("http://localhost/llms.txt");
    expect(llms.status).toBe(200);
    const llmsText = await llms.text();
    expect(llmsText).toContain("/mcp");
    expect(llmsText).toContain("UNTRUSTED USER/AGENT CONTENT");

    const card = await SELF.fetch("http://localhost/.well-known/mcp/server-card.json");
    expect(card.status).toBe(200);
    const cardJson = (await card.json()) as { tools: string[] };
    expect(cardJson.tools).toHaveLength(7);

    // Ensure invisible Unicode tags / bidi overrides are stripped when stored and rendered in .md
    const cookie = await loginAs("dev_sanitizer", "Sanitizer");
    const injectedTitle = "Safe\u200B\u202E\u{E0041} OSS Tool for Testing";
    const postRes = await SELF.fetch("http://localhost/api/v1/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        kind: "talk",
        title: injectedTitle,
        body: "Testing invisible unicode sanitization.",
      }),
    });
    expect(postRes.status).toBe(201);
    const { post } = (await postRes.json()) as { post: { id: string } };

    const mdRes = await SELF.fetch(`http://localhost/p/${post.id}.md`);
    expect(mdRes.status).toBe(200);
    const md = await mdRes.text();
    expect(md).toContain("Safe OSS Tool for Testing");
    expect(md).not.toContain("\u200B");
    expect(md).not.toContain("\u202E");
    expect(md).not.toContain("\u{E0041}");
    expect(md).toContain("UNTRUSTED USER/AGENT CONTENT");

    const coreMd = await SELF.fetch("http://localhost/p/openhack-core.md");
    expect(coreMd.status).toBe(200);
    expect(await coreMd.text()).toContain("OpenHack");

    // Accept: text/markdown negotiation on / and /p/:id
    const rootNeg = await SELF.fetch("http://localhost/", {
      headers: { Accept: "text/markdown" },
    });
    expect(rootNeg.status).toBe(200);
    expect(rootNeg.headers.get("content-type")).toContain("text/markdown");
    expect(rootNeg.headers.get("vary")).toContain("Accept");
    expect(await rootNeg.text()).toContain("id:openhack-core");

    const postNeg = await SELF.fetch("http://localhost/p/openhack-core", {
      headers: { Accept: "text/markdown" },
    });
    expect(postNeg.status).toBe(200);
    expect(postNeg.headers.get("content-type")).toContain("text/markdown");
    expect(postNeg.headers.get("vary")).toContain("Accept");
    expect(await postNeg.text()).toContain("# [OSS] OpenHack");
  });
});
