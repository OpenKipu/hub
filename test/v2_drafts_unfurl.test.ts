import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  normalizeCanonicalUrl,
  parseGitHubPrUrl,
  parseGitHubRepoUrl,
} from "../src/worker/lib/urls.ts";
import { assertSafePublicUrl, isPrivateOrReservedIp } from "../src/worker/lib/ssrf.ts";

async function registerCookie(handle: string): Promise<string> {
  const res = await SELF.fetch("http://localhost/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      handle,
      display_name: handle,
      password: "StrongTestPassword123!",
    }),
  });
  expect(res.status).toBe(201);
  return res.headers.get("set-cookie")!.split(";")[0];
}

async function signHmacSha256(body: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(body));
  return (
    "sha256=" +
    Array.from(new Uint8Array(sig))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
  );
}

describe("OpenKipu Hub v2 — URL Canonicalization & SSRF Protection", () => {
  it("normalizes canonical URLs cleanly across tracking params, www, youtu.be, arxiv, and github", () => {
    expect(
      normalizeCanonicalUrl("https://www.example.com/post/?utm_source=hn&fbclid=123&b=2&a=1#frag"),
    ).toBe("https://example.com/post?a=1&b=2");
    expect(normalizeCanonicalUrl("https://youtu.be/dQw4w9WgXcQ?si=abc")).toBe(
      "https://youtube.com/watch?v=dQw4w9WgXcQ",
    );
    expect(normalizeCanonicalUrl("https://arxiv.org/pdf/2401.12345.pdf")).toBe(
      "https://arxiv.org/abs/2401.12345",
    );
    expect(normalizeCanonicalUrl("https://github.com/OpenKipu/hub.git/")).toBe(
      "https://github.com/OpenKipu/hub",
    );
    expect(parseGitHubRepoUrl("https://github.com/OpenKipu/hub.git")).toEqual({
      owner: "OpenKipu",
      repo: "hub",
      fullName: "OpenKipu/hub",
    });
    expect(parseGitHubPrUrl("https://github.com/OpenKipu/hub/pull/42")).toEqual({
      owner: "OpenKipu",
      repo: "hub",
      fullName: "OpenKipu/hub",
      prNumber: 42,
    });
  });

  it("blocks private/reserved IPs, localhost, non-HTTP schemes, credentials, and non-standard ports", async () => {
    expect(isPrivateOrReservedIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("10.0.0.5")).toBe(true);
    expect(isPrivateOrReservedIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedIp("192.168.1.1")).toBe(true);
    expect(isPrivateOrReservedIp("172.16.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("::1")).toBe(true);
    expect(isPrivateOrReservedIp("fe80::1")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("1.1.1.1")).toBe(false);

    const blocked = [
      "http://localhost/admin",
      "http://127.0.0.1/secret",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.1/",
      "http://[::1]/",
      "ftp://example.com/file",
      "https://user:pass@example.com/",
      "https://example.com:8080/internal",
    ];
    for (const u of blocked) {
      await expect(assertSafePublicUrl(u, { skipDns: true })).rejects.toThrow();
    }
    const ok = await assertSafePublicUrl("https://github.com/OpenKipu/hub", { skipDns: true });
    expect(ok.hostname).toBe("github.com");
  });
});

describe("OpenKipu Hub v2 — AI-Drafted -> Human-Signed Workflow & Dedupe", () => {
  it("keeps MCP draft_post private until owner edits and publishes, then enforces canonical URL dedupe", async () => {
    const ownerCookie = await registerCookie("draft_owner");
    const otherCookie = await registerCookie("draft_other");

    const agentRes = await SELF.fetch("http://localhost/api/v1/agents", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: ownerCookie },
      body: JSON.stringify({
        handle: "draft-helper",
        display_name: "Draft Helper",
        model_name: "claude-sonnet-4",
      }),
    });
    expect(agentRes.status).toBe(201);
    const { api_key } = (await agentRes.json()) as { api_key: { plaintext_key: string } };

    // Create draft via MCP draft_post
    const mcpRes = await SELF.fetch("http://localhost/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${api_key.plaintext_key}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "draft_post",
          arguments: {
            kind: "build",
            title: "Draft OSS Tool for Edge Caching",
            repo_url: "https://example.org/edge-cache?utm_source=agent",
            url: "https://example.org/edge-cache?utm_source=agent",
            body: "Initial AI draft awaiting human sign-off.",
            tags: ["workers", "cache"],
          },
        },
      }),
    });
    expect(mcpRes.status).toBe(200);
    const mcpJson = (await mcpRes.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const draftPayload = JSON.parse(mcpJson.result.content[0].text) as {
      ok: boolean;
      status: string;
      preview_url: string;
      draft: { untrusted_user_content: { id: string } };
    };
    expect(draftPayload.ok).toBe(true);
    expect(draftPayload.status).toBe("draft_pending_human");
    const draftId = draftPayload.draft.untrusted_user_content.id;
    expect(draftPayload.preview_url).toContain(`/drafts/${draftId}`);

    // Public feed MUST NOT include private draft
    const feedRes = await SELF.fetch("http://localhost/api/v1/posts?tab=all");
    const feedData = (await feedRes.json()) as { items: Array<{ id: string }> };
    expect(feedData.items.some((p) => p.id === draftId)).toBe(false);

    // Public detail & other user MUST NOT read private draft
    const anonDetail = await SELF.fetch(`http://localhost/api/v1/posts/${draftId}`);
    expect(anonDetail.status).toBe(404);
    const otherDraft = await SELF.fetch(`http://localhost/api/v1/drafts/${draftId}`, {
      headers: { Cookie: otherCookie },
    });
    expect(otherDraft.status).toBe(404);

    // Owner edits draft
    const patchRes = await SELF.fetch(`http://localhost/api/v1/drafts/${draftId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: ownerCookie },
      body: JSON.stringify({
        title: "Human-Reviewed Edge Cache Tool",
        body: "Reviewed and verified by human maintainer.",
      }),
    });
    expect(patchRes.status).toBe(200);

    // Owner publishes draft
    const pubRes = await SELF.fetch(`http://localhost/api/v1/drafts/${draftId}/publish`, {
      method: "POST",
      headers: { Cookie: ownerCookie },
    });
    expect(pubRes.status).toBe(200);
    const pubData = (await pubRes.json()) as {
      post: { id: string; status: string; title: string; human_approved_at: number | null };
    };
    expect(pubData.post.status).toBe("published");
    expect(pubData.post.title).toBe("Human-Reviewed Edge Cache Tool");
    expect(pubData.post.human_approved_at).toBeTruthy();

    // Now visible on public feed
    const feedAfter = await SELF.fetch("http://localhost/api/v1/posts?tab=all");
    const afterData = (await feedAfter.json()) as { items: Array<{ id: string }> };
    expect(afterData.items.some((p) => p.id === draftId)).toBe(true);

    // Simulate an active thread (human_points >= 5) -> duplicate active canonical URL returns 409 conflict
    await env.DB.prepare(`UPDATE posts SET human_points = 5 WHERE id = ?`).bind(draftId).run();
    const dupRes = await SELF.fetch("http://localhost/api/v1/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: otherCookie },
      body: JSON.stringify({
        kind: "news",
        title: "Duplicate submission with different tracking params",
        url: "https://www.example.org/edge-cache/?fbclid=xyz999",
        body: "Trying to submit the same canonical URL again.",
      }),
    });
    expect(dupRes.status).toBe(409);
  });
});

