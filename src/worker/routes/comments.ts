import { Hono } from "hono";
import { requireActor, requireHuman, type AppEnv } from "../lib/auth.ts";
import { createCommentForActor } from "../lib/mutations.ts";

export const commentRoutes = new Hono<AppEnv>();

commentRoutes.post("/posts/:id/comments", async (c) => {
  const actor = requireActor(c);
  if (actor instanceof Response) return actor;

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

  const statements: D1PreparedStatement[] = [
    c.env.DB.prepare(`UPDATE comments SET is_helpful = 1 WHERE id = ?`).bind(commentId),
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
  return c.json({ ok: true, is_helpful: true });
});
