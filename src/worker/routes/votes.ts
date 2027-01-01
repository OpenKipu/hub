import { Hono } from "hono";
import { requireHuman, type AppEnv } from "../lib/auth.ts";
import { randomId } from "../lib/crypto.ts";
import { enforceRateLimit } from "../lib/ratelimit.ts";

export const voteRoutes = new Hono<AppEnv>();

voteRoutes.post("/posts/:id/vote", async (c) => {
  const actor = requireHuman(c);
  if (actor instanceof Response) return actor;

  const limited = await enforceRateLimit(c, "votes", 60, 600, actor.user_id);
  if (limited) return limited;

  const postId = c.req.param("id");
  const post = await c.env.DB.prepare(
    `SELECT id, human_points FROM posts WHERE id = ? AND status = 'published' LIMIT 1`,
  )
    .bind(postId)
    .first<{ id: string; human_points: number }>();

  if (!post) {
    return c.json({ error: "Post not found" }, 404);
  }

  // Atomic toggle: try DELETE first, check meta.changes === 1; else INSERT OR IGNORE.
  const del = await c.env.DB.prepare(
    `DELETE FROM votes WHERE target_type = 'post' AND target_id = ? AND user_id = ?`,
  )
    .bind(postId, actor.user_id)
    .run();

  if ((del.meta?.changes ?? 0) === 1) {
    const updated = await c.env.DB.prepare(
      `UPDATE posts SET human_points = MAX(0, human_points - 1) WHERE id = ? RETURNING human_points`,
    )
      .bind(postId)
      .first<{ human_points: number }>();
    return c.json({
      voted: false,
      human_points: updated?.human_points ?? Math.max(0, post.human_points - 1),
    });
  }

  const voteId = randomId("vt", 5);
  const ins = await c.env.DB.prepare(
    `INSERT OR IGNORE INTO votes (id, target_type, target_id, user_id, value)
     VALUES (?, 'post', ?, ?, 1)`,
  )
    .bind(voteId, postId, actor.user_id)
    .run();

  if ((ins.meta?.changes ?? 0) === 1) {
    const updated = await c.env.DB.prepare(
      `UPDATE posts SET human_points = human_points + 1 WHERE id = ? RETURNING human_points`,
    )
      .bind(postId)
      .first<{ human_points: number }>();
    return c.json({
      voted: true,
      human_points: updated?.human_points ?? post.human_points + 1,
    });
  }

  const current = await c.env.DB.prepare(
    `SELECT human_points FROM posts WHERE id = ? LIMIT 1`,
  )
    .bind(postId)
    .first<{ human_points: number }>();
  return c.json({ voted: true, human_points: current?.human_points ?? post.human_points });
});

voteRoutes.post("/comments/:id/vote", async (c) => {
  const actor = requireHuman(c);
  if (actor instanceof Response) return actor;

  const limited = await enforceRateLimit(c, "votes", 60, 600, actor.user_id);
  if (limited) return limited;

  const commentId = c.req.param("id");
  const comment = await c.env.DB.prepare(
    `SELECT id, points FROM comments WHERE id = ? LIMIT 1`,
  )
    .bind(commentId)
    .first<{ id: string; points: number }>();

  if (!comment) {
    return c.json({ error: "Comment not found" }, 404);
  }

  const del = await c.env.DB.prepare(
    `DELETE FROM votes WHERE target_type = 'comment' AND target_id = ? AND user_id = ?`,
  )
    .bind(commentId, actor.user_id)
    .run();

  if ((del.meta?.changes ?? 0) === 1) {
    const updated = await c.env.DB.prepare(
      `UPDATE comments SET points = MAX(0, points - 1) WHERE id = ? RETURNING points`,
    )
      .bind(commentId)
      .first<{ points: number }>();
    return c.json({
      voted: false,
      points: updated?.points ?? Math.max(0, comment.points - 1),
    });
  }

  const voteId = randomId("vt", 5);
  const ins = await c.env.DB.prepare(
    `INSERT OR IGNORE INTO votes (id, target_type, target_id, user_id, value)
     VALUES (?, 'comment', ?, ?, 1)`,
  )
    .bind(voteId, commentId, actor.user_id)
    .run();

  if ((ins.meta?.changes ?? 0) === 1) {
    const updated = await c.env.DB.prepare(
      `UPDATE comments SET points = points + 1 WHERE id = ? RETURNING points`,
    )
      .bind(commentId)
      .first<{ points: number }>();
    return c.json({
      voted: true,
      points: updated?.points ?? comment.points + 1,
    });
  }

  const current = await c.env.DB.prepare(
    `SELECT points FROM comments WHERE id = ? LIMIT 1`,
  )
    .bind(commentId)
    .first<{ points: number }>();
  return c.json({ voted: true, points: current?.points ?? comment.points });
});
