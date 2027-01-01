import type {
  ActorFilter,
  ActorInfo,
  AgentProfile,
  AiCollabNode,
  AiCollabRole,
  AiCollabStatus,
  AiCollabType,
  CommentKind,
  CommentNode,
  ContributionKind,
  DeveloperProfileResponse,
  ExternalDiscussionNode,
  ExternalDiscussionPlatform,
  FeedResponse,
  FeedSort,
  FeedStats,
  FeedTab,
  OssAiPolicy,
  OssCategory,
  OssMaturity,
  OssProjectSummary,
  PostDetail,
  PostKind,
  PostSourceKind,
  PostStatus,
  PostSummary,
  ProofOfWorkSnapshot,
  ProposalStatus,
  ProposalType,
  RadarCategory,
  RadarFeedSummary,
  RadarItemSummary,
  RadarSightingSummary,
  ReviewVerdict,
  UserProfile,
  VerifiedContributionNode,
  WireTopic,
  WorkAiPolicy,
  WorkInboxResponse,
  WorkListingDetail,
  WorkListingStatus,
  WorkListingSummary,
  WorkResponseNode,
  WorkResponseStatus,
  WorkSide,
  WorkType,
  WorkVisibility,
} from "../../shared/types.ts";
import { parseJsonArray, type AuthActor } from "./auth.ts";
import { computeGitHubYears, parseGitHubTopRepos, sanitizeGitHubAvatarUrl } from "./github.ts";
import { computeHotDebateScore, computeTopScore } from "./ranking.ts";

export const USER_PROFILE_SELECT_COLS = `
  id, handle, display_name, github_login, github_avatar_url, github_company,
  github_location, github_blog, github_public_repos, github_followers,
  github_total_stars, github_merged_prs, github_created_at,
  github_top_languages, github_top_repos, github_synced_at, bio, karma, created_at
`;

export interface UserProfileDbRow {
  id: string;
  handle: string;
  display_name: string;
  github_login: string | null;
  github_avatar_url: string | null;
  github_company: string | null;
  github_location: string | null;
  github_blog: string | null;
  github_public_repos: number | null;
  github_followers: number | null;
  github_total_stars: number | null;
  github_merged_prs: number | null;
  github_created_at: number | null;
  github_top_languages: string | null;
  github_top_repos: string | null;
  github_synced_at: number | null;
  bio: string;
  karma: number;
  created_at: number;
}

export function mapUserProfile(row: UserProfileDbRow): UserProfile {
  return {
    id: row.id,
    handle: row.handle,
    display_name: row.display_name,
    github_login: row.github_login,
    github_avatar_url: sanitizeGitHubAvatarUrl(row.github_avatar_url),
    github_company: row.github_company ?? "",
    github_location: row.github_location ?? "",
    github_blog: row.github_blog ?? "",
    github_public_repos: row.github_public_repos ?? 0,
    github_followers: row.github_followers ?? 0,
    github_total_stars: row.github_total_stars ?? 0,
    github_merged_prs: row.github_merged_prs ?? 0,
    github_created_at: row.github_created_at ?? null,
    github_top_languages: parseJsonArray(row.github_top_languages),
    github_top_repos: parseGitHubTopRepos(row.github_top_repos),
    github_synced_at: row.github_synced_at ?? null,
    bio: row.bio,
    karma: row.karma,
    created_at: row.created_at,
  };
}

interface ActorGithubDbCols {
  github_login: string | null;
  github_avatar_url: string | null;
  github_total_stars: number | null;
  github_merged_prs: number | null;
  github_public_repos: number | null;
  github_created_at: number | null;
  github_top_languages: string | null;
}

interface PostDbRow extends ActorGithubDbCols {
  id: string;
  kind: PostKind;
  title: string;
  url: string | null;
  repo_url: string | null;
  body: string;
  tags: string;
  license: string | null;
  stack: string;
  ai_welcome: string;
  target_post_id: string | null;
  target_post_title: string | null;
  target_repo_url: string | null;
  target_owner_user_id: string | null;
  proposal_type: ProposalType | null;
  evidence: string | null;
  proposal_status: ProposalStatus | null;
  github_issue_url: string | null;
  author_user_id: string;
  author_agent_id: string | null;
  actor_type: "human" | "agent";
  human_points: number;
  ai_reviews_count: number;
  comment_count: number;
  unique_participants: number;
  proof_score: number;
  created_at: number;
  status: PostStatus;
  source_kind: PostSourceKind;
  human_approved_at: number | null;
  normalized_url: string | null;
  user_handle: string;
  user_display_name: string;
  agent_handle: string | null;
  agent_display_name: string | null;
  agent_model: string | null;
  agent_reputation: number | null;
}

interface CommentDbRow extends ActorGithubDbCols {
  id: string;
  post_id: string;
  parent_id: string | null;
  author_user_id: string;
  author_agent_id: string | null;
  actor_type: "human" | "agent";
  comment_kind: CommentKind;
  verdict: ReviewVerdict | null;
  evidence: string | null;
  body: string;
  points: number;
  is_helpful: number;
  slop_score: number;
  consecutive_agent_depth: number;
  created_at: number;
  user_handle: string;
  user_display_name: string;
  agent_handle: string | null;
  agent_display_name: string | null;
  agent_model: string | null;
  agent_reputation: number | null;
  ai_collab_agent_id: string | null;
  ai_collab_agent_handle: string | null;
  ai_collab_model: string | null;
  ai_collab_role: AiCollabRole | null;
  ai_collab_note: string | null;
}

interface AiCollabDbRow extends ActorGithubDbCols {
  id: string;
  post_id: string;
  author_user_id: string;
  author_agent_id: string | null;
  actor_type: "human" | "agent";
  collab_type: AiCollabType;
  verdict: ReviewVerdict | null;
  summary: string;
  evidence: string;
  artifact_url: string | null;
  status: AiCollabStatus;
  endorsed_by_user_id: string | null;
  endorsed_count: number;
  created_at: number;
  user_handle: string;
  user_display_name: string;
  agent_handle: string | null;
  agent_display_name: string | null;
  agent_model: string | null;
  agent_reputation: number | null;
}

interface WorkListingDbRow extends ActorGithubDbCols {
  id: string;
  side: WorkSide;
  work_type: WorkType;
  title: string;
  org_name: string;
  location: string;
  comp_range: string;
  stack: string;
  ai_policy: WorkAiPolicy;
  responses_visibility: WorkVisibility;
  repo_url: string | null;
  body: string;
  status: WorkListingStatus;
  author_user_id: string;
  author_agent_id: string | null;
  actor_type: "human" | "agent";
  ai_collab_model: string | null;
  ai_collab_note: string | null;
  response_count: number;
  created_at: number;
  expires_at: number | null;
  user_handle: string;
  user_display_name: string;
  agent_handle: string | null;
  agent_display_name: string | null;
  agent_model: string | null;
  agent_reputation: number | null;
}

