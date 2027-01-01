import { useEffect, useState } from "react";
import { APP_SHORT_MARK } from "../../shared/brand.ts";
import type { OAuthUserInfo } from "../../shared/types.ts";

interface OAuthDemoViewProps {
  onBack: () => void;
}

const STORAGE_KEY = "oh_oauth_demo_pkce";

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecodeBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/").padEnd(
    Math.ceil(input.length / 4) * 4,
    "=",
  );
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function sha256Base64Url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return base64UrlEncode(new Uint8Array(digest));
}

async function verifyIdTokenWithJwks(idToken: string): Promise<{
  verified: boolean;
  claims: Record<string, unknown>;
  kid?: string;
}> {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new Error("Malformed JWT");
  const header = JSON.parse(new TextDecoder().decode(base64UrlDecodeBytes(parts[0]))) as {
    alg?: string;
    kid?: string;
  };
  if (header.alg !== "ES256") {
    throw new Error(`Unexpected JWT alg: ${String(header.alg)}`);
  }
  const claims = JSON.parse(
    new TextDecoder().decode(base64UrlDecodeBytes(parts[1])),
  ) as Record<string, unknown>;
  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== "number" || claims.exp <= nowSec) {
    throw new Error("ID token expired or missing exp");
  }
  if (claims.iss !== window.location.origin) {
    throw new Error(`Unexpected ID token issuer: ${String(claims.iss)}`);
  }
  const aud = claims.aud;
  const audOk =
    aud === "oh_app_demo" || (Array.isArray(aud) && aud.includes("oh_app_demo"));
  if (!audOk) {
    throw new Error("ID token audience mismatch");
  }

  const jwksRes = await fetch("/.well-known/jwks.json");
  const jwks = (await jwksRes.json()) as {
    keys: Array<JsonWebKey & { kid?: string }>;
  };
  const jwk = jwks.keys.find((k) => k.kid === header.kid) ?? jwks.keys[0];
  if (!jwk) throw new Error("No public key found in JWKS");

  const pubKey = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );

  const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const sigBytes = base64UrlDecodeBytes(parts[2]);
  const verified = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    pubKey,
    sigBytes as BufferSource,
    signingInput,
  );
  return { verified, claims, kid: header.kid };
}

