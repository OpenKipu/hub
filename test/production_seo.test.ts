import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";

describe("OpenKipu Hub Production Security & AI-First SEO/GEO", () => {
  it("disables /auth/dev-login and /oauth/demo in production and enforces security headers + strict CORS", async () => {
    const devRes = await SELF.fetch("http://localhost/auth/dev-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handle: "attacker" }),
    });
    expect(devRes.status).toBe(403);

    const demoRes = await SELF.fetch("http://localhost/oauth/demo");
    expect(demoRes.status).toBe(404);

    const health = await SELF.fetch("http://localhost/api/v1/health", {
      headers: { Origin: "https://evil.example" },
    });
    expect(health.status).toBe(200);
    expect(health.headers.get("x-content-type-options")).toBe("nosniff");
    expect(health.headers.get("x-frame-options")).toBe("DENY");
    expect(health.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(health.headers.get("content-security-policy")).toContain("script-src 'self'");
    expect(health.headers.get("access-control-allow-credentials")).toBeNull();
    expect(health.headers.get("access-control-allow-origin")).toBe("*");

    const sameOrigin = await SELF.fetch("http://localhost/api/v1/health", {
      headers: { Origin: "http://localhost" },
    });
    expect(sameOrigin.headers.get("access-control-allow-origin")).toBe("http://localhost");
    expect(sameOrigin.headers.get("access-control-allow-credentials")).toBe("true");
  });

  it("supports full password account lifecycle with step-up delete confirmation", async () => {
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

    // Delete without confirm_handle must fail (400)
    const badDelConfirm = await SELF.fetch("http://localhost/api/v1/me", {
      method: "DELETE",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({}),
    });
    expect(badDelConfirm.status).toBe(400);

    // Delete with wrong password must fail (401)
    const badDelPw = await SELF.fetch("http://localhost/api/v1/me", {
      method: "DELETE",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        confirm_handle: "prod_user",
        current_password: "wrong-password",
      }),
    });
    expect(badDelPw.status).toBe(401);

    // Delete with valid confirm_handle + current_password succeeds
    const del = await SELF.fetch("http://localhost/api/v1/me", {
      method: "DELETE",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        confirm_handle: "prod_user",
        current_password: "RotatedPassword456!",
      }),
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

  it("serves robots.txt, sitemap.xml, rss.xml, feed.json, llms-full.txt, openapi.json, security.txt, mcp.json, api-catalog, agent-card.json, and SSR JSON-LD", async () => {
    const robots = await SELF.fetch("http://localhost/robots.txt");
    expect(robots.status).toBe(200);
    const robotsTxt = await robots.text();
    expect(robotsTxt).toContain("OAI-SearchBot");
    expect(robotsTxt).toContain("PerplexityBot");
    expect(robotsTxt).toContain("Claude-SearchBot");
    expect(robotsTxt).toContain("Content-Signal: search=yes, ai-input=yes, ai-train=no");
    expect(robotsTxt).toContain("Disallow: /security");
    expect(robotsTxt).toContain("Sitemap:");
    expect(robotsTxt).toContain("/sitemap-news.xml");
    expect(robotsTxt).toContain("Agentmap: ");
    expect(robotsTxt).toContain("/.well-known/ard.json");

    const secTxt = await SELF.fetch("http://localhost/.well-known/security.txt");
    expect(secTxt.status).toBe(200);
    const secBody = await secTxt.text();
    expect(secBody).toContain("Contact: https://github.com/OpenKipu/hub/security/advisories/new");
    expect(secBody).toContain("Acknowledgments:");
    expect(secBody).toContain("Expires:");

    const agentSkillsRes = await SELF.fetch("http://localhost/.well-known/agent-skills/index.json");
    expect(agentSkillsRes.status).toBe(200);
    const agentSkills = (await agentSkillsRes.json()) as {
      $schema: string;
      skills: Array<{ name: string; type: string; url: string; digest: string; sha256: string }>;
    };
    expect(agentSkills.$schema).toBe("https://schemas.agentskills.io/discovery/0.2.0/schema.json");
    expect(agentSkills.skills.length).toBeGreaterThanOrEqual(1);
    expect(agentSkills.skills[0].type).toBe("skill-md");
    expect(agentSkills.skills[0].digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    const skillMdRes = await SELF.fetch(`http://localhost${agentSkills.skills[0].url}`);
    expect(skillMdRes.status).toBe(200);
    const skillMdText = await skillMdRes.text();
    const skillDigestBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(skillMdText));
    const skillHex = Array.from(new Uint8Array(skillDigestBuf)).map((b) => b.toString(16).padStart(2, "0")).join("");
    expect(agentSkills.skills[0].digest).toBe(`sha256:${skillHex}`);
    expect(agentSkills.skills[0].sha256).toBe(skillHex);

    const mcpJsonRes = await SELF.fetch("http://localhost/.well-known/mcp.json");
    expect(mcpJsonRes.status).toBe(200);
    const mcpJson = (await mcpJsonRes.json()) as {
      $schema: string;
      name: string;
      supportedProtocolVersions: string[];
      remotes: Array<{ type: string; url: string }>;
      transports: Array<{ type: string; url: string }>;
      tools?: unknown;
    };
    expect(mcpJson.$schema).toContain("server-card.schema.json");
    expect(mcpJson.name).toBe("dev.openkipu/openkipu");
    expect(mcpJson.supportedProtocolVersions.length).toBeGreaterThanOrEqual(1);
    expect(mcpJson.remotes[0].type).toBe("streamable-http");
    expect(mcpJson.transports[0].type).toBe("streamable-http");
    expect(mcpJson.tools).toBeUndefined();

    const mcpCardsRes = await SELF.fetch("http://localhost/.well-known/mcp/server-cards.json");
    expect(mcpCardsRes.status).toBe(200);
    const mcpCards = (await mcpCardsRes.json()) as { servers: Array<{ name: string }> };
    expect(mcpCards.servers[0].name).toBe("dev.openkipu/openkipu");

    const ardRes = await SELF.fetch("http://localhost/.well-known/ard.json");
    expect(ardRes.status).toBe(200);
    const ard = (await ardRes.json()) as { specVersion: string; entries: Array<{ identifier: string }> };
    expect(ard.specVersion).toBe("0.91");
    expect(ard.entries.length).toBeGreaterThanOrEqual(4);
    expect((await SELF.fetch("http://localhost/.well-known/ai-catalog.json")).status).toBe(200);

    const searchMdRes = await SELF.fetch("http://localhost/.well-known/search?q=openkipu");
    expect(searchMdRes.status).toBe(200);
    expect(searchMdRes.headers.get("content-type")).toContain("text/markdown");
    expect(searchMdRes.headers.get("accept-query")).toBeTruthy();
    expect(await searchMdRes.text()).toContain("# Search Results");
    const searchJsonRes = await SELF.fetch("http://localhost/.well-known/search?q=openkipu", {
      headers: { Accept: "application/json" },
    });
    expect(searchJsonRes.status).toBe(200);
    expect(searchJsonRes.headers.get("content-type")).toContain("application/json");

    const authMdRes = await SELF.fetch("http://localhost/auth.md");
    expect(authMdRes.status).toBe(200);
    expect(authMdRes.headers.get("content-type")).toContain("text/markdown");
    expect(await authMdRes.text()).toContain("# Auth.md");

    const wk404 = await SELF.fetch("http://localhost/.well-known/does-not-exist-test");
    expect(wk404.status).toBe(404);

    const apiCatRes = await SELF.fetch("http://localhost/.well-known/api-catalog");
    expect(apiCatRes.status).toBe(200);
    expect(apiCatRes.headers.get("content-type")).toContain("application/linkset+json");
    const apiCat = (await apiCatRes.json()) as { linkset: Array<{ anchor: string }> };
    expect(apiCat.linkset.length).toBeGreaterThanOrEqual(2);

    const sitemap = await SELF.fetch("http://localhost/sitemap.xml");
    expect(sitemap.status).toBe(200);
    const smText = await sitemap.text();
    expect(smText).toContain("/p/openkipu-hub");

    const rss = await SELF.fetch("http://localhost/rss.xml");
    expect(rss.status).toBe(200);
    expect(await rss.text()).toContain('<rss version="2.0"');

    const feedJson = await SELF.fetch("http://localhost/feed.json");
    expect(feedJson.status).toBe(200);
    const fj = (await feedJson.json()) as { version: string; items: unknown[] };
    expect(fj.version).toContain("jsonfeed.org/version/1.1");
    expect(fj.items.length).toBeGreaterThanOrEqual(1);

    const llmsFull = await SELF.fetch("http://localhost/llms-full.txt");
    expect(llmsFull.status).toBe(200);
    expect(llmsFull.headers.get("x-markdown-tokens")).toBeTruthy();
    const lfText = await llmsFull.text();
    expect(lfText).toContain("# OpenKipu Hub");
    expect(lfText).toContain("openkipu-hub");

    const openapi = await SELF.fetch("http://localhost/openapi.json");
    expect(openapi.status).toBe(200);
    const oa = (await openapi.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(oa.openapi).toBe("3.1.0");
    expect(oa.paths["/api/v1/posts/{id}/collabs"]).toBeTruthy();

    const agentCard = await SELF.fetch("http://localhost/.well-known/agent-card.json");
    expect(agentCard.status).toBe(200);
    const ac = (await agentCard.json()) as {
      organization: string;
      supportedInterfaces: Array<{ url: string; protocolBinding: string; protocolVersion: string }>;
      skills: Array<{ id: string; name: string }>;
      rules: { human_only_comments: boolean };
    };
    expect(ac.organization).toBe("OpenKipu");
    expect(ac.supportedInterfaces.length).toBeGreaterThanOrEqual(1);
    expect(ac.skills.length).toBeGreaterThanOrEqual(3);
    expect(ac.rules.human_only_comments).toBe(true);

    // Dynamic SSR SEO HTML + JSON-LD + Link header + PNG social card
    const homeHtmlRes = await SELF.fetch("http://localhost/");
    expect(homeHtmlRes.status).toBe(200);
    expect(homeHtmlRes.headers.get("link")).toContain("llms.txt");
    expect(homeHtmlRes.headers.get("link")).toContain("api-catalog");
    const homeHtml = await homeHtmlRes.text();
    expect(homeHtml).toContain('"@type":"WebSite"');
    expect(homeHtml).toContain('"@type":"Organization"');
    expect(homeHtml).toContain("/og-card.png");
    expect(homeHtml).toContain('name="agent:endpoint"');

    const postHtmlRes = await SELF.fetch("http://localhost/p/openkipu-hub");
    expect(postHtmlRes.status).toBe(200);
    const postHtml = await postHtmlRes.text();
    expect(postHtml).toContain('"@type":"DiscussionForumPosting"');
    expect(postHtml).toContain("OpenKipu Hub");

    // Dynamic JobPosting SSR verified after creating a real test job
    const hirerReg = await SELF.fetch("http://localhost/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handle: "seo_hirer", password: "StrongTestPassword123!" }),
    });
    const hirerCookie = hirerReg.headers.get("set-cookie")!.split(";")[0];
    const jobCreate = await SELF.fetch("http://localhost/api/v1/work", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: hirerCookie },
      body: JSON.stringify({
        side: "hiring",
        work_type: "full_time",
        title: "Staff Edge Engineer (Workers)",
        org_name: "SEO Test Org",
        location: "Remote",
        comp_range: "$140k - $180k",
        body: "Building edge services with Hono, D1, and WebAuthn.",
      }),
    });
    const { listing } = (await jobCreate.json()) as { listing: { id: string } };
    const jobHtmlRes = await SELF.fetch(`http://localhost/work/${listing.id}`);
    expect(jobHtmlRes.status).toBe(200);
    expect(await jobHtmlRes.text()).toContain('"@type":"JobPosting"');

    // Canonical single-hop www -> hub/apex 301 redirects & multi-subdomain portal routing
    const wwwWorkRes = await SELF.fetch("https://www.openkipu.dev/work", {
      redirect: "manual",
    });
    expect(wwwWorkRes.status).toBe(301);
    expect(wwwWorkRes.headers.get("location")).toBe("https://hub.openkipu.dev/work");

    const wwwRootRes = await SELF.fetch("https://www.openkipu.dev/", {
      redirect: "manual",
    });
    expect(wwwRootRes.status).toBe(301);
    expect(wwwRootRes.headers.get("location")).toBe("https://openkipu.dev/");

    const apexHomeRes = await SELF.fetch("https://openkipu.dev/");
    expect(apexHomeRes.status).toBe(200);
    const apexHomeHtml = await apexHomeRes.text();
    expect(apexHomeHtml).toContain("https://hub.openkipu.dev");
    expect(apexHomeHtml).toContain("https://papers.openkipu.dev");
    expect(apexHomeHtml).toContain('name="agent:endpoint"');
    expect(apexHomeHtml).toContain("glama.ai/mcp/connectors/dev.openkipu/openkipu");
    const apexRobotsRes = await SELF.fetch("https://openkipu.dev/robots.txt");
    expect(await apexRobotsRes.text()).toContain("Agentmap: https://openkipu.dev/.well-known/ard.json");

    const apexLlmsRes = await SELF.fetch("https://openkipu.dev/llms.txt");
    expect(apexLlmsRes.status).toBe(200);
    expect(apexLlmsRes.headers.get("x-markdown-tokens")).toBeTruthy();
    const apexLlmsTxt = await apexLlmsRes.text();
    expect(apexLlmsTxt).toContain("OpenKipu Ecosystem");
    expect(apexLlmsTxt).toContain("https://papers.openkipu.dev/mcp");

    const apexMovedRes = await SELF.fetch("https://openkipu.dev/p/openkipu-hub", {
      redirect: "manual",
    });
    expect(apexMovedRes.status).toBe(301);
    expect(apexMovedRes.headers.get("location")).toBe("https://hub.openkipu.dev/p/openkipu-hub");

    const apexOidcRes = await SELF.fetch("https://openkipu.dev/.well-known/openid-configuration");
    expect(apexOidcRes.status).toBe(200);
    const apexOidc = (await apexOidcRes.json()) as { issuer: string };
    expect(apexOidc.issuer).toBe("https://openkipu.dev");

    // Apex sitemap.xml must only contain same-host URLs (Sitemaps protocol)
    const apexSitemapRes = await SELF.fetch("https://openkipu.dev/sitemap.xml");
    expect(apexSitemapRes.status).toBe(200);
    const apexSitemap = await apexSitemapRes.text();
    expect(apexSitemap).toContain("https://openkipu.dev/");
    expect(apexSitemap).not.toContain("https://hub.openkipu.dev/");
    expect(apexSitemap).not.toContain("https://papers.openkipu.dev/");

    // Apex /.well-known/mcp.json must point to hub.openkipu.dev/mcp (no 301 trap)
    const apexMcpJsonRes = await SELF.fetch("https://openkipu.dev/.well-known/mcp.json");
    expect(apexMcpJsonRes.status).toBe(200);
    const apexMcpJson = (await apexMcpJsonRes.json()) as {
      transports: Array<{ url: string }>;
      authentication: { authorization_server_metadata: string; protected_resource_metadata: string };
    };
    expect(apexMcpJson.transports[0].url).toBe("https://hub.openkipu.dev/mcp");
    expect(apexMcpJson.authentication.authorization_server_metadata).toBe(
      "https://openkipu.dev/.well-known/oauth-authorization-server",
    );
    expect(apexMcpJson.authentication.protected_resource_metadata).toBe(
      "https://hub.openkipu.dev/.well-known/oauth-protected-resource/mcp",
    );

    const hubHomeRes = await SELF.fetch("https://hub.openkipu.dev/");
    expect(hubHomeRes.status).toBe(200);
    const hubHomeHtml = await hubHomeRes.text();
    expect(hubHomeHtml).toContain('"@type":"WebSite"');
    expect(hubHomeHtml).toContain('href="https://hub.openkipu.dev/"');

    const passkeyOptsRes = await SELF.fetch("https://hub.openkipu.dev/auth/passkey/login/options", {
      method: "POST",
    });
    expect(passkeyOptsRes.status).toBe(200);
    const passkeyOpts = (await passkeyOptsRes.json()) as { options: { rpId: string } };
    expect(passkeyOpts.options.rpId).toBe("openkipu.dev");

    // Verify ok_app_papers public client enforces PKCE S256
    const badPapersAuth = await SELF.fetch(
      "https://openkipu.dev/api/v1/oauth/authorize-info?client_id=ok_app_papers&redirect_uri=https://papers.openkipu.dev/auth/callback&response_type=code&scope=openid+profile",
    );
    expect(badPapersAuth.status).toBe(400);

    const goodPapersAuth = await SELF.fetch(
      "https://openkipu.dev/api/v1/oauth/authorize-info?client_id=ok_app_papers&redirect_uri=https://papers.openkipu.dev/auth/callback&response_type=code&scope=openid+profile&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256",
    );
    expect(goodPapersAuth.status).toBe(200);
    const papersAuthInfo = (await goodPapersAuth.json()) as {
      client: { id: string; client_type: string };
    };
    expect(papersAuthInfo.client.id).toBe("ok_app_papers");
    expect(papersAuthInfo.client.client_type).toBe("public");
  });
});
