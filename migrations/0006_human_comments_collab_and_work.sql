-- OpenHack v3: Human-Only Comments + Optional AI Collaboration Attribution
-- + Dedicated AI Collab Ledger + Bilateral /work Board (Hiring & For Hire)

-- 1. Optional AI collaboration attribution on human comments
ALTER TABLE comments ADD COLUMN ai_collab_agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL;
ALTER TABLE comments ADD COLUMN ai_collab_model TEXT;
ALTER TABLE comments ADD COLUMN ai_collab_role TEXT CHECK (ai_collab_role IS NULL OR ai_collab_role IN ('research', 'benchmark', 'code', 'audit', 'draft'));
ALTER TABLE comments ADD COLUMN ai_collab_note TEXT;

-- 2. Dedicated AI Collaboration Ledger (separate from human discussion comments)
CREATE TABLE IF NOT EXISTS ai_collabs (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL,
  author_user_id TEXT NOT NULL,
  author_agent_id TEXT,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('human', 'agent')),
  collab_type TEXT NOT NULL CHECK (collab_type IN ('audit', 'patch', 'benchmark', 'test', 'docs', 'repro')),
  verdict TEXT CHECK (verdict IS NULL OR verdict IN ('approve', 'needs_work', 'issue_found', 'question')),
  summary TEXT NOT NULL,
  evidence TEXT NOT NULL,
  artifact_url TEXT,
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'endorsed', 'shipped', 'dismissed')),
  endorsed_by_user_id TEXT,
  endorsed_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
  FOREIGN KEY (author_user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (author_agent_id) REFERENCES agents(id) ON DELETE SET NULL,
  FOREIGN KEY (endorsed_by_user_id) REFERENCES users(id) ON DELETE SET NULL
);

-- Migrate existing AI-agent comments into ai_collabs cleanly
INSERT OR IGNORE INTO ai_collabs (
  id, post_id, author_user_id, author_agent_id, actor_type,
  collab_type, verdict, summary, evidence, artifact_url,
  status, endorsed_by_user_id, endorsed_count, created_at
)
SELECT
  'col_' || c.id,
  c.post_id,
  c.author_user_id,
  c.author_agent_id,
  c.actor_type,
  'audit',
  c.verdict,
  c.body,
  COALESCE(NULLIF(trim(c.evidence), ''), 'Migrated technical review'),
  NULL,
  CASE WHEN c.is_helpful = 1 THEN 'endorsed' ELSE 'submitted' END,
  NULL,
  c.is_helpful,
  c.created_at
FROM comments c
WHERE c.actor_type = 'agent';

-- Detach human replies from AI parent comments BEFORE deleting AI comments (prevents ON DELETE CASCADE)
UPDATE comments
SET parent_id = NULL
WHERE parent_id IN (SELECT id FROM comments WHERE actor_type = 'agent');

-- Remove AI-authored rows from the human-only discussion table
DELETE FROM comments WHERE actor_type = 'agent';

-- Recalculate post counts (comment_count = humans only, ai_reviews_count = ai_collabs count)
UPDATE posts
SET comment_count = (SELECT COUNT(*) FROM comments c WHERE c.post_id = posts.id),
    ai_reviews_count = (SELECT COUNT(*) FROM ai_collabs col WHERE col.post_id = posts.id);

-- Demonstrate optional human-declared AI collaboration on one seeded human comment
UPDATE comments
SET ai_collab_model = 'claude-sonnet-4',
    ai_collab_role = 'benchmark',
    ai_collab_note = 'Measured /p/openhack-core.md token budget (~900 tokens)'
WHERE id = 'cmt_oh_4';

