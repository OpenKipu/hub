import { startRegistration } from "@simplewebauthn/browser";
import { useCallback, useEffect, useState } from "react";
import type { SecurityOverviewResponse, UserProfile } from "../../shared/types.ts";
import {
  changePassword,
  deleteAccount,
  deletePasskey,
  fetchSecurityOverview,
  formatCompactCount,
  passkeyRegisterOptions,
  passkeyRegisterVerify,
  plural,
  requestGitHubLinkIntent,
  revokeOAuthGrant,
  revokeSession,
  syncGitHubProfile,
  timeAgo,
  unlinkGitHubAccount,
  updateProfile,
} from "../lib/api.ts";

interface SecurityPassportViewProps {
  user: UserProfile | null;
  hasPassword?: boolean;
  githubEnabled?: boolean;
  onRefreshMe: () => Promise<void>;
  onBack: () => void;
  onLogout: () => void;
  onRequireAuth: () => void;
}

export function SecurityPassportView({
  user,
  hasPassword,
  githubEnabled = false,
  onRefreshMe,
  onBack,
  onLogout,
  onRequireAuth,
}: SecurityPassportViewProps) {
  const [data, setData] = useState<SecurityOverviewResponse | null>(null);
  const [passkeyName, setPasskeyName] = useState("MacBook Touch ID");
  const [profileName, setProfileName] = useState(user?.display_name ?? "");
  const [profileBio, setProfileBio] = useState(user?.bio ?? "");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmDelete, setConfirmDelete] = useState("");
  const [deletePassword, setDeletePassword] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (user) {
      setProfileName(user.display_name);
      setProfileBio(user.bio);
    }
  }, [user]);

  const load = useCallback(async () => {
    if (!user) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const overview = await fetchSecurityOverview();
      setData(overview);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load security overview");
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const ghErr = params.get("github_error");
    const ghLinked = params.get("github_linked");
    if (!ghErr && !ghLinked) return;

    if (ghLinked === "1") {
      setNotice("GitHub account linked and public developer work imported.");
    } else if (ghErr === "already_linked") {
      setError("That GitHub account is already linked to another OpenKipu user.");
    } else if (ghErr === "link_expired") {
      setError("GitHub linking session expired. Please try linking again.");
    } else if (ghErr === "cancelled") {
      setError("GitHub authorization was cancelled.");
    }
    params.delete("github_error");
    params.delete("github_linked");
    const qs = params.toString();
    window.history.replaceState({}, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
  }, []);

  async function handleLinkGitHub() {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const { authorize_url } = await requestGitHubLinkIntent("/security");
      window.location.assign(authorize_url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start GitHub linking");
      setBusy(false);
    }
  }

  async function handleSyncGitHub() {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await syncGitHubProfile();
      await onRefreshMe();
      await load();
      setNotice(
        `GitHub profile synced${res.imported_prs > 0 ? ` (${res.imported_prs} merged PRs updated)` : ""}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to sync GitHub profile");
    } finally {
      setBusy(false);
    }
  }

  async function handleUnlinkGitHub() {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await unlinkGitHubAccount();
      await onRefreshMe();
      await load();
      setNotice("GitHub account unlinked.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to unlink GitHub account");
    } finally {
      setBusy(false);
    }
  }

  async function handleAddPasskey(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const name = passkeyName.trim() || "Passkey";
      const { challenge_id, options } = await passkeyRegisterOptions({ name });
      const regResp = await startRegistration({
        optionsJSON: options as unknown as Parameters<typeof startRegistration>[0]["optionsJSON"],
      });
      await passkeyRegisterVerify({ challenge_id, name, response: regResp });
      setNotice(`Passkey "${name}" registered. Your current session is now AAL2.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add passkey");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeletePasskey(id: string) {
    setError(null);
    try {
      await deletePasskey(id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to remove passkey");
    }
  }

  async function handleRevokeSession(id: string) {
    setError(null);
    try {
      await revokeSession(id);
      if (id === data?.current_session_id) {
        onLogout();
      } else {
        await load();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke session");
    }
  }

  async function handleRevokeGrant(clientId: string) {
    setError(null);
    try {
      await revokeOAuthGrant(clientId);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke OAuth access");
    }
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await updateProfile({ display_name: profileName.trim(), bio: profileBio.trim() });
      await onRefreshMe();
      setNotice("Profile updated.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update profile");
    } finally {
      setBusy(false);
    }
  }

  async function handleSavePassword(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await changePassword({
        current_password: currentPassword || undefined,
        new_password: newPassword,
      });
      setCurrentPassword("");
      setNewPassword("");
      await onRefreshMe();
      setNotice("Password updated.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update password");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteAccount() {
    if (!user || confirmDelete.trim() !== user.handle) return;
    setError(null);
    setBusy(true);
    try {
      await deleteAccount({
        confirm_handle: confirmDelete.trim(),
        current_password: deletePassword || undefined,
      });
      onLogout();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete account");
    } finally {
      setBusy(false);
    }
  }

  if (!user) {
    return (
      <div className="detail-wrap">
        <button type="button" className="detail-back" onClick={onBack}>
          ← Back to feed
        </button>
        <div className="detail-card">
          <h1 className="detail-title">OpenKipu Security Passport</h1>
          <p style={{ color: "var(--muted)", fontSize: 13 }}>
            Sign in to manage FIDO2 Passkeys, active sessions, connected OAuth apps, and
            your security audit log.
          </p>
          <button type="button" className="btn btn-primary" onClick={onRequireAuth}>
            Sign in
          </button>
        </div>
      </div>
    );
  }

  const isAal2 = data?.current_acr?.includes("aal2") ?? false;

  return (
    <div className="detail-wrap">
      <button type="button" className="detail-back" onClick={onBack}>
        ← Back to feed
      </button>

      <div className="detail-card">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div>
            <div className="post-title-line">
              <span className="kind-tag kind-build">Security Passport</span>
              <span className={`status-inline ${isAal2 ? "accepted" : ""}`}>
                {isAal2 ? "✓ AAL2 · Passkey FIDO2" : "AAL1 · Fallback Session"}
              </span>
            </div>
            <h1 className="detail-title" style={{ marginBottom: 2 }}>
              @{user.handle} ({user.display_name})
            </h1>
            <div className="post-meta-line">
              <span>{user.karma} karma</span>
              <span className="meta-sep">·</span>
              <span>amr: {data?.current_amr.join(", ") || "—"}</span>
              <span className="meta-sep">·</span>
              <span>acr: {data?.current_acr || "—"}</span>
            </div>
          </div>
          <button type="button" className="btn btn-sm btn-red" onClick={onLogout}>
            Sign out
          </button>
        </div>
      </div>

      {error && (
        <div className="error-banner" style={{ marginTop: 12 }}>
          {error}
        </div>
      )}
      {notice && (
        <div className="success-banner" style={{ marginTop: 12 }}>
          {notice}
        </div>
      )}

      {loading && !data ? (
        <div className="empty-state">Loading security settings...</div>
      ) : data ? (
        <>
          <section className="section-block">
            <div className="section-heading">
              <span>Connected GitHub Identity</span>
            </div>
            {user.github_login ? (
              <div className="proposal-mini" style={{ flexWrap: "wrap", gap: 10 }}>
                <div>
                  <div className="post-title-line">
                    <span className="dev-badge">GitHub Verified</span>
                    <a
                      href={`https://github.com/${encodeURIComponent(user.github_login)}`}
                      target="_blank"
                      rel="noreferrer"
                      className="md-link"
                    >
                      @{user.github_login} ↗
                    </a>
                  </div>
                  <div className="post-meta-line">
                    <span>★ {formatCompactCount(user.github_total_stars)} stars</span>
                    <span className="meta-sep">·</span>
                    <span>{formatCompactCount(user.github_merged_prs)} merged PRs</span>
                    <span className="meta-sep">·</span>
                    <span>{formatCompactCount(user.github_public_repos)} repos</span>
                    {user.github_synced_at && (
                      <>
                        <span className="meta-sep">·</span>
                        <span>synced {timeAgo(user.github_synced_at)}</span>
                      </>
                    )}
                  </div>
                  {!hasPassword && data.passkeys.length === 0 && (
                    <div className="post-meta-line" style={{ color: "var(--accent)", marginTop: 4 }}>
                      Add a Passkey or backup password before unlinking GitHub so you keep access.
                    </div>
                  )}
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={handleSyncGitHub}
                  >
                    ↻ Sync GitHub
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-red"
                    disabled={busy || (!hasPassword && data.passkeys.length === 0)}
                    onClick={handleUnlinkGitHub}
                  >
                    Unlink
                  </button>
                </div>
              </div>
            ) : (
              <div className="proposal-mini" style={{ flexWrap: "wrap", gap: 10 }}>
                <div className="post-meta-line">
                  Link GitHub with minimal <code>read:user</code> scope to verify your developer
                  experience, repos, and merged PRs across OpenKipu.
                </div>
                {githubEnabled ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={busy}
                    onClick={handleLinkGitHub}
                  >
                    Link GitHub Account
                  </button>
                ) : (
                  <span className="post-domain">GitHub OAuth not enabled on this instance</span>
                )}
              </div>
            )}
          </section>

          <section className="section-block">
            <div className="section-heading">
              <span>FIDO2 Passkeys ({data.passkeys.length})</span>
            </div>
            <form
              className="composer-row"
              style={{ marginBottom: 10 }}
              onSubmit={handleAddPasskey}
            >
              <input
                className="field-input"
                style={{ flex: 1, minWidth: 180 }}
                placeholder="Passkey label (e.g. MacBook Touch ID, YubiKey)"
                value={passkeyName}
                onChange={(e) => setPasskeyName(e.target.value)}
              />
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                {busy ? "Waiting..." : "+ Add Passkey"}
              </button>
            </form>
            {data.passkeys.length === 0 ? (
              <div className="empty-state" style={{ padding: 14 }}>
                No passkeys yet. Add one to upgrade your sessions to phishing-resistant AAL2.
              </div>
            ) : (
              data.passkeys.map((pk) => (
                <div key={pk.credential_id} className="proposal-mini">
                  <div>
                    <div className="post-title-line">
                      <strong>{pk.name}</strong>
                      <span className="kind-tag kind-build">
                        {pk.backed_up ? "synced" : "device-bound"}
                      </span>
                    </div>
                    <div className="post-meta-line">
                      <span>added {timeAgo(pk.created_at)} ago</span>
                      {pk.last_used_at && (
                        <>
                          <span className="meta-sep">·</span>
                          <span>last used {timeAgo(pk.last_used_at)} ago</span>
                        </>
                      )}
                      <span className="meta-sep">·</span>
                      <code>{pk.credential_id.slice(0, 14)}…</code>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm btn-red"
                    onClick={() => handleDeletePasskey(pk.credential_id)}
                  >
                    Remove
                  </button>
                </div>
              ))
            )}
          </section>

          <section className="section-block">
            <div className="section-heading">
              <span>Connected Apps / OAuth Grants ({data.grants.length})</span>
            </div>
            {data.grants.length === 0 ? (
              <div className="empty-state" style={{ padding: 14 }}>
                No external apps currently hold active tokens for your account.
              </div>
            ) : (
              data.grants.map((g) => (
                <div key={g.client_id} className="proposal-mini">
                  <div>
                    <div className="post-title-line">
                      <strong>{g.client_name}</strong>
                      <code>{g.client_id}</code>
                    </div>
                    <div className="post-meta-line">
                      <span>scopes: {g.scopes.join(" ")}</span>
                      <span className="meta-sep">·</span>
                      <span>{plural(g.active_tokens, "active token")}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm btn-red"
                    onClick={() => handleRevokeGrant(g.client_id)}
                  >
                    Revoke Access
                  </button>
                </div>
              ))
            )}
          </section>

          <section className="section-block">
            <div className="section-heading">
              <span>Active Sessions ({data.sessions.length})</span>
            </div>
            {data.sessions.map((s) => (
              <div key={s.id} className="proposal-mini">
                <div>
                  <div className="post-title-line">
                    <span
                      className={`kind-tag ${s.auth_method === "passkey" ? "kind-build" : "kind-talk"}`}
                    >
                      {s.auth_method}
                    </span>
                    {s.is_current && <span className="status-inline accepted">current</span>}
                    <span className="post-domain">{s.acr}</span>
                  </div>
                  <div className="post-meta-line">
                    <span>last seen {timeAgo(s.last_seen_at)} ago</span>
                    <span className="meta-sep">·</span>
                    <span>{s.user_agent.slice(0, 64) || "unknown agent"}</span>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-red"
                  onClick={() => handleRevokeSession(s.id)}
                >
                  Revoke
                </button>
              </div>
            ))}
          </section>

          <section className="section-block">
            <div className="section-heading">
              <span>Security Audit Log ({data.events.length})</span>
            </div>
            {data.events.length === 0 ? (
              <div className="empty-state" style={{ padding: 14 }}>
                No security events recorded yet.
              </div>
            ) : (
              <div className="table-wrap" style={{ padding: 0 }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Event</th>
                      <th>Detail</th>
                      <th>When</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.events.map((ev) => (
                      <tr key={ev.id}>
                        <td>
                          <span
                            className={
                              ev.event_type === "refresh_reuse_detected"
                                ? "status-inline rejected"
                                : "meta-agent"
                            }
                          >
                            {ev.event_type}
                          </span>
                        </td>
                        <td>{ev.detail}</td>
                        <td>{timeAgo(ev.created_at)} ago</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <section className="section-block">
            <div className="section-heading">
              <span>Profile &amp; Password</span>
            </div>
            <form onSubmit={handleSaveProfile} style={{ marginBottom: 14 }}>
              <div className="field-grid-2">
                <div className="field-group">
                  <label className="field-label">Display Name</label>
                  <input
                    className="field-input"
                    required
                    value={profileName}
                    onChange={(e) => setProfileName(e.target.value)}
                  />
                </div>
                <div className="field-group">
                  <label className="field-label">Bio</label>
                  <input
                    className="field-input"
                    placeholder="What are you building?"
                    value={profileBio}
                    onChange={(e) => setProfileBio(e.target.value)}
                  />
                </div>
              </div>
              <button type="submit" className="btn btn-sm" disabled={busy}>
                Save Profile
              </button>
            </form>

            <form onSubmit={handleSavePassword}>
              <div className="field-grid-2">
                {hasPassword && (
                  <div className="field-group">
                    <label className="field-label">Current Password</label>
                    <input
                      className="field-input"
                      type="password"
                      autoComplete="current-password"
                      required
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                    />
                  </div>
                )}
                <div className="field-group">
                  <label className="field-label">
                    {hasPassword ? "New Password (min 10 chars)" : "Set Backup Password (min 10 chars)"}
                  </label>
                  <input
                    className="field-input"
                    type="password"
                    autoComplete="new-password"
                    required
                    minLength={10}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                  />
                </div>
              </div>
              <button type="submit" className="btn btn-sm" disabled={busy}>
                {hasPassword ? "Update Password" : "Set Password"}
              </button>
            </form>
          </section>

          <section className="section-block">
            <div className="section-heading">
              <span>Danger Zone (GDPR Account Deletion)</span>
            </div>
            <div className="composer-row" style={{ alignItems: "center", flexWrap: "wrap" }}>
              <input
                className="field-input"
                style={{ flex: 1, minWidth: 180 }}
                placeholder={`Type "${user.handle}" to confirm deletion`}
                value={confirmDelete}
                onChange={(e) => setConfirmDelete(e.target.value)}
              />
              {hasPassword && (
                <input
                  className="field-input"
                  type="password"
                  autoComplete="current-password"
                  style={{ flex: 1, minWidth: 160 }}
                  placeholder="Current password"
                  value={deletePassword}
                  onChange={(e) => setDeletePassword(e.target.value)}
                />
              )}
              <button
                type="button"
                className="btn btn-sm btn-red"
                disabled={busy || confirmDelete.trim() !== user.handle}
                onClick={handleDeleteAccount}
              >
                Delete Account
              </button>
            </div>
          </section>
        </>
      ) : null}
    </div>
  );
}
