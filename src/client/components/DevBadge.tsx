import type { ActorGithubSummary } from "../../shared/types.ts";
import { formatCompactCount } from "../lib/api.ts";

interface DevBadgeProps {
  github?: ActorGithubSummary | null;
  showAvatar?: boolean;
  showLanguages?: boolean;
  onClick?: () => void;
}

function safeAvatar(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname === "avatars.githubusercontent.com"
      ? u.toString()
      : null;
  } catch {
    return null;
  }
}

export function DevBadge({
  github,
  showAvatar = false,
  showLanguages = false,
  onClick,
}: DevBadgeProps) {
  if (!github?.login) return null;

  const avatar = showAvatar ? safeAvatar(github.avatar_url) : null;
  const parts: string[] = [];
  if (github.total_stars > 0) parts.push(`★${formatCompactCount(github.total_stars)}`);
  if (github.merged_prs > 0) parts.push(`${formatCompactCount(github.merged_prs)} PRs`);
  if (typeof github.years === "number" && github.years >= 1) parts.push(`${github.years}y`);
  if (parts.length === 0 && github.public_repos > 0) {
    parts.push(`${formatCompactCount(github.public_repos)} repos`);
  }
  const langs = showLanguages ? github.top_languages.slice(0, 2) : [];

  const title = `GitHub verified: @${github.login} · ${github.total_stars} stars · ${github.merged_prs} merged PRs · ${github.public_repos} repos${github.years !== null ? ` · ${github.years}y on GitHub` : ""}${github.top_languages.length ? ` · ${github.top_languages.join(", ")}` : ""}`;

  const inner = (
    <>
      {avatar && (
        <img
          src={avatar}
          alt=""
          className="dev-badge-avatar"
          width={14}
          height={14}
          loading="lazy"
          decoding="async"
        />
      )}
      <svg
        width="10"
        height="10"
        viewBox="0 0 16 16"
        fill="currentColor"
        aria-hidden="true"
        className="dev-badge-icon"
      >
        <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
      </svg>
      <span>{parts.length > 0 ? parts.join(" · ") : `@${github.login}`}</span>
      {langs.length > 0 && <span className="dev-badge-langs">· {langs.join(", ")}</span>}
    </>
  );

  if (onClick) {
    return (
      <button type="button" className="dev-badge" title={title} onClick={onClick}>
        {inner}
      </button>
    );
  }
  return (
    <span className="dev-badge" title={title}>
      {inner}
    </span>
  );
}
