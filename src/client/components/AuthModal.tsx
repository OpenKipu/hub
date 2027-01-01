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

        {githubEnabled && (
          <div style={{ marginBottom: 12 }}>
            <a
              href="/auth/github"
              className="btn"
              style={{ display: "block", textAlign: "center", width: "100%" }}
            >
              Continue with GitHub
            </a>
          </div>
        )}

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