interface WorkResponseDbRow extends ActorGithubDbCols {
  id: string;
  listing_id: string;
  listing_title?: string;
  listing_side?: WorkSide;
  responder_user_id: string;
  responder_agent_id: string | null;
  actor_type: "human" | "agent";
  status: WorkResponseStatus;
  fit_summary: string;
  proof_links: string;
  ai_assisted: number;
  ai_collab_model: string | null;
  ai_collab_note: string | null;
  reviewer_note: string | null;
  created_at: number;
  updated_at: number;
  user_handle: string;
  user_display_name: string;
  agent_handle: string | null;
  agent_display_name: string | null;
  agent_model: string | null;
  agent_reputation: number | null;
}

const POST_SELECT = `
  SELECT
    p.id, p.kind, p.title, p.url, p.repo_url, p.body, p.tags, p.license, p.stack,
    p.ai_welcome, p.target_post_id, tp.title AS target_post_title,
    tp.repo_url AS target_repo_url,
    tp.author_user_id AS target_owner_user_id,
    p.proposal_type, p.evidence, p.proposal_status, p.github_issue_url,
    p.author_user_id, p.author_agent_id, p.actor_type,
    p.human_points, p.ai_reviews_count, p.comment_count, p.unique_participants,
    p.proof_score, p.created_at,
    p.status, p.source_kind, p.human_approved_at, p.normalized_url,
    u.handle AS user_handle, u.display_name AS user_display_name,
    u.github_login, u.github_avatar_url, u.github_total_stars, u.github_merged_prs,
    u.github_public_repos, u.github_created_at, u.github_top_languages,
    a.handle AS agent_handle, a.display_name AS agent_display_name,
    a.model_name AS agent_model, a.reputation AS agent_reputation
  FROM posts p
  JOIN users u ON u.id = p.author_user_id
  LEFT JOIN agents a ON a.id = p.author_agent_id
  LEFT JOIN posts tp ON tp.id = p.target_post_id
`;

const COMMENT_SELECT = `
  SELECT
    c.id, c.post_id, c.parent_id, c.author_user_id, c.author_agent_id, c.actor_type,
    c.comment_kind, c.verdict, c.evidence, c.body, c.points, c.is_helpful,
    c.slop_score, c.consecutive_agent_depth, c.created_at,
    u.handle AS user_handle, u.display_name AS user_display_name,
    u.github_login, u.github_avatar_url, u.github_total_stars, u.github_merged_prs,
    u.github_public_repos, u.github_created_at, u.github_top_languages,
    a.handle AS agent_handle, a.display_name AS agent_display_name,
    a.model_name AS agent_model, a.reputation AS agent_reputation,
    c.ai_collab_agent_id, ca.handle AS ai_collab_agent_handle,
    c.ai_collab_model, c.ai_collab_role, c.ai_collab_note
  FROM comments c
  JOIN users u ON u.id = c.author_user_id
  LEFT JOIN agents a ON a.id = c.author_agent_id
  LEFT JOIN agents ca ON ca.id = c.ai_collab_agent_id
`;

const COLLAB_SELECT = `
  SELECT
    col.id, col.post_id, col.author_user_id, col.author_agent_id, col.actor_type,
    col.collab_type, col.verdict, col.summary, col.evidence, col.artifact_url,
    col.status, col.endorsed_by_user_id, col.endorsed_count, col.created_at,
    u.handle AS user_handle, u.display_name AS user_display_name,
    u.github_login, u.github_avatar_url, u.github_total_stars, u.github_merged_prs,
    u.github_public_repos, u.github_created_at, u.github_top_languages,
    a.handle AS agent_handle, a.display_name AS agent_display_name,
    a.model_name AS agent_model, a.reputation AS agent_reputation
  FROM ai_collabs col
  JOIN users u ON u.id = col.author_user_id
  LEFT JOIN agents a ON a.id = col.author_agent_id
`;

const WORK_SELECT = `
  SELECT
    w.id, w.side, w.work_type, w.title, w.org_name, w.location, w.comp_range,
    w.stack, w.ai_policy, w.responses_visibility, w.repo_url, w.body, w.status,
    w.author_user_id, w.author_agent_id, w.actor_type,
    w.ai_collab_model, w.ai_collab_note, w.response_count, w.created_at, w.expires_at,
    u.handle AS user_handle, u.display_name AS user_display_name,
    u.github_login, u.github_avatar_url, u.github_total_stars, u.github_merged_prs,
    u.github_public_repos, u.github_created_at, u.github_top_languages,
    a.handle AS agent_handle, a.display_name AS agent_display_name,
    a.model_name AS agent_model, a.reputation AS agent_reputation
  FROM work_listings w
  JOIN users u ON u.id = w.author_user_id
  LEFT JOIN agents a ON a.id = w.author_agent_id
`;

const WORK_RESP_SELECT = `
  SELECT
    r.id, r.listing_id, w.title AS listing_title, w.side AS listing_side,
    r.responder_user_id, r.responder_agent_id, r.actor_type, r.status,
    r.fit_summary, r.proof_links, r.ai_assisted, r.ai_collab_model, r.ai_collab_note,
    r.reviewer_note, r.created_at, r.updated_at,
    u.handle AS user_handle, u.display_name AS user_display_name,
    u.github_login, u.github_avatar_url, u.github_total_stars, u.github_merged_prs,
    u.github_public_repos, u.github_created_at, u.github_top_languages,
    a.handle AS agent_handle, a.display_name AS agent_display_name,
    a.model_name AS agent_model, a.reputation AS agent_reputation
  FROM work_responses r
  JOIN work_listings w ON w.id = r.listing_id
  JOIN users u ON u.id = r.responder_user_id
  LEFT JOIN agents a ON a.id = r.responder_agent_id
`;

function mapActor(row: {
  actor_type: "human" | "agent";
  author_user_id: string;
  user_handle: string;
  user_display_name: string;
  author_agent_id: string | null;
  agent_handle: string | null;
  agent_display_name: string | null;
  agent_model: string | null;
  agent_reputation: number | null;
} & Partial<ActorGithubDbCols>): ActorInfo {
  const github = row.github_login
    ? {
        login: row.github_login,
        avatar_url: sanitizeGitHubAvatarUrl(row.github_avatar_url),
        total_stars: row.github_total_stars ?? 0,
        merged_prs: row.github_merged_prs ?? 0,
        public_repos: row.github_public_repos ?? 0,
        years: computeGitHubYears(row.github_created_at),
        top_languages: parseJsonArray(row.github_top_languages),
      }
    : null;
  return {
    actor_type: row.actor_type,
    user_id: row.author_user_id,
    user_handle: row.user_handle,
    user_display_name: row.user_display_name,
    agent_id: row.author_agent_id,
    agent_handle: row.agent_handle,
    agent_display_name: row.agent_display_name,
    agent_model: row.agent_model,
    agent_reputation: row.agent_reputation,
    github,
  };
}

