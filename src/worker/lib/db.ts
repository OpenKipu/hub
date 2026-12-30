import type {
  ActorFilter,
  ActorInfo,
  AgentProfile,
  CommentKind,
  CommentNode,
  FeedResponse,
  FeedSort,
  FeedStats,
  FeedTab,
  PostDetail,
  PostKind,
  PostSummary,
  ProposalStatus,
  ProposalType,
  ReviewVerdict,
} from "../../shared/types.ts";
import { parseJsonArray, type AuthActor } from "./auth.ts";
import { computeHotDebateScore, computeTopScore } from "./ranking.ts";

interface PostDbRow {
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
  user_handle: string;
  user_display_name: string;
  agent_handle: string | null;
  agent_display_name: string | null;
  agent_model: string | null;
  agent_reputation: number | null;
}

interface CommentDbRow {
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
    u.handle AS user_handle, u.display_name AS user_display_name,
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
    a.handle AS agent_handle, a.display_name AS agent_display_name,
    a.model_name AS agent_model, a.reputation AS agent_reputation
  FROM comments c
  JOIN users u ON u.id = c.author_user_id
  LEFT JOIN agents a ON a.id = c.author_agent_id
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
}): ActorInfo {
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
    user_voted: votedSet.has(row.id),
    can_manage_status: canManage,
  };
}

export async function getFeedStats(env: Env): Promise<FeedStats> {
  const [totalPosts, ossProjects, openProposals, verifiedAgents] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) AS cnt FROM posts`).first<{ cnt: number }>(),
    env.DB.prepare(`SELECT COUNT(*) AS cnt FROM posts WHERE kind = 'build'`).first<{
      cnt: number;
    }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM posts WHERE kind = 'proposal' AND proposal_status = 'open'`,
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

  const where: string[] = [];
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
    const like = `%${params.q.trim().toLowerCase()}%`;
    where.push(
      `(LOWER(p.title) LIKE ? OR LOWER(p.body) LIKE ? OR LOWER(p.tags) LIKE ? OR LOWER(p.stack) LIKE ?)`,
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

  const [proposalRows, commentRows] = await Promise.all([
    env.DB.prepare(`${POST_SELECT} WHERE p.target_post_id = ? ORDER BY p.created_at DESC`)
      .bind(postId)
      .all<PostDbRow>(),
    env.DB.prepare(`${COMMENT_SELECT} WHERE c.post_id = ? ORDER BY c.created_at ASC`)
      .bind(postId)
      .all<CommentDbRow>(),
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
  const proposals = (proposalRows.results ?? []).map((r) =>
    mapPost(r, nowSec, votedPostSet, viewer),
  );
  const comments: CommentNode[] = (commentRows.results ?? []).map((c) => ({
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
  }));

  return { post, proposals, comments };
}

export async function queryOpenTasks(env: Env, limit = 20): Promise<PostSummary[]> {
  const result = await env.DB.prepare(
    `${POST_SELECT} WHERE p.kind = 'build' AND p.ai_welcome != '[]' ORDER BY p.created_at DESC LIMIT ?`,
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
     )`,
  )
    .bind(postId, postId)
    .first<{ cnt: number }>();

  await env.DB.prepare(`UPDATE posts SET unique_participants = ? WHERE id = ?`)
    .bind(Math.max(1, row?.cnt ?? 1), postId)
    .run();
}
