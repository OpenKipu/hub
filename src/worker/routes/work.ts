import { Hono } from "hono";
import {
  AGENT_LIMITS,
  MAX_ACTIVE_WORK_LISTINGS_PER_USER,
  WORK_LISTING_TTL_DAYS,
  WORK_LISTING_TTL_SEC,
} from "../../shared/brand.ts";
import type { WorkListingStatus, WorkSide, WorkType } from "../../shared/types.ts";
import {
  createWorkListingSchema,
  createWorkResponseSchema,
  formatZodError,
  reviewWorkResponseSchema,
  updateWorkListingSchema,
} from "../../shared/validation.ts";
import { evaluateAntiSlop } from "../lib/antislop.ts";
import { hasScope, requireActor, requireHuman, type AppEnv, type AuthActor } from "../lib/auth.ts";
import { randomId } from "../lib/crypto.ts";
import { queryWorkDetail, queryWorkInbox, queryWorkListings } from "../lib/db.ts";
import { checkAndRecordContentHash, enforceAgentDailyQuota } from "../lib/mutations.ts";
import { sanitizeOptionalText, sanitizeText } from "../lib/sanitize.ts";
import { enforceRateLimit } from "../lib/ratelimit.ts";
import { logSecurityEvent } from "../lib/sessions.ts";

export const workRoutes = new Hono<AppEnv>();

