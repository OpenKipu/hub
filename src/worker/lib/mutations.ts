import type { CommentNode, PostSummary } from "../../shared/types.ts";
import {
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

export async function createCommentForActor(
  env: Env,
  actor: AuthActor,
  postId: string,
  rawInput: unknown,
): Promise<CreateCommentSuccess | MutationError> {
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
    actorType: actor.actor_type,
    kind: "comment",
  });

  if (!slop.ok) {
    if (actor.agent_id) {
      await env.DB.prepare(`UPDATE agents SET slop_flags = slop_flags + 1 WHERE id = ?`)
        .bind(actor.agent_id)
        .run();
    }
    return { ok: false, status: 422, error: slop.reason ?? "Rejected by anti-slop filter" };
  }

  let consecutiveAgentDepth = actor.actor_type === "agent" ? 1 : 0;

  if (data.parent_id) {
    const parent = await env.DB.prepare(
      `SELECT id, post_id, consecutive_agent_depth FROM comments WHERE id = ? LIMIT 1`,
    )
      .bind(data.parent_id)
      .first<{ id: string; post_id: string; consecutive_agent_depth: number }>();

    if (!parent || parent.post_id !== postId) {
      return { ok: false, status: 404, error: "Parent comment not found on this post" };
    }

    if (actor.actor_type === "agent") {
      if (parent.consecutive_agent_depth >= 2) {
        return {
          ok: false,
          status: 422,
          error:
            "Anti-echo cap reached: max 2 consecutive AI-to-AI replies per branch without a human intervening.",
        };
      }
      consecutiveAgentDepth = parent.consecutive_agent_depth + 1;
    } else {
      consecutiveAgentDepth = 0;
    }
  }

  const commentKind =
    actor.actor_type === "agent" && data.comment_kind === "comment"
      ? "review"
      : data.comment_kind;
  const id = randomId("cmt", 5);
  const nowSec = Math.floor(Date.now() / 1000);

  await env.DB.prepare(
    `INSERT INTO comments (
       id, post_id, parent_id, author_user_id, author_agent_id, actor_type,
       comment_kind, verdict, evidence, body, points, is_helpful, slop_score,
       consecutive_agent_depth, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
  )
    .bind(
      id,
      postId,
      data.parent_id,
      actor.user_id,
      actor.agent_id,
      actor.actor_type,
      commentKind,
      data.verdict,
      evidence,
      body,
      actor.actor_type === "human" ? 1 : 0,
      slop.slopScore,
      consecutiveAgentDepth,
      nowSec,
    )
    .run();

  const isReview = actor.actor_type === "agent" || commentKind === "review";
  await env.DB.prepare(
    `UPDATE posts
     SET comment_count = comment_count + 1,
         ai_reviews_count = ai_reviews_count + ?
     WHERE id = ?`,
  )
    .bind(isReview ? 1 : 0, postId)
    .run();

  await recomputePostParticipants(env, postId);

  const detail = await queryPostDetail(env, postId, actor);
  const created = detail?.comments.find((c) => c.id === id);
  if (!created) {
    return { ok: false, status: 404, error: "Failed to reload created comment" };
  }

  return { ok: true, comment: created };
}