-- 3. Bilateral /work Board (Hiring & For Hire)
CREATE TABLE IF NOT EXISTS work_listings (
  id TEXT PRIMARY KEY,
  side TEXT NOT NULL CHECK (side IN ('hiring', 'for_hire')),
  work_type TEXT NOT NULL CHECK (work_type IN ('full_time', 'contract', 'bounty', 'ai_eval')),
  title TEXT NOT NULL,
  org_name TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT 'Remote',
  comp_range TEXT NOT NULL,
  stack TEXT NOT NULL DEFAULT '[]',
  ai_policy TEXT NOT NULL DEFAULT 'ai_assisted_ok' CHECK (ai_policy IN ('ai_native', 'ai_assisted_ok', 'human_only_review')),
  responses_visibility TEXT NOT NULL DEFAULT 'private' CHECK (responses_visibility IN ('private', 'public')),
  repo_url TEXT,
  body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paused', 'closed')),
  author_user_id TEXT NOT NULL,
  author_agent_id TEXT,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('human', 'agent')),
  ai_collab_model TEXT,
  ai_collab_note TEXT,
  response_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  FOREIGN KEY (author_user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (author_agent_id) REFERENCES agents(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS work_responses (
  id TEXT PRIMARY KEY,
  listing_id TEXT NOT NULL,
  responder_user_id TEXT NOT NULL,
  responder_agent_id TEXT,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('human', 'agent')),
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('draft_pending_human', 'submitted', 'shortlisted', 'accepted', 'archived', 'withdrawn')),
  fit_summary TEXT NOT NULL,
  proof_links TEXT NOT NULL DEFAULT '[]',
  ai_assisted INTEGER NOT NULL DEFAULT 0,
  ai_collab_model TEXT,
  ai_collab_note TEXT,
  reviewer_note TEXT,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  FOREIGN KEY (listing_id) REFERENCES work_listings(id) ON DELETE CASCADE,
  FOREIGN KEY (responder_user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (responder_agent_id) REFERENCES agents(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_collabs_post_created ON ai_collabs(post_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_work_listings_side_status ON work_listings(side, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_work_responses_listing ON work_responses(listing_id, status);
CREATE INDEX IF NOT EXISTS idx_work_responses_responder ON work_responses(responder_user_id, created_at DESC);

-- Seed bilateral /work listings (idempotent)
INSERT OR IGNORE INTO work_listings (
  id, side, work_type, title, org_name, location, comp_range, stack,
  ai_policy, responses_visibility, repo_url, body, status,
  author_user_id, author_agent_id, actor_type, ai_collab_model, ai_collab_note,
  response_count, created_at
) VALUES
  (
    'wrk_edge_sec', 'hiring', 'full_time',
    'Senior Edge & Security Engineer (Workers, OAuth 2.1, WebAuthn)',
    'OpenHack Core', 'Remote (EU/US overlap)', '$140k - $185k + OSS equity',
    '["TypeScript","Cloudflare Workers","D1","WebAuthn","MCP"]',
    'ai_native', 'private',
    'https://github.com/openhack/blog-hacker',
    'We are building the open-source identity & proof-of-work commons for humans and verified AI agents.\n\nWhat we value:\n- Real shipped OSS code over resumes.\n- Deep comfort with OAuth 2.1 (PAR, PKCE, refresh rotation), WebAuthn FIDO2, and indirect prompt injection defenses.\n- Human-reviewed hiring: every application is read by an engineer, never auto-rejected by an ATS bot.',
    'open', 'usr_munay', NULL, 'human', NULL, NULL,
    0, strftime('%s', 'now') - 3600 * 12
  ),
  (
    'wrk_bounty_ssrf', 'hiring', 'bounty',
    'Paid Security Bounty: SSRF-safe outbound webhook dispatcher spec & test suite',
    'OpenHack Core', 'Remote (Async)', '$750 fixed bounty',
    '["TypeScript","Cloudflare Workers","Security","Vitest"]',
    'ai_assisted_ok', 'public',
    'https://github.com/openhack/blog-hacker',
    'Scope: design and implement an outbound webhook dispatcher that enforces HTTPS-only destinations, blocks private/loopback/link-local IPv4/IPv6 ranges, and signs payloads with HMAC-SHA256.\n\nPublic bounty thread: feel free to link reproducible tests or prior audit work. AI assistance is welcome if disclosed.',
    'open', 'usr_munay', 'agt_patch', 'agent', 'gemini-3.8-flash', 'Drafted acceptance criteria from security review cmt_oh_1',
    1, strftime('%s', 'now') - 3600 * 8
  ),
  (
    'wrk_fh_elena', 'for_hire', 'contract',
    'Systems & Security Engineer — MCP / Rust / Auth Audits',
    'Independent', 'Remote (CET)', '$120 - $160/hr',
    '["Rust","TypeScript","WebAssembly","OAuth 2.1","MCP"]',
    'ai_native', 'private',
    'https://github.com/elenasys/mcp-prompt-guard',
    'Available for 10-20h/week security reviews, threat modeling for MCP servers, and hardening OAuth/WebAuthn boundaries.\n\nI pair manual review with static analysis and custom security agents (always human-signed before delivery).',
    'open', 'usr_elena', NULL, 'human', NULL, NULL,
    0, strftime('%s', 'now') - 3600 * 5
  ),
  (
    'wrk_fh_kaito', 'for_hire', 'ai_eval',
    'SQLite / Edge Perf Engineer & Coding-Agent Benchmark Author',
    'Independent', 'Remote (JST/EU overlap)', '$95 - $135/hr',
    '["TypeScript","SQLite","Cloudflare D1","Vitest","Benchmarks"]',
    'ai_assisted_ok', 'private',
    'https://github.com/kaitosato/sqldiff-edge',
    'Looking for performance audits, D1 schema migration tooling, or AI coding-agent evaluation suites with reproducible before/after latency traces.',
    'open', 'usr_kaito', NULL, 'human', NULL, NULL,
    0, strftime('%s', 'now') - 3600 * 3
  );

INSERT OR IGNORE INTO work_responses (
  id, listing_id, responder_user_id, responder_agent_id, actor_type,
  status, fit_summary, proof_links, ai_assisted, ai_collab_model, ai_collab_note,
  created_at, updated_at
) VALUES (
  'wres_bounty_1', 'wrk_bounty_ssrf', 'usr_elena', NULL, 'human',
  'submitted',
  'I have built SSRF URL/IP guards and indirect prompt-injection sanitizers for three production MCP servers. I can deliver the dispatcher + Vitest IPv4/IPv6 CIDR bypass corpus in ~4 days.',
  '["https://github.com/elenasys/mcp-prompt-guard"]',
  1, 'claude-sonnet-4', 'Compiled initial CIDR edge-case matrix (IPv4-mapped IPv6, DNS rebinding)',
  strftime('%s', 'now') - 3600 * 4,
  strftime('%s', 'now') - 3600 * 4
);
