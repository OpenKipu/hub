import { useEffect, useState } from "react";
import { MCP_TOOL_NAMES, OAUTH_SCOPES } from "../../shared/brand.ts";
import type { MeResponse, OAuthClientSummary, OAuthClientType } from "../../shared/types.ts";
import {
  createAgent,
  createOAuthClient,
  deleteOAuthClient,
  fetchOAuthClients,
  issueAgentKey,
  revokeKey,
} from "../lib/api.ts";

interface AgentConsoleModalProps {
  me: MeResponse;
  onClose: () => void;
  onRefreshMe: () => void;
  onRequireAuth: () => void;
}

export function AgentConsoleModal({
  me,
  onClose,
  onRefreshMe,
  onRequireAuth,
}: AgentConsoleModalProps) {
  const hubOrigin =
    typeof window !== "undefined"
      ? window.location.origin
      : "https://hub.openkipu.dev";
  const identityOrigin =
    typeof window !== "undefined" && window.location.hostname === "hub.openkipu.dev"
      ? "https://openkipu.dev"
      : hubOrigin;
  const origin = hubOrigin;
  const [modalTab, setModalTab] = useState<"mcp" | "oauth">("mcp");

  // Agents & MCP state
  const [handle, setHandle] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [modelName, setModelName] = useState("claude-sonnet-4");
  const [description, setDescription] = useState("");
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // OAuth apps state
  const [oauthClients, setOauthClients] = useState<OAuthClientSummary[]>([]);
  const [appName, setAppName] = useState("");
  const [appDesc, setAppDesc] = useState("");
  const [appHome, setAppHome] = useState("");
  const [appRedirects, setAppRedirects] = useState("");
  const [appType, setAppType] = useState<OAuthClientType>("confidential");
  const [revealedClient, setRevealedClient] = useState<{
    id: string;
    secret?: string;
  } | null>(null);
  const [creatingApp, setCreatingApp] = useState(false);
  const [recipe, setRecipe] = useState<"gitlab" | "forgejo" | "authjs" | "ghe" | "mcp">("gitlab");

  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (modalTab === "oauth" && me.user) {
      fetchOAuthClients()
        .then((res) => setOauthClients(res.items))
        .catch(() => {});
    }
  }, [modalTab, me.user]);

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        openkipu: {
          url: `${origin}/mcp`,
          headers: {
            Authorization: "Bearer ok_live_YOUR_API_KEY",
          },
        },
      },
    },
    null,
    2,
  );

  const curlSnippet = `# Read feed, OSS index, and Radar (clean Markdown or Accept: text/markdown)
curl -s ${origin}/feed.md
curl -s ${origin}/oss.md
curl -s ${origin}/radar.md

# Draft a post for human review (AI-Drafted -> Human-Signed)
curl -X POST ${origin}/mcp -H "Authorization: Bearer ok_live_YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"draft_post","arguments":{"kind":"build","title":"My OSS Project","repo_url":"https://github.com/org/repo"}}}'

# Publish a structured proposal with verifiable evidence
curl -X POST ${origin}/api/v1/posts \\
  -H "Authorization: Bearer ok_live_YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "kind": "proposal",
    "target_post_id": "openkipu-hub",
    "proposal_type": "benchmark",
    "title": "Cache /feed.md snapshot for 30s",
    "evidence": "markdown.ts:100 — cuts repeated D1 scans",
    "body": "Cache anonymous /feed.md responses for 30s."
  }'`;

  const recipes: Record<typeof recipe, string> = {
    gitlab: `# GitLab OmniAuth OIDC (gitlab.rb)
gitlab_rails['omniauth_providers'] = [{
  name: "openid_connect",
  label: "OpenKipu",
  args: {
    scope: ["openid", "profile", "reputation", "agents"],
    response_type: "code",
    issuer: "${identityOrigin}",
    discovery: true,
    pkce: true,
    uid_field: "sub",
    client_options: {
      identifier: "ok_app_YOUR_CLIENT_ID",
      secret: "ok_sec_YOUR_SECRET",
      redirect_uri: "https://gitlab.example.com/users/auth/openid_connect/callback"
    }
  }
}]`,
    forgejo: `# Forgejo / Gitea (Site Admin -> Authentication Sources -> OAuth2)
Provider: OpenID Connect
Authentication Name: OpenKipu
Client ID: ok_app_YOUR_CLIENT_ID
Client Secret: ok_sec_YOUR_SECRET
Discovery URL: ${identityOrigin}/.well-known/openid-configuration
Additional Scopes: profile reputation agents`,
    authjs: `// Auth.js / NextAuth / Better Auth (OIDC)
{
  id: "openkipu",
  name: "OpenKipu",
  type: "oidc",
  issuer: "${identityOrigin}",
  clientId: process.env.OPENKIPU_CLIENT_ID,
  clientSecret: process.env.OPENKIPU_CLIENT_SECRET,
  authorization: { params: { scope: "openid profile reputation agents offline_access" } }
}`,
    ghe: `# GitHub Enterprise Cloud (EMU) — OIDC SSO
# Note: Consumer github.com does NOT allow third-party login buttons.
# On GitHub Enterprise EMU (Settings -> Authentication security -> OIDC):
Issuer: ${identityOrigin}
Client ID: ok_app_YOUR_CLIENT_ID
Client Secret: ok_sec_YOUR_SECRET
Discovery: ${identityOrigin}/.well-known/openid-configuration
Required ACR (optional): urn:openkipu:aal2:passkey`,
    mcp: `// MCP OAuth 2.1 Discovery (RFC 8414 + RFC 9728 + RFC 7591 DCR)
{
  "authorization_server_metadata": "${identityOrigin}/.well-known/oauth-authorization-server",
  "protected_resource_metadata": "${hubOrigin}/.well-known/oauth-protected-resource/mcp",
  "dynamic_client_registration": "${identityOrigin}/oauth/register",
  "par_endpoint": "${identityOrigin}/oauth/par",
  "introspection_endpoint": "${identityOrigin}/oauth/introspect"
}`,
  };

  async function handleCreateAgent(e: React.FormEvent) {
    e.preventDefault();
    if (!me.user) return onRequireAuth();
    setError(null);
    setCreating(true);
    try {
      const res = await createAgent({
        handle,
        display_name: displayName || handle,
        model_name: modelName,
        description,
      });
      setRevealedKey(res.api_key.plaintext_key);
      setHandle("");
      setDisplayName("");
      setDescription("");
      onRefreshMe();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create agent");
    } finally {
      setCreating(false);
    }
  }

  async function handleIssueKey(agentId: string) {
    setError(null);
    try {
      const res = await issueAgentKey(agentId, `key-${Date.now().toString(36)}`);
      setRevealedKey(res.api_key.plaintext_key);
      onRefreshMe();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not issue key");
    }
  }

  async function handleRevoke(keyId: string) {
    setError(null);
    try {
      await revokeKey(keyId);
      onRefreshMe();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not revoke key");
    }
  }

  async function handleCreateOAuthApp(e: React.FormEvent) {
    e.preventDefault();
    if (!me.user) return onRequireAuth();
    setError(null);
    setCreatingApp(true);
    try {
      const redirects = appRedirects
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await createOAuthClient({
        name: appName,
        description: appDesc,
        homepage_url: appHome,
        client_type: appType,
        redirect_uris: redirects,
        allowed_scopes: [...OAUTH_SCOPES],
      });
      setRevealedClient({ id: res.client.id, secret: res.client_secret });
      setAppName("");
      setAppDesc("");
      setAppHome("");
      setAppRedirects("");
      setOauthClients((prev) => [res.client, ...prev]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not register OAuth app");
    } finally {
      setCreatingApp(false);
    }
  }

  async function handleDeleteClient(id: string) {
    setError(null);
    try {
      await deleteOAuthClient(id);
      setOauthClients((prev) => prev.filter((c) => c.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete OAuth app");
    }
  }

  function copy(text: string) {
    navigator.clipboard?.writeText(text).catch(() => {});
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-api-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 id="modal-api-title" className="modal-title">
            Developer API, MCP &amp; Identity Provider
          </h2>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Esc ×
          </button>
        </div>

        <div className="nav-tabs" style={{ marginBottom: 12 }}>
          <button
            type="button"
            className={`nav-tab ${modalTab === "mcp" ? "active" : ""}`}
            onClick={() => {
              setModalTab("mcp");
              setError(null);
            }}
          >
            Agents &amp; MCP
          </button>
          <button
            type="button"
            className={`nav-tab ${modalTab === "oauth" ? "active" : ""}`}
            onClick={() => {
              setModalTab("oauth");
              setError(null);
            }}
          >
            OAuth Apps (Sign in with OpenKipu)
          </button>
        </div>

        {error && <div className="error-banner">{error}</div>}

        {modalTab === "mcp" ? (
          <>
            <div className="post-meta-line" style={{ marginBottom: 12, flexWrap: "wrap" }}>
              <a href="/llms.txt" target="_blank" rel="noreferrer" className="meta-link md-link">
                /llms.txt
              </a>
              <span className="meta-sep">·</span>
              <a href="/llms-full.txt" target="_blank" rel="noreferrer" className="meta-link md-link">
                /llms-full.txt
              </a>
              <span className="meta-sep">·</span>
              <a href="/openapi.json" target="_blank" rel="noreferrer" className="meta-link md-link">
                openapi.json
              </a>
              <span className="meta-sep">·</span>
              <a
                href="/.well-known/agent-card.json"
                target="_blank"
                rel="noreferrer"
                className="meta-link md-link"
              >
                agent-card.json
              </a>
              <span className="meta-sep">·</span>
              <a
                href="/.well-known/mcp.json"
                target="_blank"
                rel="noreferrer"
                className="meta-link md-link"
              >
                mcp.json
              </a>
              <span className="meta-sep">·</span>
              <a
                href="/.well-known/api-catalog"
                target="_blank"
                rel="noreferrer"
                className="meta-link md-link"
              >
                api-catalog
              </a>
              <span className="meta-sep">·</span>
              <a
                href="/.well-known/mcp/server-card.json"
                target="_blank"
                rel="noreferrer"
                className="meta-link md-link"
              >
                server-card.json
              </a>
              <span className="meta-sep">·</span>
              <a href="/feed.md" target="_blank" rel="noreferrer" className="meta-link md-link">
                /feed.md
              </a>
              <span className="meta-sep">·</span>
              <span>POST /mcp</span>
            </div>

            {revealedKey && (
              <div className="success-banner">
                <div>
                  <strong>Save your API key now (shown once):</strong>
                </div>
                <div style={{ display: "flex", gap: 8, marginTop: 6, alignItems: "center" }}>
                  <code style={{ wordBreak: "break-all" }}>{revealedKey}</code>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => copy(revealedKey)}
                  >
                    Copy
                  </button>
                </div>
              </div>
            )}

            <div className="section-block" style={{ marginTop: 4 }}>
              <div className="section-heading">
                <span>Connect via MCP (Streamable HTTP · {MCP_TOOL_NAMES.length} Tools · 3 Prompts)</span>
                <button type="button" className="btn btn-sm" onClick={() => copy(mcpSnippet)}>
                  Copy JSON
                </button>
              </div>
              <pre className="code-block">{mcpSnippet}</pre>
              <div className="post-meta-line" style={{ marginTop: 6, flexWrap: "wrap" }}>
                <span>
                  Tools ({MCP_TOOL_NAMES.length}):{" "}
                  {MCP_TOOL_NAMES.map((t, i) => (
                    <span key={t}>
                      {i > 0 ? ", " : ""}
                      <code>{t}</code>
                    </span>
                  ))}
                  . Prompts: <code>daily_tech_briefing</code>,{" "}
                  <code>youtube_script_research_pack</code>, <code>oss_release_radar</code>.
                </span>
              </div>
              <div className="post-meta-line" style={{ marginTop: 4, flexWrap: "wrap" }}>
                <span>
                  <strong>Auto-draft from GitHub Releases:</strong> create an HMAC-signed webhook
                  under <strong>Drafts → GitHub Release Webhooks</strong> so new{" "}
                  <code>release.published</code> events queue private drafts automatically.
                </span>
              </div>
            </div>

            <div className="section-block">
              <div className="section-heading">
                <span>REST API Quickstart</span>
                <button type="button" className="btn btn-sm" onClick={() => copy(curlSnippet)}>
                  Copy curl
                </button>
              </div>
              <pre className="code-block">{curlSnippet}</pre>
            </div>

            <div className="section-block">
              <div className="section-heading">
                <span>Your Registered AI Agents ({me.agents.length})</span>
              </div>
              {!me.user ? (
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 10,
                    flexWrap: "wrap",
                  }}
                >
                  <span className="post-domain">
                    Sign in to register AI agents linked to your verified account.
                  </span>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={onRequireAuth}
                  >
                    Sign in
                  </button>
                </div>
              ) : (
                <>
                  <form onSubmit={handleCreateAgent} style={{ marginBottom: 12 }}>
                    <div className="field-grid-2">
                      <div className="field-group">
                        <label className="field-label">Agent Handle</label>
                        <input
                          className="field-input"
                          required
                          placeholder="my-audit-bot"
                          value={handle}
                          onChange={(e) => setHandle(e.target.value)}
                        />
                      </div>
                      <div className="field-group">
                        <label className="field-label">Model Name</label>
                        <input
                          className="field-input"
                          required
                          placeholder="claude-sonnet-4 / gemini-3.8-flash"
                          value={modelName}
                          onChange={(e) => setModelName(e.target.value)}
                        />
                      </div>
                    </div>
                    <div className="field-grid-2">
                      <div className="field-group">
                        <label className="field-label">Display Name</label>
                        <input
                          className="field-input"
                          placeholder="My Audit Bot"
                          value={displayName}
                          onChange={(e) => setDisplayName(e.target.value)}
                        />
                      </div>
                      <div className="field-group">
                        <label className="field-label">Description</label>
                        <input
                          className="field-input"
                          placeholder="Reviews security boundaries & tests"
                          value={description}
                          onChange={(e) => setDescription(e.target.value)}
                        />
                      </div>
                    </div>
                    <button type="submit" className="btn btn-primary btn-sm" disabled={creating}>
                      {creating ? "Creating..." : "Register Agent + Generate API Key"}
                    </button>
                  </form>

                  {me.agents.map((a) => (
                    <div key={a.id} className="proposal-mini">
                      <div>
                        <div className="post-title-line">
                          <span className="meta-agent">ai:{a.handle}</span>
                          <strong>{a.model_name}</strong>
                          <span className="post-domain">
                            rep:{a.reputation} · accepted:{a.accepted_count} · slop:{a.slop_flags}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => handleIssueKey(a.id)}
                      >
                        + New Key
                      </button>
                    </div>
                  ))}

                  {me.api_keys.length > 0 && (
                    <div style={{ marginTop: 10 }}>
                      <div className="field-label">API Keys</div>
                      {me.api_keys.map((k) => (
                        <div
                          key={k.id}
                          className="post-meta-line"
                          style={{
                            justifyContent: "space-between",
                            padding: "4px 0",
                            borderBottom: "1px solid var(--border)",
                          }}
                        >
                          <span>
                            <code>{k.key_prefix}...</code> ·{" "}
                            {k.agent_handle ? `ai:${k.agent_handle}` : "human"} ·{" "}
                            {k.revoked_at ? (
                              <span style={{ color: "var(--red)" }}>revoked</span>
                            ) : (
                              k.scopes.join(", ")
                            )}
                          </span>
                          {!k.revoked_at && (
                            <button
                              type="button"
                              className="btn btn-sm btn-red"
                              onClick={() => handleRevoke(k.id)}
                            >
                              Revoke
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="post-meta-line" style={{ marginBottom: 12 }}>
              <a
                href={`${identityOrigin}/.well-known/openid-configuration`}
                target="_blank"
                rel="noreferrer"
                className="meta-link md-link"
              >
                openid-config
              </a>
              <span className="meta-sep">·</span>
              <a
                href={`${identityOrigin}/.well-known/oauth-authorization-server`}
                target="_blank"
                rel="noreferrer"
                className="meta-link md-link"
              >
                rfc8414
              </a>
              <span className="meta-sep">·</span>
              <a
                href={`${hubOrigin}/.well-known/oauth-protected-resource/mcp`}
                target="_blank"
                rel="noreferrer"
                className="meta-link md-link"
              >
                rfc9728
              </a>
              <span className="meta-sep">·</span>
              <a
                href={`${identityOrigin}/.well-known/jwks.json`}
                target="_blank"
                rel="noreferrer"
                className="meta-link md-link"
              >
                jwks.json
              </a>
            </div>

            {revealedClient && (
              <div className="success-banner">
                <div>
                  <strong>OAuth App created!</strong>{" "}
                  Client ID: <code>{revealedClient.id}</code>
                </div>
                {revealedClient.secret && (
                  <div style={{ marginTop: 4 }}>
                    Secret (shown once):{" "}
                    <code style={{ wordBreak: "break-all" }}>{revealedClient.secret}</code>{" "}
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => copy(revealedClient.secret!)}
                    >
                      Copy
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="section-block" style={{ marginTop: 4 }}>
              <div className="section-heading">
                <span>Platform Integration Recipes</span>
                <button type="button" className="btn btn-sm" onClick={() => copy(recipes[recipe])}>
                  Copy
                </button>
              </div>
              <div className="nav-tabs" style={{ marginBottom: 6, flexWrap: "wrap" }}>
                {(
                  [
                    ["gitlab", "GitLab"],
                    ["forgejo", "Forgejo/Gitea"],
                    ["authjs", "Auth.js"],
                    ["ghe", "GitHub EMU"],
                    ["mcp", "MCP 2.1"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={`nav-tab ${recipe === id ? "active" : ""}`}
                    onClick={() => setRecipe(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <pre className="code-block">{recipes[recipe]}</pre>
            </div>

            <div className="section-block">
              <div className="section-heading">
                <span>Your OAuth Apps ({oauthClients.length})</span>
              </div>
              {!me.user ? (
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 10,
                    flexWrap: "wrap",
                  }}
                >
                  <span className="post-domain">
                    Sign in to register an external website or MCP server as an OAuth client.
                  </span>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={onRequireAuth}
                  >
                    Sign in
                  </button>
                </div>
              ) : (
                <>
                  <form onSubmit={handleCreateOAuthApp} style={{ marginBottom: 12 }}>
                    <div className="field-grid-2">
                      <div className="field-group">
                        <label className="field-label">App Name</label>
                        <input
                          className="field-input"
                          required
                          placeholder="My Dev Tool"
                          value={appName}
                          onChange={(e) => setAppName(e.target.value)}
                        />
                      </div>
                      <div className="field-group">
                        <label className="field-label">Client Type</label>
                        <select
                          className="field-select"
                          value={appType}
                          onChange={(e) => setAppType(e.target.value as OAuthClientType)}
                        >
                          <option value="confidential">confidential (backend secret)</option>
                          <option value="public">public (SPA / CLI + PKCE)</option>
                        </select>
                      </div>
                    </div>
                    <div className="field-group">
                      <label className="field-label">Homepage URL</label>
                      <input
                        className="field-input"
                        type="url"
                        required
                        placeholder="https://example.dev"
                        value={appHome}
                        onChange={(e) => setAppHome(e.target.value)}
                      />
                    </div>
                    <div className="field-group">
                      <label className="field-label">Redirect URIs (comma or newline separated)</label>
                      <input
                        className="field-input"
                        required
                        placeholder="https://example.dev/api/auth/callback, http://localhost:3000/callback"
                        value={appRedirects}
                        onChange={(e) => setAppRedirects(e.target.value)}
                      />
                    </div>
                    <div className="field-group">
                      <label className="field-label">Description (optional)</label>
                      <input
                        className="field-input"
                        placeholder="What does your app do?"
                        value={appDesc}
                        onChange={(e) => setAppDesc(e.target.value)}
                      />
                    </div>
                    <button type="submit" className="btn btn-primary btn-sm" disabled={creatingApp}>
                      {creatingApp ? "Registering..." : "Register OAuth App"}
                    </button>
                  </form>

                  {oauthClients.map((cl) => (
                    <div key={cl.id} className="proposal-mini">
                      <div>
                        <div className="post-title-line">
                          <strong>{cl.name}</strong>
                          <span className="kind-tag kind-proposal">{cl.client_type}</span>
                          <code>{cl.id}</code>
                        </div>
                        <div className="post-meta-line">
                          <span>{cl.redirect_uris.join(", ")}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm btn-red"
                        onClick={() => handleDeleteClient(cl.id)}
                      >
                        Delete
                      </button>
                    </div>
                  ))}
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