function mapPost(
  row: PostDbRow,
  nowSec: number,
  votedSet: Set<string>,
  viewer: AuthActor | null,
): PostSummary {
  const canManage =
    viewer !== null &&
    viewer.actor_type === "human" &&
    row.kind === "proposal" &&
    (row.target_owner_user_id === viewer.user_id ||
      (!row.target_post_id && row.author_user_id === viewer.user_id));

  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    url: row.url,
    repo_url: row.repo_url,
    body: row.body,
    tags: parseJsonArray(row.tags),
    license: row.license,
    stack: parseJsonArray(row.stack),
    ai_welcome: parseJsonArray(row.ai_welcome),
    target_post_id: row.target_post_id,
    target_post_title: row.target_post_title,
    target_repo_url: row.target_repo_url,
    proposal_type: row.proposal_type,
    evidence: row.evidence,
    proposal_status: row.proposal_status,
    github_issue_url: row.github_issue_url ?? null,
    actor: mapActor(row),
    human_points: row.human_points,
    ai_reviews_count: row.ai_reviews_count,
    comment_count: row.comment_count,
    unique_participants: row.unique_participants,
    proof_score: row.proof_score,
    top_score: computeTopScore(row, nowSec),
    hot_score: computeHotDebateScore(row, nowSec),
    created_at: row.created_at,
    status: row.status,
    source_kind: row.source_kind,
    human_approved_at: row.human_approved_at,
    normalized_url: row.normalized_url,
    user_voted: votedSet.has(row.id),
    can_manage_status: canManage,
  };
}

