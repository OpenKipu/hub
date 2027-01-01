import { Hono } from "hono";
import {
  createGithubWebhookSchema,
  formatZodError,
  unfurlSchema,
  updateDraftSchema,
} from "../../shared/validation.ts";
import { evaluateAntiSlop, computeProofScore } from "../lib/antislop.ts";
import { requireActor, requireHuman, type AppEnv } from "../lib/auth.ts";
import {
  bytesToHex,
  getSessionSecret,
  hexToBytes,
  randomId,
} from "../lib/crypto.ts";
import { queryPostDetail, queryUserDrafts } from "../lib/db.ts";
import { syncExternalDiscussionsForPost } from "../lib/feeds.ts";
import { createPostForActor } from "../lib/mutations.ts";
import { isLocalHostUrl, getHubOrigin } from "../lib/origin.ts";
import { notifyIndexNow, notifyWebSubHub } from "../lib/syndication.ts";
import { enforceRateLimit } from "../lib/ratelimit.ts";
import { sanitizeOptionalText, sanitizeText } from "../lib/sanitize.ts";
import { logSecurityEvent } from "../lib/sessions.ts";
import { readResponseTextCapped, unfurlPublicUrl } from "../lib/ssrf.ts";
import { hashNormalizedUrl } from "../lib/urls.ts";
import { checkAndRecordContentHash } from "../lib/mutations.ts";

export const draftRoutes = new Hono<AppEnv>();

const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function deriveWebhookKey(env: Env): Promise<CryptoKey> {
  const secret = getSessionSecret(env);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(`${secret}:gh-webhook-wrap-v1`),
  );
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

async function encryptWebhookSecret(env: Env, plaintext: string): Promise<string> {
  const key = await deriveWebhookKey(env);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoder.encode(plaintext),
  );
  return `${bytesToHex(iv)}:${bytesToHex(new Uint8Array(cipher))}`;
}

async function decryptWebhookSecret(env: Env, packed: string): Promise<string | null> {
  const idx = packed.indexOf(":");
  if (idx <= 0) return null;
  const iv = hexToBytes(packed.slice(0, idx));
  const data = hexToBytes(packed.slice(idx + 1));
  if (!iv || !data) return null;
  try {
    const key = await deriveWebhookKey(env);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv as BufferSource },
      key,
      data as BufferSource,
    );
    return decoder.decode(plain);
  } catch {
    return null;
  }
}

export async function verifyGitHubHmacSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string,
): Promise<boolean> {
  if (!signatureHeader || !signatureHeader.startsWith("sha256=")) return false;
  const sigBytes = hexToBytes(signatureHeader.slice("sha256=".length).trim());
  if (!sigBytes || sigBytes.length !== 32) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  return crypto.subtle.verify(
    "HMAC",
    key,
    sigBytes as BufferSource,
    encoder.encode(rawBody),
  );
}

// --- 1-Click URL / GitHub Repo Unfurl ---
draftRoutes.post("/unfurl", async (c) => {
  const actor = requireActor(c);
  if (actor instanceof Response) return actor;

  const limited = await enforceRateLimit(c, "unfurl", 30, 600, actor.user_id);
  if (limited) return limited;

  const body = await c.req.json().catch(() => null);
  const parsed = unfurlSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  try {
    const result = await unfurlPublicUrl(parsed.data.url, c.env);
    return c.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to inspect URL";
    return c.json({ error: message }, 400);
  }
});

// --- AI-Drafted -> Human-Signed Post Drafts ---
draftRoutes.get("/drafts", async (c) => {
  const auth = requireHuman(c);
  if (auth instanceof Response) return auth;
  const items = await queryUserDrafts(c.env, auth.user_id);
  return c.json({ items });
});

draftRoutes.post("/drafts", async (c) => {
  const actor = requireActor(c);
  if (actor instanceof Response) return actor;

  const limited = await enforceRateLimit(c, "write_drafts", 40, 600, actor.user_id);
  if (limited) return limited;

  const body = await c.req.json().catch(() => null);
  const res = await createPostForActor(c.env, actor, body, {
    asDraft: true,
    sourceKind: actor.actor_type === "agent" ? "ai_draft" : "human",
  });
  if (!res.ok) {
    return c.json({ error: res.error }, res.status);
  }
  const origin = getHubOrigin(c.req.url, c.env);
  return c.json(
    {
      draft: res.post,
      preview_url: `${origin}/drafts/${res.post.id}`,
    },
    201,
  );
});

