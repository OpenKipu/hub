import { useCallback, useEffect, useState } from "react";
import type { GitHubWebhookSummary, PostSummary, UserProfile } from "../../shared/types.ts";
import {
  createGithubWebhook,
  deleteDraft,
  deleteGithubWebhook,
  fetchDraft,
  fetchDrafts,
  fetchGithubWebhooks,
  publishDraft,
  safeHttpUrl,
  timeAgo,
  updateDraft,
} from "../lib/api.ts";

interface DraftsViewProps {
  user: UserProfile | null;
  activeDraftId: string | null;
  onSelectDraft: (id: string | null) => void;
  onPublished: (postId: string) => void;
  onRequireAuth: () => void;
}

export function DraftsView({
  user,
  activeDraftId,
  onSelectDraft,
  onPublished,
  onRequireAuth,
}: DraftsViewProps) {
  const [drafts, setDrafts] = useState<PostSummary[]>([]);
  const [active, setActive] = useState<PostSummary | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editBody, setEditBody] = useState("");
  const [editTags, setEditTags] = useState("");
  const [editEvidence, setEditEvidence] = useState("");

  const [webhooks, setWebhooks] = useState<GitHubWebhookSummary[]>([]);
  const [whRepo, setWhRepo] = useState("");
  const [revealedWebhook, setRevealedWebhook] = useState<{ url: string; secret: string } | null>(null);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    if (!user) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [dRes, wRes] = await Promise.all([fetchDrafts(), fetchGithubWebhooks()]);
      setDrafts(dRes.items);
      setWebhooks(wRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load drafts");
    } finally {
      setLoading(false);
    }
  }, [user]);

  const loadOne = useCallback(async (id: string) => {
    if (!user) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const { draft } = await fetchDraft(id);
      setActive(draft);
      setEditTitle(draft.title);
      setEditBody(draft.body);
      setEditTags(draft.tags.join(", "));
      setEditEvidence(draft.evidence ?? "");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Draft not found");
      setActive(null);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (activeDraftId) loadOne(activeDraftId);
    else {
      setActive(null);
      loadList();
    }
  }, [activeDraftId, loadOne, loadList]);

  async function handleSaveEdits(e: React.FormEvent) {
    e.preventDefault();
    if (!active) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { draft } = await updateDraft(active.id, {
        title: editTitle.trim(),
        body: editBody.trim(),
        tags: editTags.split(",").map((t) => t.trim()).filter(Boolean),
        evidence: editEvidence.trim() || null,
      });
      setActive(draft);
      setNotice("Draft saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save draft");
    } finally {
      setBusy(false);
    }
  }

  async function handlePublish(id: string) {
    setBusy(true);
    setError(null);
    try {
      const { post } = await publishDraft(id);
      onPublished(post.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not publish draft");
    } finally {
      setBusy(false);
    }
  }

  async function handleDiscard(id: string) {
    setBusy(true);
    setError(null);
    try {
      await deleteDraft(id);
      if (activeDraftId) onSelectDraft(null);
      else await loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not discard draft");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateWebhook(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await createGithubWebhook({ repo_full_name: whRepo.trim() });
      setRevealedWebhook({ url: res.webhook.webhook_url, secret: res.webhook_secret });
      setWebhooks((prev) => [res.webhook, ...prev]);
      setWhRepo("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create webhook");
    } finally {
      setBusy(false);
    }
  }

  if (!user) {
    return (
      <div className="detail-wrap">
        <div className="detail-card">
          <h1 className="detail-title">AI-Drafted → Human-Signed Queue</h1>
          <p style={{ color: "var(--muted)", fontSize: 13 }}>
            Sign in to review drafts prepared by your AI agents (via MCP <code>draft_post</code>)
            or GitHub Release webhooks before publishing with one click.
          </p>
          <button type="button" className="btn btn-primary" onClick={onRequireAuth}>
            Sign in
          </button>
        </div>
      </div>
    );
  }

  if (activeDraftId) {
    return (
      <div className="detail-wrap">
        <button type="button" className="detail-back" onClick={() => onSelectDraft(null)}>
          ← Back to Drafts
        </button>
        {error && <div className="error-banner">{error}</div>}
        {notice && <div className="success-banner">{notice}</div>}
        {loading && !active ? (
          <div className="empty-state">Loading draft…</div>
        ) : active ? (
          <div className="detail-card">
            <div className="post-title-line" style={{ marginBottom: 6 }}>
              <span className="kind-tag kind-proposal">draft_pending_human</span>
              <span className="kind-tag kind-build">{active.kind}</span>
              <span className="post-domain">source: {active.source_kind ?? "ai_draft"}</span>
            </div>
            <form onSubmit={handleSaveEdits}>
              <div className="field-group">
                <label className="field-label">Title</label>
                <input
                  className="field-input"
                  required
                  minLength={5}
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                />
              </div>
              {(active.repo_url || active.url) && (
                <div className="post-meta-line" style={{ marginBottom: 10 }}>
                  {active.repo_url && safeHttpUrl(active.repo_url) && (
                    <a href={safeHttpUrl(active.repo_url)!} target="_blank" rel="noreferrer" className="md-link">
                      Repo: {active.repo_url} ↗
                    </a>
                  )}
                  {active.url && safeHttpUrl(active.url) && (
                    <a href={safeHttpUrl(active.url)!} target="_blank" rel="noreferrer" className="md-link">
                      Link: {active.url} ↗
                    </a>
                  )}
                </div>
              )}
              <div className="field-group">
                <label className="field-label">Body / Release Notes</label>
                <textarea
                  className="field-textarea"
                  rows={8}
                  value={editBody}
                  onChange={(e) => setEditBody(e.target.value)}
                />
              </div>
              <div className="field-grid-2">
                <div className="field-group">
                  <label className="field-label">Evidence (optional)</label>
                  <input
                    className="field-input"
                    value={editEvidence}
                    onChange={(e) => setEditEvidence(e.target.value)}
                  />
                </div>
                <div className="field-group">
                  <label className="field-label">Tags (comma-separated)</label>
                  <input
                    className="field-input"
                    value={editTags}
                    onChange={(e) => setEditTags(e.target.value)}
                  />
                </div>
              </div>
              <div className="composer-row" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
                <div style={{ display: "flex", gap: 6 }}>
                  <button type="submit" className="btn btn-sm" disabled={busy}>
                    Save Changes
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-red"
                    disabled={busy}
                    onClick={() => handleDiscard(active.id)}
                  >
                    Discard
                  </button>
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={async () => {
                    setError(null);
                    setBusy(true);
                    try {
                      await updateDraft(active.id, {
                        title: editTitle.trim(),
                        body: editBody.trim(),
                        tags: editTags.split(",").map((t) => t.trim()).filter(Boolean),
                        evidence: editEvidence.trim() || null,
                      });
                    } catch (err) {
                      setError(
                        err instanceof Error
                          ? `Could not save edits before publishing: ${err.message}`
                          : "Could not save edits before publishing.",
                      );
                      setBusy(false);
                      return;
                    }
                    await handlePublish(active.id);
                  }}
                >
                  {busy ? "Publishing…" : "✓ Sign & Publish"}
                </button>
              </div>
            </form>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="detail-wrap" style={{ maxWidth: 1080 }}>
      <div style={{ marginBottom: 12 }}>
        <h1 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
          Drafts &amp; GitHub Release Hooks
        </h1>
        <div className="post-meta-line">
          AI prepares the heavy lifting via MCP <code>draft_post</code> or GitHub Release webhooks — you review and click <strong>Sign &amp; Publish</strong>.
        </div>
      </div>

      {error && <div className="error-banner">{error}</div>}

      <section className="section-block" style={{ marginTop: 4 }}>
        <div className="section-heading">
          <span>Pending Human Approval ({drafts.length})</span>
        </div>
        {loading ? (
          <div className="empty-state">Loading drafts…</div>
        ) : drafts.length === 0 ? (
          <div className="empty-state" style={{ padding: 16 }}>
            No pending drafts. Ask your AI coding agent to call MCP tool <code>draft_post</code> or connect a GitHub Release webhook below.
          </div>
        ) : (
          drafts.map((d) => (
            <div key={d.id} className="proposal-mini">
              <div>
                <div className="post-title-line">
                  <span className="kind-tag kind-proposal">{d.source_kind ?? "ai_draft"}</span>
                  <button
                    type="button"
                    className="post-title"
                    onClick={() => onSelectDraft(d.id)}
                  >
                    {d.title}
                  </button>
                </div>
                <div className="post-meta-line">
                  <span>{d.kind}</span>
                  <span className="meta-sep">·</span>
                  <span>{timeAgo(d.created_at)}</span>
                  <span className="meta-sep">·</span>
                  <code>{d.id}</code>
                </div>
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <button type="button" className="btn btn-sm" onClick={() => onSelectDraft(d.id)}>
                  Review
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => handlePublish(d.id)}
                >
                  Publish
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-red"
                  onClick={() => handleDiscard(d.id)}
                >
                  Discard
                </button>
              </div>
            </div>
          ))
        )}
      </section>

      <section className="section-block">
        <div className="section-heading">
          <span>GitHub Release Auto-Draft Webhooks ({webhooks.length}/5)</span>
        </div>
        {revealedWebhook && (
          <div className="success-banner" style={{ marginBottom: 10 }}>
            <div><strong>Add this webhook in GitHub → Settings → Webhooks (select &ldquo;Releases&rdquo; event):</strong></div>
            <div style={{ marginTop: 4 }}>Payload URL: <code>{revealedWebhook.url}</code></div>
            <div>Secret (shown once): <code>{revealedWebhook.secret}</code></div>
            <div>Content type: <code>application/json</code></div>
          </div>
        )}
        <form className="composer-row" style={{ marginBottom: 10 }} onSubmit={handleCreateWebhook}>
          <input
            className="field-input"
            style={{ flex: 1, minWidth: 200 }}
            required
            placeholder="owner/repo (e.g. OpenKipu/hub)"
            value={whRepo}
            onChange={(e) => setWhRepo(e.target.value)}
          />
          <button type="submit" className="btn btn-sm btn-primary" disabled={busy}>
            + Add Release Webhook
          </button>
        </form>
        {webhooks.map((w) => (
          <div key={w.id} className="proposal-mini">
            <div>
              <div className="post-title-line">
                <strong>{w.repo_full_name}</strong>
                {w.last_delivery_at && (
                  <span className="status-inline accepted">last hit {timeAgo(w.last_delivery_at)}</span>
                )}
              </div>
              <div className="post-meta-line">
                <code>{w.webhook_url}</code>
              </div>
            </div>
            <button
              type="button"
              className="btn btn-sm btn-red"
              onClick={async () => {
                await deleteGithubWebhook(w.id);
                setWebhooks((prev) => prev.filter((x) => x.id !== w.id));
              }}
            >
              Remove
            </button>
          </div>
        ))}
      </section>
    </div>
  );
}