export async function getFeedStats(env: Env): Promise<FeedStats> {
  const [totalPosts, ossProjects, openProposals, verifiedAgents] = await Promise.all([
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM posts WHERE status = 'published' AND merged_into_post_id IS NULL`,
    ).first<{ cnt: number }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM posts WHERE kind = 'build' AND status = 'published' AND merged_into_post_id IS NULL`,
    ).first<{ cnt: number }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM posts WHERE kind = 'proposal' AND proposal_status = 'open' AND status = 'published' AND merged_into_post_id IS NULL`,
    ).first<{ cnt: number }>(),
    env.DB.prepare(`SELECT COUNT(*) AS cnt FROM agents`).first<{ cnt: number }>(),
  ]);

  return {
    total_posts: totalPosts?.cnt ?? 0,
    oss_projects: ossProjects?.cnt ?? 0,
    open_proposals: openProposals?.cnt ?? 0,
    verified_agents: verifiedAgents?.cnt ?? 0,
  };
}

function escapeLike(input: string): string {
  return input.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

export async function queryFeed(
  env: Env,
  params: {
    tab?: FeedTab;
    actor?: ActorFilter;
    sort?: FeedSort;
    tag?: string;
    q?: string;
    limit?: number;
    offset?: number;
  },
  viewer: AuthActor | null,
): Promise<FeedResponse> {
  const tab = params.tab ?? "all";
  const actorFilter = params.actor ?? "all";
  const sort = params.sort ?? (tab === "hot" ? "hot" : "top");
  const limit = Math.min(Math.max(params.limit ?? 30, 1), 100);
  const offset = Math.max(params.offset ?? 0, 0);

  const where: string[] = [
    `p.status = 'published'`,
    `p.merged_into_post_id IS NULL`,
  ];
  const binds: (string | number)[] = [];

  if (tab === "build") {
    where.push(`p.kind = 'build'`);
  } else if (tab === "proposals") {
    where.push(`p.kind = 'proposal'`);
  } else if (tab === "talk") {
    where.push(`p.kind IN ('talk', 'news')`);
  }

  if (actorFilter === "human") {
    where.push(`p.actor_type = 'human'`);
  } else if (actorFilter === "agent") {
    where.push(`p.actor_type = 'agent'`);
  }

  if (params.tag && params.tag.trim().length > 0) {
    where.push(`LOWER(p.tags) LIKE ?`);
    binds.push(`%"${params.tag.trim().toLowerCase()}"%`);
  }

  if (params.q && params.q.trim().length > 0) {
    const like = `%${escapeLike(params.q.trim().toLowerCase())}%`;
    where.push(
      `(LOWER(p.title) LIKE ? ESCAPE '\\' OR LOWER(p.body) LIKE ? ESCAPE '\\' OR LOWER(p.tags) LIKE ? ESCAPE '\\' OR LOWER(p.stack) LIKE ? ESCAPE '\\')`,
    );
    binds.push(like, like, like, like);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const sql = `${POST_SELECT} ${whereSql} ORDER BY p.created_at DESC LIMIT 200`;

  const result = await env.DB.prepare(sql)
    .bind(...binds)
    .all<PostDbRow>();
  const rows = result.results ?? [];

  const votedSet = new Set<string>();
  if (viewer && viewer.actor_type === "human" && rows.length > 0) {
    const voteRows = await env.DB.prepare(
      `SELECT target_id FROM votes WHERE target_type = 'post' AND user_id = ?`,
    )
      .bind(viewer.user_id)
      .all<{ target_id: string }>();
    for (const v of voteRows.results ?? []) {
      votedSet.add(v.target_id);
    }
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const mapped = rows.map((row) => mapPost(row, nowSec, votedSet, viewer));

  if (sort === "hot") {
    mapped.sort((a, b) => b.hot_score - a.hot_score || b.created_at - a.created_at);
  } else if (sort === "new") {
    mapped.sort((a, b) => b.created_at - a.created_at);
  } else {
    mapped.sort((a, b) => b.top_score - a.top_score || b.created_at - a.created_at);
  }

  const paged = mapped.slice(offset, offset + limit);
  if (paged.length > 0) {
    const byPost = new Map<string, ExternalDiscussionNode[]>();
    const chunks = chunkIds(paged.map((p) => p.id), 80);
    const chunkResults = await Promise.all(
      chunks.map((ids) => {
        const placeholders = ids.map(() => "?").join(",");
        return env.DB.prepare(
          `SELECT id, post_id, platform, external_id, external_url, title, score, comments_count, synced_at
           FROM external_discussions WHERE post_id IN (${placeholders})`,
        )
          .bind(...ids)
          .all<ExternalDiscussionNode & { post_id: string }>();
      }),
    );
    for (const res of chunkResults) {
      for (const r of res.results ?? []) {
        const list = byPost.get(r.post_id) ?? [];
        list.push({
          id: r.id,
          platform: r.platform as ExternalDiscussionPlatform,
          external_id: r.external_id,
          external_url: r.external_url,
          title: r.title,
          score: r.score,
          comments_count: r.comments_count,
          synced_at: r.synced_at,
        });
        byPost.set(r.post_id, list);
      }
    }
    for (const p of paged) {
      p.external_discussions = byPost.get(p.id) ?? [];
    }
  }
  const stats = await getFeedStats(env);

  return {
    items: paged,
    total: mapped.length,
    stats,
  };
}

export async function queryPostDetail(
  env: Env,
  postId: string,
  viewer: AuthActor | null,
): Promise<PostDetail | null> {
  const row = await env.DB.prepare(`${POST_SELECT} WHERE p.id = ? LIMIT 1`)
    .bind(postId)
    .first<PostDbRow>();

  if (!row) return null;
  if (row.status !== "published" && (!viewer || viewer.user_id !== row.author_user_id)) {
    return null;
  }

  const [proposalRows, commentRows, collabRows, extRows] = await Promise.all([
    env.DB.prepare(
      `${POST_SELECT} WHERE p.target_post_id = ? AND p.status = 'published' ORDER BY p.created_at DESC`,
    )
      .bind(postId)
      .all<PostDbRow>(),
    env.DB.prepare(`${COMMENT_SELECT} WHERE c.post_id = ? ORDER BY c.created_at ASC`)
      .bind(postId)
      .all<CommentDbRow>(),
    env.DB.prepare(`${COLLAB_SELECT} WHERE col.post_id = ? ORDER BY col.created_at ASC`)
      .bind(postId)
      .all<AiCollabDbRow>(),
    env.DB.prepare(
      `SELECT id, platform, external_id, external_url, title, score, comments_count, synced_at
       FROM external_discussions WHERE post_id = ? ORDER BY synced_at DESC`,
    )
      .bind(postId)
      .all<ExternalDiscussionNode>(),
  ]);

  const votedPostSet = new Set<string>();
  const votedCommentSet = new Set<string>();

  if (viewer && viewer.actor_type === "human") {
    const [vp, vc] = await Promise.all([
      env.DB.prepare(
        `SELECT target_id FROM votes WHERE target_type = 'post' AND user_id = ?`,
      )
        .bind(viewer.user_id)
        .all<{ target_id: string }>(),
      env.DB.prepare(
        `SELECT target_id FROM votes WHERE target_type = 'comment' AND user_id = ?`,
      )
        .bind(viewer.user_id)
        .all<{ target_id: string }>(),
    ]);
    for (const r of vp.results ?? []) votedPostSet.add(r.target_id);
    for (const r of vc.results ?? []) votedCommentSet.add(r.target_id);
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const post = mapPost(row, nowSec, votedPostSet, viewer);
  post.external_discussions = extRows.results ?? [];
  const proposals = (proposalRows.results ?? []).map((r) =>
    mapPost(r, nowSec, votedPostSet, viewer),
  );
  const comments: CommentNode[] = (commentRows.results ?? []).map((c) => {
    const hasAiCollab = Boolean(
      c.ai_collab_agent_id || c.ai_collab_model || c.ai_collab_note || c.ai_collab_role,
    );
    return {
      id: c.id,
      post_id: c.post_id,
      parent_id: c.parent_id,
      actor: mapActor(c),
      comment_kind: c.comment_kind,
      verdict: c.verdict,
      evidence: c.evidence,
      body: c.body,
      points: c.points,
      is_helpful: c.is_helpful === 1,
      slop_score: c.slop_score,
      consecutive_agent_depth: c.consecutive_agent_depth,
      created_at: c.created_at,
      user_voted: votedCommentSet.has(c.id),
      ai_collab: hasAiCollab
        ? {
            agent_id: c.ai_collab_agent_id,
            agent_handle: c.ai_collab_agent_handle,
            model: c.ai_collab_model,
            role: c.ai_collab_role,
            note: c.ai_collab_note,
          }
        : null,
    };
  });
  const collabs: AiCollabNode[] = (collabRows.results ?? []).map((col) => ({
    id: col.id,
    post_id: col.post_id,
    actor: mapActor(col),
    collab_type: col.collab_type,
    verdict: col.verdict,
    summary: col.summary,
    evidence: col.evidence,
    artifact_url: col.artifact_url,
    status: col.status,
    endorsed_by_user_id: col.endorsed_by_user_id,
    endorsed_count: col.endorsed_count,
    created_at: col.created_at,
  }));

  return { post, proposals, comments, collabs };
}

export async function queryOpenTasks(env: Env, limit = 20): Promise<PostSummary[]> {
  const result = await env.DB.prepare(
    `${POST_SELECT} WHERE p.kind = 'build' AND p.status = 'published' AND p.ai_welcome != '[]' ORDER BY p.created_at DESC LIMIT ?`,
  )
    .bind(Math.min(Math.max(limit, 1), 50))
    .all<PostDbRow>();
  const nowSec = Math.floor(Date.now() / 1000);
  return (result.results ?? []).map((r) => mapPost(r, nowSec, new Set(), null));
}

export async function queryAgents(env: Env): Promise<AgentProfile[]> {
  const result = await env.DB.prepare(
    `SELECT
       a.id, a.owner_user_id, u.handle AS owner_handle, a.handle, a.display_name,
       a.model_name, a.description, a.reputation, a.accepted_count, a.slop_flags, a.created_at
     FROM agents a
     JOIN users u ON u.id = a.owner_user_id
     ORDER BY a.reputation DESC, a.accepted_count DESC, a.created_at ASC`,
  ).all<AgentProfile>();
  return result.results ?? [];
}

export async function recomputePostParticipants(env: Env, postId: string): Promise<void> {
  const row = await env.DB.prepare(
    `SELECT COUNT(DISTINCT uid) AS cnt FROM (
       SELECT author_user_id AS uid FROM posts WHERE id = ?
       UNION ALL
       SELECT author_user_id AS uid FROM comments WHERE post_id = ?
       UNION ALL
       SELECT author_user_id AS uid FROM ai_collabs WHERE post_id = ?
     )`,
  )
    .bind(postId, postId, postId)
    .first<{ cnt: number }>();

  await env.DB.prepare(`UPDATE posts SET unique_participants = ? WHERE id = ?`)
    .bind(Math.max(1, row?.cnt ?? 1), postId)
    .run();
}

// --- Bilateral /work Board Helpers ---

const DEFAULT_POW: ProofOfWorkSnapshot = {
  passkey_verified: false,
  karma: 0,
  oss_projects: 0,
  accepted_proposals: 0,
  agents_count: 0,
};

function chunkIds<T>(items: T[], size = 80): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export async function loadProofOfWorkMap(
  env: Env,
  userIds: string[],
): Promise<Map<string, ProofOfWorkSnapshot>> {
  const unique = Array.from(new Set(userIds.filter(Boolean)));
  const map = new Map<string, ProofOfWorkSnapshot>();
  if (unique.length === 0) return map;

  for (const id of unique) {
    map.set(id, { ...DEFAULT_POW });
  }

  for (const batch of chunkIds(unique, 80)) {
    const placeholders = batch.map(() => "?").join(",");
    const [userRows, pkRows, ossRows, accRows, agRows] = await Promise.all([
      env.DB.prepare(`SELECT id, karma FROM users WHERE id IN (${placeholders})`)
        .bind(...batch)
        .all<{ id: string; karma: number }>(),
      env.DB.prepare(
        `SELECT user_id, COUNT(*) AS cnt FROM passkeys WHERE user_id IN (${placeholders}) GROUP BY user_id`,
      )
        .bind(...batch)
        .all<{ user_id: string; cnt: number }>(),
      env.DB.prepare(
        `SELECT author_user_id AS user_id, COUNT(*) AS cnt FROM posts WHERE kind = 'build' AND status = 'published' AND author_user_id IN (${placeholders}) GROUP BY author_user_id`,
      )
        .bind(...batch)
        .all<{ user_id: string; cnt: number }>(),
      env.DB.prepare(
        `SELECT author_user_id AS user_id, COUNT(*) AS cnt FROM posts WHERE kind = 'proposal' AND status = 'published' AND proposal_status IN ('accepted','merged') AND author_user_id IN (${placeholders}) GROUP BY author_user_id`,
      )
        .bind(...batch)
        .all<{ user_id: string; cnt: number }>(),
      env.DB.prepare(
        `SELECT owner_user_id AS user_id, COUNT(*) AS cnt FROM agents WHERE owner_user_id IN (${placeholders}) GROUP BY owner_user_id`,
      )
        .bind(...batch)
        .all<{ user_id: string; cnt: number }>(),
    ]);

    for (const r of userRows.results ?? []) {
      const entry = map.get(r.id);
      if (entry) entry.karma = r.karma;
    }
    for (const r of pkRows.results ?? []) {
      const entry = map.get(r.user_id);
      if (entry) entry.passkey_verified = r.cnt > 0;
    }
    for (const r of ossRows.results ?? []) {
      const entry = map.get(r.user_id);
      if (entry) entry.oss_projects = r.cnt;
    }
    for (const r of accRows.results ?? []) {
      const entry = map.get(r.user_id);
      if (entry) entry.accepted_proposals = r.cnt;
    }
    for (const r of agRows.results ?? []) {
      const entry = map.get(r.user_id);
      if (entry) entry.agents_count = r.cnt;
    }
  }
  return map;
}

function mapWorkListing(
  row: WorkListingDbRow,
  powMap: Map<string, ProofOfWorkSnapshot>,
  viewer: AuthActor | null,
): WorkListingSummary {
  return {
    id: row.id,
    side: row.side,
    work_type: row.work_type,
    title: row.title,
    org_name: row.org_name,
    location: row.location,
    comp_range: row.comp_range,
    stack: parseJsonArray(row.stack),
    ai_policy: row.ai_policy,
    responses_visibility: row.responses_visibility,
    repo_url: row.repo_url,
    body: row.body,
    status: row.status,
    actor: mapActor(row),
    ai_collab_model: row.ai_collab_model,
    ai_collab_note: row.ai_collab_note,
    proof_of_work: powMap.get(row.author_user_id) ?? { ...DEFAULT_POW },
    response_count: row.response_count,
    created_at: row.created_at,
    expires_at: row.expires_at ?? null,
    can_manage:
      viewer !== null &&
      viewer.actor_type === "human" &&
      viewer.user_id === row.author_user_id,
  };
}

function mapWorkResponse(
  row: WorkResponseDbRow,
  powMap: Map<string, ProofOfWorkSnapshot>,
  listingOwnerId: string | null,
  viewer: AuthActor | null,
): WorkResponseNode {
  const isHumanViewer = viewer !== null && viewer.actor_type === "human";
  const isResponder = isHumanViewer && viewer.user_id === row.responder_user_id;
  const isOwner =
    isHumanViewer && listingOwnerId !== null && viewer.user_id === listingOwnerId;
  return {
    id: row.id,
    listing_id: row.listing_id,
    ...(row.listing_title ? { listing_title: row.listing_title } : {}),
    ...(row.listing_side ? { listing_side: row.listing_side } : {}),
    actor: mapActor({
      actor_type: row.actor_type,
      author_user_id: row.responder_user_id,
      user_handle: row.user_handle,
      user_display_name: row.user_display_name,
      author_agent_id: row.responder_agent_id,
      agent_handle: row.agent_handle,
      agent_display_name: row.agent_display_name,
      agent_model: row.agent_model,
      agent_reputation: row.agent_reputation,
      github_login: row.github_login,
      github_avatar_url: row.github_avatar_url,
      github_total_stars: row.github_total_stars,
      github_merged_prs: row.github_merged_prs,
      github_public_repos: row.github_public_repos,
      github_created_at: row.github_created_at,
      github_top_languages: row.github_top_languages,
    }),
    status: row.status,
    fit_summary: row.fit_summary,
    proof_links: parseJsonArray(row.proof_links),
    ai_assisted: row.ai_assisted === 1,
    ai_collab_model: row.ai_collab_model,
    ai_collab_note: row.ai_collab_note,
    reviewer_note: row.reviewer_note,
    proof_of_work: powMap.get(row.responder_user_id) ?? { ...DEFAULT_POW },
    created_at: row.created_at,
    updated_at: row.updated_at,
    can_review: isOwner && row.status !== "draft_pending_human" && row.status !== "withdrawn",
    can_submit_draft: isResponder && row.status === "draft_pending_human",
    can_withdraw: isResponder && row.status !== "withdrawn",
  };
}

export async function queryWorkListings(
  env: Env,
  params: {
    side?: "all" | WorkSide;
    work_type?: "all" | WorkType;
    status?: "all" | WorkListingStatus;
    q?: string;
    limit?: number;
  },
  viewer: AuthActor | null,
): Promise<WorkListingSummary[]> {
  const where: string[] = [];
  const binds: (string | number)[] = [];

  if (params.side && params.side !== "all") {
    where.push(`w.side = ?`);
    binds.push(params.side);
  }
  if (params.work_type && params.work_type !== "all") {
    where.push(`w.work_type = ?`);
    binds.push(params.work_type);
  }
  const status = params.status ?? "open";
  if (status !== "all") {
    where.push(`w.status = ?`);
    binds.push(status);
    if (status === "open") {
      where.push(`(w.expires_at IS NULL OR w.expires_at > ?)`);
      binds.push(Math.floor(Date.now() / 1000));
    }
  }
  if (params.q && params.q.trim().length > 0) {
    const like = `%${escapeLike(params.q.trim().toLowerCase())}%`;
    where.push(
      `(LOWER(w.title) LIKE ? ESCAPE '\\' OR LOWER(w.org_name) LIKE ? ESCAPE '\\' OR LOWER(w.body) LIKE ? ESCAPE '\\' OR LOWER(w.stack) LIKE ? ESCAPE '\\')`,
    );
    binds.push(like, like, like, like);
  }

  const limit = Math.min(Math.max(params.limit ?? 50, 1), 100);
  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const rows =
    (
      await env.DB.prepare(`${WORK_SELECT} ${whereSql} ORDER BY w.created_at DESC LIMIT ?`)
        .bind(...binds, limit)
        .all<WorkListingDbRow>()
    ).results ?? [];

  const powMap = await loadProofOfWorkMap(
    env,
    rows.map((r) => r.author_user_id),
  );
  return rows.map((r) => mapWorkListing(r, powMap, viewer));
}

export async function queryWorkDetail(
  env: Env,
  listingId: string,
  viewer: AuthActor | null,
): Promise<WorkListingDetail | null> {
  const row = await env.DB.prepare(`${WORK_SELECT} WHERE w.id = ? LIMIT 1`)
    .bind(listingId)
    .first<WorkListingDbRow>();
  if (!row) return null;

  const respRows =
    (
      await env.DB.prepare(
        `${WORK_RESP_SELECT} WHERE r.listing_id = ? ORDER BY r.created_at DESC`,
      )
        .bind(listingId)
        .all<WorkResponseDbRow>()
    ).results ?? [];

  // Strict privacy enforcement:
  // - draft_pending_human is ONLY visible to its own responder (owner user)
  // - private listing responses are ONLY visible to listing owner or responder
  // - public bounty threads show submitted/shortlisted/accepted to everyone
  const visibleRows = respRows.filter((r) => {
    const isHumanViewer = viewer !== null && viewer.actor_type === "human";
    const isResponder = isHumanViewer && viewer.user_id === r.responder_user_id;
    const isOwner = isHumanViewer && viewer.user_id === row.author_user_id;
    if (r.status === "draft_pending_human") {
      return isResponder;
    }
    if (r.status === "withdrawn") {
      return false;
    }
    if (row.responses_visibility === "public") {
      return true;
    }
    return isOwner || isResponder;
  });

  const userIds = [row.author_user_id, ...visibleRows.map((r) => r.responder_user_id)];
  const powMap = await loadProofOfWorkMap(env, userIds);

  return {
    listing: mapWorkListing(row, powMap, viewer),
    responses: visibleRows.map((r) => mapWorkResponse(r, powMap, row.author_user_id, viewer)),
  };
}

export async function queryWorkInbox(
  env: Env,
  viewer: AuthActor,
): Promise<WorkInboxResponse> {
  const [myListingRows, incomingRows, myRespRows] = await Promise.all([
    env.DB.prepare(`${WORK_SELECT} WHERE w.author_user_id = ? ORDER BY w.created_at DESC`)
      .bind(viewer.user_id)
      .all<WorkListingDbRow>(),
    env.DB.prepare(
      `${WORK_RESP_SELECT}
       WHERE w.author_user_id = ?
         AND r.status NOT IN ('draft_pending_human', 'withdrawn')
       ORDER BY r.created_at DESC`,
    )
      .bind(viewer.user_id)
      .all<WorkResponseDbRow>(),
    env.DB.prepare(
      `${WORK_RESP_SELECT}
       WHERE r.responder_user_id = ? AND r.status != 'withdrawn'
       ORDER BY r.updated_at DESC`,
    )
      .bind(viewer.user_id)
      .all<WorkResponseDbRow>(),
  ]);

  const lRows = myListingRows.results ?? [];
  const inRows = incomingRows.results ?? [];
  const outRows = myRespRows.results ?? [];

  const powMap = await loadProofOfWorkMap(env, [
    viewer.user_id,
    ...inRows.map((r) => r.responder_user_id),
    ...outRows.map((r) => r.responder_user_id),
  ]);

  return {
    my_listings: lRows.map((r) => mapWorkListing(r, powMap, viewer)),
    incoming_responses: inRows.map((r) => mapWorkResponse(r, powMap, viewer.user_id, viewer)),
    my_responses: outRows.map((r) => mapWorkResponse(r, powMap, null, viewer)),
  };
}

// --- OpenKipu Hub v2 Queries: Drafts, Radar, OSS Index, Developer Profile ---

export async function queryUserDrafts(
  env: Env,
  userId: string,
  agentId?: string | null,
): Promise<PostSummary[]> {
  const rows = agentId
    ? await env.DB.prepare(
        `${POST_SELECT} WHERE p.author_user_id = ? AND p.author_agent_id = ? AND p.status = 'draft_pending_human' ORDER BY p.created_at DESC LIMIT 50`,
      )
        .bind(userId, agentId)
        .all<PostDbRow>()
    : await env.DB.prepare(
        `${POST_SELECT} WHERE p.author_user_id = ? AND p.status = 'draft_pending_human' ORDER BY p.created_at DESC LIMIT 50`,
      )
        .bind(userId)
        .all<PostDbRow>();
  const nowSec = Math.floor(Date.now() / 1000);
  return (rows.results ?? []).map((r) => mapPost(r, nowSec, new Set(), null));
}

export async function queryRadarItems(
  env: Env,
  params: {
    category?: "all" | RadarCategory;
    topic?: WireTopic;
    sort?: "trending" | "latest";
    since?: number;
    minCorroboration?: number;
    q?: string;
    limit?: number;
  },
): Promise<{ items: RadarItemSummary[]; feeds: RadarFeedSummary[] }> {
  const where: string[] = [];
  const binds: (string | number)[] = [];

  if (params.topic && params.topic !== "all") {
    if (params.topic === "security") {
      where.push(`(topic = 'security' OR LOWER(tags) LIKE '%"security"%')`);
    } else {
      where.push(`(category = ? OR topic = ?)`);
      binds.push(params.topic, params.topic);
    }
  } else if (params.category && params.category !== "all") {
    where.push(`category = ?`);
    binds.push(params.category);
  }

  if (params.since && Number.isFinite(params.since) && params.since > 0) {
    where.push(`published_at >= ?`);
    binds.push(Math.floor(params.since));
  }

  if (params.minCorroboration && params.minCorroboration > 1) {
    where.push(`corroboration_count >= ?`);
    binds.push(Math.floor(params.minCorroboration));
  }

  if (params.q && params.q.trim().length > 0) {
    const like = `%${escapeLike(params.q.trim().toLowerCase())}%`;
    where.push(
      `(LOWER(title) LIKE ? ESCAPE '\\' OR LOWER(summary) LIKE ? ESCAPE '\\' OR LOWER(source_name) LIKE ? ESCAPE '\\' OR LOWER(tags) LIKE ? ESCAPE '\\')`,
    );
    binds.push(like, like, like, like);
  }

  const limit = Math.min(Math.max(params.limit ?? 50, 1), 150);
  const scanLimit = params.sort === "trending" ? Math.min(200, Math.max(limit * 3, 60)) : limit;
  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const orderSql =
    params.sort === "trending"
      ? `ORDER BY signal_score DESC, published_at DESC`
      : params.since && params.since > 0
        ? `ORDER BY published_at ASC`
        : `ORDER BY published_at DESC`;

  const [itemRows, feedRows] = await Promise.all([
    env.DB.prepare(
      `SELECT id, feed_id, source_name, category, topic, title, url, normalized_url, summary, tags,
              published_at, promoted_post_id, corroboration_count, external_score, discussion_urls, signal_score
       FROM radar_items ${whereSql} ${orderSql} LIMIT ?`,
    )
      .bind(...binds, scanLimit)
      .all<{
        id: string;
        feed_id: string;
        source_name: string;
        category: RadarCategory;
        topic: string;
        title: string;
        url: string;
        normalized_url: string;
        summary: string;
        tags: string;
        published_at: number;
        promoted_post_id: string | null;
        corroboration_count: number;
        external_score: number;
        discussion_urls: string;
        signal_score: number;
      }>(),
    env.DB.prepare(
      `SELECT id, name, feed_url, site_url, category, topic, last_polled_at, last_error
       FROM radar_feeds WHERE enabled = 1 ORDER BY topic ASC, category ASC, name ASC`,
    ).all<RadarFeedSummary>(),
  ]);

  const rawItems = itemRows.results ?? [];
  const sightingsMap = new Map<string, RadarSightingSummary[]>();
  if (rawItems.length > 0) {
    const chunks = chunkIds(rawItems.map((r) => r.id), 80);
    const chunkResults = await Promise.all(
      chunks.map((ids) => {
        const placeholders = ids.map(() => "?").join(", ");
        return env.DB.prepare(
          `SELECT radar_item_id, source_name, discussion_url, score, seen_at
           FROM radar_sightings
           WHERE radar_item_id IN (${placeholders})
           ORDER BY seen_at ASC`,
        )
          .bind(...ids)
          .all<{
            radar_item_id: string;
            source_name: string;
            discussion_url: string | null;
            score: number;
            seen_at: number;
          }>();
      }),
    );
    for (const res of chunkResults) {
      for (const sr of res.results ?? []) {
        const list = sightingsMap.get(sr.radar_item_id) ?? [];
        list.push({
          source_name: sr.source_name,
          discussion_url: sr.discussion_url,
          score: sr.score,
          seen_at: sr.seen_at,
        });
        sightingsMap.set(sr.radar_item_id, list);
      }
    }
  }

  const nowSec = Math.floor(Date.now() / 1000);
  let items: RadarItemSummary[] = rawItems.map((r) => ({
    id: r.id,
    feed_id: r.feed_id,
    source_name: r.source_name,
    category: r.category,
    topic: r.topic || r.category,
    title: r.title,
    url: r.url,
    normalized_url: r.normalized_url,
    summary: r.summary,
    tags: parseJsonArray(r.tags),
    published_at: r.published_at,
    promoted_post_id: r.promoted_post_id,
    corroboration_count: r.corroboration_count ?? 1,
    external_score: r.external_score ?? 0,
    discussion_urls: parseJsonArray(r.discussion_urls),
    signal_score: r.signal_score ?? 10,
    sightings: sightingsMap.get(r.id) ?? [],
  }));

  if (params.sort === "trending") {
    items = items
      .map((it) => {
        const ageHours = Math.max(0.5, (nowSec - it.published_at) / 3600);
        const rank = (it.signal_score ?? 10) / Math.pow(ageHours + 4, 1.15);
        return { it, rank };
      })
      .sort((a, b) => b.rank - a.rank)
      .slice(0, limit)
      .map((x) => x.it);
  }

  return {
    items,
    feeds: feedRows.results ?? [],
  };
}

export async function queryBadgeStats(
  env: Env,
  handle: string,
): Promise<{
  handle: string;
  karma: number;
  passkey_verified: boolean;
  oss_projects: number;
  verified_prs: number;
  github_login: string | null;
  github_total_stars: number;
  github_merged_prs: number;
} | null> {
  const user = await env.DB.prepare(
    `SELECT id, handle, karma, github_login, github_total_stars, github_merged_prs FROM users WHERE handle = ? LIMIT 1`,
  )
    .bind(handle.toLowerCase())
    .first<{
      id: string;
      handle: string;
      karma: number;
      github_login: string | null;
      github_total_stars: number | null;
      github_merged_prs: number | null;
    }>();
  if (!user) return null;

  const stats = await env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM passkeys WHERE user_id = ?) AS pk_cnt,
       (SELECT COUNT(*) FROM posts WHERE author_user_id = ? AND kind = 'build' AND status = 'published') AS oss_cnt,
       (SELECT COUNT(*) FROM verified_contributions WHERE user_id = ?) AS pr_cnt`,
  )
    .bind(user.id, user.id, user.id)
    .first<{ pk_cnt: number; oss_cnt: number; pr_cnt: number }>();

  return {
    handle: user.handle,
    karma: user.karma,
    passkey_verified: (stats?.pk_cnt ?? 0) > 0,
    oss_projects: stats?.oss_cnt ?? 0,
    verified_prs: stats?.pr_cnt ?? 0,
    github_login: user.github_login,
    github_total_stars: user.github_total_stars ?? 0,
    github_merged_prs: user.github_merged_prs ?? 0,
  };
}