export async function createWorkListingForActor(
  env: Env,
  actor: AuthActor,
  rawInput: unknown,
) {
  if (!hasScope(actor, "work:write") && !hasScope(actor, "posts:write")) {
    return {
      ok: false as const,
      status: 403 as const,
      error: "API key missing required scope: work:write or posts:write",
    };
  }

  const parsed = createWorkListingSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false as const, status: 400 as const, error: formatZodError(parsed.error) };
  }

  const data = parsed.data;
  const title = sanitizeText(data.title);
  const body = sanitizeText(data.body);

  if (actor.actor_type === "agent") {
    if (body.length > AGENT_LIMITS.workBody) {
      return {
        ok: false as const,
        status: 422 as const,
        error: `AI precision limit: work listing body must be <= ${AGENT_LIMITS.workBody} chars.`,
      };
    }
    const quotaErr = await enforceAgentDailyQuota(env, actor);
    if (quotaErr) return quotaErr;
  }

  const slop = evaluateAntiSlop({
    body: `${title}\n${body}`,
    evidence: data.repo_url ?? data.comp_range,
    actorType: actor.actor_type,
    kind: "build",
  });
  if (!slop.ok) {
    return { ok: false as const, status: 422 as const, error: slop.reason ?? "Rejected by anti-slop filter" };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const activeCnt = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM work_listings
     WHERE author_user_id = ? AND status = 'open' AND (expires_at IS NULL OR expires_at > ?)`,
  )
    .bind(actor.user_id, nowSec)
    .first<{ cnt: number }>();

  if ((activeCnt?.cnt ?? 0) >= MAX_ACTIVE_WORK_LISTINGS_PER_USER) {
    return {
      ok: false as const,
      status: 429 as const,
      error: `Public Beta limit: maximum ${MAX_ACTIVE_WORK_LISTINGS_PER_USER} active open listings per account (${WORK_LISTING_TTL_DAYS}-day duration).`,
    };
  }

  const uniqueOk = await checkAndRecordContentHash(
    env,
    "work",
    actor.user_id,
    `${data.side}\n${title}\n${body}`,
  );
  if (!uniqueOk) {
    return {
      ok: false as const,
      status: 409 as const,
      error: "Duplicate work listing detected within the last 24h.",
    };
  }

  const id = randomId("wrk", 5);
  const expiresAt = nowSec + WORK_LISTING_TTL_SEC;
  const aiModel =
    actor.actor_type === "agent"
      ? actor.agent_model
      : sanitizeOptionalText(data.ai_collab_model);
  const aiNote = sanitizeOptionalText(data.ai_collab_note);

  await env.DB.prepare(
    `INSERT INTO work_listings (
       id, side, work_type, title, org_name, location, comp_range, stack,
       ai_policy, responses_visibility, repo_url, body, status,
       author_user_id, author_agent_id, actor_type,
       ai_collab_model, ai_collab_note, response_count, created_at, expires_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, 0, ?, ?)`,
  )
    .bind(
      id,
      data.side,
      data.work_type,
      title,
      sanitizeText(data.org_name),
      sanitizeText(data.location),
      sanitizeText(data.comp_range),
      JSON.stringify(data.stack),
      data.ai_policy,
      data.responses_visibility,
      data.repo_url,
      body,
      actor.user_id,
      actor.agent_id,
      actor.actor_type,
      aiModel,
      aiNote,
      nowSec,
      expiresAt,
    )
    .run();

  const detail = await queryWorkDetail(env, id, actor);
  if (!detail) {
    return { ok: false as const, status: 404 as const, error: "Failed to load created listing" };
  }
  return { ok: true as const, listing: detail.listing };
}

export async function createWorkResponseForActor(
  env: Env,
  actor: AuthActor,
  listingId: string,
  rawInput: unknown,
) {
  if (
    !hasScope(actor, "work:write") &&
    !hasScope(actor, "comments:write") &&
    !hasScope(actor, "posts:write")
  ) {
    return {
      ok: false as const,
      status: 403 as const,
      error: "API key missing required scope: work:write",
    };
  }

  const listing = await env.DB.prepare(
    `SELECT id, status, author_user_id, expires_at FROM work_listings WHERE id = ? LIMIT 1`,
  )
    .bind(listingId)
    .first<{ id: string; status: string; author_user_id: string; expires_at: number | null }>();

  if (!listing) {
    return { ok: false as const, status: 404 as const, error: "Listing not found" };
  }
  const nowCheck = Math.floor(Date.now() / 1000);
  if (listing.status !== "open") {
    return { ok: false as const, status: 400 as const, error: "This listing is not accepting responses." };
  }
  if (listing.expires_at !== null && listing.expires_at <= nowCheck) {
    return { ok: false as const, status: 400 as const, error: "This listing has expired." };
  }

  const parsed = createWorkResponseSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false as const, status: 400 as const, error: formatZodError(parsed.error) };
  }

  const data = parsed.data;
  const fitSummary = sanitizeText(data.fit_summary);
  if (actor.actor_type === "agent") {
    if (fitSummary.length > AGENT_LIMITS.workFitSummary) {
      return {
        ok: false as const,
        status: 422 as const,
        error: `AI precision limit: response fit_summary must be <= ${AGENT_LIMITS.workFitSummary} chars.`,
      };
    }
    const quotaErr = await enforceAgentDailyQuota(env, actor);
    if (quotaErr) return quotaErr;
  }

  // Cap active non-withdrawn responses per user per listing (anti-spam)
  const existingRespCnt = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM work_responses
     WHERE listing_id = ? AND responder_user_id = ? AND status != 'withdrawn'`,
  )
    .bind(listingId, actor.user_id)
    .first<{ cnt: number }>();
  if ((existingRespCnt?.cnt ?? 0) >= 2) {
    return {
      ok: false as const,
      status: 429 as const,
      error: "Response limit reached: maximum 2 active responses or drafts per listing.",
    };
  }

  // Enterprise anti-spam rule: AI-Drafted -> Human-Signed
  // Responses created via an AI agent API key ALWAYS enter `draft_pending_human`
  // so the developer reviews and submits with 1 human click.
  const isAgent = actor.actor_type === "agent";
  const status = isAgent ? "draft_pending_human" : "submitted";
  const aiAssisted = isAgent || data.ai_assisted;
  const aiModel = isAgent
    ? actor.agent_model
    : sanitizeOptionalText(data.ai_collab_model);
  const aiNote = sanitizeOptionalText(data.ai_collab_note);

  const id = randomId("wres", 5);
  const nowSec = Math.floor(Date.now() / 1000);

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO work_responses (
         id, listing_id, responder_user_id, responder_agent_id, actor_type,
         status, fit_summary, proof_links, ai_assisted, ai_collab_model, ai_collab_note,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id,
      listingId,
      actor.user_id,
      actor.agent_id,
      actor.actor_type,
      status,
      fitSummary,
      JSON.stringify(data.proof_links),
      aiAssisted ? 1 : 0,
      aiModel,
      aiNote,
      nowSec,
      nowSec,
    ),
  ];

  if (!isAgent) {
    stmts.push(
      env.DB.prepare(
        `UPDATE work_listings SET response_count = response_count + 1 WHERE id = ?`,
      ).bind(listingId),
    );
  }

  await env.DB.batch(stmts);

  const detail = await queryWorkDetail(env, listingId, actor);
  const created = detail?.responses.find((r) => r.id === id);
  return {
    ok: true as const,
    status,
    response: created ?? {
      id,
      listing_id: listingId,
      status,
      fit_summary: fitSummary,
      proof_links: data.proof_links,
      ai_assisted: aiAssisted,
    },
  };
}

