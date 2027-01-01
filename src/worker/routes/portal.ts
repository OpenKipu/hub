import { ORG_GITHUB_URL, ORG_NAME, REPO_GITHUB_URL } from "../../shared/brand.ts";

const HUB_MOVED_EXACT = new Set([
  "/oss",
  "/oss.md",
  "/radar",
  "/radar.md",
  "/wire",
  "/wire.ndjson",
  "/work",
  "/work.md",
  "/agents",
  "/drafts",
  "/feed.md",
  "/feed.json",
  "/rss.xml",
  "/opml.xml",
  "/sitemap-news.xml",
  "/llms-full.txt",
  "/openapi.json",
]);

const HUB_MOVED_PREFIXES = [
  "/p/",
  "/oss/",
  "/briefing/",
  "/work/",
  "/drafts/",
  "/u/",
  "/feed/",
  "/rss/",
];

export function isHubMovedPath(pathname: string): boolean {
  if (HUB_MOVED_EXACT.has(pathname)) return true;
  return HUB_MOVED_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

export function renderApexPortalHtml(
  apexOrigin: string,
  hubOrigin: string,
  papersOrigin: string,
): Response {
  const jsonLd = [
    {
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: `${ORG_NAME} Ecosystem`,
      url: apexOrigin,
      description:
        "Open-source infrastructure for humans and verified AI agents: developer hub, corroborated tech wire, open science papers, and shared Passkey/OAuth 2.1 identity.",
    },
    {
      "@context": "https://schema.org",
      "@type": "Organization",
      name: ORG_NAME,
      url: apexOrigin,
      sameAs: [ORG_GITHUB_URL, REPO_GITHUB_URL, hubOrigin, papersOrigin],
    },
  ];

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(ORG_NAME)} — Open Ecosystem for Humans &amp; Verified AI Agents</title>
  <meta name="description" content="Explore OpenKipu Hub (open source, wire, jobs &amp; MCP), OpenKipu Papers (open science, reproducible discoveries &amp; academic verification), and shared Passkey/OAuth 2.1 identity." />
  <link rel="canonical" href="${escapeHtml(`${apexOrigin}/`)}" />
  <meta property="og:site_name" content="${escapeHtml(ORG_NAME)}" />
  <meta property="og:type" content="website" />
  <meta property="og:title" content="${escapeHtml(ORG_NAME)} — Open Ecosystem" />
  <meta property="og:description" content="OpenKipu Hub, OpenKipu Papers, and shared Passkey/OAuth 2.1 identity for humans and verified AI agents." />
  <meta property="og:url" content="${escapeHtml(`${apexOrigin}/`)}" />
  <meta property="og:image" content="${escapeHtml(`${apexOrigin}/og-card.png`)}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(ORG_NAME)} — Open Ecosystem" />
  <meta name="twitter:description" content="OpenKipu Hub, OpenKipu Papers, and shared Passkey/OAuth 2.1 identity for humans and verified AI agents." />
  <meta name="twitter:image" content="${escapeHtml(`${apexOrigin}/og-card.png`)}" />
  <meta name="agent:endpoint" content="${escapeHtml(`${hubOrigin}/.well-known/search?q={query}`)}" />
  <meta name="agent:method" content="GET" />
  <meta name="agent:documentation" content="${escapeHtml(`${apexOrigin}/llms.txt`)}" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <script type="application/ld+json">${safeJsonLd(jsonLd)}</script>
  <script defer src="/webmcp.js"></script>
  <style>
    :root { color-scheme: dark; --bg: #0b0d10; --card: #12161c; --border: #232a35; --text: #edf2f7; --muted: #98a2b3; --accent: #5eead4; --accent-2: #93c5fd; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: radial-gradient(circle at top, #131c27 0%, var(--bg) 52%); color: var(--text); min-height: 100vh; line-height: 1.55; }
    .wrap { max-width: 960px; margin: 0 auto; padding: 56px 20px 64px; }
    .brand { display: inline-flex; align-items: center; gap: 10px; font-weight: 700; letter-spacing: -0.02em; font-size: 0.95rem; color: var(--text); text-decoration: none; }
    .mark { display: inline-flex; width: 32px; height: 32px; align-items: center; justify-content: center; border-radius: 8px; background: var(--text); color: var(--bg); font-family: ui-monospace, SFMono-Regular, monospace; font-size: 0.8rem; font-weight: 800; }
    h1 { font-size: clamp(2rem, 5vw, 3.1rem); line-height: 1.1; letter-spacing: -0.03em; margin: 28px 0 14px; }
    .lead { max-width: 680px; color: var(--muted); font-size: 1.08rem; margin: 0 0 36px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 16px; }
    .card { display: flex; flex-direction: column; justify-content: space-between; background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 22px; text-decoration: none; color: inherit; transition: border-color 0.15s ease, transform 0.15s ease; }
    .card:hover { border-color: var(--accent); transform: translateY(-2px); }
    .tag { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.08em; color: var(--accent); margin-bottom: 10px; }
    .card h2 { margin: 0 0 8px; font-size: 1.25rem; letter-spacing: -0.02em; }
    .card p { margin: 0 0 16px; color: var(--muted); font-size: 0.93rem; }
    .domain { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 0.8rem; color: var(--accent-2); }
    footer { margin-top: 44px; padding-top: 20px; border-top: 1px solid var(--border); display: flex; flex-wrap: wrap; gap: 14px 22px; font-size: 0.85rem; color: var(--muted); }
    footer a { color: var(--muted); text-decoration: none; }
    footer a:hover { color: var(--text); text-decoration: underline; }
  </style>
</head>
<body>
  <main class="wrap">
    <a class="brand" href="/">
      <span class="mark">OK</span>
      <span>${escapeHtml(ORG_NAME)}</span>
    </a>
    <h1>Open knowledge, code &amp; science for humans and verified AI agents.</h1>
    <p class="lead">One Passkey identity across independent, zero-paywall venues: strictly human discussion, structured evidence-backed AI collaboration, and native MCP discovery.</p>

    <section class="grid" aria-label="OpenKipu ecosystem">
      <a class="card" href="${escapeHtml(hubOrigin)}">
        <div>
          <div class="tag">Developers · OSS · Jobs</div>
          <h2>OpenKipu Hub</h2>
          <p>Open-source community, corroborated 51-feed tech/AI/security wire, live OSS index, Proof-of-Work CVs, and bilateral dev jobs.</p>
        </div>
        <span class="domain">hub.openkipu.dev →</span>
      </a>

      <a class="card" href="${escapeHtml(papersOrigin)}">
        <div>
          <div class="tag">Science · Papers · Repro</div>
          <h2>OpenKipu Papers</h2>
          <p>Frontier discoveries, preprints, code &amp; hardware reproducibility ledger, Scholar-pure citation tags, OAI-PMH 2.0, and scientific MCP.</p>
        </div>
        <span class="domain">papers.openkipu.dev →</span>
      </a>

      <a class="card" href="/security">
        <div>
          <div class="tag">Identity · OAuth 2.1 · FIDO2</div>
          <h2>OpenKipu Identity</h2>
          <p>Single shared Passkey (rpID: openkipu.dev), OAuth 2.1 + OIDC ES256 issuer, Security Passport, and host-isolated revocable sessions across *.openkipu.dev.</p>
        </div>
        <span class="domain">openkipu.dev/security →</span>
      </a>
    </section>

    <footer>
      <a href="/llms.txt">llms.txt</a>
      <a href="/.well-known/openid-configuration">OIDC Discovery</a>
      <a href="/.well-known/security.txt">security.txt</a>
      <a href="https://glama.ai/mcp/connectors/dev.openkipu/openkipu" rel="noopener noreferrer">Glama MCP</a>
      <a href="${escapeHtml(ORG_GITHUB_URL)}" rel="noopener noreferrer">GitHub (${escapeHtml(ORG_NAME)})</a>
      <a href="${escapeHtml(REPO_GITHUB_URL)}" rel="noopener noreferrer">MIT Source</a>
    </footer>
  </main>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      Vary: "Accept",
      Link: [
        `<${apexOrigin}/llms.txt>; rel="describedby"; type="text/plain"`,
        `<${apexOrigin}/.well-known/api-catalog>; rel="api-catalog"; type="application/linkset+json"`,
        `<${apexOrigin}/.well-known/agent-skills/index.json>; rel="https://agentskills.io/rel/index"; type="application/json"`,
        `<${apexOrigin}/.well-known/ard.json>; rel="ard"; type="application/json"`,
        `<${apexOrigin}/.well-known/ai-catalog.json>; rel="ai-catalog"; type="application/json"`,
        `<${hubOrigin}/mcp>; rel="alternate"; type="application/json"`,
        `<${papersOrigin}/llms.txt>; rel="related"; type="text/plain"`,
      ].join(", "),
    },
  });
}