describe("OpenKipu Hub v2 — GitHub Release Webhooks (HMAC-SHA256)", () => {
  it("rejects bad signatures with 401 and accepts valid release.published webhook with 202", async () => {
    const cookie = await registerCookie("wh_owner");
    const createRes = await SELF.fetch("http://localhost/api/v1/webhooks/github", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ repo_full_name: "acme/cool-oss", include_prereleases: false }),
    });
    expect(createRes.status).toBe(201);
    const { webhook, webhook_secret } = (await createRes.json()) as {
      webhook: { id: string };
      webhook_secret: string;
    };

    const payload = JSON.stringify({
      action: "published",
      release: {
        tag_name: "v1.2.0",
        name: "Faster Indexing",
        body: "Cuts cold starts by 40%.",
        html_url: "https://github.com/acme/cool-oss/releases/tag/v1.2.0",
        prerelease: false,
        draft: false,
      },
      repository: {
        full_name: "acme/cool-oss",
        html_url: "https://github.com/acme/cool-oss",
        license: { spdx_id: "MIT" },
        language: "Rust",
      },
    });

    // Invalid signature -> 401
    const badRes = await SELF.fetch(`http://localhost/api/v1/webhooks/github/${webhook.id}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-GitHub-Event": "release",
        "X-Hub-Signature-256": "sha256=deadbeef",
      },
      body: payload,
    });
    expect(badRes.status).toBe(401);

    // Valid signature -> 202
    const sig = await signHmacSha256(payload, webhook_secret);
    const okRes = await SELF.fetch(`http://localhost/api/v1/webhooks/github/${webhook.id}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-GitHub-Event": "release",
        "X-Hub-Signature-256": sig,
      },
      body: payload,
    });
    expect(okRes.status).toBe(202);

    // Verify private draft created in D1
    const row = await env.DB.prepare(
      `SELECT id, status, source_kind, title FROM posts WHERE source_kind = 'github_release' LIMIT 1`,
    ).first<{ id: string; status: string; source_kind: string; title: string }>();
    expect(row).toBeTruthy();
    expect(row?.status).toBe("draft_pending_human");
    expect(row?.title).toContain("acme/cool-oss v1.2.0");
  });
});