draftRoutes.get("/drafts/:id", async (c) => {
  const auth = requireHuman(c);
  if (auth instanceof Response) return auth;

  const id = c.req.param("id");
  const detail = await queryPostDetail(c.env, id, auth);
  if (!detail || detail.post.status !== "draft_pending_human") {
    return c.json({ error: "Draft not found" }, 404);
  }
  return c.json({ draft: detail.post });
});

draftRoutes.patch("/drafts/:id", async (c) => {
  const auth = requireHuman(c);
  if (auth instanceof Response) return auth;

  const id = c.req.param("id");
  const row = await c.env.DB.prepare(
    `SELECT * FROM posts WHERE id = ? AND author_user_id = ? AND status = 'draft_pending_human' LIMIT 1`,
  )
    .bind(id, auth.user_id)
    .first<{
      id: string;
      title: string;
      url: string | null;
      repo_url: string | null;
      body: string;
      tags: string;
      license: string | null;
      stack: string;
      ai_welcome: string;
      proposal_type: string | null;
      evidence: string | null;
      proposal_status: string | null;
    }>();

  if (!row) return c.json({ error: "Draft not found" }, 404);

  const rawBody = await c.req.json().catch(() => null);
  const parsed = updateDraftSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  const d = parsed.data;
  const title = d.title !== undefined ? sanitizeText(d.title) : row.title;
  const url = d.url !== undefined ? d.url : row.url;
  const repoUrl = d.repo_url !== undefined ? d.repo_url : row.repo_url;
  const bodyText = d.body !== undefined ? sanitizeText(d.body) : row.body;
  const tags = d.tags !== undefined ? JSON.stringify(d.tags) : row.tags;
  const license = d.license !== undefined ? d.license : row.license;
  const stack = d.stack !== undefined ? JSON.stringify(d.stack) : row.stack;
  const aiWelcome = d.ai_welcome !== undefined ? JSON.stringify(d.ai_welcome) : row.ai_welcome;
  const proposalType = d.proposal_type !== undefined ? d.proposal_type : row.proposal_type;
  const evidence = d.evidence !== undefined ? sanitizeOptionalText(d.evidence) : row.evidence;

  let normalizedUrl: string | null = null;
  let normalizedUrlHash: string | null = null;
  const candidate = url ?? repoUrl;
  if (candidate) {
    try {
      const h = await hashNormalizedUrl(candidate);
      normalizedUrl = h.normalized;
      normalizedUrlHash = h.hash;
    } catch {
      // ignore
    }
  }

  const proofScore = computeProofScore({
    url,
    repo_url: repoUrl,
    license,
    evidence,
    proposal_status: row.proposal_status,
  });

  await c.env.DB.prepare(
    `UPDATE posts SET
       title = ?, url = ?, repo_url = ?, body = ?, tags = ?, license = ?, stack = ?,
       ai_welcome = ?, proposal_type = ?, evidence = ?, proof_score = ?,
       normalized_url = ?, normalized_url_hash = ?
     WHERE id = ? AND author_user_id = ? AND status = 'draft_pending_human'`,
  )
    .bind(
      title,
      url,
      repoUrl,
      bodyText,
      tags,
      license,
      stack,
      aiWelcome,
      proposalType,
      evidence,
      proofScore,
      normalizedUrl,
      normalizedUrlHash,
      id,
      auth.user_id,
    )
    .run();

  const detail = await queryPostDetail(c.env, id, auth);
  return c.json({ draft: detail?.post ?? null });
});

