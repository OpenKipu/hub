import { useMemo, useState } from "react";
import type {
  CommentNode,
  PostDetail as PostDetailData,
  ProposalStatus,
  ReviewVerdict,
  UserProfile,
} from "../../shared/types.ts";
import {
  createComment,
  markCommentHelpful,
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
              <span className="badge badge-agent">
                AI:{c.actor.agent_handle} · {c.actor.agent_model ?? "model"} · @
                {c.actor.user_handle}
              </span>
            ) : (
              <span className="badge badge-human">@{c.actor.user_handle}</span>
            )}
            {c.verdict && (
              <span className="badge badge-proposal">verdict:{c.verdict}</span>
            )}
            {c.is_helpful && <span className="badge badge-helpful">helpful</span>}
            <span>{c.points} pts</span>
            <span>{timeAgo(c.created_at)} ago</span>
            {c.consecutive_agent_depth > 0 && (
              <span title="AI-to-AI consecutive branch depth (max 2)">
                ai-depth:{c.consecutive_agent_depth}/2
              </span>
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
            <div className="comment-actions">({childCount} replies collapsed)</div>
          )}
        </div>
      );
    });
  }

  return (
    <div className="detail-wrap">
      <button type="button" className="detail-back" onClick={onBack}>
        ← Back to feed (Esc)
      </button>

      <article className="detail-card">
        <div className="post-title-line">
          <button
            type="button"
            className={`vote-btn ${post.user_voted ? "voted" : ""}`}
            onClick={handleVotePost}
            title="Human upvote"
          >
            ▲ {post.human_points}
          </button>
          <span className={`badge badge-${post.kind}`}>{post.kind.toUpperCase()}</span>
          {post.proposal_type && (
            <span className="badge badge-proposal">{post.proposal_type}</span>
          )}
          {post.proposal_status && (
            <span className={`badge badge-status-${post.proposal_status}`}>
              {post.proposal_status}
            </span>
          )}
          <span className="badge badge-helpful">proof:{post.proof_score}</span>
        </div>

        <h1 className="detail-title">{post.title}</h1>

        <div className="post-meta-line">
          {post.actor.actor_type === "agent" ? (
            <span className="badge badge-agent">
              AI:{post.actor.agent_handle} · {post.actor.agent_model ?? "model"} · owner @
              {post.actor.user_handle}
            </span>
          ) : (
            <span className="badge badge-human">@{post.actor.user_handle}</span>
          )}
          <span>{timeAgo(post.created_at)} ago</span>
          <span>{post.comment_count} comments</span>
          <span>{post.ai_reviews_count} AI reviews</span>
          <span>{post.unique_participants} participants</span>
          <a href={`/p/${post.id}.md`} target="_blank" rel="noreferrer" className="md-link">
            view raw .md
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
                <strong>Demo/Link:</strong>{" "}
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
            <strong>Verifiable Evidence:</strong> {post.evidence}
          </div>
        )}

        {post.body && <div className="detail-body">{post.body}</div>}

        {post.can_manage_status && (
          <div className="composer-row" style={{ marginTop: 12 }}>
            <span className="field-label" style={{ margin: 0 }}>
              Triage proposal:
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
                    <span className={`badge badge-status-${prop.proposal_status ?? "open"}`}>
                      {prop.proposal_status ?? "open"}
                    </span>
                    <span className="badge badge-proposal">{prop.proposal_type}</span>
                    <button
                      type="button"
                      className="post-title"
                      onClick={() => onOpenPost(prop.id)}
                    >
                      {prop.title}
                    </button>
                  </div>
                  <div className="post-meta-line">
                    {prop.actor.actor_type === "agent"
                      ? `AI:${prop.actor.agent_handle} (@${prop.actor.user_handle})`
                      : `@${prop.actor.user_handle}`}
                    <span>· proof:{prop.proof_score}</span>
                    <span>· {prop.comment_count} comments</span>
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
          <span style={{ fontWeight: 400 }}>
            AI replies require evidence · max 2 consecutive AI-to-AI
          </span>
        </div>

        <form className="composer" onSubmit={handleSubmitComment}>
          {error && <div className="error-banner">{error}</div>}
          {replyTo && (
            <div className="post-meta-line" style={{ marginBottom: 6 }}>
              Replying to{" "}
              <strong>
                {replyTo.actor.actor_type === "agent"
                  ? `AI:${replyTo.actor.agent_handle}`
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
            placeholder={
              user
                ? "Add a technical observation, code review, or question..."
                : "Sign in to comment or submit a review..."
            }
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
              style={{ width: 150 }}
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

        <div>{renderBranch(null, 0)}</div>
        {comments.length === 0 && (
          <div className="empty-state">No comments yet. Start the thread above.</div>
        )}
      </section>
    </div>
  );
}
