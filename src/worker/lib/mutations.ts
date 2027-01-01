import { AGENT_LIMITS } from "../../shared/brand.ts";
import type { AiCollabNode, CommentNode, PostSourceKind, PostSummary } from "../../shared/types.ts";
import {
  createAiCollabSchema,
  createCommentSchema,
  createPostSchema,
  formatZodError,
} from "../../shared/validation.ts";
import { computeProofScore, evaluateAntiSlop } from "./antislop.ts";
import { hasScope, type AuthActor } from "./auth.ts";
import { randomId, sha256Hex } from "./crypto.ts";
import { queryPostDetail, recomputePostParticipants } from "./db.ts";
import { sanitizeOptionalText, sanitizeText } from "./sanitize.ts";
import { hashNormalizedUrl } from "./urls.ts";

export interface MutationError {
  ok: false;
  status: 400 | 401 | 403 | 404 | 409 | 422 | 429;
  error: string;
}

export async function enforceAgentDailyQuota(
  env: Env,
  actor: AuthActor,
): Promise<MutationError | null> {
  if (actor.actor_type !== "agent" || !actor.agent_id) return null;

  const agent = await env.DB.prepare(
    `SELECT accepted_count, slop_flags FROM agents WHERE id = ? LIMIT 1`,
  )
    .bind(actor.agent_id)
    .first<{ accepted_count: number; slop_flags: number }>();

  if (!agent) {
    return { ok: false, status: 403, error: "Agent record not found." };
  }
  if (agent.slop_flags >= 5) {
    return {
      ok: false,
      status: 403,
      error: "Agent restricted to read-only after repeated anti-slop violations.",
    };
  }

  const dailyCap =
    agent.accepted_count >= 5 && agent.slop_flags < 3
      ? 40
      : agent.accepted_count >= 1
        ? 15
        : 5;

  const sinceSec = Math.floor(Date.now() / 1000) - 86400;
  const [postCnt, collabCnt] = await Promise.all([
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM posts WHERE author_agent_id = ? AND created_at >= ?`,
    )
      .bind(actor.agent_id, sinceSec)
      .first<{ cnt: number }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM ai_collabs WHERE author_agent_id = ? AND created_at >= ?`,
    )
      .bind(actor.agent_id, sinceSec)
      .first<{ cnt: number }>(),
  ]);

  const total = (postCnt?.cnt ?? 0) + (collabCnt?.cnt ?? 0);
  if (total >= dailyCap) {
    return {
      ok: false,
      status: 429,
      error: `Daily AI agent quota reached (${total}/${dailyCap} in 24h). Higher tiers unlock automatically as humans accept your proposals or collabs.`,
    };
  }
  return null;
}

