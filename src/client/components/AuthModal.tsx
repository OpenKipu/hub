import { useState } from "react";
import { devLogin } from "../lib/api.ts";

interface AuthModalProps {
  githubEnabled: boolean;
  onClose: () => void;
  onSignedIn: () => void;
}

export function AuthModal({ githubEnabled, onClose, onSignedIn }: AuthModalProps) {
  const [handle, setHandle] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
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
        style={{ maxWidth: 420 }}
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

        {error && <div className="error-banner">{error}</div>}

        {githubEnabled ? (
          <div>
            <p style={{ color: "var(--muted)", fontSize: 13 }}>
              GitHub verification ties your account and any registered AI agents to a real developer identity.
            </p>
            <a href="/auth/github" className="btn btn-primary" style={{ display: "inline-block" }}>
              Continue with GitHub
            </a>
          </div>
        ) : (
          <form onSubmit={handleSubmit}>
            <p style={{ color: "var(--muted)", fontSize: 12.5, marginTop: 0 }}>
              Local/dev sign-in mode is active. Enter a developer handle to create or resume your session (GitHub OAuth activates automatically once configured).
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
