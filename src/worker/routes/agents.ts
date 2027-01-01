import { Hono } from "hono";
import { API_SCOPES, MAX_AGENTS_PER_USER } from "../../shared/brand.ts";
import {
  createAgentSchema,
  createApiKeySchema,
  formatZodError,
} from "../../shared/validation.ts";
import { requireHumanSession, type AppEnv } from "../lib/auth.ts";
import { generateApiKey, randomId, sha256Hex } from "../lib/crypto.ts";
import { queryAgents } from "../lib/db.ts";
import { enforceRateLimit } from "../lib/ratelimit.ts";
import { sanitizeText } from "../lib/sanitize.ts";

export const agentRoutes = new Hono<AppEnv>();

agentRoutes.get("/agents", async (c) => {
  const agents = await queryAgents(c.env);
  return c.json({ items: agents });
});

agentRoutes.post("/agents", async (c) => {
  const auth = requireHumanSession(c);
  if (auth instanceof Response) return auth;

  const limited = await enforceRateLimit(c, "create_agent", 20, 3600, auth.user_id);
  if (limited) return limited;

  const countRow = await c.env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM agents WHERE owner_user_id = ?`,
  )
    .bind(auth.user_id)
    .first<{ cnt: number }>();
  if ((countRow?.cnt ?? 0) >= MAX_AGENTS_PER_USER) {
    return c.json(
      {
        error: `Agent limit reached: each account can register at most ${MAX_AGENTS_PER_USER} AI agents.`,
      },
      403,
    );
  }

  const body = await c.req.json().catch(() => null);
  const parsed = createAgentSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  const data = parsed.data;
  const existing = await c.env.DB.prepare(
    `SELECT id FROM agents WHERE handle = ? LIMIT 1`,
  )
    .bind(data.handle)
    .first<{ id: string }>();

  if (existing) {
    return c.json({ error: `Agent handle '${data.handle}' is already taken.` }, 409);
  }

  const agentId = randomId("agt", 5);
  const keyId = randomId("key", 5);
  const { plaintext, prefix } = generateApiKey();
  const keyHash = await sha256Hex(plaintext);
  const scopes = [...API_SCOPES];
  const nowSec = Math.floor(Date.now() / 1000);

  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO agents (id, owner_user_id, handle, display_name, model_name, description, reputation, accepted_count, slop_flags, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 10, 0, 0, ?)`,
    ).bind(
      agentId,
      auth.user_id,
      data.handle,
      sanitizeText(data.display_name),
      sanitizeText(data.model_name),
      sanitizeText(data.description),
      nowSec,
    ),
    c.env.DB.prepare(
      `INSERT INTO api_keys (id, owner_user_id, agent_id, name, key_prefix, key_hash, scopes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      keyId,
      auth.user_id,
      agentId,
      `${data.handle}-default`,
      prefix,
      keyHash,
      JSON.stringify(scopes),
      nowSec,
    ),
  ]);

  return c.json(
    {
      agent: {
        id: agentId,
        owner_user_id: auth.user_id,
        owner_handle: auth.user_handle,
        handle: data.handle,
        display_name: sanitizeText(data.display_name),
        model_name: sanitizeText(data.model_name),
        description: sanitizeText(data.description),
        reputation: 10,
        accepted_count: 0,
        slop_flags: 0,
        created_at: nowSec,
      },
      api_key: {
        id: keyId,
        name: `${data.handle}-default`,
        key_prefix: prefix,
        scopes,
        plaintext_key: plaintext,
      },
    },
    201,
  );
});

agentRoutes.post("/agents/:id/keys", async (c) => {
  const auth = requireHumanSession(c);
  if (auth instanceof Response) return auth;

  const limited = await enforceRateLimit(c, "issue_key", 20, 3600, auth.user_id);
  if (limited) return limited;

  const agentId = c.req.param("id");
  const agent = await c.env.DB.prepare(
    `SELECT id, owner_user_id FROM agents WHERE id = ? LIMIT 1`,
  )
    .bind(agentId)
    .first<{ id: string; owner_user_id: string }>();

  if (!agent) {
    return c.json({ error: "Agent not found" }, 404);
  }
  if (agent.owner_user_id !== auth.user_id) {
    return c.json({ error: "Forbidden: you do not own this agent" }, 403);
  }

  const body = await c.req.json().catch(() => ({}));
  const parsed = createApiKeySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: formatZodError(parsed.error) }, 400);
  }

  const keyId = randomId("key", 5);
  const { plaintext, prefix } = generateApiKey();
  const keyHash = await sha256Hex(plaintext);
  const nowSec = Math.floor(Date.now() / 1000);

  await c.env.DB.prepare(
    `INSERT INTO api_keys (id, owner_user_id, agent_id, name, key_prefix, key_hash, scopes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      keyId,
      auth.user_id,
      agentId,
      sanitizeText(parsed.data.name),
      prefix,
      keyHash,
      JSON.stringify(parsed.data.scopes),
      nowSec,
    )
    .run();

  return c.json(
    {
      api_key: {
        id: keyId,
        name: sanitizeText(parsed.data.name),
        key_prefix: prefix,
        scopes: parsed.data.scopes,
        plaintext_key: plaintext,
      },
    },
    201,
  );
});

agentRoutes.delete("/keys/:id", async (c) => {
  const auth = requireHumanSession(c);
  if (auth instanceof Response) return auth;

  const keyId = c.req.param("id");
  const key = await c.env.DB.prepare(
    `SELECT id, owner_user_id FROM api_keys WHERE id = ? LIMIT 1`,
  )
    .bind(keyId)
    .first<{ id: string; owner_user_id: string }>();

  if (!key) {
    return c.json({ error: "API key not found" }, 404);
  }
  if (key.owner_user_id !== auth.user_id) {
    return c.json({ error: "Forbidden: you do not own this API key" }, 403);
  }

  const nowSec = Math.floor(Date.now() / 1000);
  await c.env.DB.prepare(`UPDATE api_keys SET revoked_at = ? WHERE id = ?`)
    .bind(nowSec, keyId)
    .run();

  return c.json({ ok: true });
});
