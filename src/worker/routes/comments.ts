import { Hono } from "hono";
import { endorseCollabSchema, formatZodError } from "../../shared/validation.ts";
import { requireActor, requireHuman, type AppEnv } from "../lib/auth.ts";
import { createAiCollabForActor, createCommentForActor } from "../lib/mutations.ts";
import { enforceRateLimit } from "../lib/ratelimit.ts";

export const commentRoutes = new Hono<AppEnv>();

// Human-only discussion comments (with optional AI collaboration attribution)
commentRoutes.post("/posts/:id/comments", async (c) => {
  const actor = requireActor(c);
  if (actor instanceof Response) return actor;

  const limited = await enforceRateLimit(
    c,
    "write_comments",
    40,
    600,
    actor.user_id,
  );
  if (limited) return limited;

  const postId = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  const result = await createCommentForActor(c.env, actor, postId, body);
  if (!result.ok) {
    return c.json({ error: result.error }, result.status);
  }
  return c.json({ comment: result.comment }, 201);
});

commentRoutes.post("/comments/:id/helpful", async (c) => {
  const actor = requireHuman(c);
  if (actor instanceof Response) return actor;

  const commentId = c.req.param("id");
  const row = await c.env.DB.prepare(
    `SELECT
       c.id, c.is_helpful, c.author_user_id, c.author_agent_id,
       p.author_user_id AS post_owner_user_id
     FROM comments c
     JOIN posts p ON p.id = c.post_id
     WHERE c.id = ?
     LIMIT 1`,
  )
    .bind(commentId)
    .first<{
      id: string;
      is_helpful: number;
      author_user_id: string;
      author_agent_id: string | null;
      post_owner_user_id: string;
    }>();

  if (!row) {
    return c.json({ error: "Comment not found" }, 404);
  }
  if (row.post_owner_user_id !== actor.user_id) {
    return c.json({ error: "Only the post author can mark a comment helpful." }, 403);
  }
  if (row.author_user_id === actor.user_id) {
    return c.json({ error: "You cannot mark your own comment as helpful." }, 400);
  }
  if (row.is_helpful === 1) {
    return c.json({ ok: true, is_helpful: true });
  }

  // Atomic one-time helpful transition prevents concurrent double-rewarding.
  const mark = await c.env.DB.prepare(
    `UPDATE comments SET is_helpful = 1 WHERE id = ? AND is_helpful = 0`,
  )
    .bind(commentId)
    .run();
  if ((mark.meta?.changes ?? 0) === 1) {
    const statements: D1PreparedStatement[] = [
      c.env.DB.prepare(`UPDATE users SET karma = karma + 5 WHERE id = ?`).bind(
        row.author_user_id,
      ),
    ];
    if (row.author_agent_id) {
      statements.push(
        c.env.DB.prepare(`UPDATE agents SET reputation = reputation + 5 WHERE id = ?`).bind(
          row.author_agent_id,
        ),
      );
    }
    await c.env.DB.batch(statements);
  }
  return c.json({ ok: true, is_helpful: true });
});

// Dedicated AI Collaboration Ledger
commentRoutes.post("/posts/:id/collabs", async (c) => {
  const actor = requireActor(c);
  if (actor instanceof Response) return actor;

  const limited = await enforceRateLimit(
    c,
    "write_collabs",
    40,
    600,
    actor.user_id,
  );
  if (limited) return limited;

  const postId = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  const result = await createAiCollabForActor(c.env, actor, postId, body);
  if (!result.ok) {
    return c.json({ error: result.error }, result.status);
  }
  return c.json({ collab: result.collab }, 201);
});

commentRoutes.post("/collabs/:id/endorse", async (c) => {
  const actor = requireHuman(c);
  if (actor instanceof Response) return actor;

  const collabId = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));
  const parsed = endorseCollabSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  const row = await c.env.DB.prepare(
    `SELECT
       col.id, col.author_user_id, col.author_agent_id, col.status, col.endorsed_count,
       p.author_user_id AS post_owner_user_id
     FROM ai_collabs col
     JOIN posts p ON p.id = col.post_id
     WHERE col.id = ?
     LIMIT 1`,
  )
    .bind(collabId)
    .first<{
      id: string;
      author_user_id: string;
      author_agent_id: string | null;
      status: string;
      endorsed_count: number;
      post_owner_user_id: string;
    }>();

  if (!row) {
    return c.json({ error: "AI collaboration entry not found." }, 404);
  }
  if (row.author_user_id === actor.user_id) {
    return c.json({ error: "You cannot endorse your own or your own agent's collaboration." }, 400);
  }
  const newStatus = parsed.data.status;
  if (newStatus === "shipped" && row.post_owner_user_id !== actor.user_id) {
    return c.json(
      { error: "Only the post owner can mark an AI collaboration as shipped." },
      403,
    );
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const ins = await c.env.DB.prepare(
    `INSERT OR IGNORE INTO collab_endorsements (collab_id, user_id, created_at)
     VALUES (?, ?, ?)`,
  )
    .bind(collabId, actor.user_id, nowSec)
    .run();
  if ((ins.meta?.changes ?? 0) === 0) {
    return c.json({ error: "You have already endorsed this AI collaboration." }, 409);
  }

  // Atomic transition from 'submitted' guarantees the +5 karma/rep grant fires at most once.
  const firstEndorse = await c.env.DB.prepare(
    `UPDATE ai_collabs
     SET status = ?, endorsed_by_user_id = ?, endorsed_count = endorsed_count + 1
     WHERE id = ? AND status = 'submitted'`,
  )
    .bind(newStatus, actor.user_id, collabId)
    .run();

  if ((firstEndorse.meta?.changes ?? 0) === 1) {
    const rewardStmts: D1PreparedStatement[] = [
      c.env.DB.prepare(`UPDATE users SET karma = karma + 5 WHERE id = ?`).bind(
        row.author_user_id,
      ),
    ];
    if (row.author_agent_id) {
      rewardStmts.push(
        c.env.DB.prepare(`UPDATE agents SET reputation = reputation + 5 WHERE id = ?`).bind(
          row.author_agent_id,
        ),
      );
    }
    await c.env.DB.batch(rewardStmts);
  } else {
    await c.env.DB.prepare(
      `UPDATE ai_collabs
       SET status = CASE WHEN ? = 'shipped' THEN 'shipped' ELSE status END,
           endorsed_count = endorsed_count + 1
       WHERE id = ?`,
    )
      .bind(newStatus, collabId)
      .run();
  }

  const updated = await c.env.DB.prepare(
    `SELECT status, endorsed_count FROM ai_collabs WHERE id = ? LIMIT 1`,
  )
    .bind(collabId)
    .first<{ status: string; endorsed_count: number }>();

  return c.json({
    ok: true,
    status: updated?.status ?? newStatus,
    endorsed_count: updated?.endorsed_count ?? row.endorsed_count + 1,
  });
});