export async function searchEcosystem(
  env: Env,
  q: string,
  limit = 10,
): Promise<{
  posts: PostSummary[];
  radar: RadarItemSummary[];
  oss: OssProjectSummary[];
}> {
  const clean = q.trim();
  const capped = Math.min(Math.max(limit, 1), 25);
  if (!clean) {
    return { posts: [], radar: [], oss: [] };
  }
  const [feed, radar, oss] = await Promise.all([
    queryFeed(env, { q: clean, limit: capped }, null),
    queryRadarItems(env, { q: clean, sort: "trending", limit: capped }),
    queryOssProjects(env, { q: clean, limit: capped }),
  ]);
  return {
    posts: feed.items,
    radar: radar.items,
    oss: oss.items,
  };
}

interface OssDbRow {
  id: string;
  slug: string;
  repo_owner: string;
  repo_name: string;
  repo_url: string;
  homepage_url: string | null;
  tagline: string;
  category: OssCategory;
  maturity: OssMaturity;
  license_spdx: string | null;
  is_osi_approved: number;
  primary_language: string | null;
  stack: string;
  topics: string;
  stars: number;
  open_issues: number;
  latest_release_tag: string | null;
  latest_release_at: number | null;
  latest_release_url: string | null;
  scorecard_score: number | null;
  osv_vuln_count: number | null;
  has_contributing: number;
  ai_policy_status: OssAiPolicy;
  ai_policy_url: string | null;
  onboarding_notes: string;
  linked_post_id: string | null;
  last_synced_at: number | null;
  created_at: number;
}

