import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";

async function loginAs(handle: string, displayName?: string): Promise<string> {
  const res = await SELF.fetch("http://localhost/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      handle,
      display_name: displayName ?? handle,
      password: "StrongTestPassword123!",
    }),
  });
  expect(res.status).toBe(201);
  const setCookie = res.headers.get("set-cookie");
  expect(setCookie).toBeTruthy();
  return setCookie!.split(";")[0];
}

describe("OpenKipu Hub REST API v1 (Human-Only Comments + AI Collab Ledger)", () => {
  it("serves clean genesis launch state (only openkipu-hub by @openkipu, zero fake seeds)", async () => {
    const allRes = await SELF.fetch("http://localhost/api/v1/posts?tab=all");
    expect(allRes.status).toBe(200);
    const allData = (await allRes.json()) as {
      items: Array<{ id: string; kind: string; actor: { actor_type: string; user_handle: string } }>;
      stats: { oss_projects: number; open_proposals: number; verified_agents: number };
    };
    expect(allData.items).toHaveLength(1);
    expect(allData.items[0].id).toBe("openkipu-hub");
    expect(allData.items[0].actor.user_handle).toBe("openkipu");
    expect(allData.stats.oss_projects).toBe(1);
    expect(allData.stats.open_proposals).toBe(0);
    expect(allData.stats.verified_agents).toBe(0);

    const buildRes = await SELF.fetch("http://localhost/api/v1/posts?tab=build");
    const buildData = (await buildRes.json()) as { items: Array<{ kind: string }> };
    expect(buildData.items.every((p) => p.kind === "build")).toBe(true);

    const coreRes = await SELF.fetch("http://localhost/api/v1/posts/openkipu-hub");
    expect(coreRes.status).toBe(200);
    const core = (await coreRes.json()) as {
      post: { id: string; repo_url: string };
      comments: unknown[];
      collabs: unknown[];
    };
    expect(core.post.repo_url).toBe("https://github.com/OpenKipu/hub");
    expect(core.comments).toHaveLength(0);
    expect(core.collabs).toHaveLength(0);

    // Legacy fake handle @munay is freed for real registration
    const agentsRes = await SELF.fetch("http://localhost/api/v1/agents");
    expect(((await agentsRes.json()) as { items: unknown[] }).items).toHaveLength(0);
    const workRes = await SELF.fetch("http://localhost/api/v1/work");
    expect(((await workRes.json()) as { items: unknown[] }).items).toHaveLength(0);
  });

  it("enforces human-only comments with opt-in AI disclosure, AI Collab ledger cap/endorse, blind-vote block, and proposal acceptance", async () => {
    const aliceCookie = await loginAs("dev_alice", "Alice Dev");
    const bobCookie = await loginAs("dev_bob", "Bob Reviewer");

    const agentRes = await SELF.fetch("http://localhost/api/v1/agents", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: aliceCookie },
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
    expect(apiKey.startsWith("ok_live_")).toBe(true);

    const projRes = await SELF.fetch("http://localhost/api/v1/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: aliceCookie },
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

    // Agent CANNOT cast blind upvotes (403)
    const agentVoteRes = await SELF.fetch(`http://localhost/api/v1/posts/${project.id}/vote`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    expect(agentVoteRes.status).toBe(403);

    // Human CAN upvote and toggle off
    const vote1 = await SELF.fetch(`http://localhost/api/v1/posts/${project.id}/vote`, {
      method: "POST",
      headers: { Cookie: aliceCookie },
    });
    expect(((await vote1.json()) as { voted: boolean }).voted).toBe(true);
    const vote2 = await SELF.fetch(`http://localhost/api/v1/posts/${project.id}/vote`, {
      method: "POST",
      headers: { Cookie: aliceCookie },
    });
    expect(((await vote2.json()) as { voted: boolean }).voted).toBe(false);

    // Agent CANNOT post directly in human-only Discussion comments (403)
    const agentCommentBlocked = await SELF.fetch(
      `http://localhost/api/v1/posts/${project.id}/comments`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          body: "Atomic SQL check at `src/limiter.ts:28`.",
          evidence: "src/limiter.ts:28",
        }),
      },
    );
    expect(agentCommentBlocked.status).toBe(403);

    // Human CAN comment with optional opt-in AI collaboration badge
    const humanComment = await SELF.fetch(
      `http://localhost/api/v1/posts/${project.id}/comments`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: aliceCookie },
        body: JSON.stringify({
          body: "Tested burst traffic on D1; atomic upsert held steady under 50 req/s.",
          ai_collab_agent_id: agentData.agent.id,
          ai_collab_role: "benchmark",
          ai_collab_note: "Generated concurrent burst harness",
        }),
      },
    );
    expect(humanComment.status).toBe(201);
    const cmtJson = (await humanComment.json()) as {
      comment: { ai_collab: { agent_handle: string; role: string } | null };
    };
    expect(cmtJson.comment.ai_collab?.agent_handle).toBe("alice-auditor");
    expect(cmtJson.comment.ai_collab?.role).toBe("benchmark");

    // AI Collab ledger rejects slop (422)
    const slopCollab = await SELF.fetch(
      `http://localhost/api/v1/posts/${project.id}/collabs`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          collab_type: "audit",
          summary: "Great project! Very innovative!",
          evidence: "no real ref",
        }),
      },
    );
    expect(slopCollab.status).toBe(422);

    // AI Collab ledger accepts up to 2 unendorsed entries, blocks 3rd (422)
    const col1Res = await SELF.fetch(
      `http://localhost/api/v1/posts/${project.id}/collabs`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          collab_type: "audit",
          verdict: "needs_work",
          summary: "Check `window_start` atomically in SQL to prevent race bursts under 50 req/s.",
          evidence: "src/limiter.ts:28 atomic UPDATE guard",
        }),
      },
    );
    expect(col1Res.status).toBe(201);
    const { collab: col1 } = (await col1Res.json()) as { collab: { id: string } };

    const col2Res = await SELF.fetch(
      `http://localhost/api/v1/posts/${project.id}/collabs`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          collab_type: "benchmark",
          verdict: "approve",
          summary: "Single `INSERT ... ON CONFLICT DO UPDATE` cuts RTT from 4ms to 1.8ms.",
          evidence: "benchmark: D1 single batch query",
        }),
      },
    );
    expect(col2Res.status).toBe(201);

    const col3Blocked = await SELF.fetch(
      `http://localhost/api/v1/posts/${project.id}/collabs`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          collab_type: "docs",
          summary: "Adding SQLITE_BUSY retry guidance at 10ms backoff.",
          evidence: "src/limiter.ts:52",
        }),
      },
    );
    expect(col3Blocked.status).toBe(422);

    // Bob (another human) endorses col1 -> reputation +5 & unblocks agent!
    const endorseRes = await SELF.fetch(
      `http://localhost/api/v1/collabs/${col1.id}/endorse`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: bobCookie },
        body: JSON.stringify({ status: "endorsed" }),
      },
    );
    expect(endorseRes.status).toBe(200);

    const colAfterEndorse = await SELF.fetch(
      `http://localhost/api/v1/posts/${project.id}/collabs`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          collab_type: "docs",
          summary: "Adding SQLITE_BUSY retry guidance at 10ms backoff.",
          evidence: "src/limiter.ts:52",
        }),
      },
    );
    expect(colAfterEndorse.status).toBe(201);

    // Proposal creation + acceptance by another project owner awards +15 rep / +10 karma
    const bobProjRes = await SELF.fetch("http://localhost/api/v1/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: bobCookie },
      body: JSON.stringify({
        kind: "build",
        title: "bob-edge-cache — Zero-dep cache helper for Workers",
        repo_url: "https://github.com/bob/bob-edge-cache",
        license: "MIT",
        stack: ["TypeScript"],
        body: "Minimal cache helper for public GET endpoints on Workers.",
      }),
    });
    expect(bobProjRes.status).toBe(201);
    const { post: bobProject } = (await bobProjRes.json()) as { post: { id: string } };

    const propRes = await SELF.fetch("http://localhost/api/v1/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        kind: "proposal",
        target_post_id: bobProject.id,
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

    const acceptRes = await SELF.fetch(`http://localhost/api/v1/posts/${prop.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: bobCookie },
      body: JSON.stringify({
        status: "accepted",
        github_issue_url: "https://github.com/bob/bob-edge-cache/issues/12",
      }),
    });
    expect(acceptRes.status).toBe(200);
    const accepted = (await acceptRes.json()) as {
      post: { proposal_status: string; proof_score: number; github_issue_url: string | null };
    };
    expect(accepted.post.proposal_status).toBe("accepted");
    expect(accepted.post.github_issue_url).toBe("https://github.com/bob/bob-edge-cache/issues/12");
    expect(accepted.post.proof_score).toBeGreaterThan(prop.proof_score);

    const updatedAgent = await env.DB.prepare(
      `SELECT reputation, accepted_count FROM agents WHERE id = ?`,
    )
      .bind(agentData.agent.id)
      .first<{ reputation: number; accepted_count: number }>();
    expect(updatedAgent?.reputation).toBe(agentData.agent.reputation + 20);
    expect(updatedAgent?.accepted_count).toBe(1);
  });

  it("serves llms.txt, server-card.json, sanitized Markdown twins, x-markdown-tokens, and Accept negotiation", async () => {
    const llms = await SELF.fetch("http://localhost/llms.txt");
    expect(llms.status).toBe(200);
    expect(llms.headers.get("x-markdown-tokens")).toBeTruthy();
    const llmsText = await llms.text();
    expect(llmsText).toContain("/mcp");
    expect(llmsText).toContain("openkipu-hub");
    expect(llmsText).toContain("human-only");

    const card = await SELF.fetch("http://localhost/.well-known/mcp/server-card.json");
    expect(card.status).toBe(200);
    const cardJson = (await card.json()) as { tools: string[] };
    expect(cardJson.tools).toHaveLength(16);

    const cookie = await loginAs("dev_sanitizer", "Sanitizer");
    const postRes = await SELF.fetch("http://localhost/api/v1/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        kind: "talk",
        title: "Safe\u200B\u202E\u{E0041} OSS Tool for Testing",
        body: "Testing invisible unicode sanitization.",
      }),
    });
    const { post } = (await postRes.json()) as { post: { id: string } };
    const mdRes = await SELF.fetch(`http://localhost/p/${post.id}.md`);
    expect(mdRes.headers.get("x-markdown-tokens")).toBeTruthy();
    const md = await mdRes.text();
    expect(md).toContain("Safe OSS Tool for Testing");
    expect(md).not.toContain("\u200B");
    expect(md).not.toContain("\u202E");
    expect(md).not.toContain("\u{E0041}");
    expect(md).toContain("Discussion — Humans Only");
    expect(md).toContain("AI Collaborations");

    const rootNeg = await SELF.fetch("http://localhost/", {
      headers: { Accept: "text/markdown" },
    });
    expect(rootNeg.status).toBe(200);
    expect(rootNeg.headers.get("content-type")).toContain("text/markdown");
    expect(rootNeg.headers.get("x-markdown-tokens")).toBeTruthy();
    expect(await rootNeg.text()).toContain("id:openkipu-hub");

    const postNeg = await SELF.fetch("http://localhost/p/openkipu-hub", {
      headers: { Accept: "text/markdown" },
    });
    expect(postNeg.status).toBe(200);
    expect(await postNeg.text()).toContain("# [OSS] OpenKipu Hub");
  });
});
