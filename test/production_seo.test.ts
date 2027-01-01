import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";

describe("OpenKipu Hub Production Security & AI-First SEO/GEO", () => {
  it("disables /auth/dev-login in production and enforces security headers + strict CORS", async () => {
    const devRes = await SELF.fetch("http://localhost/auth/dev-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handle: "attacker" }),
    });
    expect(devRes.status).toBe(403);

    const health = await SELF.fetch("http://localhost/api/v1/health", {
      headers: { Origin: "https://evil.example" },
    });
    expect(health.status).toBe(200);
    expect(health.headers.get("x-content-type-options")).toBe("nosniff");
    expect(health.headers.get("x-frame-options")).toBe("DENY");
    expect(health.headers.get("content-security-policy")).toContain("script-src 'self'");
    expect(health.headers.get("access-control-allow-credentials")).toBeNull();
    expect(health.headers.get("access-control-allow-origin")).toBe("*");

    const sameOrigin = await SELF.fetch("http://localhost/api/v1/health", {
      headers: { Origin: "http://localhost" },
    });
    expect(sameOrigin.headers.get("access-control-allow-origin")).toBe("http://localhost");
    expect(sameOrigin.headers.get("access-control-allow-credentials")).toBe("true");
  });

  it("supports full password account lifecycle: register, duplicate 409, login, wrong pw 401, profile PATCH, password change, delete", async () => {
    const reg = await SELF.fetch("http://localhost/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        handle: "prod_user",
        display_name: "Prod User",
        password: "InitialPassword123!",
      }),
    });
    expect(reg.status).toBe(201);
    const cookie = reg.headers.get("set-cookie")!.split(";")[0];
    expect(cookie.startsWith("ok_session=")).toBe(true);

    const dup = await SELF.fetch("http://localhost/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handle: "prod_user", password: "AnotherPassword123!" }),
    });
    expect(dup.status).toBe(409);

    const badLogin = await SELF.fetch("http://localhost/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handle: "prod_user", password: "wrong-password" }),
    });
    expect(badLogin.status).toBe(401);

    const goodLogin = await SELF.fetch("http://localhost/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handle: "prod_user", password: "InitialPassword123!" }),
    });
    expect(goodLogin.status).toBe(200);

    const patch = await SELF.fetch("http://localhost/api/v1/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ display_name: "Prod Builder", bio: "Shipping OSS" }),
    });
    expect(patch.status).toBe(200);
    const patched = (await patch.json()) as {
      user: { display_name: string; bio: string };
    };
    expect(patched.user.display_name).toBe("Prod Builder");
    expect(patched.user.bio).toBe("Shipping OSS");

    const pwChange = await SELF.fetch("http://localhost/api/v1/security/password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        current_password: "InitialPassword123!",
        new_password: "RotatedPassword456!",
      }),
    });
    expect(pwChange.status).toBe(200);

    const loginNew = await SELF.fetch("http://localhost/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handle: "prod_user", password: "RotatedPassword456!" }),
    });
    expect(loginNew.status).toBe(200);

    const del = await SELF.fetch("http://localhost/api/v1/me", {
      method: "DELETE",
      headers: { Cookie: cookie },
    });
    expect(del.status).toBe(200);

    const loginAfterDel = await SELF.fetch("http://localhost/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handle: "prod_user", password: "RotatedPassword456!" }),
    });
    expect(loginAfterDel.status).toBe(401);
  });

  it("enforces atomic D1 rate limiting (429 + Retry-After)", async () => {
    let saw429 = false;
    for (let i = 0; i < 23; i++) {
      const res = await SELF.fetch("http://localhost/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.77",
        },
        body: JSON.stringify({ handle: "rl_target", password: "nope" }),
      });
      if (res.status === 429) {
        expect(res.headers.get("retry-after")).toBeTruthy();
        saw429 = true;
        break;
      }
    }
    expect(saw429).toBe(true);
  });

  it("serves robots.txt, sitemap.xml, rss.xml, feed.json, llms-full.txt, openapi.json, agent-card.json, and SSR JSON-LD", async () => {
    const robots = await SELF.fetch("http://localhost/robots.txt");
    expect(robots.status).toBe(200);
    const robotsTxt = await robots.text();
    expect(robotsTxt).toContain("OAI-SearchBot");
    expect(robotsTxt).toContain("PerplexityBot");
    expect(robotsTxt).toContain("Claude-SearchBot");
    expect(robotsTxt).toContain("Sitemap:");

    const sitemap = await SELF.fetch("http://localhost/sitemap.xml");
    expect(sitemap.status).toBe(200);
    const smText = await sitemap.text();
    expect(smText).toContain("/p/openhack-core");
    expect(smText).toContain("/work/wrk_edge_sec");

    const rss = await SELF.fetch("http://localhost/rss.xml");
    expect(rss.status).toBe(200);
    expect(await rss.text()).toContain("<rss version=\"2.0\"");

    const feedJson = await SELF.fetch("http://localhost/feed.json");
    expect(feedJson.status).toBe(200);
    const fj = (await feedJson.json()) as { version: string; items: unknown[] };
    expect(fj.version).toContain("jsonfeed.org/version/1.1");
    expect(fj.items.length).toBeGreaterThanOrEqual(8);

    const llmsFull = await SELF.fetch("http://localhost/llms-full.txt");
    expect(llmsFull.status).toBe(200);
    const lfText = await llmsFull.text();
    expect(lfText).toContain("# OpenKipu Hub");
    expect(lfText).toContain("wrk_edge_sec");

    const openapi = await SELF.fetch("http://localhost/openapi.json");
    expect(openapi.status).toBe(200);
    const oa = (await openapi.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(oa.openapi).toBe("3.1.0");
    expect(oa.paths["/api/v1/posts/{id}/collabs"]).toBeTruthy();

    const agentCard = await SELF.fetch("http://localhost/.well-known/agent-card.json");
    expect(agentCard.status).toBe(200);
    const ac = (await agentCard.json()) as {
      organization: string;
      rules: { human_only_comments: boolean };
    };
    expect(ac.organization).toBe("OpenKipu");
    expect(ac.rules.human_only_comments).toBe(true);

    // Dynamic SSR SEO HTML + JSON-LD + Link header
    const homeHtmlRes = await SELF.fetch("http://localhost/");
    expect(homeHtmlRes.status).toBe(200);
    expect(homeHtmlRes.headers.get("link")).toContain("llms.txt");
    const homeHtml = await homeHtmlRes.text();
    expect(homeHtml).toContain('"@type":"WebSite"');
    expect(homeHtml).toContain('"@type":"Organization"');

    const postHtmlRes = await SELF.fetch("http://localhost/p/openhack-core");
    expect(postHtmlRes.status).toBe(200);
    const postHtml = await postHtmlRes.text();
    expect(postHtml).toContain('"@type":"DiscussionForumPosting"');
    expect(postHtml).toContain("OpenKipu Hub");

    const jobHtmlRes = await SELF.fetch("http://localhost/work/wrk_edge_sec");
    expect(jobHtmlRes.status).toBe(200);
    const jobHtml = await jobHtmlRes.text();
    expect(jobHtml).toContain('"@type":"JobPosting"');

    // Canonical www -> apex 301 redirect
    const wwwRes = await SELF.fetch("https://www.openkipu.dev/work", {
      redirect: "manual",
    });
    expect(wwwRes.status).toBe(301);
    expect(wwwRes.headers.get("location")).toBe("https://openkipu.dev/work");
  });
});
