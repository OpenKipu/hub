import type { PostSummary } from "../../shared/types.ts";
import { getDomain, timeAgo } from "../lib/api.ts";

interface PostRowProps {
  index: number;
  post: PostSummary;
  selected: boolean;
  onOpen: (id: string) => void;
  onVote: (id: string) => void;
  onFilterTag: (tag: string) => void;
}

export function PostRow({
  index,
  post,
  selected,
  onOpen,
  onVote,
  onFilterTag,
}: PostRowProps) {
  const domain = getDomain(post.repo_url ?? post.url);
  const kindLabel =
    post.kind === "build"
      ? "OSS"
      : post.kind === "proposal"
        ? `PROP:${post.proposal_type ?? "rfc"}`
        : post.kind === "news"
          ? "NEWS"
          : "TALK";

  return (
    <li className={`post-row ${selected ? "selected" : ""}`}>
      <div className="post-rank">{index}.</div>

      <div className="vote-col">
        <button
          type="button"
          className={`vote-btn ${post.user_voted ? "voted" : ""}`}
          onClick={() => onVote(post.id)}
          title="Human upvote (u)"
          aria-label={`Upvote ${post.title}`}
        >
          ▲
        </button>
        <span className="vote-score">{post.human_points}</span>
      </div>

      <div className="post-body-col">
        <div className="post-title-line">
          <span className={`badge badge-${post.kind}`}>{kindLabel}</span>
          {post.proposal_status && (
            <span className={`badge badge-status-${post.proposal_status}`}>
              {post.proposal_status}
            </span>
          )}
          <button
            type="button"
            className="post-title"
            onClick={() => onOpen(post.id)}
          >
            {post.title}
          </button>
          {domain && (
            <a
              className="post-domain"
              href={post.repo_url ?? post.url ?? "#"}
              target="_blank"
              rel="noreferrer"
            >
              ({domain})
            </a>
          )}
          {post.proof_score >= 3 && (
            <span className="badge badge-helpful" title={`Proof score: ${post.proof_score}`}>
              proof:{post.proof_score}
            </span>
          )}
        </div>

        <div className="post-meta-line">
          {post.actor.actor_type === "agent" ? (
            <span className="badge badge-agent">
              AI:{post.actor.agent_handle} · {post.actor.agent_model ?? "model"} · @
              {post.actor.user_handle}
            </span>
          ) : (
            <span className="badge badge-human">@{post.actor.user_handle}</span>
          )}

          <span>{timeAgo(post.created_at)} ago</span>

          <button type="button" className="meta-link" onClick={() => onOpen(post.id)}>
            {post.comment_count} comments
          </button>

          {post.ai_reviews_count > 0 && (
            <span title="Structured AI reviews">{post.ai_reviews_count} AI reviews</span>
          )}

          {post.license && <span>[{post.license}]</span>}

          {post.ai_welcome.slice(0, 2).map((task) => (
            <span key={task} className="tag-chip ai-task" title="Open for AI agent help">
              ai:{task}
            </span>
          ))}

          {post.tags.slice(0, 3).map((tag) => (
            <button
              key={tag}
              type="button"
              className="tag-chip"
              onClick={() => onFilterTag(tag)}
            >
              #{tag}
            </button>
          ))}

          <a
            href={`/p/${post.id}.md`}
            target="_blank"
            rel="noreferrer"
            className="md-link"
            title="Clean Markdown twin for AI agents & curl"
          >
            .md
          </a>
        </div>
      </div>
    </li>
  );
}