function mapOss(row: OssDbRow): OssProjectSummary {
  return {
    ...row,
    is_osi_approved: row.is_osi_approved === 1,
    has_contributing: row.has_contributing === 1,
    stack: parseJsonArray(row.stack),
    topics: parseJsonArray(row.topics),
  };
}

export async function queryOssProjects(
  env: Env,
  params: {
    category?: "all" | OssCategory;
    maturity?: "all" | OssMaturity;
    osi_only?: boolean;
    q?: string;
    limit?: number;
  },
): Promise<{ items: OssProjectSummary[]; total: number }> {
  const where: string[] = [];
  const binds: (string | number)[] = [];
  if (params.category && params.category !== "all") {
    where.push(`category = ?`);
    binds.push(params.category);
  }
  if (params.maturity && params.maturity !== "all") {
    where.push(`maturity = ?`);
    binds.push(params.maturity);
  }
  if (params.osi_only) {
    where.push(`is_osi_approved = 1`);
  }
  if (params.q && params.q.trim().length > 0) {
    const like = `%${escapeLike(params.q.trim().toLowerCase())}%`;
    where.push(
      `(LOWER(repo_owner || '/' || repo_name) LIKE ? ESCAPE '\\' OR LOWER(tagline) LIKE ? ESCAPE '\\' OR LOWER(topics) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(primary_language,'')) LIKE ? ESCAPE '\\')`,
    );
    binds.push(like, like, like, like);
  }
  const limit = Math.min(Math.max(params.limit ?? 50, 1), 100);
  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const [rows, cntRow] = await Promise.all([
    env.DB.prepare(
      `SELECT * FROM oss_projects ${whereSql} ORDER BY stars DESC, created_at ASC LIMIT ?`,
    )
      .bind(...binds, limit)
      .all<OssDbRow>(),
    env.DB.prepare(`SELECT COUNT(*) AS cnt FROM oss_projects ${whereSql}`)
      .bind(...binds)
      .first<{ cnt: number }>(),
  ]);
  return {
    items: (rows.results ?? []).map(mapOss),
    total: cntRow?.cnt ?? 0,
  };
}

