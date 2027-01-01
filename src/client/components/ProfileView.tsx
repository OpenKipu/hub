import { useCallback, useEffect, useState } from "react";
import type {
  ContributionKind,
  DeveloperProfileResponse,
  UserProfile,
} from "../../shared/types.ts";
import {
  deleteContribution,
  fetchDeveloperProfile,
  plural,
  safeHttpUrl,
  verifyContribution,
} from "../lib/api.ts";

interface ProfileViewProps {
  handle: string;
  currentUser: UserProfile | null;
  onOpenPost: (postId: string) => void;
  onBack: () => void;
}

export function ProfileView({ handle, currentUser, onOpenPost, onBack }: ProfileViewProps) {
  const [profile, setProfile] = useState<DeveloperProfileResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [prUrl, setPrUrl] = useState("");
  const [kind, setKind] = useState<ContributionKind>("pr");
  const [summary, setSummary] = useState("");
  const [busy, setBusy] = useState(false);
  const [badgeCopied, setBadgeCopied] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchDeveloperProfile(handle);
      setProfile(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Profile not found");
      setProfile(null);
    } finally {
      setLoading(false);
    }
  }, [handle]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleVerifyPr(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await verifyContribution({
        pr_url: prUrl.trim(),
        contribution_kind: kind,
        summary: summary.trim(),
      });
      setPrUrl("");
      setSummary("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not verify PR");
    } finally {
      setBusy(false);
    }
  }

  if (loading && !profile) {
    return <div className="empty-state">Loading developer CV…</div>;
  }

  if (!profile) {
    return (
      <div className="detail-wrap">
        <button type="button" className="detail-back" onClick={onBack}>
          ← Back to feed
        </button>
        <div className="error-banner">{error ?? "Developer profile not found."}</div>
      </div>
    );
  }

  const { user, proof_of_work: pow } = profile;
  const isOwner = Boolean(currentUser && currentUser.id === user.id);
  const origin = typeof window !== "undefined" ? window.location.origin : "https://hub.openkipu.dev";
  const badgeMd = `[![OpenKipu Proof-of-Work](${origin}/u/${user.handle}/badge.svg)](${origin}/u/${user.handle})`;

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
              <span className="kind-tag kind-build">Proof-of-Work CV</span>
              {pow.passkey_verified && (
                <span className="status-inline accepted">✓ Passkey AAL2 Verified</span>
              )}
            </div>
            <h1 className="detail-title" style={{ marginBottom: 4 }}>
              {user.display_name} <span className="post-domain">@{user.handle}</span>
            </h1>
            {user.bio && <p style={{ margin: "4px 0 8px", color: "var(--text-dim)" }}>{user.bio}</p>}
            <div className="post-meta-line">
              <strong>{pow.karma} karma</strong>
              <span className="meta-sep">·</span>
              <span>{plural(profile.verified_contributions.length, "verified PR")}</span>
              <span className="meta-sep">·</span>
              <span>{plural(pow.oss_projects, "OSS project")}</span>
              <span className="meta-sep">·</span>
              <span>{plural(pow.accepted_proposals, "accepted proposal")}</span>
              {user.github_login && (
                <>
                  <span className="meta-sep">·</span>
                  <a
                    href={`https://github.com/${encodeURIComponent(user.github_login)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="md-link"
                  >
                    github.com/{user.github_login} ↗
                  </a>
                </>
              )}
            </div>
          </div>

          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <a
              href={`/u/${encodeURIComponent(user.handle)}/resume.json`}
              target="_blank"
              rel="noreferrer"
              className="btn btn-sm"
            >
              JSON Resume
            </a>
            <a
              href={`/u/${encodeURIComponent(user.handle)}.md`}
              target="_blank"
              rel="noreferrer"
              className="btn btn-sm"
            >
              Markdown CV
            </a>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                navigator.clipboard?.writeText(badgeMd).catch(() => {});
                setBadgeCopied(true);
                setTimeout(() => setBadgeCopied(false), 1800);
              }}
            >
              {badgeCopied ? "✓ Copied!" : "Copy README Badge"}
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div className="error-banner" style={{ marginTop: 12 }}>
          {error}
        </div>
      )}

      <section className="section-block">
        <div className="section-heading">
          <span>Verified Merged Third-Party PRs ({profile.verified_contributions.length})</span>
        </div>
        {isOwner && (
          <form className="composer" style={{ marginBottom: 10 }} onSubmit={handleVerifyPr}>
            <div className="field-grid-2">
              <input
                type="url"
                className="field-input"
                required
                placeholder="https://github.com/owner/repo/pull/123"
                value={prUrl}
                onChange={(e) => setPrUrl(e.target.value)}
              />
              <select
                className="field-select"
                value={kind}
                onChange={(e) => setKind(e.target.value as ContributionKind)}
              >
                <option value="pr">Code PR</option>
                <option value="security">Security Fix</option>
                <option value="test">Tests</option>
                <option value="docs">Docs</option>
                <option value="benchmark">Benchmark</option>
                <option value="issue_repro">Repro / Triage</option>
              </select>
            </div>
            <div className="composer-row">
              <input
                className="field-input"
                style={{ flex: 1 }}
                placeholder="What problem did this PR solve? (optional)"
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
              />
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                {busy ? "Verifying…" : "+ Verify Merged PR"}
              </button>
            </div>
            <div className="post-meta-line" style={{ marginTop: 4 }}>
              Tip: include <code>https://hub.openkipu.dev/u/{user.handle}</code> in your PR description (or link GitHub OAuth) to prove ownership.
            </div>
          </form>
        )}

        {profile.verified_contributions.length === 0 ? (
          <div className="empty-state" style={{ padding: 14 }}>
            No verified external PRs linked yet.
          </div>
        ) : (
          profile.verified_contributions.map((vc) => (
            <div key={vc.id} className="proposal-mini">
              <div>
                <div className="post-title-line">
                  <span className="kind-tag kind-build">{vc.contribution_kind}</span>
                  {safeHttpUrl(vc.pr_url) ? (
                    <a
                      href={safeHttpUrl(vc.pr_url)!}
                      target="_blank"
                      rel="noreferrer"
                      className="post-title"
                    >
                      {vc.repo_full_name}#{vc.pr_number} — {vc.pr_title} ↗
                    </a>
                  ) : (
                    <span className="post-title">{vc.pr_title}</span>
                  )}
                  {vc.commit_signed && <span className="status-inline accepted">GPG/SSH signed</span>}
                </div>
                {vc.summary && <div className="post-meta-line">{vc.summary}</div>}
              </div>
              {isOwner && (
                <button
                  type="button"
                  className="btn btn-sm btn-red"
                  onClick={async () => {
                    await deleteContribution(vc.id);
                    load();
                  }}
                >
                  Remove
                </button>
              )}
            </div>
          ))
        )}
      </section>

      <section className="section-block">
        <div className="section-heading">
          <span>Owned Open-Source Projects ({profile.owned_projects.length})</span>
        </div>
        {profile.owned_projects.length === 0 ? (
          <div className="empty-state" style={{ padding: 14 }}>
            No published OSS projects yet.
          </div>
        ) : (
          profile.owned_projects.map((p) => (
            <div key={p.id} className="proposal-mini">
              <div>
                <div className="post-title-line">
                  <button type="button" className="post-title" onClick={() => onOpenPost(p.id)}>
                    {p.title}
                  </button>
                  {p.license && <span className="status-inline">{p.license}</span>}
                </div>
                <div className="post-meta-line">
                  <span>{p.human_points} pts</span>
                  <span className="meta-sep">·</span>
                  <span>proof {p.proof_score}</span>
                </div>
              </div>
            </div>
          ))
        )}
      </section>

      <section className="section-block">
        <div className="section-heading">
          <span>Accepted Proposals &amp; Audits ({profile.accepted_proposals.length})</span>
        </div>
        {profile.accepted_proposals.length === 0 ? (
          <div className="empty-state" style={{ padding: 14 }}>
            No accepted proposals yet.
          </div>
        ) : (
          profile.accepted_proposals.map((p) => (
            <div key={p.id} className="proposal-mini">
              <div>
                <div className="post-title-line">
                  <span className="status-inline accepted">✓ {p.proposal_status}</span>
                  <button type="button" className="post-title" onClick={() => onOpenPost(p.id)}>
                    {p.title}
                  </button>
                </div>
                {p.evidence && <div className="post-meta-line">Evidence: {p.evidence}</div>}
              </div>
            </div>
          ))
        )}
      </section>
    </div>
  );
}
