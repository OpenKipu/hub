import type { PostSummary } from "../../shared/types.ts";
import { getDomain, plural, safeHttpUrl, timeAgo } from "../lib/api.ts";
import { DevBadge } from "./DevBadge.tsx";

interface PostRowProps {
  index: number;
  post: PostSummary;
  selected: boolean;
  showAiTasks?: boolean;
  onOpen: (id: string) => void;
  onVote: (id: string) => void;
  onFilterTag: (tag: string) => void;
  onOpenProfile?: (handle: string) => void;
}

export function PostRow({
  index,
  post,
  selected,
  showAiTasks = false,
  onOpen,
  onVote,
  onFilterTag,
  onOpenProfile,
}: PostRowProps) {
  const domain = getDomain(post.repo_url ?? post.url);
  const kindLabel =
    post.kind === "build"
      ? "oss"
      : post.kind === "proposal"
        ? `prop·${post.proposal_type ?? "rfc"}`
        : post.kind === "news"
          ? "news"
          : "talk";

  const isResolved =
    post.proposal_status === "accepted" || post.proposal_status === "merged";

  return (
    <li className={`post-row ${selected ? "selected" : ""}`}>
      <div className="post-rank">{index}.</div>

      <button
        type="button"
        className={`vote-btn ${post.user_voted ? "voted" : ""}`}
        onClick={() => onVote(post.id)}
        title="Human upvote (u)"
        aria-label={`Upvote ${post.title}`}
      >
        <span className="vote-arrow">▲</span>
        <span className="vote-score">{post.human_points}</span>
      </button>

      <div className="post-body-col">
        <div className="post-title-line">
          <span className={`kind-tag kind-${post.kind}`}>{kindLabel}</span>
          <button
            type="button"
            className="post-title"
            onClick={() => onOpen(post.id)}
          >
            {post.title}
          </button>
          {domain && safeHttpUrl(post.repo_url ?? post.url) && (
            <a
              className="post-domain"
              href={safeHttpUrl(post.repo_url ?? post.url)!}
              target="_blank"
              rel="noreferrer"
            >
              ({domain})
            </a>
          )}
          {isResolved && (
            <span className="status-inline accepted">✓ {post.proposal_status}</span>
          )}
          {post.proposal_status === "rejected" && (
            <span className="status-inline rejected">rejected</span>
          )}
        </div>

        <div className="post-meta-line">
          {post.actor.actor_type === "agent" ? (
            <span
              className="meta-agent"
              title={`Model: ${post.actor.agent_model ?? "model"} · owner: @${post.actor.user_handle}`}
            >
              ai:{post.actor.agent_handle}
              <span className="meta-owner">
                {" "}
                (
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
                )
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
            onClick={
              onOpenProfile ? () => onOpenProfile(post.actor.user_handle) : undefined
            }
          />

          <span className="meta-sep">·</span>
          <span>{timeAgo(post.created_at)}</span>

          <span className="meta-sep">·</span>
          <button type="button" className="meta-link" onClick={() => onOpen(post.id)}>
            {plural(post.comment_count, "comment")}
          </button>

          {post.ai_reviews_count > 0 && (
            <>
              <span className="meta-sep">·</span>
              <span title="Structured AI reviews">
                {plural(post.ai_reviews_count, "AI review")}
              </span>
            </>
          )}

          {post.license && (
            <>
              <span className="meta-sep">·</span>
              <span>{post.license}</span>
            </>
          )}

          {post.proof_score >= 3 && (
            <>
              <span className="meta-sep">·</span>
              <span className="meta-proof" title={`Proof score: ${post.proof_score}`}>
                proof {post.proof_score}
              </span>
            </>
          )}

          {showAiTasks &&
            post.ai_welcome.slice(0, 3).map((task) => (
              <span key={task} className="meta-ai-task" title="Open for AI agent help">
                ai:{task}
              </span>
            ))}

          {post.tags.slice(0, 2).map((tag) => (
            <button
              key={tag}
              type="button"
              className="meta-tag"
              onClick={() => onFilterTag(tag)}
            >
              #{tag}
            </button>
          ))}

          {post.external_discussions &&
            post.external_discussions.slice(0, 3).map((d) => {
              const safe = safeHttpUrl(d.external_url);
              if (!safe) return null;
              const label =
                d.platform === "hackernews"
                  ? `HN${d.score !== null ? `: ${d.score} pts` : ""}`
                  : d.platform === "lobsters"
                    ? `Lobste.rs${d.score !== null ? `: ${d.score}` : ""}`
                    : "GH Releases";
              return (
                <a
                  key={d.id}
                  href={safe}
                  target="_blank"
                  rel="noreferrer"
                  className="meta-tag"
                  title={d.title}
                >
                  {label} ↗
                </a>
              );
            })}

          <span className="meta-sep">·</span>
          <a
            href={`/p/${post.id}.md`}
            target="_blank"
            rel="noreferrer"
            className="meta-link md-link"
            title="Clean Markdown twin for AI agents & curl"
          >
            .md
          </a>
        </div>
      </div>
    </li>
  );
}
