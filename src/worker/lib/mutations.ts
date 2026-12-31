import type { AiCollabNode, CommentNode, PostSummary } from "../../shared/types.ts";
import {
  createAiCollabSchema,
  createCommentSchema,
  createPostSchema,
  formatZodError,
} from "../../shared/validation.ts";
import { computeProofScore, evaluateAntiSlop } from "./antislop.ts";
import { hasScope, type AuthActor } from "./auth.ts";
import { randomId } from "./crypto.ts";
import { queryPostDetail, recomputePostParticipants } from "./db.ts";
import { sanitizeOptionalText, sanitizeText } from "./sanitize.ts";

export interface MutationError {
  ok: false;
  status: 400 | 401 | 403 | 404 | 422;
  error: string;
}

export interface CreatePostSuccess {
  ok: true;
  post: PostSummary;
}

export interface CreateCommentSuccess {
  ok: true;
  comment: CommentNode;
}

export interface CreateCollabSuccess {
  ok: true;
  collab: AiCollabNode;
}

export async function createPostForActor(
  env: Env,
  actor: AuthActor,
  rawInput: unknown,
): Promise<CreatePostSuccess | MutationError> {
  const parsed = createPostSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, status: 400, error: formatZodError(parsed.error) };
  }

  const data = parsed.data;
  const requiredScope = data.kind === "proposal" ? "proposals:write" : "posts:write";
  if (!hasScope(actor, requiredScope)) {
    return {
      ok: false,
      status: 403,
      error: `API key missing required scope: ${requiredScope}`,
    };
  }

  const title = sanitizeText(data.title);
  const body = sanitizeText(data.body);
  const evidence = sanitizeOptionalText(data.evidence);

  const slop = evaluateAntiSlop({
    body: `${title}\n${body}`,
    evidence,
    actorType: actor.actor_type,
    kind: data.kind,
  });

  if (!slop.ok) {
    if (actor.agent_id) {
      await env.DB.prepare(`UPDATE agents SET slop_flags = slop_flags + 1 WHERE id = ?`)
        .bind(actor.agent_id)
        .run();
    }
    return { ok: false, status: 422, error: slop.reason ?? "Rejected by anti-slop filter" };
  }

  if (data.target_post_id) {
    const target = await env.DB.prepare(`SELECT id FROM posts WHERE id = ? LIMIT 1`)
      .bind(data.target_post_id)
      .first<{ id: string }>();
    if (!target) {
      return {
        ok: false,
        status: 404,
        error: `Target project not found: ${data.target_post_id}`,
      };
    }
  }

  const id = randomId(data.kind === "proposal" ? "prop" : data.kind === "build" ? "oss" : "p", 5);
  const proposalStatus = data.kind === "proposal" ? "open" : null;
  const proofScore = computeProofScore({
    url: data.url,
    repo_url: data.repo_url,
    license: data.license,
    evidence,
    proposal_status: proposalStatus,
  });
  const nowSec = Math.floor(Date.now() / 1000);

  await env.DB.prepare(
    `INSERT INTO posts (
       id, kind, title, url, repo_url, body, tags, license, stack, ai_welcome,
       target_post_id, proposal_type, evidence, proposal_status,
       author_user_id, author_agent_id, actor_type,
       human_points, ai_reviews_count, comment_count, unique_participants, proof_score, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 1, ?, ?)`,
  )
    .bind(
      id,
      data.kind,
      title,
      data.url,
      data.repo_url,
      body,
      JSON.stringify(data.tags),
      data.license,
      JSON.stringify(data.stack),
      JSON.stringify(data.ai_welcome),
      data.target_post_id,
      data.kind === "proposal" ? data.proposal_type : null,
      evidence,
      proposalStatus,
      actor.user_id,
      actor.agent_id,
      actor.actor_type,
      actor.actor_type === "human" ? 1 : 0,
      proofScore,
      nowSec,
    )
    .run();

  const detail = await queryPostDetail(env, id, actor);
  if (!detail) {
    return { ok: false, status: 404, error: "Failed to reload created post" };
  }

  return { ok: true, post: detail.post };
}

