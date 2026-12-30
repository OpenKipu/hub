import { useEffect, useState } from "react";
import type { OAuthAuthorizeInfo, UserProfile } from "../../shared/types.ts";
import {
  devLogin,
  fetchOAuthAuthorizeInfo,
  submitOAuthDecision,
} from "../lib/api.ts";

interface OAuthConsentViewProps {
  user: UserProfile | null;
  githubEnabled: boolean;
  onRefreshMe: () => Promise<void>;
  onCancelHome: () => void;
}

const SCOPE_LABELS: Record<string, string> = {
  openid: "Verify your unique OpenHack developer ID (ES256 ID token)",
  profile: "Read your handle, display name, and linked GitHub login",
  reputation: "Read your karma, OSS project count, and accepted proposals",
  agents: "Read the list of AI agents linked to your account",
};

export function OAuthConsentView({
  user,
  githubEnabled,
  onRefreshMe,
  onCancelHome,
}: OAuthConsentViewProps) {
  const [info, setInfo] = useState<OAuthAuthorizeInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [deciding, setDeciding] = useState(false);

  const [loginHandle, setLoginHandle] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);

  useEffect(() => {
    setLoading(true);
    setError(null);
    fetchOAuthAuthorizeInfo(window.location.search)
      .then((data) => setInfo(data))
      .catch((err) =>
        setError(err instanceof Error ? err.message : "Invalid authorization request"),
      )
      .finally(() => setLoading(false));
  }, [user]);

  async function handleInlineLogin(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoginBusy(true);
    try {
      await devLogin(loginHandle);
      await onRefreshMe();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed");
    } finally {
      setLoginBusy(false);
    }
  }

  async function handleDecision(decision: "approve" | "deny") {
    if (!info) return;
    setDeciding(true);
    setError(null);
    try {
      const params = new URLSearchParams(window.location.search);
      const res = await submitOAuthDecision({
        client_id: info.client.id,
        redirect_uri: info.redirect_uri,
        scope: params.get("scope") ?? info.scopes.join(" "),
        state: info.state,
        nonce: info.nonce,
        code_challenge: info.code_challenge,
        code_challenge_method: info.code_challenge_method,
        decision,
      });
      window.location.assign(res.redirect_to);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authorization failed");
      setDeciding(false);
    }
  }

  return (
    <div className="oauth-center">
      <div className="detail-card oauth-card">
        <div className="post-title-line" style={{ marginBottom: 8 }}>
          <span className="brand-mark">OH</span>
          <span className="kind-tag kind-build">Sign in with OpenHack</span>
        </div>

        {loading ? (
          <div className="empty-state" style={{ padding: 20 }}>
            Checking authorization request...
          </div>
        ) : error && !info ? (
          <div>
            <div className="error-banner">{error}</div>
            <button type="button" className="btn" onClick={onCancelHome}>
              ← Back to OpenHack
            </button>
          </div>
        ) : info ? (
          <>
            <h1 className="detail-title" style={{ marginTop: 4 }}>
              Authorize {info.client.name}
            </h1>
            {info.client.description && (
              <p style={{ color: "var(--text-dim)", fontSize: 13, margin: "6px 0" }}>
                {info.client.description}
              </p>
            )}
            <div className="oss-meta-grid" style={{ fontSize: 11 }}>
              <div>
                <strong>Client ID:</strong> <code>{info.client.id}</code>
              </div>
              <div>
                <strong>Type:</strong> {info.client.client_type}
              </div>
              <div>
                <strong>Redirect:</strong> <code>{info.redirect_uri}</code>
              </div>
            </div>

            {error && <div className="error-banner" style={{ marginTop: 10 }}>{error}</div>}

            <div className="section-block" style={{ marginTop: 14 }}>
              <div className="section-heading">
                <span>Requested Permissions</span>
              </div>
              <ul className="scope-list">
                {info.scopes.map((s) => (
                  <li key={s}>
                    <code className="kind-build">{s}</code> — {SCOPE_LABELS[s] ?? s}
                  </li>
                ))}
              </ul>
            </div>

            {!user ? (
              <div className="section-block">
                <div className="section-heading">
                  <span>Sign in first to continue</span>
                </div>
                {githubEnabled ? (
                  <a href="/auth/github" className="btn btn-primary">
                    Continue with GitHub
                  </a>
                ) : (
                  <form onSubmit={handleInlineLogin} style={{ display: "flex", gap: 8 }}>
                    <input
                      className="field-input"
                      required
                      placeholder="Enter handle (e.g. munay)"
                      value={loginHandle}
                      onChange={(e) => setLoginHandle(e.target.value)}
                    />
                    <button type="submit" className="btn btn-primary" disabled={loginBusy}>
                      {loginBusy ? "..." : "Sign in"}
                    </button>
                  </form>
                )}
              </div>
            ) : (
              <div className="section-block">
                <div className="post-meta-line" style={{ marginBottom: 12 }}>
                  Signed in as <span className="meta-human">@{user.handle}</span> ({user.karma} karma)
                </div>
                <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    className="btn"
                    disabled={deciding}
                    onClick={() => handleDecision("deny")}
                  >
                    Deny
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={deciding}
                    onClick={() => handleDecision("approve")}
                  >
                    {deciding ? "Authorizing..." : "Approve & Continue"}
                  </button>
                </div>
              </div>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}