export function OAuthDemoView({ onBack }: OAuthDemoViewProps) {
  const [status, setStatus] = useState<string>("idle");
  const [error, setError] = useState<string | null>(null);
  const [userInfo, setUserInfo] = useState<OAuthUserInfo | null>(null);
  const [jwtVerified, setJwtVerified] = useState<boolean | null>(null);
  const [jwtClaims, setJwtClaims] = useState<Record<string, unknown> | null>(null);
  const [jwtKid, setJwtKid] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState<string | null>(null);
  const [rotationCount, setRotationCount] = useState(0);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    const oauthErr = params.get("error");
    const returnedState = params.get("state");

    if (oauthErr) {
      setError(`Authorization denied: ${oauthErr}`);
      return;
    }
    if (!code) return;

    const rawSaved = sessionStorage.getItem(STORAGE_KEY);
    if (!rawSaved) {
      setError("Missing PKCE verifier in sessionStorage. Start the flow again.");
      return;
    }
    let saved: { verifier: string; state: string; nonce: string };
    try {
      saved = JSON.parse(rawSaved) as {
        verifier: string;
        state: string;
        nonce: string;
      };
    } catch {
      sessionStorage.removeItem(STORAGE_KEY);
      setError("Corrupt PKCE session state. Start the flow again.");
      return;
    }
    sessionStorage.removeItem(STORAGE_KEY);

    if (returnedState !== saved.state) {
      setError("State mismatch — aborting for CSRF protection.");
      return;
    }

    (async () => {
      setStatus("exchanging");
      try {
        const tokenRes = await fetch("/oauth/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            client_id: "oh_app_demo",
            redirect_uri: `${window.location.origin}/oauth/demo`,
            code,
            code_verifier: saved.verifier,
          }),
        });
        const tokenJson = (await tokenRes.json()) as {
          access_token?: string;
          refresh_token?: string;
          id_token?: string;
          error?: string;
          error_description?: string;
        };
        if (!tokenRes.ok || !tokenJson.access_token) {
          throw new Error(tokenJson.error_description || tokenJson.error || "Token exchange failed");
        }
        if (tokenJson.refresh_token) setRefreshToken(tokenJson.refresh_token);

        if (tokenJson.id_token) {
          const check = await verifyIdTokenWithJwks(tokenJson.id_token);
          if (check.claims.nonce !== saved.nonce) {
            throw new Error("ID token nonce mismatch or missing");
          }
          setJwtVerified(check.verified);
          setJwtClaims(check.claims);
          setJwtKid(check.kid ?? null);
        }

        const uiRes = await fetch("/oauth/userinfo", {
          headers: { Authorization: `Bearer ${tokenJson.access_token}` },
        });
        const uiJson = (await uiRes.json()) as OAuthUserInfo;
        if (!uiRes.ok) throw new Error("Failed to fetch /oauth/userinfo");
        setUserInfo(uiJson);
        setStatus("done");

        // Clean query params from URL bar
        window.history.replaceState({}, "", "/oauth/demo");
      } catch (err) {
        setError(err instanceof Error ? err.message : "OAuth demo failed");
        setStatus("idle");
      }
    })();
  }, []);

  async function startFlow() {
    setError(null);
    const verifierBytes = new Uint8Array(32);
    crypto.getRandomValues(verifierBytes);
    const verifier = base64UrlEncode(verifierBytes);
    const challenge = await sha256Base64Url(verifier);
    const state = base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));
    const nonce = base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));

    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ verifier, state, nonce }));

    const qs = new URLSearchParams({
      response_type: "code",
      client_id: "oh_app_demo",
      redirect_uri: `${window.location.origin}/oauth/demo`,
      scope: "openid profile reputation agents offline_access",
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    window.location.assign(`/oauth/authorize?${qs.toString()}`);
  }

  async function testRefreshRotation() {
    if (!refreshToken) return;
    setError(null);
    try {
      const res = await fetch("/oauth/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: "oh_app_demo",
          refresh_token: refreshToken,
        }),
      });
      const data = (await res.json()) as {
        access_token?: string;
        refresh_token?: string;
        id_token?: string;
        error_description?: string;
      };
      if (!res.ok || !data.refresh_token) {
        throw new Error(data.error_description || "Refresh rotation failed");
      }
      setRefreshToken(data.refresh_token);
      setRotationCount((n) => n + 1);
      if (data.id_token) {
        const check = await verifyIdTokenWithJwks(data.id_token);
        setJwtVerified(check.verified);
        setJwtClaims(check.claims);
        setJwtKid(check.kid ?? null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Refresh failed");
    }
  }

  return (
    <div className="oauth-center">
      <div className="detail-card oauth-card">
        <button type="button" className="detail-back" onClick={onBack}>
          ← Back to OpenKipu Hub
        </button>

        <div className="post-title-line" style={{ marginBottom: 6 }}>
          <span className="brand-mark">{APP_SHORT_MARK}</span>
          <span className="kind-tag kind-proposal">OAuth 2.1 + OIDC PKCE Demo</span>
        </div>

        <h1 className="detail-title" style={{ marginTop: 0 }}>
          Sign in with OpenKipu (External Site Playground)
        </h1>
        <p style={{ color: "var(--text-dim)", fontSize: 13 }}>
          Simulates any third-party website authenticating developers using OpenKipu&apos;s
          OIDC Provider (<code>Authorization Code + PKCE S256</code>) and verifying the
          signed <code>ES256</code> ID token directly against <code>/.well-known/jwks.json</code>.
        </p>

        {error && <div className="error-banner">{error}</div>}

        <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn btn-primary"
            onClick={startFlow}
            disabled={status === "exchanging"}
          >
            {status === "exchanging"
              ? "Exchanging token..."
              : "Sign in with OpenKipu →"}
          </button>
          <a
            href="/.well-known/openid-configuration"
            target="_blank"
            rel="noreferrer"
            className="btn"
          >
            openid-configuration
          </a>
          <a href="/.well-known/jwks.json" target="_blank" rel="noreferrer" className="btn">
            jwks.json
          </a>
        </div>

        {jwtVerified !== null && (
          <div className={jwtVerified ? "success-banner" : "error-banner"} style={{ marginTop: 14 }}>
            {jwtVerified
              ? `✓ ES256 ID Token verified via /.well-known/jwks.json (kid: ${jwtKid ?? "active"}, acr: ${String(jwtClaims?.acr ?? "—")})`
              : "✗ ID Token signature verification FAILED"}
          </div>
        )}

        {refreshToken && (
          <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10, flexWrap: "wrap" }}>
            <button type="button" className="btn btn-sm btn-green" onClick={testRefreshRotation}>
              Test Refresh Token Rotation ({rotationCount})
            </button>
            <span className="post-domain">
              Reusing an old rotated token automatically revokes the whole family.
            </span>
          </div>
        )}

        {userInfo && (
          <div className="section-block">
            <div className="section-heading">
              <span>/oauth/userinfo response</span>
            </div>
            <pre className="code-block">{JSON.stringify(userInfo, null, 2)}</pre>
          </div>
        )}

        {jwtClaims && (
          <div className="section-block">
            <div className="section-heading">
              <span>Verified ID Token Claims (ES256 JWT)</span>
            </div>
            <pre className="code-block">{JSON.stringify(jwtClaims, null, 2)}</pre>
          </div>
        )}
      </div>
    </div>
  );
}