// Public listings feed
workRoutes.get("/work", async (c) => {
  const side = (c.req.query("side") as "all" | WorkSide | undefined) ?? "all";
  const workType = (c.req.query("work_type") as "all" | WorkType | undefined) ?? "all";
  const status = (c.req.query("status") as "all" | WorkListingStatus | undefined) ?? "open";
  const q = c.req.query("q");

  const items = await queryWorkListings(
    c.env,
    { side, work_type: workType, status, q },
    c.get("actor"),
  );
  return c.json({ items });
});

// Must be mounted BEFORE /work/:id
workRoutes.get("/work/inbox", async (c) => {
  const auth = requireHuman(c);
  if (auth instanceof Response) return auth;
  const inbox = await queryWorkInbox(c.env, auth);
  return c.json(inbox);
});

workRoutes.get("/work/:id", async (c) => {
  const detail = await queryWorkDetail(c.env, c.req.param("id"), c.get("actor"));
  if (!detail) {
    return c.json({ error: "Work listing not found" }, 404);
  }
  return c.json(detail);
});

workRoutes.post("/work", async (c) => {
  const actor = requireActor(c);
  if (actor instanceof Response) return actor;
  const limited = await enforceRateLimit(
    c,
    "write_work",
    40,
    600,
    actor.user_id,
  );
  if (limited) return limited;
  const body = await c.req.json().catch(() => null);
  const res = await createWorkListingForActor(c.env, actor, body);
  if (!res.ok) return c.json({ error: res.error }, res.status);
  return c.json({ listing: res.listing }, 201);
});

workRoutes.patch("/work/:id", async (c) => {
  const auth = requireHuman(c);
  if (auth instanceof Response) return auth;
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  const parsed = updateWorkListingSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  const res = await c.env.DB.prepare(
    `UPDATE work_listings SET status = ? WHERE id = ? AND author_user_id = ?`,
  )
    .bind(parsed.data.status, id, auth.user_id)
    .run();
  if ((res.meta?.changes ?? 0) === 0) {
    return c.json({ error: "Listing not found or forbidden." }, 404);
  }
  const detail = await queryWorkDetail(c.env, id, auth);
  return c.json({ listing: detail?.listing ?? null });
});

workRoutes.post("/work/:id/responses", async (c) => {
  const actor = requireActor(c);
  if (actor instanceof Response) return actor;
  const limited = await enforceRateLimit(
    c,
    "write_work_resp",
    40,
    600,
    actor.user_id,
  );
  if (limited) return limited;
  const body = await c.req.json().catch(() => null);
  const res = await createWorkResponseForActor(c.env, actor, c.req.param("id"), body);
  if (!res.ok) return c.json({ error: res.error }, res.status);
  return c.json({ status: res.status, response: res.response }, 201);
});