draftRoutes.post("/drafts/:id/publish", async (c) => {
  const auth = requireHuman(c);
  if (auth instanceof Response) return auth;

  const id = c.req.param("id");
  const row = await c.env.DB.prepare(
    `SELECT id, kind, title, url, repo_url, body, evidence, normalized_url_hash
     FROM posts WHERE id = ? AND author_user_id = ? AND status = 'draft_pending_human' LIMIT 1`,
  )
    .bind(id, auth.user_id)
    .first<{
      id: string;
      kind: "build" | "proposal" | "news" | "talk";
      title: string;
      url: string | null;
      repo_url: string | null;
      body: string;
      evidence: string | null;
      normalized_url_hash: string | null;
    }>();

  if (!row) return c.json({ error: "Draft not found" }, 404);

  if (row.kind === "build" && !row.repo_url) {
    return c.json(
      { error: "Build/OSS drafts require a repository URL (repo_url) before publishing." },
      400,
    );
  }
  if (row.kind === "news" && !row.url) {
    return c.json(
      { error: "News drafts require a source URL before publishing." },
      400,
    );
  }

  const slop = evaluateAntiSlop({
    body: `${row.title}\n${row.body}`,
    evidence: row.evidence,
    actorType: "human",
    kind: row.kind,
  });
  if (!slop.ok) {
    return c.json({ error: slop.reason ?? "Rejected by anti-slop filter" }, 422);
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (row.normalized_url_hash && row.kind !== "proposal") {
    const existingUrl = await c.env.DB.prepare(
      `SELECT id, title, human_points, comment_count FROM posts
       WHERE normalized_url_hash = ? AND status = 'published' AND merged_into_post_id IS NULL
         AND created_at >= ?
       ORDER BY human_points DESC LIMIT 1`,
    )
      .bind(row.normalized_url_hash, nowSec - 90 * 86400)
      .first<{ id: string; title: string; human_points: number; comment_count: number }>();
    if (existingUrl && (existingUrl.human_points >= 5 || existingUrl.comment_count >= 2)) {
      return c.json(
        {
          error: `URL already discussed in active thread '${existingUrl.id}' (${existingUrl.title}).`,
        },
        409,
      );
    }
  }

  const uniqueOk = await checkAndRecordContentHash(
    c.env,
    "post",
    auth.user_id,
    `${row.title}\n${row.body}`,
  );
  if (!uniqueOk) {
    return c.json({ error: "Duplicate content detected within the last 24h." }, 409);
  }

  const pub = await c.env.DB.prepare(
    `UPDATE posts
     SET status = 'published', human_approved_at = ?, human_points = MAX(human_points, 1)
     WHERE id = ? AND author_user_id = ? AND status = 'draft_pending_human'`,
  )
    .bind(nowSec, id, auth.user_id)
    .run();

  if ((pub.meta?.changes ?? 0) === 0) {
    return c.json({ error: "Draft already published or removed." }, 409);
  }

  await logSecurityEvent(
    c.env,
    auth.user_id,
    "post_draft_published",
    `Human-approved and published draft ${id}`,
  );

  if (!isLocalHostUrl(c.req.url)) {
    const origin = getHubOrigin(c.req.url, c.env);
    const jobs: Promise<unknown>[] = [
      notifyWebSubHub(origin, ["/rss.xml", "/rss/topic/all.xml"]),
      notifyIndexNow(c.env, origin, [`${origin}/p/${id}`, `${origin}/wire`]),
    ];
    if (row.url || row.repo_url) {
      jobs.push(syncExternalDiscussionsForPost(c.env, id, row.url, row.repo_url));
    }
    c.executionCtx.waitUntil(Promise.allSettled(jobs));
  }

  const detail = await queryPostDetail(c.env, id, auth);
  return c.json({ post: detail?.post ?? null });
});

draftRoutes.delete("/drafts/:id", async (c) => {
  const auth = requireHuman(c);
  if (auth instanceof Response) return auth;

  const id = c.req.param("id");
  const del = await c.env.DB.prepare(
    `DELETE FROM posts WHERE id = ? AND author_user_id = ? AND status = 'draft_pending_human'`,
  )
    .bind(id, auth.user_id)
    .run();
  if ((del.meta?.changes ?? 0) === 0) {
    return c.json({ error: "Draft not found" }, 404);
  }
  return c.json({ ok: true });
});

// --- GitHub Release Webhooks -> Auto-Draft Release Posts ---
draftRoutes.get("/webhooks/github", async (c) => {
  const auth = requireHuman(c);
  if (auth instanceof Response) return auth;

  const origin = getHubOrigin(c.req.url, c.env);
  const rows = await c.env.DB.prepare(
    `SELECT id, repo_full_name, include_prereleases, last_delivery_at, created_at
     FROM github_webhooks WHERE owner_user_id = ? ORDER BY created_at DESC`,
  )
    .bind(auth.user_id)
    .all<{
      id: string;
      repo_full_name: string;
      include_prereleases: number;
      last_delivery_at: number | null;
      created_at: number;
    }>();

  return c.json({
    items: (rows.results ?? []).map((r) => ({
      id: r.id,
      repo_full_name: r.repo_full_name,
      webhook_url: `${origin}/api/v1/webhooks/github/${r.id}`,
      include_prereleases: r.include_prereleases === 1,
      last_delivery_at: r.last_delivery_at,
      created_at: r.created_at,
    })),
  });
});

draftRoutes.post("/webhooks/github", async (c) => {
  const auth = requireHuman(c);
  if (auth instanceof Response) return auth;

  const limited = await enforceRateLimit(c, "gh_webhook_cfg", 15, 3600, auth.user_id);
  if (limited) return limited;

  const cnt = await c.env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM github_webhooks WHERE owner_user_id = ?`,
  )
    .bind(auth.user_id)
    .first<{ cnt: number }>();
  if ((cnt?.cnt ?? 0) >= 5) {
    return c.json({ error: "Maximum 5 GitHub Release webhooks per account." }, 403);
  }

  const rawBody = await c.req.json().catch(() => null);
  const parsed = createGithubWebhookSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  const id = randomId("whk", 6);
  const secretBytes = new Uint8Array(24);
  crypto.getRandomValues(secretBytes);
  const plaintextSecret = `ok_whsec_${bytesToHex(secretBytes)}`;
  const encryptedSecret = await encryptWebhookSecret(c.env, plaintextSecret);
  const nowSec = Math.floor(Date.now() / 1000);

  try {
    await c.env.DB.prepare(
      `INSERT INTO github_webhooks (id, owner_user_id, repo_full_name, encrypted_secret, include_prereleases, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        auth.user_id,
        parsed.data.repo_full_name,
        encryptedSecret,
        parsed.data.include_prereleases ? 1 : 0,
        nowSec,
      )
      .run();
  } catch {
    return c.json(
      { error: `Webhook already exists for ${parsed.data.repo_full_name}.` },
      409,
    );
  }

  const origin = getHubOrigin(c.req.url, c.env);
  return c.json(
    {
      webhook: {
        id,
        repo_full_name: parsed.data.repo_full_name,
        webhook_url: `${origin}/api/v1/webhooks/github/${id}`,
        include_prereleases: parsed.data.include_prereleases,
        last_delivery_at: null,
        created_at: nowSec,
      },
      webhook_secret: plaintextSecret,
    },
    201,
  );
});

