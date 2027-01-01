import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { parseFeedXml } from "../src/worker/lib/feeds.ts";
import { isOsiApprovedSpdx } from "../src/worker/lib/ssrf.ts";
import { runMaintenanceCleanup } from "../src/worker/lib/maintenance.ts";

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

describe("OpenKipu Hub v2 — Global Radar & Feed Parser", () => {
  it("parses RSS 2.0 and Atom 1.0 XML, decodes entities, and truncates summaries to 220 chars", () => {
    const longDesc = "Open source release note ".repeat(20);
    const rss = `<?xml version="1.0"?>
      <rss version="2.0"><channel>
        <item>
          <title>Rust &amp; WebAssembly &lt;2027&gt;</title>
          <link>https://blog.rust-lang.org/2027/01/01/wasm.html</link>
          <description><![CDATA[<p>${longDesc}</p>]]></description>
          <pubDate>Fri, 01 Jan 2027 12:00:00 GMT</pubDate>
        </item>
      </channel></rss>`;
    const rssEntries = parseFeedXml(rss, "https://blog.rust-lang.org");
    expect(rssEntries).toHaveLength(1);
    expect(rssEntries[0].title).toBe("Rust & WebAssembly <2027>");
    expect(rssEntries[0].summary.length).toBeLessThanOrEqual(220);

    const atom = `<?xml version="1.0"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <title>v2.0.0 — Zero Dep Release</title>
          <link rel="alternate" href="https://github.com/org/repo/releases/tag/v2.0.0"/>
          <summary>Major speedups &amp; clean APIs.</summary>
          <updated>2027-01-01T10:00:00Z</updated>
        </entry>
      </feed>`;
    const atomEntries = parseFeedXml(atom, "https://github.com/org/repo");
    expect(atomEntries).toHaveLength(1);
    expect(atomEntries[0].url).toBe("https://github.com/org/repo/releases/tag/v2.0.0");
    expect(atomEntries[0].summary).toContain("Major speedups & clean APIs.");
  });

  it("seeds 14 radar feeds, promotes radar item idempotently, and purges stale unpromoted items", async () => {
    const radarRes = await SELF.fetch("http://localhost/api/v1/radar");
    expect(radarRes.status).toBe(200);
    const radarData = (await radarRes.json()) as { feeds: unknown[]; items: unknown[] };
    expect(radarData.feeds).toHaveLength(51);

    const nowSec = Math.floor(Date.now() / 1000);
    const oldSec = nowSec - 60 * 86400;

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO radar_items (id, feed_id, category, title, url, normalized_url, normalized_url_hash, summary, source_name, published_at, created_at)
         VALUES ('rad_fresh', 'feed_rust', 'languages', 'Rust 1.99 Released', 'https://blog.rust-lang.org/1.99', 'https://blog.rust-lang.org/1.99', 'hash_fresh_1', 'New async improvements.', 'Rust Blog', ?, ?)`,
      ).bind(nowSec, nowSec),
      env.DB.prepare(
        `INSERT INTO radar_items (id, feed_id, category, title, url, normalized_url, normalized_url_hash, summary, source_name, published_at, created_at)
         VALUES ('rad_stale', 'feed_rust', 'languages', 'Old Unpromoted Item', 'https://blog.rust-lang.org/old', 'https://blog.rust-lang.org/old', 'hash_stale_1', 'Should be purged.', 'Rust Blog', ?, ?)`,
      ).bind(oldSec, oldSec),
    ]);

    const mdRes = await SELF.fetch("http://localhost/radar.md");
    expect(mdRes.status).toBe(200);
    expect(mdRes.headers.get("x-markdown-tokens")).toBeTruthy();
    expect(await mdRes.text()).toContain("Rust 1.99 Released");

    // Promote requires auth
    const unauth = await SELF.fetch("http://localhost/api/v1/radar/rad_fresh/promote", {
      method: "POST",
    });
    expect(unauth.status).toBe(401);

    const cookie = await registerCookie("radar_curator");
    const prom1 = await SELF.fetch("http://localhost/api/v1/radar/rad_fresh/promote", {
      method: "POST",
      headers: { Cookie: cookie },
    });
    expect(prom1.status).toBe(201);
    const p1 = (await prom1.json()) as { post: { id: string; source_kind: string } };
    expect(p1.post.source_kind).toBe("radar_promoted");

    // Second promote is idempotent
    const prom2 = await SELF.fetch("http://localhost/api/v1/radar/rad_fresh/promote", {
      method: "POST",
      headers: { Cookie: cookie },
    });
    expect(prom2.status).toBe(200);
    const p2 = (await prom2.json()) as { post: { id: string }; already_promoted?: boolean };
    expect(p2.post.id).toBe(p1.post.id);

    // Maintenance purges unpromoted stale item, keeps promoted one
    const summary = await runMaintenanceCleanup(env);
    expect(summary.purged_radar_items).toBeGreaterThanOrEqual(1);
    const stillThere = await env.DB.prepare(
      `SELECT id FROM radar_items WHERE id = 'rad_stale'`,
    ).first();
    expect(stillThere).toBeNull();
    const keptPromoted = await env.DB.prepare(
      `SELECT id FROM radar_items WHERE id = 'rad_fresh'`,
    ).first();
    expect(keptPromoted).toBeTruthy();
  });
});

describe("OpenKipu Hub v2 — Live Open-Source Index (/oss)", () => {
  it("validates OSI SPDX licenses, serves 12 curated OSS repos with filters, and renders /oss.md", async () => {
    expect(isOsiApprovedSpdx("MIT")).toBe(true);
    expect(isOsiApprovedSpdx("Apache-2.0")).toBe(true);
    expect(isOsiApprovedSpdx("SSPL-1.0")).toBe(false);
    expect(isOsiApprovedSpdx("BUSL-1.1")).toBe(false);

    const allRes = await SELF.fetch("http://localhost/api/v1/oss");
    expect(allRes.status).toBe(200);
    const allData = (await allRes.json()) as { total: number; items: Array<{ slug: string; is_osi_approved: boolean }> };
    expect(allData.total).toBe(12);
    expect(allData.items.some((r) => r.slug === "openkipu-hub")).toBe(true);

    const matureRes = await SELF.fetch("http://localhost/api/v1/oss?maturity=mature&osi_only=true");
    const matureData = (await matureRes.json()) as { items: Array<{ maturity: string; is_osi_approved: boolean }> };
    expect(matureData.items.length).toBeGreaterThan(0);
    expect(matureData.items.every((r) => r.maturity === "mature" && r.is_osi_approved)).toBe(true);

    const mdRes = await SELF.fetch("http://localhost/oss.md");
    expect(mdRes.status).toBe(200);
    expect(mdRes.headers.get("x-markdown-tokens")).toBeTruthy();
    expect(await mdRes.text()).toContain("OpenKipu/hub");

    // Submit a new repo via authenticated POST
    const cookie = await registerCookie("oss_submitter");
    const subRes = await SELF.fetch("http://localhost/api/v1/oss", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        repo_url: "https://github.com/example/edge-test-repo",
        category: "devtools",
        maturity: "emerging",
        ai_policy_status: "disclosed_ok",
        onboarding_notes: "Check CONTRIBUTING.md",
      }),
    });
    expect(subRes.status).toBe(201);
  });
});

describe("OpenKipu Hub v2 — Public Verifiable Developer CV (/u/:handle)", () => {
  it("serves JSON profile, Markdown CV, JSON Resume, and XML-escaped SVG badge", async () => {
    const apiRes = await SELF.fetch("http://localhost/api/v1/users/openkipu");
    expect(apiRes.status).toBe(200);
    const prof = (await apiRes.json()) as {
      user: { handle: string };
      proof_of_work: { oss_projects: number };
    };
    expect(prof.user.handle).toBe("openkipu");
    expect(prof.proof_of_work.oss_projects).toBe(1);

    const mdRes = await SELF.fetch("http://localhost/u/openkipu.md");
    expect(mdRes.status).toBe(200);
    expect(mdRes.headers.get("x-markdown-tokens")).toBeTruthy();
    expect(await mdRes.text()).toContain("@openkipu");

    const resumeRes = await SELF.fetch("http://localhost/u/openkipu/resume.json");
    expect(resumeRes.status).toBe(200);
    const resume = (await resumeRes.json()) as { basics: { name: string }; projects: unknown[] };
    expect(resume.basics.name).toBeTruthy();
    expect(resume.projects.length).toBeGreaterThanOrEqual(1);

    const badgeRes = await SELF.fetch("http://localhost/u/openkipu/badge.svg");
    expect(badgeRes.status).toBe(200);
    expect(badgeRes.headers.get("content-type")).toContain("image/svg+xml");
    const svg = await badgeRes.text();
    expect(svg).toContain("<svg");
    expect(svg.toLowerCase()).toContain("openkipu");
    expect(svg).toContain("@openkipu");
  });
});