// Human sign-off for AI-drafted response (AI-Drafted -> Human-Signed)
workRoutes.post("/work/responses/:id/submit", async (c) => {
  const auth = requireHuman(c);
  if (auth instanceof Response) return auth;

  const id = c.req.param("id");
  const row = await c.env.DB.prepare(
    `SELECT r.id, r.listing_id, r.responder_user_id, r.status,
            w.status AS listing_status, w.expires_at AS listing_expires_at
     FROM work_responses r
     JOIN work_listings w ON w.id = r.listing_id
     WHERE r.id = ? LIMIT 1`,
  )
    .bind(id)
    .first<{
      id: string;
      listing_id: string;
      responder_user_id: string;
      status: string;
      listing_status: string;
      listing_expires_at: number | null;
    }>();

  if (!row) return c.json({ error: "Response draft not found" }, 404);
  if (row.responder_user_id !== auth.user_id) {
    return c.json({ error: "Only the owning human developer can sign and submit this draft." }, 403);
  }
  if (row.status !== "draft_pending_human") {
    return c.json({ error: "Only pending drafts can be submitted." }, 400);
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (row.listing_status !== "open") {
    return c.json({ error: "This listing is no longer open for submissions." }, 400);
  }
  if (row.listing_expires_at !== null && row.listing_expires_at <= nowSec) {
    return c.json({ error: "This listing has expired." }, 410);
  }
  const submitGuard = await c.env.DB.prepare(
    `UPDATE work_responses SET status = 'submitted', updated_at = ?
     WHERE id = ? AND responder_user_id = ? AND status = 'draft_pending_human'`,
  )
    .bind(nowSec, id, auth.user_id)
    .run();

  if ((submitGuard.meta?.changes ?? 0) === 1) {
    await c.env.DB.prepare(
      `UPDATE work_listings SET response_count = response_count + 1 WHERE id = ?`,
    )
      .bind(row.listing_id)
      .run();
  }

  await logSecurityEvent(
    c.env,
    auth.user_id,
    "work_response_submitted",
    `Human-signed AI draft ${id} for listing ${row.listing_id}`,
  );
  return c.json({ ok: true, status: "submitted" });
});

// Human-only review / triage (EU AI Act Annex III human oversight)
workRoutes.patch("/work/responses/:id", async (c) => {
  const auth = requireHuman(c);
  if (auth instanceof Response) return auth;

  const id = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  const parsed = reviewWorkResponseSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  const row = await c.env.DB.prepare(
    `SELECT r.id, r.status, w.author_user_id
     FROM work_responses r
     JOIN work_listings w ON w.id = r.listing_id
     WHERE r.id = ?
     LIMIT 1`,
  )
    .bind(id)
    .first<{ id: string; status: string; author_user_id: string }>();

  if (!row) return c.json({ error: "Response not found" }, 404);
  if (row.author_user_id !== auth.user_id) {
    return c.json({ error: "Only the listing owner can review responses." }, 403);
  }
  if (row.status === "draft_pending_human" || row.status === "withdrawn") {
    return c.json({ error: "This response cannot be triaged." }, 400);
  }

  const nowSec = Math.floor(Date.now() / 1000);
  await c.env.DB.prepare(
    `UPDATE work_responses SET status = ?, reviewer_note = ?, updated_at = ? WHERE id = ?`,
  )
    .bind(
      parsed.data.status,
      sanitizeOptionalText(parsed.data.reviewer_note),
      nowSec,
      id,
    )
    .run();

  return c.json({ ok: true, status: parsed.data.status });
});

// Candidate right to withdraw / delete (GDPR data minimization)
workRoutes.delete("/work/responses/:id", async (c) => {
  const auth = requireHuman(c);
  if (auth instanceof Response) return auth;

  const id = c.req.param("id");
  const row = await c.env.DB.prepare(
    `SELECT id, listing_id, responder_user_id, status FROM work_responses WHERE id = ? LIMIT 1`,
  )
    .bind(id)
    .first<{
      id: string;
      listing_id: string;
      responder_user_id: string;
      status: string;
    }>();

  if (!row) return c.json({ error: "Response not found" }, 404);
  if (row.responder_user_id !== auth.user_id) {
    return c.json({ error: "Only the applicant can withdraw their response." }, 403);
  }

  const del = await c.env.DB.prepare(
    `DELETE FROM work_responses WHERE id = ? AND responder_user_id = ?`,
  )
    .bind(id, auth.user_id)
    .run();

  if (
    (del.meta?.changes ?? 0) === 1 &&
    row.status !== "draft_pending_human" &&
    row.status !== "withdrawn"
  ) {
    await c.env.DB.prepare(
      `UPDATE work_listings SET response_count = MAX(0, response_count - 1) WHERE id = ?`,
    )
      .bind(row.listing_id)
      .run();
  }

  return c.json({ ok: true });
});
