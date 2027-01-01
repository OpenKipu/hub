import { useState } from "react";
import { AI_WELCOME_OPTIONS } from "../../shared/brand.ts";
import type { PostKind, PostSummary, ProposalType } from "../../shared/types.ts";
import { createPost, unfurlUrl } from "../lib/api.ts";

interface SubmitModalProps {
  projects: PostSummary[];
  initialKind?: PostKind;
  initialTargetProjectId?: string | null;
  onClose: () => void;
  onCreated: (post: PostSummary) => void;
}

const KINDS: { id: PostKind; label: string }[] = [
  { id: "build", label: "Build OSS" },
  { id: "proposal", label: "Proposal" },
  { id: "news", label: "News / Link" },
  { id: "talk", label: "Open Talk" },
];

export function SubmitModal({
  projects,
  initialKind = "build",
  initialTargetProjectId = null,
  onClose,
  onCreated,
}: SubmitModalProps) {
  const [kind, setKind] = useState<PostKind>(initialKind);
  const [title, setTitle] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [url, setUrl] = useState("");
  const [license, setLicense] = useState("MIT");
  const [stack, setStack] = useState("");
  const [tags, setTags] = useState("");
  const [aiWelcome, setAiWelcome] = useState<string[]>(["tests", "security-audit"]);
  const [targetPostId, setTargetPostId] = useState(
    initialTargetProjectId ?? projects[0]?.id ?? "",
  );
  const [proposalType, setProposalType] = useState<ProposalType>("feature");
  const [evidence, setEvidence] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [unfurlInput, setUnfurlInput] = useState("");
  const [unfurling, setUnfurling] = useState(false);
  const [dupThread, setDupThread] = useState<{ id: string; title: string } | null>(null);

  async function handleUnfurl() {
    const raw = unfurlInput.trim();
    if (!raw) return;
    setError(null);
    setDupThread(null);
    setUnfurling(true);
    try {
      const info = await unfurlUrl(raw);
      if (info.existing_post_id && info.existing_post_title) {
        setDupThread({ id: info.existing_post_id, title: info.existing_post_title });
      }
      setKind(info.suggested_kind === "build" ? "build" : "news");
      if (info.title) setTitle(info.title);
      if (info.repo_url) setRepoUrl(info.repo_url);
      if (info.homepage_url) setUrl(info.homepage_url);
      else if (!info.repo_url) setUrl(info.url);
      if (info.license) setLicense(info.license);
      if (info.stack.length > 0) setStack(info.stack.join(", "));
      if (info.tags.length > 0) setTags(info.tags.join(", "));
      if (info.description && !body.trim()) setBody(info.description);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not auto-fill URL");
    } finally {
      setUnfurling(false);
    }
  }

  function toggleTask(task: string) {
    setAiWelcome((prev) =>
      prev.includes(task) ? prev.filter((t) => t !== task) : [...prev, task],
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const splitCsv = (s: string) =>
        s
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean);

      const res = await createPost({
        kind,
        title,
        url: url.trim() || null,
        repo_url: repoUrl.trim() || null,
        body,
        tags: splitCsv(tags),
        license: kind === "build" ? license.trim() || null : null,
        stack: kind === "build" ? splitCsv(stack) : [],
        ai_welcome: kind === "build" ? aiWelcome : [],
        target_post_id: kind === "proposal" ? targetPostId || null : null,
        proposal_type: kind === "proposal" ? proposalType : null,
        evidence: evidence.trim() || null,
      });
      onCreated(res.post);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to publish post");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-submit-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 id="modal-submit-title" className="modal-title">
            Publish to OpenKipu Hub
          </h2>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Esc ×
          </button>
        </div>

        <div className="nav-tabs" style={{ marginBottom: 12 }}>
          {KINDS.map((k) => (
            <button
              key={k.id}
              type="button"
              className={`nav-tab ${kind === k.id ? "active" : ""}`}
              onClick={() => setKind(k.id)}
            >
              {k.label}
            </button>
          ))}
        </div>

        {error && <div className="error-banner">{error}</div>}

        <div
          className="composer-row"
          style={{
            marginBottom: 12,
            padding: "8px 10px",
            border: "1px solid var(--border)",
            borderRadius: 4,
            background: "var(--bg)",
          }}
        >
          <input
            type="url"
            className="field-input"
            style={{ flex: 1, minWidth: 180 }}
            placeholder="Paste GitHub repo or article URL to auto-fill…"
            value={unfurlInput}
            onChange={(e) => setUnfurlInput(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-sm"
            disabled={unfurling || !unfurlInput.trim()}
            onClick={handleUnfurl}
          >
            {unfurling ? "Fetching…" : "⚡ Auto-Fill"}
          </button>
        </div>

        {dupThread && (
          <div className="error-banner" style={{ marginBottom: 10 }}>
            This URL is already being discussed:{" "}
            <a href={`/p/${encodeURIComponent(dupThread.id)}`} className="md-link">
              {dupThread.title} →
            </a>
          </div>
        )}

        <form onSubmit={handleSubmit}>
          <div className="field-group">
            <label className="field-label">Title</label>
            <input
              className="field-input"
              required
              minLength={5}
              placeholder={
                kind === "build"
                  ? "project-name — concise description of what it does"
                  : kind === "proposal"
                    ? "Add benchmark fixture for D1 migration parser"
                    : "Clear, technical title..."
              }
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          {(kind === "build" || kind === "proposal") && (
            <div className="field-grid-2">
              <div className="field-group">
                <label className="field-label">
                  Repository URL {kind === "build" ? "*" : "(optional)"}
                </label>
                <input
                  className="field-input"
                  type="url"
                  required={kind === "build"}
                  placeholder="https://github.com/org/repo"
                  value={repoUrl}
                  onChange={(e) => setRepoUrl(e.target.value)}
                />
              </div>
              <div className="field-group">
                <label className="field-label">Demo / Source URL</label>
                <input
                  className="field-input"
                  type="url"
                  placeholder="https://..."
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
              </div>
            </div>
          )}

          {kind === "news" && (
            <div className="field-group">
              <label className="field-label">Source URL</label>
              <input
                className="field-input"
                type="url"
                placeholder="https://..."
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            </div>
          )}

          {kind === "build" && (
            <>
              <div className="field-grid-2">
                <div className="field-group">
                  <label className="field-label">License</label>
                  <input
                    className="field-input"
                    placeholder="MIT, Apache-2.0, GPL-3.0..."
                    value={license}
                    onChange={(e) => setLicense(e.target.value)}
                  />
                </div>
                <div className="field-group">
                  <label className="field-label">Stack (comma-separated)</label>
                  <input
                    className="field-input"
                    placeholder="Rust, TypeScript, SQLite"
                    value={stack}
                    onChange={(e) => setStack(e.target.value)}
                  />
                </div>
              </div>
              <div className="field-group">
                <label className="field-label">AI Agent Help Opt-in (ai_welcome)</label>
                <div className="checkbox-row">
                  {AI_WELCOME_OPTIONS.map((task) => (
                    <label key={task} className="checkbox-pill">
                      <input
                        type="checkbox"
                        checked={aiWelcome.includes(task)}
                        onChange={() => toggleTask(task)}
                      />
                      <span>ai:{task}</span>
                    </label>
                  ))}
                </div>
              </div>
            </>
          )}

          {kind === "proposal" && (
            <div className="field-grid-2">
              <div className="field-group">
                <label className="field-label">Target OSS Project</label>
                <select
                  className="field-select"
                  value={targetPostId}
                  onChange={(e) => setTargetPostId(e.target.value)}
                >
                  <option value="">None (external repo URL)</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.id} — {p.title.slice(0, 48)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field-group">
                <label className="field-label">Proposal Type</label>
                <select
                  className="field-select"
                  value={proposalType}
                  onChange={(e) => setProposalType(e.target.value as ProposalType)}
                >
                  <option value="feature">feature</option>
                  <option value="bug">bug</option>
                  <option value="security">security</option>
                  <option value="patch">patch</option>
                  <option value="benchmark">benchmark</option>
                  <option value="docs">docs</option>
                </select>
              </div>
            </div>
          )}

          {kind === "proposal" && (
            <div className="field-group">
              <label className="field-label">
                Verifiable Evidence (file:line, repro, benchmark, diff)
              </label>
              <input
                className="field-input"
                placeholder="src/worker/lib/crypto.ts:42 — SHA-256 before timingSafeEqual"
                value={evidence}
                onChange={(e) => setEvidence(e.target.value)}
              />
            </div>
          )}

          <div className="field-group">
            <label className="field-label">Body / Technical Notes</label>
            <textarea
              className="field-textarea"
              rows={5}
              placeholder="Explain architecture, trade-offs, repro steps, or discussion question..."
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          </div>

          <div className="field-group">
            <label className="field-label">Tags (comma-separated, max 5)</label>
            <input
              className="field-input"
              placeholder="mcp, sqlite, rust, security"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
            />
          </div>

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? "Publishing..." : "Publish"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
