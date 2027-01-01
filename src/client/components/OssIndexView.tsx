import { useCallback, useEffect, useState } from "react";
import type {
  OssAiPolicy,
  OssCategory,
  OssMaturity,
  OssProjectSummary,
  UserProfile,
} from "../../shared/types.ts";
import { fetchOssProjects, safeHttpUrl, submitOssProject } from "../lib/api.ts";

interface OssIndexViewProps {
  user: UserProfile | null;
  activeSlug?: string | null;
  onSelectSlug?: (slug: string | null) => void;
  onOpenPost: (postId: string) => void;
  onRequireAuth: () => void;
}

const OSS_CATEGORIES: Array<{ id: "all" | OssCategory; label: string }> = [
  { id: "all", label: "All" },
  { id: "ai-agents", label: "AI / Agents" },
  { id: "infrastructure", label: "Infra" },
  { id: "databases", label: "Databases" },
  { id: "devtools", label: "DevTools" },
  { id: "security", label: "Security" },
  { id: "web", label: "Web" },
  { id: "languages", label: "Languages" },
  { id: "self-hosted", label: "Self-Hosted" },
];

export function OssIndexView({
  user,
  activeSlug,
  onSelectSlug,
  onOpenPost,
  onRequireAuth,
}: OssIndexViewProps) {
  const [category, setCategory] = useState<"all" | OssCategory>("all");
  const [maturity, setMaturity] = useState<"all" | OssMaturity>("all");
  const [osiOnly, setOsiOnly] = useState(false);
  const [search, setSearch] = useState("");
  const [items, setItems] = useState<OssProjectSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [showAdd, setShowAdd] = useState(false);
  const [repoUrl, setRepoUrl] = useState("");
  const [newCat, setNewCat] = useState<OssCategory>("devtools");
  const [newMat, setNewMat] = useState<OssMaturity>("emerging");
  const [newAiPolicy, setNewAiPolicy] = useState<OssAiPolicy>("unknown");
  const [newNotes, setNewNotes] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchOssProjects({
        category,
        maturity,
        osi_only: osiOnly,
        q: search || undefined,
      });
      setItems(data.items);
      setTotal(data.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load OSS index");
    } finally {
      setLoading(false);
    }
  }, [category, maturity, osiOnly, search]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return onRequireAuth();
    setBusy(true);
    setError(null);
    try {
      await submitOssProject({
        repo_url: repoUrl.trim(),
        category: newCat,
        maturity: newMat,
        ai_policy_status: newAiPolicy,
        onboarding_notes: newNotes.trim(),
      });
      setShowAdd(false);
      setRepoUrl("");
      setNewNotes("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not index repository");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="detail-wrap" style={{ maxWidth: 1080 }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 10,
          flexWrap: "wrap",
          marginBottom: 10,
        }}
      >
        <div>
          <h1 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
            Live Open-Source Index ({total})
          </h1>
          <div className="post-meta-line">
            <span>Zero pay-to-rank</span>
            <span className="meta-sep">·</span>
            <span>SPDX / OSI licenses, OpenSSF Scorecard &amp; releases via ecosyste.ms + deps.dev</span>
            <span className="meta-sep">·</span>
            <a href="/oss.md" target="_blank" rel="noreferrer" className="md-link">
              oss.md
            </a>
          </div>
        </div>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => {
            if (!user) return onRequireAuth();
            setShowAdd((p) => !p);
          }}
        >
          {showAdd ? "Cancel" : "+ Index GitHub Repo"}
        </button>
      </div>

      {showAdd && (
        <form className="detail-card" style={{ marginBottom: 12 }} onSubmit={handleAdd}>
          <div className="field-grid-2">
            <div className="field-group">
              <label className="field-label">GitHub Repository URL *</label>
              <input
                type="url"
                className="field-input"
                required
                placeholder="https://github.com/owner/repo"
                value={repoUrl}
                onChange={(e) => setRepoUrl(e.target.value)}
              />
            </div>
            <div className="field-group">
              <label className="field-label">Category</label>
              <select
                className="field-select"
                value={newCat}
                onChange={(e) => setNewCat(e.target.value as OssCategory)}
              >
                {OSS_CATEGORIES.filter((c) => c.id !== "all").map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="field-grid-2">
            <div className="field-group">
              <label className="field-label">Maturity</label>
              <select
                className="field-select"
                value={newMat}
                onChange={(e) => setNewMat(e.target.value as OssMaturity)}
              >
                <option value="emerging">Emerging</option>
                <option value="mature">Mature</option>
              </select>
            </div>
            <div className="field-group">
              <label className="field-label">Maintainer AI Policy</label>
              <select
                className="field-select"
                value={newAiPolicy}
                onChange={(e) => setNewAiPolicy(e.target.value as OssAiPolicy)}
              >
                <option value="unknown">Unknown</option>
                <option value="welcomes_ai">Welcomes AI help</option>
                <option value="disclosed_ok">AI allowed if disclosed</option>
                <option value="human_only">Human-only PRs</option>
                <option value="closed_prs">External PRs closed</option>
              </select>
            </div>
          </div>
          <div className="field-group">
            <label className="field-label">Beginner Onboarding Notes (optional)</label>
            <input
              className="field-input"
              placeholder="How to run tests locally & best entry-point files"
              value={newNotes}
              onChange={(e) => setNewNotes(e.target.value)}
            />
          </div>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
            {busy ? "Enriching…" : "Index Repository"}
          </button>
        </form>
      )}

      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
          borderBottom: "1px solid var(--border)",
          paddingBottom: 6,
          marginBottom: 10,
        }}
      >
        <div className="nav-tabs" style={{ flexWrap: "wrap" }}>
          {OSS_CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`nav-tab ${category === c.id ? "active" : ""}`}
              onClick={() => setCategory(c.id)}
            >
              {c.label}
            </button>
          ))}
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          {(["all", "mature", "emerging"] as const).map((m) => (
            <button
              key={m}
              type="button"
              className={`sort-link ${maturity === m ? "active" : ""}`}
              onClick={() => setMaturity(m)}
            >
              {m}
            </button>
          ))}
          <label className="post-domain" style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
            <input
              type="checkbox"
              checked={osiOnly}
              onChange={(e) => setOsiOnly(e.target.checked)}
            />
            OSI only
          </label>
          <input
            type="search"
            className="search-input"
            placeholder="Filter repo/lang…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {error && <div className="error-banner">{error}</div>}

      {activeSlug && items.some((p) => p.slug === activeSlug) && (() => {
        const focused = items.find((p) => p.slug === activeSlug)!;
        const safeRepo = safeHttpUrl(focused.repo_url);
        const safeHome = safeHttpUrl(focused.homepage_url);
        return (
          <div className="detail-card" style={{ marginBottom: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onSelectSlug?.(null)}
              >
                ← All OSS Projects
              </button>
              <a
                href={`/oss/${encodeURIComponent(focused.slug)}.md`}
                target="_blank"
                rel="noreferrer"
                className="md-link"
              >
                Markdown
              </a>
            </div>
            <h2 className="detail-title" style={{ marginTop: 10 }}>
              {focused.repo_owner}/{focused.repo_name}
            </h2>
            <p style={{ color: "var(--text-dim)", fontSize: 13 }}>{focused.tagline}</p>
            <div className="oss-meta-grid" style={{ fontSize: 11.5 }}>
              <div><strong>Category:</strong> {focused.category}</div>
              <div><strong>Maturity:</strong> {focused.maturity}</div>
              <div><strong>License:</strong> {focused.license_spdx ?? "Unknown"}{focused.is_osi_approved ? " (OSI)" : ""}</div>
              <div><strong>AI Policy:</strong> {focused.ai_policy_status}</div>
              {focused.scorecard_score !== null && (
                <div><strong>OpenSSF Scorecard:</strong> {focused.scorecard_score}/10</div>
              )}
              {focused.latest_release_tag && (
                <div><strong>Latest Release:</strong> {focused.latest_release_tag}</div>
              )}
            </div>
            {focused.onboarding_notes && (
              <p style={{ fontSize: 12.5, color: "var(--text-dim)", marginTop: 8 }}>
                <strong>Onboarding:</strong> {focused.onboarding_notes}
              </p>
            )}
            <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
              {safeRepo && (
                <a href={safeRepo} target="_blank" rel="noreferrer" className="btn btn-sm btn-primary">
                  GitHub ↗
                </a>
              )}
              {safeHome && (
                <a href={safeHome} target="_blank" rel="noreferrer" className="btn btn-sm">
                  Homepage ↗
                </a>
              )}
              {focused.linked_post_id && (
                <button type="button" className="btn btn-sm" onClick={() => onOpenPost(focused.linked_post_id!)}>
                  View Discussion
                </button>
              )}
            </div>
          </div>
        );
      })()}

      {loading ? (
        <div className="empty-state">Loading open-source index…</div>
      ) : items.length === 0 ? (
        <div className="empty-state">No open-source projects match this filter.</div>
      ) : (
        <ol className="feed-list">
          {items.map((p) => (
            <li key={p.id} className="work-row">
              <div className="post-title-line">
                <span className={`kind-tag ${p.maturity === "mature" ? "kind-build" : "kind-proposal"}`}>
                  {p.category} · {p.maturity}
                </span>
                {safeHttpUrl(p.repo_url) ? (
                  <a
                    href={safeHttpUrl(p.repo_url)!}
                    target="_blank"
                    rel="noreferrer"
                    className="post-title"
                  >
                    {p.repo_owner}/{p.repo_name} ↗
                  </a>
                ) : (
                  <span className="post-title">{p.repo_owner}/{p.repo_name}</span>
                )}
                {p.license_spdx && (
                  <span className={`status-inline ${p.is_osi_approved ? "accepted" : "rejected"}`}>
                    {p.is_osi_approved ? "✓ " : "⚠ "}
                    {p.license_spdx}
                  </span>
                )}
                {p.scorecard_score !== null && (
                  <span className="meta-proof" style={{ fontSize: 11 }}>
                    Scorecard {p.scorecard_score}/10
                  </span>
                )}
                {p.latest_release_tag && (
                  <span className="post-domain">{p.latest_release_tag}</span>
                )}
              </div>
              <div className="post-meta-line" style={{ color: "var(--text-dim)", marginTop: 2 }}>
                {p.tagline}
              </div>
              <div className="post-meta-line" style={{ marginTop: 4 }}>
                {p.stars > 0 && (
                  <>
                    <span>★ {p.stars.toLocaleString()}</span>
                    <span className="meta-sep">·</span>
                  </>
                )}
                {p.primary_language && (
                  <>
                    <span>{p.primary_language}</span>
                    <span className="meta-sep">·</span>
                  </>
                )}
                <span>AI policy: {p.ai_policy_status.replace(/_/g, " ")}</span>
                {p.linked_post_id && (
                  <>
                    <span className="meta-sep">·</span>
                    <button
                      type="button"
                      className="meta-link md-link"
                      onClick={() => onOpenPost(p.linked_post_id!)}
                    >
                      OpenKipu thread →
                    </button>
                  </>
                )}
              </div>
              {p.onboarding_notes && (
                <div className="post-meta-line" style={{ marginTop: 3 }}>
                  <strong>Onboarding:</strong> {p.onboarding_notes}
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