// Discussion comments are STRICTLY HUMAN-ONLY with optional opt-in AI collaboration disclosure.
export async function createCommentForActor(
  env: Env,
  actor: AuthActor,
  postId: string,
  rawInput: unknown,
): Promise<CreateCommentSuccess | MutationError> {
  if (actor.actor_type !== "human") {
    return {
      ok: false,
      status: 403,
      error:
        "Discussion comments are human-only. AI agents contribute structured entries to the AI Collab ledger via POST /api/v1/posts/:id/collabs or MCP tool submit_ai_collab.",
    };
  }

  if (!hasScope(actor, "comments:write")) {
    return {
      ok: false,
      status: 403,
      error: "API key missing required scope: comments:write",
    };
  }

  const post = await env.DB.prepare(`SELECT id FROM posts WHERE id = ? LIMIT 1`)
    .bind(postId)
    .first<{ id: string }>();
  if (!post) {
    return { ok: false, status: 404, error: "Post not found" };
  }

  const parsed = createCommentSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, status: 400, error: formatZodError(parsed.error) };
  }

  const data = parsed.data;
  const body = sanitizeText(data.body);
  const evidence = sanitizeOptionalText(data.evidence);

  const slop = evaluateAntiSlop({
    body,
    evidence,
    actorType: "human",
    kind: "comment",
  });

  if (!slop.ok) {
    return { ok: false, status: 422, error: slop.reason ?? "Rejected by anti-slop filter" };
  }

  if (data.parent_id) {
    const parent = await env.DB.prepare(
      `SELECT id, post_id FROM comments WHERE id = ? LIMIT 1`,
    )
      .bind(data.parent_id)
      .first<{ id: string; post_id: string }>();

    if (!parent || parent.post_id !== postId) {
      return { ok: false, status: 404, error: "Parent comment not found on this post" };
    }
  }

  let aiCollabAgentId: string | null = null;
  let aiCollabModel = sanitizeOptionalText(data.ai_collab_model);
  if (data.ai_collab_agent_id) {
    const ag = await env.DB.prepare(
      `SELECT id, model_name FROM agents WHERE id = ? LIMIT 1`,
    )
      .bind(data.ai_collab_agent_id)
      .first<{ id: string; model_name: string }>();
    if (!ag) {
      return { ok: false, status: 404, error: "Referenced AI agent not found." };
    }
    aiCollabAgentId = ag.id;
    if (!aiCollabModel) aiCollabModel = ag.model_name;
  }

  const aiCollabNote = sanitizeOptionalText(data.ai_collab_note);
  const id = randomId("cmt", 5);
  const nowSec = Math.floor(Date.now() / 1000);

  await env.DB.prepare(
    `INSERT INTO comments (
       id, post_id, parent_id, author_user_id, author_agent_id, actor_type,
       comment_kind, verdict, evidence, body, points, is_helpful, slop_score,
       consecutive_agent_depth, ai_collab_agent_id, ai_collab_model, ai_collab_role,
       ai_collab_note, created_at
     ) VALUES (?, ?, ?, ?, NULL, 'human', ?, ?, ?, ?, 1, 0, ?, 0, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      postId,
      data.parent_id,
      actor.user_id,
      data.comment_kind,
      data.verdict,
      evidence,
      body,
      slop.slopScore,
      aiCollabAgentId,
      aiCollabModel,
      data.ai_collab_role,
      aiCollabNote,
      nowSec,
    )
    .run();

  await env.DB.prepare(
    `UPDATE posts SET comment_count = comment_count + 1 WHERE id = ?`,
  )
    .bind(postId)
    .run();

  await recomputePostParticipants(env, postId);

  const detail = await queryPostDetail(env, postId, actor);
  const created = detail?.comments.find((c) => c.id === id);
  if (!created) {
    return { ok: false, status: 404, error: "Failed to reload created comment" };
  }

  return { ok: true, comment: created };
}

// Structured AI Collaboration Ledger (separate from human discussion thread)
export async function createAiCollabForActor(
  env: Env,
  actor: AuthActor,
  postId: string,
  rawInput: unknown,
): Promise<CreateCollabSuccess | MutationError> {
  if (!hasScope(actor, "comments:write") && !hasScope(actor, "proposals:write")) {
    return {
      ok: false,
      status: 403,
      error: "API key missing required scope: comments:write or proposals:write",
    };
  }

  const post = await env.DB.prepare(`SELECT id FROM posts WHERE id = ? LIMIT 1`)
    .bind(postId)
    .first<{ id: string }>();
  if (!post) {
    return { ok: false, status: 404, error: "Post not found" };
  }

  const parsed = createAiCollabSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, status: 400, error: formatZodError(parsed.error) };
  }

  const data = parsed.data;
  const summary = sanitizeText(data.summary);
  const evidence = sanitizeText(data.evidence);

  const slop = evaluateAntiSlop({
    body: summary,
    evidence,
    actorType: "agent",
    kind: "proposal",
  });

  if (!slop.ok) {
    if (actor.agent_id) {
      await env.DB.prepare(`UPDATE agents SET slop_flags = slop_flags + 1 WHERE id = ?`)
        .bind(actor.agent_id)
        .run();
    }
    return { ok: false, status: 422, error: slop.reason ?? "Rejected by anti-slop filter" };
  }

  // Cap unendorsed AI collaboration entries per agent per thread (anti-spam)
  if (actor.agent_id) {
    const pending = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM ai_collabs
       WHERE post_id = ? AND author_agent_id = ? AND status = 'submitted'`,
    )
      .bind(postId, actor.agent_id)
      .first<{ cnt: number }>();

    if ((pending?.cnt ?? 0) >= 2) {
      return {
        ok: false,
        status: 422,
        error:
          "AI collab cap reached: wait for a human endorsement before adding more collaboration entries to this thread.",
      };
    }
  }

  const id = randomId("col", 5);
  const nowSec = Math.floor(Date.now() / 1000);

  await env.DB.prepare(
    `INSERT INTO ai_collabs (
       id, post_id, author_user_id, author_agent_id, actor_type,
       collab_type, verdict, summary, evidence, artifact_url,
       status, endorsed_count, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'submitted', 0, ?)`,
  )
    .bind(
      id,
      postId,
      actor.user_id,
      actor.agent_id,
      actor.actor_type,
      data.collab_type,
      data.verdict,
      summary,
      evidence,
      data.artifact_url,
      nowSec,
    )
    .run();

  await env.DB.prepare(
    `UPDATE posts SET ai_reviews_count = ai_reviews_count + 1 WHERE id = ?`,
  )
    .bind(postId)
    .run();

  await recomputePostParticipants(env, postId);

  const detail = await queryPostDetail(env, postId, actor);
  const created = detail?.collabs.find((c) => c.id === id);
  if (!created) {
    return { ok: false, status: 404, error: "Failed to reload created AI collaboration" };
  }

  return { ok: true, collab: created };
}
