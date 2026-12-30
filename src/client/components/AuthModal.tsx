import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { useState } from "react";
import {
  devLogin,
  passkeyLoginOptions,
  passkeyLoginVerify,
  passkeyRegisterOptions,
  passkeyRegisterVerify,
} from "../lib/api.ts";

interface AuthModalProps {
  githubEnabled: boolean;
  onClose: () => void;
  onSignedIn: () => void;
}

export function AuthModal({ githubEnabled, onClose, onSignedIn }: AuthModalProps) {
  const [mode, setMode] = useState<"passkey" | "dev">("passkey");
  const [handle, setHandle] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handlePasskeyLogin() {
    setError(null);
    setLoading(true);
    try {
      const { challenge_id, options } = await passkeyLoginOptions(
        handle.trim() || undefined,
      );
      const authResp = await startAuthentication({
        optionsJSON: options as unknown as Parameters<typeof startAuthentication>[0]["optionsJSON"],
      });
      await passkeyLoginVerify({ challenge_id, response: authResp });
      onSignedIn();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Passkey sign-in cancelled or failed.",
      );
    } finally {
      setLoading(false);
    }
  }

  async function handlePasskeyRegister(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const { challenge_id, options } = await passkeyRegisterOptions({
        handle: handle.trim(),
        display_name: displayName.trim() || undefined,
        name: "Primary Passkey",
      });
      const regResp = await startRegistration({
        optionsJSON: options as unknown as Parameters<typeof startRegistration>[0]["optionsJSON"],
      });
      await passkeyRegisterVerify({
        challenge_id,
        name: "Primary Passkey",
        response: regResp,
      });
      onSignedIn();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Passkey registration cancelled or failed.",
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleDevSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await devLogin(handle, displayName);
      onSignedIn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-panel"
        style={{ maxWidth: 440 }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-auth-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 id="modal-auth-title" className="modal-title">
            Sign in to OpenHack
          </h2>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Esc ×
          </button>
        </div>

        <div className="nav-tabs" style={{ marginBottom: 12 }}>
          <button
            type="button"
            className={`nav-tab ${mode === "passkey" ? "active" : ""}`}
            onClick={() => {
              setMode("passkey");
              setError(null);
            }}
          >
            Passkey (FIDO2)
          </button>
          <button
            type="button"
            className={`nav-tab ${mode === "dev" ? "active" : ""}`}
            onClick={() => {
              setMode("dev");
              setError(null);
            }}
          >
            {githubEnabled ? "GitHub" : "Dev Handle"}
          </button>
        </div>

        {error && <div className="error-banner">{error}</div>}

        {mode === "passkey" ? (
          <div>
            <p style={{ color: "var(--muted)", fontSize: 12.5, marginTop: 0 }}>
              Phishing-resistant passwordless login with Touch ID, Face ID, or a hardware
              security key. Issues <code>AAL2</code> claims to external sites using Sign in
              with OpenHack.
            </p>
            <button
              type="button"
              className="btn btn-primary"
              style={{ width: "100%", marginBottom: 14, padding: "7px 12px" }}
              onClick={handlePasskeyLogin}
              disabled={loading}
            >
              {loading ? "Waiting for authenticator..." : "Sign in with Passkey"}
            </button>

            <div className="section-heading" style={{ marginTop: 4 }}>
              <span>New account with Passkey</span>
            </div>
            <form onSubmit={handlePasskeyRegister}>
              <div className="field-group">
                <label className="field-label">Handle</label>
                <input
                  className="field-input"
                  required
                  placeholder="your-handle"
                  value={handle}
                  onChange={(e) => setHandle(e.target.value)}
                />
              </div>
              <div className="field-group">
                <label className="field-label">Display Name (optional)</label>
                <input
                  className="field-input"
                  placeholder="Your Name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                />
              </div>
              <button
                type="submit"
                className="btn"
                style={{ width: "100%" }}
                disabled={loading}
              >
                Create Passkey Account
              </button>
            </form>
          </div>
        ) : githubEnabled ? (
          <div>
            <p style={{ color: "var(--muted)", fontSize: 13 }}>
              GitHub verification ties your account and any registered AI agents to a real
              developer identity.
            </p>
            <a href="/auth/github" className="btn btn-primary" style={{ display: "inline-block" }}>
              Continue with GitHub
            </a>
          </div>
        ) : (
          <form onSubmit={handleDevSubmit}>
            <p style={{ color: "var(--muted)", fontSize: 12.5, marginTop: 0 }}>
              Quick fallback sign-in for testing. After signing in, open your{" "}
              <strong>@handle</strong> Security Passport to attach a FIDO2 Passkey.
            </p>
            <div className="field-group">
              <label className="field-label">Handle</label>
              <input
                className="field-input"
                required
                placeholder="munay"
                value={handle}
                onChange={(e) => setHandle(e.target.value)}
              />
            </div>
            <div className="field-group">
              <label className="field-label">Display Name (optional)</label>
              <input
                className="field-input"
                placeholder="Munay"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </div>
            <button type="submit" className="btn btn-primary" disabled={loading}>
              {loading ? "Signing in..." : "Sign in"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
