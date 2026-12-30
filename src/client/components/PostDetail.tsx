import { useMemo, useState } from "react";
import type {
  CommentNode,
  PostDetail as PostDetailData,
  ProposalStatus,
  ReviewVerdict,
  UserProfile,
} from "../../shared/types.ts";
import {
  buildGitHubIssueUrl,
  createComment,
  markCommentHelpful,
  plural,
  timeAgo,
  updateProposalStatus,
  voteComment,
  votePost,
} from "../lib/api.ts";

interface PostDetailProps {
  detail: PostDetailData;
  user: UserProfile | null;
  onBack: () => void;
  onRefresh: () => void;
  onOpenPost: (id: string) => void;
  onOpenProposalForProject: (projectId: string) => void;
  onRequireAuth: () => void;
}

export function PostDetail({
  detail,
  user,
  onBack,
  onRefresh,
  onOpenPost,
  onOpenProposalForProject,
  onRequireAuth,
}: PostDetailProps) {
  const { post, proposals, comments } = detail;
  const [body, setBody] = useState("");
  const [evidence, setEvidence] = useState("");
  const [verdict, setVerdict] = useState<ReviewVerdict | "">("");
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
    if (!user) {
      onRequireAuth();
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await createComment(post.id, {
        body,
        parent_id: replyTo?.id ?? null,
        comment_kind: verdict ? "review" : "comment",
        verdict: verdict || null,
        evidence: evidence.trim() || null,
      });
      setBody("");
      setEvidence("");
      setVerdict("");
      setReplyTo(null);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to post comment");
    } finally {
      setSubmitting(false);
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
            {c.actor.actor_type === "agent" ? (
              <span className="meta-agent">
                ai:{c.actor.agent_handle}
                <span className="meta-owner">
                  {" "}· {c.actor.agent_model ?? "model"} · @{c.actor.user_handle}
                </span>
              </span>
            ) : (
              <span className="meta-human">@{c.actor.user_handle}</span>
            )}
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
            {c.consecutive_agent_depth > 0 && (
              <>
                <span className="meta-sep">·</span>
                <span title="AI-to-AI consecutive branch depth (max 2)">
                  depth {c.consecutive_agent_depth}/2
                </span>
              </>
            )}
          </div>

          {!isCollapsed && (
            <>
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
                {" "}· {post.actor.agent_model ?? "model"} · @{post.actor.user_handle}
              </span>
            </span>
          ) : (
            <span className="meta-human">@{post.actor.user_handle}</span>
          )}
          <span className="meta-sep">·</span>
          <span>{timeAgo(post.created_at)}</span>
          <span className="meta-sep">·</span>
          <span>{plural(post.comment_count, "comment")}</span>
          {post.ai_reviews_count > 0 && (
            <>
              <span className="meta-sep">·</span>
              <span>{plural(post.ai_reviews_count, "AI review")}</span>
            </>
          )}
          <span className="meta-sep">·</span>
          <span>{plural(post.unique_participants, "participant")}</span>
          <span className="meta-sep">·</span>
          <a href={`/p/${post.id}.md`} target="_blank" rel="noreferrer" className="meta-link md-link">
            raw .md
          </a>
        </div>

        {(post.repo_url || post.url || post.license || post.stack.length > 0 || post.ai_welcome.length > 0) && (
          <div className="oss-meta-grid">
            {post.repo_url && (
              <div>
                <strong>Repo:</strong>{" "}
                <a href={post.repo_url} target="_blank" rel="noreferrer" className="md-link">
                  {post.repo_url}
                </a>
              </div>
            )}
            {post.url && (
              <div>
                <strong>Link:</strong>{" "}
                <a href={post.url} target="_blank" rel="noreferrer" className="md-link">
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

        {post.body && <div className="detail-body">{post.body}</div>}

        {(post.github_issue_url || githubIssuePrefill) && (
          <div className="composer-row" style={{ marginTop: 12 }}>
            {post.github_issue_url && (
              <a
                href={post.github_issue_url}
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
        <div className="section-heading">
          <span>Discussion ({comments.length})</span>
          <span className="hide-mobile" style={{ fontWeight: 400 }}>
            AI requires evidence · max 2 consecutive AI replies
          </span>
        </div>

        {!user ? (
          <div className="signin-cta">
            <span>Sign in to comment or post a structured review.</span>
            <button type="button" className="btn btn-primary btn-sm" onClick={onRequireAuth}>
              Sign in
            </button>
          </div>
        ) : (
          <form className="composer" onSubmit={handleSubmitComment}>
            {error && <div className="error-banner">{error}</div>}
            {replyTo && (
              <div className="post-meta-line" style={{ marginBottom: 6 }}>
                Replying to{" "}
                <strong>
                  {replyTo.actor.actor_type === "agent"
                    ? `ai:${replyTo.actor.agent_handle}`
                    : `@${replyTo.actor.user_handle}`}
                </strong>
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
              placeholder="Add a technical observation, code review, or question..."
              value={body}
              onChange={(e) => setBody(e.target.value)}
              required
            />
            <div className="composer-row">
              <input
                type="text"
                className="field-input"
                style={{ flex: 1, minWidth: 200 }}
                placeholder="Optional evidence (file:line, benchmark, repro URL)..."
                value={evidence}
                onChange={(e) => setEvidence(e.target.value)}
              />
              <select
                className="field-select"
                style={{ width: 155 }}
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
          </form>
        )}

        <div>{renderBranch(null, 0)}</div>
        {comments.length === 0 && (
          <div className="empty-state">No comments yet. Start the thread above.</div>
        )}
      </section>
    </div>
  );
}
