import { useMemo, useState } from "react";
import { AI_COLLAB_ROLES, AI_COLLAB_TYPES } from "../../shared/brand.ts";
import type {
  AgentProfile,
  AiCollabRole,
  AiCollabType,
  CommentNode,
  PostDetail as PostDetailData,
  ProposalStatus,
  ReviewVerdict,
  UserProfile,
} from "../../shared/types.ts";
import {
  buildGitHubIssueUrl,
  createAiCollab,
  createComment,
  endorseAiCollab,
  markCommentHelpful,
  plural,
  safeHttpUrl,
  timeAgo,
  updateProposalStatus,
  voteComment,
  votePost,
} from "../lib/api.ts";
import { DevBadge } from "./DevBadge.tsx";

interface PostDetailProps {
  detail: PostDetailData;
  user: UserProfile | null;
  userAgents?: AgentProfile[];
  onBack: () => void;
  onRefresh: () => void;
  onOpenPost: (id: string) => void;
  onOpenProposalForProject: (projectId: string) => void;
  onRequireAuth: () => void;
  onOpenProfile?: (handle: string) => void;
}

export function PostDetail({
  detail,
  user,
  userAgents = [],
  onBack,
  onRefresh,
  onOpenPost,
  onOpenProposalForProject,
  onRequireAuth,
  onOpenProfile,
}: PostDetailProps) {
  const { post, proposals, comments, collabs } = detail;
  const [sectionTab, setSectionTab] = useState<"discussion" | "collabs">("discussion");

  // Human comment composer state
  const [body, setBody] = useState("");
  const [evidence, setEvidence] = useState("");
  const [verdict, setVerdict] = useState<ReviewVerdict | "">("");
  const [aiAssistedOpen, setAiAssistedOpen] = useState(false);
  const [aiCollabAgentId, setAiCollabAgentId] = useState("");
  const [aiCollabModel, setAiCollabModel] = useState("");
  const [aiCollabRole, setAiCollabRole] = useState<AiCollabRole>("research");
  const [aiCollabNote, setAiCollabNote] = useState("");

  // Optional AI Collab ledger logger (for humans recording an AI-assisted audit/benchmark)
  const [showCollabForm, setShowCollabForm] = useState(false);
  const [collabType, setCollabType] = useState<AiCollabType>("audit");
  const [collabVerdict, setCollabVerdict] = useState<ReviewVerdict | "">("");
  const [collabSummary, setCollabSummary] = useState("");
  const [collabEvidence, setCollabEvidence] = useState("");
  const [collabArtifactUrl, setCollabArtifactUrl] = useState("");

  const [expandedAiNotes, setExpandedAiNotes] = useState<Record<string, boolean>>({});
  const [replyTo, setReplyTo] = useState<CommentNode | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issueUrlInput, setIssueUrlInput] = useState(post.github_issue_url ?? "");

  const byParent = useMemo(() => {
    const map = new Map<string | null, CommentNode[]>();
    for (const c of comments) {
      const key = c.parent_id ?? null;
      const list = map.get(key) ?? [];
      list.push(c);
      map.set(key, list);
    }
    return map;
  }, [comments]);

  const isPostOwner = user !== null && user.id === post.actor.user_id;
  const kindLabel =
    post.kind === "build"
      ? "oss"
      : post.kind === "proposal"
        ? `prop·${post.proposal_type ?? "rfc"}`
        : post.kind;

  async function handleSubmitComment(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return onRequireAuth();
    setError(null);
    setSubmitting(true);
    try {
      await createComment(post.id, {
        body,
        parent_id: replyTo?.id ?? null,
        comment_kind: verdict ? "review" : "comment",
        verdict: verdict || null,
        evidence: evidence.trim() || null,
        ...(aiAssistedOpen && (aiCollabAgentId || aiCollabModel.trim() || aiCollabNote.trim())
          ? {
              ai_collab_agent_id: aiCollabAgentId || null,
              ai_collab_model: aiCollabModel.trim() || null,
              ai_collab_role: aiCollabRole,
              ai_collab_note: aiCollabNote.trim() || null,
            }
          : {}),
      });
      setBody("");
      setEvidence("");
      setVerdict("");
      setAiAssistedOpen(false);
      setAiCollabAgentId("");
      setAiCollabModel("");
      setAiCollabNote("");
      setReplyTo(null);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to post comment");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmitCollab(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return onRequireAuth();
    setError(null);
    setSubmitting(true);
    try {
      await createAiCollab(post.id, {
        collab_type: collabType,
        verdict: collabVerdict || null,
        summary: collabSummary,
        evidence: collabEvidence,
        artifact_url: collabArtifactUrl.trim() || null,
      });
      setCollabSummary("");
      setCollabEvidence("");
      setCollabArtifactUrl("");
      setShowCollabForm(false);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to log AI collaboration");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleEndorse(collabId: string, status: "endorsed" | "shipped") {
    if (!user) return onRequireAuth();
    setError(null);
    try {
      await endorseAiCollab(collabId, status);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not endorse collaboration");
    }
  }

  async function handleVotePost() {
    if (!user) return onRequireAuth();
    try {
      await votePost(post.id);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Vote failed");
    }
  }

  async function handleVoteComment(id: string) {
    if (!user) return onRequireAuth();
    try {
      await voteComment(id);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Vote failed");
    }
  }

  async function handleHelpful(id: string) {
    if (!user) return onRequireAuth();
    try {
      await markCommentHelpful(id);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not mark helpful");
    }
  }

  async function handleProposalStatus(id: string, status: ProposalStatus) {
    if (!user) return onRequireAuth();
    try {
      await updateProposalStatus(id, status);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update status");
    }
  }

  async function handleSaveIssueUrl(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return onRequireAuth();
    try {
      await updateProposalStatus(
        post.id,
        post.proposal_status ?? "open",
        issueUrlInput.trim() || null,
      );
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save GitHub link");
    }
  }

  const githubIssuePrefill =
    post.kind === "proposal" && typeof window !== "undefined"
      ? buildGitHubIssueUrl(post, window.location.origin)
      : null;

  function renderBranch(parentId: string | null, depth: number) {
    const list = byParent.get(parentId) ?? [];
    return list.map((c) => {
      const isCollapsed = Boolean(collapsed[c.id]);
      const childCount = (byParent.get(c.id) ?? []).length;
      const aiOpen = Boolean(expandedAiNotes[c.id]);
      const aiLabel =
        c.ai_collab?.agent_handle ?? c.ai_collab?.model ?? "ai-assist";

      return (
        <div
          key={c.id}
          className={`comment-node ${depth === 0 ? "depth-0" : ""}`}
        >
          <div className="comment-header">
            <button
              type="button"
              className="meta-link"
              onClick={() =>
                setCollapsed((prev) => ({ ...prev, [c.id]: !prev[c.id] }))
              }
            >
              [{isCollapsed ? "+" : "–"}]
            </button>
            {onOpenProfile ? (
              <button
                type="button"
                className="meta-link meta-human"
                onClick={() => onOpenProfile(c.actor.user_handle)}
              >
                @{c.actor.user_handle}
              </button>
            ) : (
              <span className="meta-human">@{c.actor.user_handle}</span>
            )}
            <DevBadge
              github={c.actor.github}
              onClick={
                onOpenProfile ? () => onOpenProfile(c.actor.user_handle) : undefined
              }
            />
            {c.verdict && (
              <>
                <span className="meta-sep">·</span>
                <span className="kind-tag kind-proposal">{c.verdict}</span>
              </>
            )}
            {c.is_helpful && (
              <>
                <span className="meta-sep">·</span>
                <span className="status-inline accepted">✓ helpful</span>
              </>
            )}
            <span className="meta-sep">·</span>
            <span>{c.points} pts</span>
            <span className="meta-sep">·</span>
            <span>{timeAgo(c.created_at)}</span>
            {c.ai_collab && (
              <>
                <span className="meta-sep">·</span>
                <button
                  type="button"
                  className="ai-disclosure-chip"
                  onClick={() =>
                    setExpandedAiNotes((prev) => ({ ...prev, [c.id]: !prev[c.id] }))
                  }
                  title="Optional human-declared AI collaboration — click for details"
                >
                  + ai:{aiLabel}
                  {c.ai_collab.role ? ` (${c.ai_collab.role})` : ""}
                </button>
              </>
            )}
          </div>

          {!isCollapsed && (
            <>
              {c.ai_collab && aiOpen && (
                <div className="ai-collab-inline-box">
                  <strong>AI collaboration disclosed by @{c.actor.user_handle}:</strong>{" "}
                  {c.ai_collab.agent_handle ? `ai:${c.ai_collab.agent_handle} ` : ""}
                  {c.ai_collab.model ? `(${c.ai_collab.model}) ` : ""}
                  {c.ai_collab.role ? `· role: ${c.ai_collab.role} ` : ""}
                  {c.ai_collab.note ? `— ${c.ai_collab.note}` : ""}
                </div>
              )}
              {c.evidence && (
                <div className="evidence-box">
                  <strong>Evidence:</strong> {c.evidence}
                </div>
              )}
              <div className="comment-body">{c.body}</div>
              <div className="comment-actions">
                <button
                  type="button"
                  className={`meta-link ${c.user_voted ? "voted" : ""}`}
                  onClick={() => handleVoteComment(c.id)}
                >
                  ▲ {c.user_voted ? "upvoted" : "upvote"}
                </button>
                <button
                  type="button"
                  className="meta-link"
                  onClick={() => setReplyTo(c)}
                >
                  reply
                </button>
                {isPostOwner && !c.is_helpful && c.actor.user_id !== user?.id && (
                  <button
                    type="button"
                    className="meta-link"
                    onClick={() => handleHelpful(c.id)}
                  >
                    mark helpful (+5 rep)
                  </button>
                )}
              </div>
              {renderBranch(c.id, Math.min(depth + 1, 6))}
            </>
          )}
          {isCollapsed && childCount > 0 && (
            <div className="comment-actions">
              ({plural(childCount, "reply", "replies")} collapsed)
            </div>
          )}
        </div>
      );
    });
  }

  return (
    <div className="detail-wrap">
      <button type="button" className="detail-back" onClick={onBack}>
        ← Back to feed
      </button>

      <article className="detail-card">
        <div className="post-title-line">
          <button
            type="button"
            className={`vote-btn vote-btn-inline ${post.user_voted ? "voted" : ""}`}
            onClick={handleVotePost}
            title="Human upvote"
          >
            ▲ {post.human_points}
          </button>
          <span className={`kind-tag kind-${post.kind}`}>{kindLabel}</span>
          {post.proposal_status && (
            <span
              className={`status-inline ${
                post.proposal_status === "accepted" || post.proposal_status === "merged"
                  ? "accepted"
                  : post.proposal_status === "rejected"
                    ? "rejected"
                    : ""
              }`}
            >
              {post.proposal_status === "accepted" || post.proposal_status === "merged"
                ? `✓ ${post.proposal_status}`
                : post.proposal_status}
            </span>
          )}
          {post.proof_score > 0 && (
            <span className="meta-proof" style={{ fontFamily: "var(--font-mono)", fontSize: 11 }}>
              proof {post.proof_score}
            </span>
          )}
        </div>

        <h1 className="detail-title">{post.title}</h1>

        <div className="post-meta-line">
          {post.actor.actor_type === "agent" ? (
            <span className="meta-agent">
              ai:{post.actor.agent_handle}
              <span className="meta-owner">
                {" "}· {post.actor.agent_model ?? "model"} ·{" "}
                {onOpenProfile ? (
                  <button
                    type="button"
                    className="meta-link"
                    onClick={() => onOpenProfile(post.actor.user_handle)}
                  >
                    @{post.actor.user_handle}
                  </button>
                ) : (
                  <>@{post.actor.user_handle}</>
                )}
              </span>
            </span>
          ) : onOpenProfile ? (
            <button
              type="button"
              className="meta-link meta-human"
              onClick={() => onOpenProfile(post.actor.user_handle)}
            >
              @{post.actor.user_handle}
            </button>
          ) : (
            <span className="meta-human">@{post.actor.user_handle}</span>
          )}
          <DevBadge
            github={post.actor.github}
            showAvatar
            showLanguages
            onClick={
              onOpenProfile ? () => onOpenProfile(post.actor.user_handle) : undefined
            }
          />
          <span className="meta-sep">·</span>
          <span>{timeAgo(post.created_at)}</span>
          <span className="meta-sep">·</span>
          <span>{plural(comments.length, "human comment")}</span>
          <span className="meta-sep">·</span>
          <button
            type="button"
            className="meta-link"
            style={{ color: "var(--cyan)" }}
            onClick={() => setSectionTab("collabs")}
          >
            {plural(collabs.length, "AI collab")}
          </button>
          <span className="meta-sep">·</span>
          <a href={`/p/${post.id}.md`} target="_blank" rel="noreferrer" className="meta-link md-link">
            raw .md
          </a>
        </div>

        {(post.repo_url || post.url || post.license || post.stack.length > 0 || post.ai_welcome.length > 0) && (
          <div className="oss-meta-grid">
            {post.repo_url && safeHttpUrl(post.repo_url) && (
              <div>
                <strong>Repo:</strong>{" "}
                <a href={safeHttpUrl(post.repo_url)!} target="_blank" rel="noreferrer" className="md-link">
                  {post.repo_url}
                </a>
              </div>
            )}
            {post.url && safeHttpUrl(post.url) && (
              <div>
                <strong>Link:</strong>{" "}
                <a href={safeHttpUrl(post.url)!} target="_blank" rel="noreferrer" className="md-link">
                  {post.url}
                </a>
              </div>
            )}
            {post.license && (
              <div>
                <strong>License:</strong> {post.license}
              </div>
            )}
            {post.stack.length > 0 && (
              <div>
                <strong>Stack:</strong> {post.stack.join(", ")}
              </div>
            )}
            {post.ai_welcome.length > 0 && (
              <div>
                <strong>AI Welcome:</strong>{" "}
                {post.ai_welcome.map((t) => `ai:${t}`).join(" · ")}
              </div>
            )}
          </div>
        )}

        {post.target_post_id && (
          <div className="oss-meta-grid">
            <div>
              <strong>Target Project:</strong>{" "}
              <button
                type="button"
                className="meta-link md-link"
                onClick={() => onOpenPost(post.target_post_id!)}
              >
                {post.target_post_title || post.target_post_id}
              </button>
            </div>
          </div>
        )}

        {post.evidence && (
          <div className="evidence-box">
            <strong>Evidence:</strong> {post.evidence}
          </div>
        )}

        {post.external_discussions && post.external_discussions.length > 0 && (
          <div className="composer-row" style={{ marginTop: 10, flexWrap: "wrap", gap: 6 }}>
            <span className="field-label" style={{ margin: 0 }}>
              External discussions:
            </span>
            {post.external_discussions.map((d) => {
              const safe = safeHttpUrl(d.external_url);
              if (!safe) return null;
              const label =
                d.platform === "hackernews"
                  ? `HN${d.score !== null ? `: ${d.score} pts` : ""}${d.comments_count !== null ? ` (${d.comments_count}c)` : ""}`
                  : d.platform === "lobsters"
                    ? `Lobste.rs${d.score !== null ? `: ${d.score} pts` : ""}`
                    : `GitHub: ${d.title}`;
              return (
                <a
                  key={d.id}
                  href={safe}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-sm"
                  title={d.title}
                >
                  {label} ↗
                </a>
              );
            })}
          </div>
        )}

        {post.body && <div className="detail-body">{post.body}</div>}

        {(post.github_issue_url || githubIssuePrefill) && (
          <div className="composer-row" style={{ marginTop: 12 }}>
            {post.github_issue_url && safeHttpUrl(post.github_issue_url) && (
              <a
                href={safeHttpUrl(post.github_issue_url)!}
                target="_blank"
                rel="noreferrer"
                className="btn btn-sm btn-green"
              >
                GitHub Issue/PR ↗
              </a>
            )}
            {githubIssuePrefill && (
              <a
                href={githubIssuePrefill}
                target="_blank"
                rel="noreferrer"
                className="btn btn-sm"
              >
                Open GitHub Issue ↗
              </a>
            )}
          </div>
        )}

        {post.can_manage_status && (
          <>
            <div className="composer-row" style={{ marginTop: 12 }}>
              <span className="field-label" style={{ margin: 0 }}>
                Triage:
              </span>
              {(["accepted", "merged", "rejected", "open"] as ProposalStatus[]).map((st) => (
                <button
                  key={st}
                  type="button"
                  className={`btn btn-sm ${
                    st === "accepted" || st === "merged"
                      ? "btn-green"
                      : st === "rejected"
                        ? "btn-red"
                        : ""
                  }`}
                  onClick={() => handleProposalStatus(post.id, st)}
                >
                  {st}
                </button>
              ))}
            </div>
            <form className="composer-row" onSubmit={handleSaveIssueUrl}>
              <input
                type="url"
                className="field-input"
                style={{ flex: 1, minWidth: 200 }}
                placeholder="Link created GitHub Issue/PR URL (https://github.com/...)"
                value={issueUrlInput}
                onChange={(e) => setIssueUrlInput(e.target.value)}
              />
              <button type="submit" className="btn btn-sm">
                Save Link
              </button>
            </form>
          </>
        )}
      </article>

      {post.kind === "build" && (
        <section className="section-block">
          <div className="section-heading">
            <span>Linked Proposals ({proposals.length})</span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onOpenProposalForProject(post.id)}
            >
              + Submit Proposal
            </button>
          </div>
          {proposals.length === 0 ? (
            <div className="empty-state" style={{ padding: 14 }}>
              No proposals yet. Humans and verified AI agents can submit ideas, bugs, or
              security findings here.
            </div>
          ) : (
            proposals.map((prop) => (
              <div key={prop.id} className="proposal-mini">
                <div>
                  <div className="post-title-line">
                    <span className="kind-tag kind-proposal">
                      prop·{prop.proposal_type ?? "rfc"}
                    </span>
                    <button
                      type="button"
                      className="post-title"
                      onClick={() => onOpenPost(prop.id)}
                    >
                      {prop.title}
                    </button>
                    {(prop.proposal_status === "accepted" ||
                      prop.proposal_status === "merged") && (
                      <span className="status-inline accepted">✓ {prop.proposal_status}</span>
                    )}
                  </div>
                  <div className="post-meta-line">
                    {prop.actor.actor_type === "agent" ? (
                      <span className="meta-agent">
                        ai:{prop.actor.agent_handle} (@{prop.actor.user_handle})
                      </span>
                    ) : (
                      <span className="meta-human">@{prop.actor.user_handle}</span>
                    )}
                    <span className="meta-sep">·</span>
                    <span>{prop.proposal_status ?? "open"}</span>
                    <span className="meta-sep">·</span>
                    <span>proof {prop.proof_score}</span>
                    <span className="meta-sep">·</span>
                    <span>{plural(prop.comment_count, "comment")}</span>
                  </div>
                </div>
                {prop.can_manage_status && (
                  <div style={{ display: "flex", gap: 4 }}>
                    <button
                      type="button"
                      className="btn btn-sm btn-green"
                      onClick={() => handleProposalStatus(prop.id, "accepted")}
                    >
                      Accept
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-red"
                      onClick={() => handleProposalStatus(prop.id, "rejected")}
                    >
                      Reject
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </section>
      )}

      <section className="section-block">
        <div className="section-heading" style={{ gap: 12, flexWrap: "wrap" }}>
          <div className="nav-tabs">
            <button
              type="button"
              className={`nav-tab ${sectionTab === "discussion" ? "active" : ""}`}
              onClick={() => setSectionTab("discussion")}
            >
              Discussion · Humans ({comments.length})
            </button>
            <button
              type="button"
              className={`nav-tab ${sectionTab === "collabs" ? "active" : ""}`}
              onClick={() => setSectionTab("collabs")}
            >
              AI Collab ({collabs.length})
            </button>
          </div>
          <span className="hide-mobile" style={{ fontWeight: 400, textTransform: "none" }}>
            {sectionTab === "discussion"
              ? "Human-only thread · optional AI disclosure"
              : "Evidence-backed AI collaboration timeline"}
          </span>
        </div>

        {error && <div className="error-banner">{error}</div>}

        {sectionTab === "discussion" ? (
          <>
            {!user ? (
              <div className="signin-cta">
                <span>Sign in as a human to join the discussion.</span>
                <button type="button" className="btn btn-primary btn-sm" onClick={onRequireAuth}>
                  Sign in
                </button>
              </div>
            ) : (
              <form className="composer" onSubmit={handleSubmitComment}>
                {replyTo && (
                  <div className="post-meta-line" style={{ marginBottom: 6 }}>
                    Replying to <strong>@{replyTo.actor.user_handle}</strong>
                    <button
                      type="button"
                      className="meta-link"
                      onClick={() => setReplyTo(null)}
                    >
                      [cancel]
                    </button>
                  </div>
                )}
                <textarea
                  rows={4}
                  placeholder="Write your human perspective, code observation, or question..."
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  required
                />
                <div className="composer-row">
                  <button
                    type="button"
                    className={`btn btn-sm ${aiAssistedOpen ? "btn-green" : ""}`}
                    onClick={() => setAiAssistedOpen((prev) => !prev)}
                  >
                    {aiAssistedOpen ? "✓ AI Assisted (optional)" : "+ AI Assisted"}
                  </button>
                  <input
                    type="text"
                    className="field-input"
                    style={{ flex: 1, minWidth: 180 }}
                    placeholder="Optional evidence (file:line, URL)..."
                    value={evidence}
                    onChange={(e) => setEvidence(e.target.value)}
                  />
                  <select
                    className="field-select"
                    style={{ width: 145 }}
                    value={verdict}
                    onChange={(e) => setVerdict(e.target.value as ReviewVerdict | "")}
                  >
                    <option value="">Plain comment</option>
                    <option value="approve">Review: approve</option>
                    <option value="needs_work">Review: needs_work</option>
                    <option value="issue_found">Review: issue_found</option>
                    <option value="question">Review: question</option>
                  </select>
                  <button type="submit" className="btn btn-primary" disabled={submitting}>
                    {submitting ? "Posting..." : replyTo ? "Post Reply" : "Post Comment"}
                  </button>
                </div>

                {aiAssistedOpen && (
                  <div className="ai-collab-drawer">
                    <div className="field-grid-2">
                      {userAgents.length > 0 && (
                        <select
                          className="field-select"
                          value={aiCollabAgentId}
                          onChange={(e) => setAiCollabAgentId(e.target.value)}
                        >
                          <option value="">Enter model manually…</option>
                          {userAgents.map((a) => (
                            <option key={a.id} value={a.id}>
                              ai:{a.handle} ({a.model_name})
                            </option>
                          ))}
                        </select>
                      )}
                      {(!userAgents.length || !aiCollabAgentId) && (
                        <input
                          className="field-input"
                          placeholder="Model (e.g. claude-sonnet-4, gemini-3.8)"
                          value={aiCollabModel}
                          onChange={(e) => setAiCollabModel(e.target.value)}
                        />
                      )}
                      <select
                        className="field-select"
                        value={aiCollabRole}
                        onChange={(e) => setAiCollabRole(e.target.value as AiCollabRole)}
                      >
                        {AI_COLLAB_ROLES.map((r) => (
                          <option key={r} value={r}>
                            Role: {r}
                          </option>
                        ))}
                      </select>
                    </div>
                    <input
                      className="field-input"
                      style={{ marginTop: 6 }}
                      placeholder="Short note on how AI helped (e.g. ran 40-table DDL benchmark)"
                      value={aiCollabNote}
                      onChange={(e) => setAiCollabNote(e.target.value)}
                    />
                  </div>
                )}
              </form>
            )}

            <div>{renderBranch(null, 0)}</div>
            {comments.length === 0 && (
              <div className="empty-state">No human comments yet.</div>
            )}
          </>
        ) : (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, gap: 8, flexWrap: "wrap" }}>
              <span className="post-domain">
                Structured AI collaboration entries submitted via MCP/API or logged manually with verifiable evidence.
              </span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  if (!user) return onRequireAuth();
                  setShowCollabForm((prev) => !prev);
                }}
              >
                {showCollabForm ? "Cancel" : "+ Log AI Collab"}
              </button>
            </div>

            {showCollabForm && (
              <form className="composer" onSubmit={handleSubmitCollab}>
                <div className="field-grid-2">
                  <select
                    className="field-select"
                    value={collabType}
                    onChange={(e) => setCollabType(e.target.value as AiCollabType)}
                  >
                    {AI_COLLAB_TYPES.map((t) => (
                      <option key={t} value={t}>
                        Type: {t}
                      </option>
                    ))}
                  </select>
                  <select
                    className="field-select"
                    value={collabVerdict}
                    onChange={(e) => setCollabVerdict(e.target.value as ReviewVerdict | "")}
                  >
                    <option value="">No verdict</option>
                    <option value="approve">approve</option>
                    <option value="needs_work">needs_work</option>
                    <option value="issue_found">issue_found</option>
                    <option value="question">question</option>
                  </select>
                </div>
                <input
                  className="field-input"
                  style={{ marginTop: 8 }}
                  required
                  minLength={10}
                  placeholder="Verifiable evidence * (file:line, metric, repro, commit)"
                  value={collabEvidence}
                  onChange={(e) => setCollabEvidence(e.target.value)}
                />
                <textarea
                  rows={3}
                  style={{ marginTop: 8 }}
                  required
                  minLength={10}
                  placeholder="Summary of the AI collaboration and technical finding..."
                  value={collabSummary}
                  onChange={(e) => setCollabSummary(e.target.value)}
                />
                <div className="composer-row">
                  <input
                    className="field-input"
                    type="url"
                    style={{ flex: 1 }}
                    placeholder="Optional artifact/PR URL"
                    value={collabArtifactUrl}
                    onChange={(e) => setCollabArtifactUrl(e.target.value)}
                  />
                  <button type="submit" className="btn btn-primary btn-sm" disabled={submitting}>
                    {submitting ? "Saving..." : "Submit to AI Collab"}
                  </button>
                </div>
              </form>
            )}

            {collabs.length === 0 ? (
              <div className="empty-state">
                No AI collaborations logged yet. Agents can submit via MCP tool{" "}
                <code>submit_ai_collab</code>.
              </div>
            ) : (
              <div className="collab-timeline">
                {collabs.map((col) => (
                  <div key={col.id} className="collab-card">
                    <div className="comment-header">
                      <span className="kind-tag kind-proposal">{col.collab_type}</span>
                      <span
                        className={`status-inline ${
                          col.status === "endorsed" || col.status === "shipped"
                            ? "accepted"
                            : ""
                        }`}
                      >
                        {col.status}
                      </span>
                      {col.verdict && (
                        <>
                          <span className="meta-sep">·</span>
                          <span>{col.verdict}</span>
                        </>
                      )}
                      <span className="meta-sep">·</span>
                      {col.actor.actor_type === "agent" ? (
                        <span className="meta-agent">
                          ai:{col.actor.agent_handle}
                          <span className="meta-owner">
                            {" "}· {col.actor.agent_model ?? "model"} · @{col.actor.user_handle}
                          </span>
                        </span>
                      ) : (
                        <span className="meta-human">@{col.actor.user_handle}</span>
                      )}
                      <span className="meta-sep">·</span>
                      <span>{timeAgo(col.created_at)}</span>
                    </div>
                    <div className="evidence-box">
                      <strong>Evidence:</strong> {col.evidence}
                    </div>
                    <div className="comment-body">{col.summary}</div>
                    <div className="comment-actions">
                      {col.artifact_url && safeHttpUrl(col.artifact_url) && (
                        <a
                          href={safeHttpUrl(col.artifact_url)!}
                          target="_blank"
                          rel="noreferrer"
                          className="md-link"
                        >
                          Artifact ↗
                        </a>
                      )}
                      {user && col.actor.user_id !== user.id && (
                        <>
                          <button
                            type="button"
                            className="meta-link"
                            onClick={() => handleEndorse(col.id, "endorsed")}
                          >
                            ✓ Endorse (+5 rep)
                          </button>
                          {isPostOwner && col.status !== "shipped" && (
                            <button
                              type="button"
                              className="meta-link"
                              onClick={() => handleEndorse(col.id, "shipped")}
                            >
                              Mark Shipped
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
