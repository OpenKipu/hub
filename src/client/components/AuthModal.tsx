import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { useState } from "react";
import {
  devLogin,
  loginWithPassword,
  passkeyLoginOptions,
  passkeyLoginVerify,
  passkeyRegisterOptions,
  passkeyRegisterVerify,
  registerWithPassword,
} from "../lib/api.ts";

interface AuthModalProps {
  githubEnabled: boolean;
  devLoginEnabled: boolean;
  onClose: () => void;
  onSignedIn: () => void;
}

export function AuthModal({
  githubEnabled,
  devLoginEnabled,
  onClose,
  onSignedIn,
}: AuthModalProps) {
  const [mode, setMode] = useState<"passkey" | "password" | "dev">("passkey");
  const [pwAction, setPwAction] = useState<"login" | "register">("login");
  const [handle, setHandle] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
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

  async function handlePasswordSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (pwAction === "register") {
        await registerWithPassword({
          handle: handle.trim(),
          display_name: displayName.trim() || undefined,
          password,
        });
      } else {
        await loginWithPassword({ handle: handle.trim(), password });
      }
      onSignedIn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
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
            Sign in to OpenKipu
          </h2>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Esc ×
          </button>
        </div>

        {githubEnabled && (
          <div style={{ marginBottom: 14 }}>
            <a
              href={`/auth/github?return_to=${encodeURIComponent(window.location.pathname + window.location.search)}`}
              className="btn btn-github"
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 16 16"
                fill="currentColor"
                aria-hidden="true"
              >
                <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
              </svg>
              <span>Continue with GitHub (Sign in / Register)</span>
            </a>
            <div className="auth-gh-caption">
              Minimal <code>read:user</code> scope · never stores your token · imports public repos &amp; merged PRs.
            </div>
            <div className="auth-divider">
              <span>or</span>
            </div>
          </div>
        )}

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
            className={`nav-tab ${mode === "password" ? "active" : ""}`}
            onClick={() => {
              setMode("password");
              setError(null);
            }}
          >
            Password
          </button>
          {devLoginEnabled && (
            <button
              type="button"
              className={`nav-tab ${mode === "dev" ? "active" : ""}`}
              onClick={() => {
                setMode("dev");
                setError(null);
              }}
            >
              Dev
            </button>
          )}
        </div>

        {error && <div className="error-banner">{error}</div>}

        {mode === "passkey" ? (
          <div>
            <p style={{ color: "var(--muted)", fontSize: 12.5, marginTop: 0 }}>
              Phishing-resistant passwordless login with Touch ID, Face ID, or a hardware
              security key. Issues <code>AAL2</code> claims to external sites using Sign in
              with OpenKipu.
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
        ) : mode === "password" ? (
          <form onSubmit={handlePasswordSubmit}>
            <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
              <button
                type="button"
                className={`btn btn-sm ${pwAction === "login" ? "btn-primary" : ""}`}
                onClick={() => setPwAction("login")}
              >
                Sign in
              </button>
              <button
                type="button"
                className={`btn btn-sm ${pwAction === "register" ? "btn-primary" : ""}`}
                onClick={() => setPwAction("register")}
              >
                Create Account
              </button>
            </div>
            <div className="field-group">
              <label className="field-label">Handle</label>
              <input
                className="field-input"
                required
                autoComplete="username"
                placeholder="your-handle"
                value={handle}
                onChange={(e) => setHandle(e.target.value)}
              />
            </div>
            {pwAction === "register" && (
              <div className="field-group">
                <label className="field-label">Display Name (optional)</label>
                <input
                  className="field-input"
                  placeholder="Your Name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                />
              </div>
            )}
            <div className="field-group">
              <label className="field-label">
                Password {pwAction === "register" ? "(min 10 characters)" : ""}
              </label>
              <input
                className="field-input"
                type="password"
                required
                minLength={pwAction === "register" ? 10 : 1}
                autoComplete={pwAction === "register" ? "new-password" : "current-password"}
                placeholder="••••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            <button
              type="submit"
              className="btn btn-primary"
              style={{ width: "100%" }}
              disabled={loading}
            >
              {loading
                ? "Please wait..."
                : pwAction === "register"
                  ? "Create Account"
                  : "Sign in"}
            </button>
            <p style={{ color: "var(--muted)", fontSize: 11.5, marginTop: 10, marginBottom: 0 }}>
              Passwords are stored as salted PBKDF2-SHA256 hashes (100k iterations). You can
              attach a FIDO2 Passkey anytime in your Security Passport.
            </p>
          </form>
        ) : (
          <form onSubmit={handleDevSubmit}>
            <p style={{ color: "var(--muted)", fontSize: 12.5, marginTop: 0 }}>
              Local dev shortcut enabled via <code>DEV_LOGIN_ENABLED=true</code>.
            </p>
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
            <button type="submit" className="btn btn-primary" disabled={loading}>
              {loading ? "Signing in..." : "Sign in"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
