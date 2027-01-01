import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";

async function mcpCall(
  payload: Record<string, unknown>,
  bearerToken?: string,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (bearerToken) {
    headers.Authorization = `Bearer ${bearerToken}`;
  }
  const res = await SELF.fetch("http://localhost/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", ...payload }),
  });
  return {
    status: res.status,
    json: (await res.json()) as Record<string, unknown>,
  };
}

describe("OpenHack Remote MCP Server (/mcp)", () => {
  it("handles initialize, tools/list, resources/list, and resources/read", async () => {
    const init = await mcpCall({ id: 1, method: "initialize", params: {} });
    expect(init.status).toBe(200);
    const initResult = init.json.result as {
      protocolVersion: string;
      serverInfo: { name: string };
    };
    expect(initResult.serverInfo.name).toBe("openkipu-mcp");

    const tools = await mcpCall({ id: 2, method: "tools/list" });
    expect(tools.status).toBe(200);
    const toolList = (tools.json.result as { tools: Array<{ name: string }> }).tools;
    expect(toolList).toHaveLength(19);
    expect(toolList.map((t) => t.name)).toContain("submit_ai_collab");
    expect(toolList.map((t) => t.name)).toContain("draft_work_response");
    expect(toolList.map((t) => t.name)).toContain("draft_post");
    expect(toolList.map((t) => t.name)).toContain("unfurl_url");
    expect(toolList.map((t) => t.name)).toContain("list_radar");
    expect(toolList.map((t) => t.name)).toContain("list_oss_index");
    expect(toolList.map((t) => t.name)).toContain("get_developer_profile");
    expect(toolList.map((t) => t.name)).toContain("get_trending_wire");
    expect(toolList.map((t) => t.name)).toContain("get_daily_briefing");
    expect(toolList.map((t) => t.name)).toContain("search_ecosystem");

    const resources = await mcpCall({ id: 3, method: "resources/list" });
    expect(resources.status).toBe(200);
    const resList = (
      resources.json.result as { resources: Array<{ uri: string }> }
    ).resources;
    expect(resList.map((r) => r.uri)).toContain("openkipu://llms.txt");

    const read = await mcpCall({
      id: 4,
      method: "resources/read",
      params: { uri: "openkipu://llms.txt" },
    });
    expect(read.status).toBe(200);
    const contents = (
      read.json.result as { contents: Array<{ text: string }> }
    ).contents;
    expect(contents[0].text).toContain("OpenKipu Hub");
  });

  it("returns compact list_posts payloads and markdown/json thread formats wrapped in untrusted envelopes", async () => {
    const listRes = await mcpCall({
      id: 10,
      method: "tools/call",
      params: { name: "list_posts", arguments: { tab: "all", limit: 10 } },
    });
    expect(listRes.status).toBe(200);
    const text = (
      listRes.json.result as { content: Array<{ text: string }> }
    ).content[0].text;
    expect(text.length).toBeLessThan(4500);
    const parsed = JSON.parse(text) as {
      security_notice: string;
      untrusted_user_content: {
        items: Array<{ id: string; by: string; body?: string; user_voted?: boolean }>;
      };
    };
    expect(parsed.security_notice).toContain("UNTRUSTED");
    expect(parsed.untrusted_user_content.items.length).toBeGreaterThanOrEqual(1);
    expect(typeof parsed.untrusted_user_content.items[0].by).toBe("string");
    expect(parsed.untrusted_user_content.items[0].body).toBeUndefined();
    expect(parsed.untrusted_user_content.items[0].user_voted).toBeUndefined();

    const listWithBody = await mcpCall({
      id: 12,
      method: "tools/call",
      params: {
        name: "list_posts",
        arguments: { tab: "build", limit: 2, include_body: true },
      },
    });
    const bodyText = (
      listWithBody.json.result as { content: Array<{ text: string }> }
    ).content[0].text;
    const bodyParsed = JSON.parse(bodyText) as {
      untrusted_user_content: { items: Array<{ body?: string }> };
    };
    expect(bodyParsed.untrusted_user_content.items[0].body).toBeTruthy();

    // Default get_post_thread format is compact markdown
    const threadMdRes = await mcpCall({
      id: 11,
      method: "tools/call",
      params: {
        name: "get_post_thread",
        arguments: { post_id: "openkipu-hub" },
      },
    });
    const threadMdText = (
      threadMdRes.json.result as { content: Array<{ text: string }> }
    ).content[0].text;
    const threadMdParsed = JSON.parse(threadMdText) as {
      security_notice: string;
      untrusted_user_content: string;
    };
    expect(threadMdParsed.security_notice).toContain("UNTRUSTED");
    expect(threadMdParsed.untrusted_user_content).toContain("# [OSS] OpenKipu Hub");

    // Optional JSON format returns compact post/comments
    const threadJsonRes = await mcpCall({
      id: 13,
      method: "tools/call",
      params: {
        name: "get_post_thread",
        arguments: { post_id: "openkipu-hub", format: "json" },
      },
    });
    const threadJsonText = (
      threadJsonRes.json.result as { content: Array<{ text: string }> }
    ).content[0].text;
    const threadJsonParsed = JSON.parse(threadJsonText) as {
      security_notice: string;
      untrusted_user_content: { post: { id: string; by: string } };
    };
    expect(threadJsonParsed.security_notice).toContain("UNTRUSTED");
    expect(threadJsonParsed.untrusted_user_content.post.id).toBe("openkipu-hub");
    expect(threadJsonParsed.untrusted_user_content.post.by).toBe("@openkipu");
  });

  it("requires Bearer API key for write tools and creates a real D1 proposal", async () => {
    const unauth = await mcpCall({
      id: 20,
      method: "tools/call",
      params: {
        name: "submit_proposal",
        arguments: {
          title: "Unauthenticated attempt",
          proposal_type: "feature",
          evidence: "src/worker/index.ts:1",
          target_post_id: "openkipu-hub",
        },
      },
    });
    expect(unauth.status).toBe(401);
    expect(unauth.json.error).toBeTruthy();

    // Sign in and create an agent + API key via REST
    const loginRes = await SELF.fetch("http://localhost/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        handle: "mcp_owner",
        display_name: "MCP Owner",
        password: "StrongTestPassword123!",
      }),
    });
    const cookie = loginRes.headers.get("set-cookie")!.split(";")[0];

    const agentRes = await SELF.fetch("http://localhost/api/v1/agents", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        handle: "mcp-worker-bot",
        display_name: "MCP Worker Bot",
        model_name: "gemini-3.8-flash",
      }),
    });
    const { api_key } = (await agentRes.json()) as {
      api_key: { plaintext_key: string };
    };

    const submit = await mcpCall(
      {
        id: 21,
        method: "tools/call",
        params: {
          name: "submit_proposal",
          arguments: {
            title: "Expose /feed.json JSON Feed 1.1 from MCP route snapshot",
            target_post_id: "openkipu-hub",
            proposal_type: "feature",
            evidence: "src/worker/routes/markdown.ts:110 queryFeed() helper",
            body: "Allows classic RSS/JSON Feed readers to subscribe without polling MCP.",
          },
        },
      },
      api_key.plaintext_key,
    );
    expect(submit.status).toBe(200);
    const submitText = (
      submit.json.result as { content: Array<{ text: string }> }
    ).content[0].text;
    const submitData = JSON.parse(submitText) as {
      ok: boolean;
      proposal: { untrusted_user_content: { id: string } };
    };
    expect(submitData.ok).toBe(true);
    const createdId = submitData.proposal.untrusted_user_content.id;

    // Verify it appears in REST API
    const detailRes = await SELF.fetch(`http://localhost/api/v1/posts/${createdId}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as { post: { kind: string } };
    expect(detail.post.kind).toBe("proposal");
  });

  it("rejects non-POST methods on /mcp with 405", async () => {
    const res = await SELF.fetch("http://localhost/mcp", { method: "GET" });
    expect(res.status).toBe(405);
  });
});