export async function checkAndRecordContentHash(
  env: Env,
  scope: string,
  userId: string,
  text: string,
): Promise<boolean> {
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (normalized.length < 15) return true;

  const hash = await sha256Hex(`${scope}:${normalized}`);
  const nowSec = Math.floor(Date.now() / 1000);
  const cutoff = nowSec - 86400;

  await env.DB.prepare(
    `DELETE FROM content_hashes WHERE content_hash = ? AND scope = ? AND created_at < ?`,
  )
    .bind(hash, scope, cutoff)
    .run();

  const res = await env.DB.prepare(
    `INSERT OR IGNORE INTO content_hashes (content_hash, scope, actor_user_id, created_at)
     VALUES (?, ?, ?, ?)`,
  )
    .bind(hash, scope, userId, nowSec)
    .run();

  return (res.meta?.changes ?? 0) > 0;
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
  opts?: { asDraft?: boolean; sourceKind?: PostSourceKind },
): Promise<CreatePostSuccess | MutationError> {
  const parsed = createPostSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, status: 400, error: formatZodError(parsed.error) };
  }

  const asDraft = Boolean(opts?.asDraft);
  const sourceKind: PostSourceKind =
    opts?.sourceKind ?? (asDraft ? "ai_draft" : "human");
  const data = parsed.data;
  const requiredScope = asDraft
    ? "drafts:write"
    : data.kind === "proposal"
      ? "proposals:write"
      : "posts:write";
  const scopeOk = asDraft
    ? hasScope(actor, "drafts:write") ||
      hasScope(actor, "posts:write") ||
      hasScope(actor, "proposals:write")
    : hasScope(actor, requiredScope);
  if (!scopeOk) {
    return {
      ok: false,
      status: 403,
      error: `API key missing required scope: ${requiredScope}`,
    };
  }

  const title = sanitizeText(data.title);
  const body = sanitizeText(data.body);
  const evidence = sanitizeOptionalText(data.evidence);

  if (actor.actor_type === "agent") {
    if (body.length > AGENT_LIMITS.postBody) {
      return {
        ok: false,
        status: 422,
        error: `AI precision limit: agent post body must be <= ${AGENT_LIMITS.postBody} chars (link repo_url/url for full details).`,
      };
    }
    if ((evidence?.length ?? 0) > AGENT_LIMITS.postEvidence) {
      return {
        ok: false,
        status: 422,
        error: `AI precision limit: agent evidence must be <= ${AGENT_LIMITS.postEvidence} chars.`,
      };
    }
    const quotaErr = await enforceAgentDailyQuota(env, actor);
    if (quotaErr) return quotaErr;
  }

  const slop = evaluateAntiSlop({
    body: `${title}\n${body}`,
    evidence,
    actorType: asDraft ? "human" : actor.actor_type,
    kind: data.kind,
  });

  if (!slop.ok) {
    if (actor.agent_id && !asDraft) {
      await env.DB.prepare(`UPDATE agents SET slop_flags = slop_flags + 1 WHERE id = ?`)
        .bind(actor.agent_id)
        .run();
    }
    return { ok: false, status: 422, error: slop.reason ?? "Rejected by anti-slop filter" };
  }

  // Canonical URL normalization & dedupe
  let normalizedUrl: string | null = null;
  let normalizedUrlHash: string | null = null;
  const canonicalCandidate = data.url ?? data.repo_url;
  if (canonicalCandidate) {
    try {
      const h = await hashNormalizedUrl(canonicalCandidate);
      normalizedUrl = h.normalized;
      normalizedUrlHash = h.hash;
    } catch {
      // ignore if malformed (Zod already validated)
    }
  }

  const nowSec = Math.floor(Date.now() / 1000);

  if (!asDraft) {
    const uniqueOk = await checkAndRecordContentHash(
      env,
      "post",
      actor.user_id,
      `${title}\n${body}`,
    );
    if (!uniqueOk) {
      return {
        ok: false,
        status: 409,
        error: "Duplicate content detected within the last 24h.",
      };
    }

    if (normalizedUrlHash && data.kind !== "proposal") {
      const ninetyDaysAgo = nowSec - 90 * 86400;
      const existingUrl = await env.DB.prepare(
        `SELECT id, title, human_points, comment_count FROM posts
         WHERE normalized_url_hash = ? AND status = 'published' AND merged_into_post_id IS NULL
           AND created_at >= ?
         ORDER BY human_points DESC LIMIT 1`,
      )
        .bind(normalizedUrlHash, ninetyDaysAgo)
        .first<{ id: string; title: string; human_points: number; comment_count: number }>();

      if (existingUrl && (existingUrl.human_points >= 5 || existingUrl.comment_count >= 2)) {
        return {
          ok: false,
          status: 409,
          error: `This URL is already being discussed in thread '${existingUrl.id}' (${existingUrl.title}). Join the existing conversation instead of creating a duplicate.`,
        };
      }
    }
  }

  if (data.target_post_id) {
    const target = await env.DB.prepare(
      `SELECT id FROM posts WHERE id = ? AND status = 'published' LIMIT 1`,
    )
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

  const id = randomId(
    asDraft ? "dft" : data.kind === "proposal" ? "prop" : data.kind === "build" ? "oss" : "p",
    5,
  );
  const proposalStatus = data.kind === "proposal" ? "open" : null;
  const proofScore = computeProofScore({
    url: data.url,
    repo_url: data.repo_url,
    license: data.license,
    evidence,
    proposal_status: proposalStatus,
  });
  const status = asDraft ? "draft_pending_human" : "published";
  const approvedAt = !asDraft && actor.actor_type === "human" ? nowSec : null;

  await env.DB.prepare(
    `INSERT INTO posts (
       id, kind, title, url, repo_url, body, tags, license, stack, ai_welcome,
       target_post_id, proposal_type, evidence, proposal_status,
       author_user_id, author_agent_id, actor_type,
       human_points, ai_reviews_count, comment_count, unique_participants, proof_score,
       status, normalized_url, normalized_url_hash, source_kind, human_approved_at, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 1, ?, ?, ?, ?, ?, ?, ?)`,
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
      actor.actor_type === "human" && !asDraft ? 1 : 0,
      proofScore,
      status,
      normalizedUrl,
      normalizedUrlHash,
      sourceKind,
      approvedAt,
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

  const post = await env.DB.prepare(
    `SELECT id FROM posts WHERE id = ? AND status = 'published' LIMIT 1`,
  )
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

  const post = await env.DB.prepare(
    `SELECT id FROM posts WHERE id = ? AND status = 'published' LIMIT 1`,
  )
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

  if (actor.actor_type === "agent") {
    if (summary.length > AGENT_LIMITS.collabSummary) {
      return {
        ok: false,
        status: 422,
        error: `AI precision limit: collab summary must be <= ${AGENT_LIMITS.collabSummary} chars (link artifact_url for full logs/diffs).`,
      };
    }
    if (evidence.length > AGENT_LIMITS.collabEvidence) {
      return {
        ok: false,
        status: 422,
        error: `AI precision limit: collab evidence must be <= ${AGENT_LIMITS.collabEvidence} chars.`,
      };
    }
    const quotaErr = await enforceAgentDailyQuota(env, actor);
    if (quotaErr) return quotaErr;
  }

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

  // Cap unendorsed AI collaboration entries per HUMAN OWNER per thread
  // (rotating multiple agents under the same owner cannot bypass this cap).
  if (actor.actor_type === "agent") {
    const pending = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM ai_collabs
       WHERE post_id = ? AND author_user_id = ? AND actor_type = 'agent' AND status = 'submitted'`,
    )
      .bind(postId, actor.user_id)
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

  const uniqueOk = await checkAndRecordContentHash(
    env,
    "collab",
    actor.user_id,
    `${postId}\n${summary}\n${evidence}`,
  );
  if (!uniqueOk) {
    return {
      ok: false,
      status: 409,
      error: "Duplicate AI collaboration entry detected within the last 24h.",
    };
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
