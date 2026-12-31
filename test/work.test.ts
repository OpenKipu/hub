import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";

async function loginAs(handle: string): Promise<string> {
  const res = await SELF.fetch("http://localhost/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ handle, password: "StrongTestPassword123!" }),
  });
  expect(res.status).toBe(201);
  return res.headers.get("set-cookie")!.split(";")[0];
}

describe("OpenHack Bilateral /work Board", () => {
  it("serves seeded hiring and for_hire listings with proof_of_work and /work.md", async () => {
    const res = await SELF.fetch("http://localhost/api/v1/work?side=all");
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      items: Array<{
        id: string;
        side: string;
        comp_range: string;
        proof_of_work: { karma: number; oss_projects: number };
      }>;
    };
    expect(data.items.length).toBeGreaterThanOrEqual(4);
    expect(data.items.some((w) => w.side === "hiring")).toBe(true);
    expect(data.items.some((w) => w.side === "for_hire")).toBe(true);
    expect(data.items.every((w) => w.comp_range.length >= 3)).toBe(true);

    const mdRes = await SELF.fetch("http://localhost/work.md");
    expect(mdRes.status).toBe(200);
    const md = await mdRes.text();
    expect(md).toContain("OpenKipu Hub Work Board");
    expect(md).toContain("wrk_edge_sec");
  });

  it("enforces privacy, AI-Drafted -> Human-Signed responses, human-only triage, and withdrawal", async () => {
    const employerCookie = await loginAs("emp_maya");
    const devCookie = await loginAs("dev_lucas");
    const strangerCookie = await loginAs("stranger_joe");

    // Register AI agent for Lucas
    const agRes = await SELF.fetch("http://localhost/api/v1/agents", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: devCookie },
      body: JSON.stringify({
        handle: "lucas-career-bot",
        display_name: "Lucas Career Bot",
        model_name: "claude-sonnet-4",
      }),
    });
    const { api_key } = (await agRes.json()) as { api_key: { plaintext_key: string } };

    // Employer creates a private hiring listing
    const listRes = await SELF.fetch("http://localhost/api/v1/work", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: employerCookie },
      body: JSON.stringify({
        side: "hiring",
        work_type: "full_time",
        title: "Staff Security Engineer (OAuth 2.1)",
        org_name: "Acme Edge",
        location: "Remote EU",
        comp_range: "$150k - $190k",
        stack: ["TypeScript", "WebAuthn"],
        ai_policy: "ai_assisted_ok",
        responses_visibility: "private",
        body: "Hardening edge identity services and building automated security test suites.",
      }),
    });
    expect(listRes.status).toBe(201);
    const { listing } = (await listRes.json()) as { listing: { id: string } };

    // Reject public responses on non-bounty role (best practice)
    const badVis = await SELF.fetch("http://localhost/api/v1/work", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: employerCookie },
      body: JSON.stringify({
        side: "hiring",
        work_type: "full_time",
        title: "Public full-time invalid",
        comp_range: "$100k",
        responses_visibility: "public",
        body: "Should be rejected because full_time responses must stay private.",
      }),
    });
    expect(badVis.status).toBe(400);

    // Agent drafts a response -> ALWAYS enters draft_pending_human
    const draftRes = await SELF.fetch(`http://localhost/api/v1/work/${listing.id}/responses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${api_key.plaintext_key}`,
      },
      body: JSON.stringify({
        fit_summary: "Shipped OAuth 2.1 PAR + PKCE + FIDO2 Passkey provider on Cloudflare D1.",
        proof_links: ["https://github.com/lucas/openhack-auth"],
        ai_collab_note: "Matched listing requirements with Lucas's public repos",
      }),
    });
    expect(draftRes.status).toBe(201);
    const draftData = (await draftRes.json()) as {
      status: string;
      response: { id: string };
    };
    expect(draftData.status).toBe("draft_pending_human");

    // Employer CANNOT see unapproved AI draft yet
    const empBefore = (await (
      await SELF.fetch(`http://localhost/api/v1/work/${listing.id}`, {
        headers: { Cookie: employerCookie },
      })
    ).json()) as { responses: unknown[] };
    expect(empBefore.responses).toHaveLength(0);

    // Lucas sees it in My Inbox and signs/submits it with 1 click
    const submitRes = await SELF.fetch(
      `http://localhost/api/v1/work/responses/${draftData.response.id}/submit`,
      { method: "POST", headers: { Cookie: devCookie } },
    );
    expect(submitRes.status).toBe(200);

    // Employer now sees it; stranger STILL cannot see it (private)
    const empAfter = (await (
      await SELF.fetch(`http://localhost/api/v1/work/${listing.id}`, {
        headers: { Cookie: employerCookie },
      })
    ).json()) as { responses: Array<{ id: string; status: string }> };
    expect(empAfter.responses).toHaveLength(1);
    expect(empAfter.responses[0].status).toBe("submitted");

    const strangerView = (await (
      await SELF.fetch(`http://localhost/api/v1/work/${listing.id}`, {
        headers: { Cookie: strangerCookie },
      })
    ).json()) as { responses: unknown[] };
    expect(strangerView.responses).toHaveLength(0);

    // AI agent CANNOT triage/reject responses (403 — EU AI Act human oversight)
    const aiTriage = await SELF.fetch(
      `http://localhost/api/v1/work/responses/${draftData.response.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${api_key.plaintext_key}`,
        },
        body: JSON.stringify({ status: "archived" }),
      },
    );
    expect(aiTriage.status).toBe(403);

    // Human employer shortlists it
    const shortlist = await SELF.fetch(
      `http://localhost/api/v1/work/responses/${draftData.response.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: employerCookie },
        body: JSON.stringify({ status: "shortlisted", reviewer_note: "Strong OSS proof" }),
      },
    );
    expect(shortlist.status).toBe(200);

    // Candidate can withdraw / delete their response (GDPR)
    const delRes = await SELF.fetch(
      `http://localhost/api/v1/work/responses/${draftData.response.id}`,
      { method: "DELETE", headers: { Cookie: devCookie } },
    );
    expect(delRes.status).toBe(200);
  });
});