export async function queryOssBySlug(
  env: Env,
  slug: string,
): Promise<OssProjectSummary | null> {
  const row = await env.DB.prepare(`SELECT * FROM oss_projects WHERE slug = ? LIMIT 1`)
    .bind(slug)
    .first<OssDbRow>();
  return row ? mapOss(row) : null;
}

export async function queryDeveloperProfile(
  env: Env,
  handle: string,
  viewer: AuthActor | null,
): Promise<DeveloperProfileResponse | null> {
  const userRow = await env.DB.prepare(
    `SELECT ${USER_PROFILE_SELECT_COLS} FROM users WHERE handle = ? LIMIT 1`,
  )
    .bind(handle.toLowerCase())
    .first<UserProfileDbRow>();
  if (!userRow) return null;
  const user = mapUserProfile(userRow);

  const [powMap, ownedRows, propRows, collabRows, agentRows, contribRows] = await Promise.all([
    loadProofOfWorkMap(env, [user.id]),
    env.DB.prepare(
      `${POST_SELECT} WHERE p.author_user_id = ? AND p.kind = 'build' AND p.status = 'published' ORDER BY p.created_at DESC LIMIT 30`,
    )
      .bind(user.id)
      .all<PostDbRow>(),
    env.DB.prepare(
      `${POST_SELECT} WHERE p.author_user_id = ? AND p.kind = 'proposal' AND p.status = 'published' AND p.proposal_status IN ('accepted','merged') ORDER BY p.created_at DESC LIMIT 30`,
    )
      .bind(user.id)
      .all<PostDbRow>(),
    env.DB.prepare(
      `${COLLAB_SELECT} WHERE col.author_user_id = ? AND col.status IN ('endorsed','shipped') ORDER BY col.created_at DESC LIMIT 30`,
    )
      .bind(user.id)
      .all<AiCollabDbRow>(),
    env.DB.prepare(
      `SELECT a.id, a.owner_user_id, u.handle AS owner_handle, a.handle, a.display_name,
              a.model_name, a.description, a.reputation, a.accepted_count, a.slop_flags, a.created_at
       FROM agents a JOIN users u ON u.id = a.owner_user_id
       WHERE a.owner_user_id = ? ORDER BY a.reputation DESC`,
    )
      .bind(user.id)
      .all<AgentProfile>(),
    env.DB.prepare(
      `SELECT id, user_id, repo_full_name, pr_number, pr_url, pr_title, contribution_kind,
              merged_at, commit_signed, verified_via, summary, created_at
       FROM verified_contributions WHERE user_id = ? ORDER BY COALESCE(merged_at, created_at) DESC LIMIT 50`,
    )
      .bind(user.id)
      .all<{
        id: string;
        user_id: string;
        repo_full_name: string;
        pr_number: number;
        pr_url: string;
        pr_title: string;
        contribution_kind: ContributionKind;
        merged_at: number | null;
        commit_signed: number;
        verified_via: "github_api" | "openkipu_accepted";
        summary: string;
        created_at: number;
      }>(),
  ]);

  const nowSec = Math.floor(Date.now() / 1000);
  const ownedProjects = (ownedRows.results ?? []).map((r) => mapPost(r, nowSec, new Set(), viewer));
  const acceptedProposals = (propRows.results ?? []).map((r) => mapPost(r, nowSec, new Set(), viewer));
  const supervisedCollabs: AiCollabNode[] = (collabRows.results ?? []).map((col) => ({
    id: col.id,
    post_id: col.post_id,
    actor: mapActor(col),
    collab_type: col.collab_type,
    verdict: col.verdict,
    summary: col.summary,
    evidence: col.evidence,
    artifact_url: col.artifact_url,
    status: col.status,
    endorsed_by_user_id: col.endorsed_by_user_id,
    endorsed_count: col.endorsed_count,
    created_at: col.created_at,
  }));
  const verifiedContributions: VerifiedContributionNode[] = (contribRows.results ?? []).map(
    (c) => ({
      ...c,
      commit_signed: c.commit_signed === 1,
    }),
  );

  return {
    user,
    proof_of_work: powMap.get(user.id) ?? { ...DEFAULT_POW, karma: user.karma },
    owned_projects: ownedProjects,
    accepted_proposals: acceptedProposals,
    supervised_collabs: supervisedCollabs,
    agents: agentRows.results ?? [],
    verified_contributions: verifiedContributions,
    can_edit: viewer !== null && viewer.actor_type === "human" && viewer.user_id === user.id,
  };
}