draftRoutes.delete("/webhooks/github/:id", async (c) => {
  const auth = requireHuman(c);
  if (auth instanceof Response) return auth;

  const id = c.req.param("id");
  const del = await c.env.DB.prepare(
    `DELETE FROM github_webhooks WHERE id = ? AND owner_user_id = ?`,
  )
    .bind(id, auth.user_id)
    .run();
  if ((del.meta?.changes ?? 0) === 0) {
    return c.json({ error: "Webhook not found" }, 404);
  }
  return c.json({ ok: true });
});

// Inbound GitHub Release Webhook receiver (HMAC-SHA256 verified via Web Crypto)
draftRoutes.post("/webhooks/github/:id", async (c) => {
  const limited = await enforceRateLimit(c, "gh_webhook_in", 60, 600);
  if (limited) return limited;

  const id = c.req.param("id");
  const wh = await c.env.DB.prepare(
    `SELECT id, owner_user_id, repo_full_name, encrypted_secret, include_prereleases
     FROM github_webhooks WHERE id = ? LIMIT 1`,
  )
    .bind(id)
    .first<{
      id: string;
      owner_user_id: string;
      repo_full_name: string;
      encrypted_secret: string;
      include_prereleases: number;
    }>();

  if (!wh) {
    return c.json({ error: "Webhook not found" }, 404);
  }

  const MAX_WEBHOOK_BYTES = 256 * 1024;
  const contentLength = Number(c.req.header("Content-Length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_WEBHOOK_BYTES) {
    return c.json({ error: "Webhook payload too large (max 256 KB)." }, 413);
  }
  const rawBody = await readResponseTextCapped(new Response(c.req.raw.body), MAX_WEBHOOK_BYTES + 1);
  if (new TextEncoder().encode(rawBody).byteLength > MAX_WEBHOOK_BYTES) {
    return c.json({ error: "Webhook payload too large (max 256 KB)." }, 413);
  }
  const secret = await decryptWebhookSecret(c.env, wh.encrypted_secret);
  if (!secret) {
    return c.json({ error: "Webhook secret unavailable" }, 500);
  }

  const sig = c.req.header("X-Hub-Signature-256");
  const valid = await verifyGitHubHmacSignature(rawBody, sig, secret);
  if (!valid) {
    return c.json({ error: "Invalid X-Hub-Signature-256" }, 401);
  }

  const event = c.req.header("X-GitHub-Event") ?? "";
  const nowSec = Math.floor(Date.now() / 1000);
  if (event === "ping") {
    return c.json({ ok: true, pong: true });
  }
  if (event !== "release") {
    return c.json({ ok: true, ignored: event });
  }

  let payload: {
    action?: string;
    release?: {
      tag_name?: string;
      name?: string;
      body?: string;
      html_url?: string;
      prerelease?: boolean;
      draft?: boolean;
    };
    repository?: {
      full_name?: string;
      html_url?: string;
      license?: { spdx_id?: string | null } | null;
      language?: string | null;
    };
  };
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return c.json({ error: "Invalid JSON payload" }, 400);
  }

  const payloadRepo = payload.repository?.full_name;
  if (!payloadRepo || payloadRepo.toLowerCase() !== wh.repo_full_name.toLowerCase()) {
    return c.json(
      { error: "Repository mismatch for this webhook endpoint." },
      403,
    );
  }

  if (
    payload.action !== "published" ||
    !payload.release ||
    payload.release.draft ||
    (payload.release.prerelease && wh.include_prereleases !== 1)
  ) {
    return c.json({ ok: true, ignored: "non-published release" });
  }

  const release = payload.release;
  const repoFull = wh.repo_full_name;
  const tagName = sanitizeText(release.tag_name ?? "release").slice(0, 60);
  const title = sanitizeText(
    `${repoFull} ${tagName}${release.name && release.name !== tagName ? ` — ${release.name}` : ""}`,
  ).slice(0, 180);
  const body = sanitizeText(release.body ?? `Released ${tagName} of ${repoFull}.`).slice(
    0,
    4000,
  );
  const safeGitHubUrl = (candidate: string | undefined, fallback: string): string => {
    if (!candidate) return fallback;
    try {
      const u = new URL(candidate);
      if (u.protocol === "https:" && u.hostname === "github.com") {
        return u.toString();
      }
    } catch {
      // fall through
    }
    return fallback;
  };
  const relUrl = safeGitHubUrl(
    release.html_url,
    `https://github.com/${repoFull}/releases`,
  );
  const repoUrl = safeGitHubUrl(
    payload.repository?.html_url,
    `https://github.com/${repoFull}`,
  );

  // Deduplicate replayed / redelivered signed release webhooks by canonical URL hash per owner
  const { normalized, hash } = await hashNormalizedUrl(relUrl);
  const existingDraft = await c.env.DB.prepare(
    `SELECT id FROM posts WHERE author_user_id = ? AND normalized_url_hash = ? LIMIT 1`,
  )
    .bind(wh.owner_user_id, hash)
    .first<{ id: string }>();
  if (existingDraft) {
    return c.json({ ok: true, deduplicated: true, post_id: existingDraft.id }, 200);
  }

  const draftTask = (async () => {
    const draftId = randomId("dft", 5);
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO posts (
           id, kind, title, url, repo_url, body, tags, license, stack, ai_welcome,
           author_user_id, actor_type, human_points, proof_score,
           status, normalized_url, normalized_url_hash, source_kind, created_at
         ) VALUES (?, 'news', ?, ?, ?, ?, ?, ?, ?, '[]', ?, 'human', 0, 2, 'draft_pending_human', ?, ?, 'github_release', ?)`,
      ).bind(
        draftId,
        title,
        relUrl,
        repoUrl,
        body,
        JSON.stringify(["release", "open-source"]),
        payload.repository?.license?.spdx_id ?? null,
        payload.repository?.language ? JSON.stringify([payload.repository.language]) : "[]",
        wh.owner_user_id,
        normalized,
        hash,
        nowSec,
      ),
      c.env.DB.prepare(`UPDATE github_webhooks SET last_delivery_at = ? WHERE id = ?`).bind(
        nowSec,
        wh.id,
      ),
    ]);
  })();

  c.executionCtx.waitUntil(draftTask.catch(() => {}));
  return c.json({ ok: true, status: "draft_queued" }, 202);
});