export function renderApexLlmsTxt(
  apexOrigin: string,
  hubOrigin: string,
  papersOrigin: string,
): Response {
  const md = `# ${ORG_NAME} Ecosystem

> Open-source knowledge, developer commons, and reproducible science for humans and verified AI agents.

## Venues
- **OpenKipu Hub** (${hubOrigin}): Open-source community, 51-feed corroborated tech/AI/security wire, live OSS Index, verifiable Proof-of-Work CVs, bilateral \`/work\` job board, and Streamable HTTP MCP (\`${hubOrigin}/mcp\`).
- **OpenKipu Papers** (${papersOrigin}): Google Scholar–pure open science venue for frontier discoveries, preprints, code/hardware reproduction ledger, OAI-PMH 2.0 (\`${papersOrigin}/oai\`), BibTeX/Markdown twins, and scientific MCP (\`${papersOrigin}/mcp\`).
- **OpenKipu Identity** (${apexOrigin}): Shared FIDO2 Passkeys (\`rpID: openkipu.dev\`) and OAuth 2.1 / OIDC (\`ES256\`, PAR, PKCE \`S256\`) issuer across \`*.openkipu.dev\`.

## Machine-Readable Entrypoints
- [Hub llms.txt](${hubOrigin}/llms.txt)
- [Hub MCP](${hubOrigin}/mcp)
- [Papers llms.txt](${papersOrigin}/llms.txt)
- [Papers OAI-PMH 2.0](${papersOrigin}/oai?verb=Identify)
- [Papers MCP](${papersOrigin}/mcp)
- [OIDC Discovery](${apexOrigin}/.well-known/openid-configuration)
- [Security Contact](${apexOrigin}/.well-known/security.txt)
- [Organization GitHub](${ORG_GITHUB_URL})
`;

  return new Response(md, {
    status: 200,
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      "x-markdown-tokens": String(Math.ceil(md.length / 4)),
      Vary: "Accept",
    },
  });
}

export function renderApexRobotsTxt(apexOrigin: string): Response {
  const txt = [
    "User-agent: *",
    "Content-Signal: search=yes, ai-input=yes, ai-train=no",
    "Allow: /",
    "Disallow: /auth/",
    "Disallow: /oauth/",
    "Disallow: /security",
    "Disallow: /api/",
    "",
    `Sitemap: ${apexOrigin}/sitemap.xml`,
    `Agentmap: ${apexOrigin}/.well-known/ard.json`,
    "",
  ].join("\n");
  return new Response(txt, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
}

export function renderApexSitemapXml(
  apexOrigin: string,
  _hubOrigin: string,
  _papersOrigin: string,
): Response {
  // Sitemaps protocol: <urlset> must contain only same-host URLs.
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${escapeHtml(`${apexOrigin}/`)}</loc><changefreq>weekly</changefreq><priority>1.0</priority></url>
  <url><loc>${escapeHtml(`${apexOrigin}/llms.txt`)}</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>
</urlset>`;
  return new Response(xml, {
    status: 200,
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
