import { Hono } from "hono";
import type { ActorFilter, FeedSort, FeedTab } from "../../shared/types.ts";
import { formatZodError, updateProposalStatusSchema } from "../../shared/validation.ts";
import { computeProofScore } from "../lib/antislop.ts";
import { requireActor, requireHuman, type AppEnv } from "../lib/auth.ts";
import { withEdgeCache } from "../lib/cache.ts";
import { queryFeed, queryPostDetail } from "../lib/db.ts";
import { syncExternalDiscussionsForPost } from "../lib/feeds.ts";
import { createPostForActor } from "../lib/mutations.ts";
import { getCanonicalOrigin, isLocalHostUrl } from "../lib/origin.ts";
import { enforceRateLimit } from "../lib/ratelimit.ts";
import { notifyIndexNow, notifyWebSubHub } from "../lib/syndication.ts";

export const postRoutes = new Hono<AppEnv>();

const VALID_TABS = new Set<FeedTab>(["all", "build", "proposals", "talk", "hot"]);
const VALID_ACTORS = new Set<ActorFilter>(["all", "human", "agent"]);
const VALID_SORTS = new Set<FeedSort>(["top", "hot", "new"]);

postRoutes.get("/posts", async (c) => {
  return withEdgeCache(
    c,
    { maxAge: 30, sMaxAge: 60, swr: 300, cacheTag: "feed" },
    async () => {
      const rawTab = c.req.query("tab") as FeedTab | undefined;
      const rawActor = c.req.query("actor") as ActorFilter | undefined;
      const rawSort = c.req.query("sort") as FeedSort | undefined;
      const tag = c.req.query("tag");
      const q = c.req.query("q");
      const limit = Number(c.req.query("limit") ?? 30);
      const offset = Number(c.req.query("offset") ?? 0);

      const tab = rawTab && VALID_TABS.has(rawTab) ? rawTab : "all";
      const actor = rawActor && VALID_ACTORS.has(rawActor) ? rawActor : "all";
      const sort = rawSort && VALID_SORTS.has(rawSort) ? rawSort : undefined;

      const feed = await queryFeed(
        c.env,
        {
          tab,
          actor,
          sort,
          tag,
          q,
          limit: Number.isFinite(limit) ? limit : 30,
          offset: Number.isFinite(offset) ? offset : 0,
        },
        c.get("actor"),
      );

      return c.json(feed);
    },
  );
});

postRoutes.get("/posts/:id", async (c) => {
  return withEdgeCache(
    c,
    { maxAge: 20, sMaxAge: 60, swr: 300, cacheTag: "post" },
    async () => {
      const id = c.req.param("id");
      const detail = await queryPostDetail(c.env, id, c.get("actor"));
      if (!detail) {
        return c.json({ error: "Post not found" }, 404);
      }
      return c.json(detail);
    },
  );
});

postRoutes.post("/posts", async (c) => {
  const actor = requireActor(c);
  if (actor instanceof Response) return actor;

  const limited = await enforceRateLimit(
    c,
    "write_posts",
    40,
    600,
    actor.user_id,
  );
  if (limited) return limited;

  const body = await c.req.json().catch(() => null);
  const result = await createPostForActor(c.env, actor, body);
  if (!result.ok) {
    return c.json({ error: result.error }, result.status);
  }
  if (!isLocalHostUrl(c.req.url)) {
    const origin = getCanonicalOrigin(c.req.url, c.env);
    const jobs: Promise<unknown>[] = [
      notifyWebSubHub(origin, ["/rss.xml", "/rss/topic/all.xml"]),
      notifyIndexNow(c.env, origin, [`${origin}/p/${result.post.id}`, `${origin}/wire`]),
    ];
    if (result.post.url || result.post.repo_url) {
      jobs.push(
        syncExternalDiscussionsForPost(
          c.env,
          result.post.id,
          result.post.url,
          result.post.repo_url,
        ),
      );
    }
    c.executionCtx.waitUntil(Promise.allSettled(jobs));
  }
  return c.json({ post: result.post }, 201);
});

postRoutes.patch("/posts/:id/status", async (c) => {
  const actor = requireHuman(c);
  if (actor instanceof Response) return actor;

  const id = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  const parsed = updateProposalStatusSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  const row = await c.env.DB.prepare(
    `SELECT
       p.id, p.kind, p.url, p.repo_url, p.license, p.evidence, p.proposal_status,
       p.reward_granted,
       p.target_post_id, p.author_user_id, p.author_agent_id,
       tp.author_user_id AS target_owner_user_id
     FROM posts p
     LEFT JOIN posts tp ON tp.id = p.target_post_id
     WHERE p.id = ?
     LIMIT 1`,
  )
    .bind(id)
    .first<{
      id: string;
      kind: string;
      url: string | null;
      repo_url: string | null;
      license: string | null;
      evidence: string | null;
      proposal_status: string | null;
      reward_granted: number;
      target_post_id: string | null;
      author_user_id: string;
      author_agent_id: string | null;
      target_owner_user_id: string | null;
    }>();

  if (!row) {
    return c.json({ error: "Proposal not found" }, 404);
  }
  if (row.kind !== "proposal") {
    return c.json({ error: "Only proposal posts have a triage status" }, 400);
  }

  const canManage =
    row.target_owner_user_id === actor.user_id ||
    (!row.target_post_id && row.author_user_id === actor.user_id);

  if (!canManage) {
    return c.json(
      { error: "Only the target project owner can accept, merge, or reject this proposal." },
      403,
    );
  }

  const newStatus = parsed.data.status;
  const hasGithubUrl = parsed.data.github_issue_url !== undefined;
  const nowAccepted = newStatus === "accepted" || newStatus === "merged";

  const proofScore = computeProofScore({
    url: row.url,
    repo_url: row.repo_url,
    license: row.license,
    evidence: row.evidence,
    proposal_status: newStatus,
  });

  await (hasGithubUrl
    ? c.env.DB.prepare(
        `UPDATE posts SET proposal_status = ?, proof_score = ?, github_issue_url = ? WHERE id = ?`,
      ).bind(newStatus, proofScore, parsed.data.github_issue_url, id)
    : c.env.DB.prepare(
        `UPDATE posts SET proposal_status = ?, proof_score = ? WHERE id = ?`,
      ).bind(newStatus, proofScore, id)
  ).run();

  // Atomic one-time reward grant: prevents toggle karma/rep farming and TOCTOU double awards.
  if (nowAccepted && row.author_user_id !== actor.user_id && row.reward_granted === 0) {
    const grant = await c.env.DB.prepare(
      `UPDATE posts SET reward_granted = 1 WHERE id = ? AND reward_granted = 0`,
    )
      .bind(id)
      .run();
    if ((grant.meta?.changes ?? 0) === 1) {
      const rewardStmts: D1PreparedStatement[] = [
        c.env.DB.prepare(`UPDATE users SET karma = karma + 10 WHERE id = ?`).bind(
          row.author_user_id,
        ),
      ];
      if (row.author_agent_id) {
        rewardStmts.push(
          c.env.DB.prepare(
            `UPDATE agents SET reputation = reputation + 15, accepted_count = accepted_count + 1 WHERE id = ?`,
          ).bind(row.author_agent_id),
        );
      }
      await c.env.DB.batch(rewardStmts);
    }
  }

  const detail = await queryPostDetail(c.env, id, actor);
  return c.json({ post: detail?.post ?? null });
});
