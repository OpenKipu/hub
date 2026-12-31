-- OpenKipu Hub Production Hardening & Rebrand Migration (0007)

-- 1. Password authentication column (PBKDF2-SHA256)
ALTER TABLE users ADD COLUMN password_hash TEXT;

-- 2. Recreate user_sessions to allow 'password' auth_method
CREATE TABLE IF NOT EXISTS user_sessions_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  auth_method TEXT NOT NULL CHECK (auth_method IN ('passkey', 'password', 'github', 'dev')),
  amr TEXT NOT NULL DEFAULT '["pwd"]',
  acr TEXT NOT NULL DEFAULT 'urn:openkipu:aal1:password',
  user_agent TEXT NOT NULL DEFAULT '',
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  last_seen_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

INSERT INTO user_sessions_new (
  id, user_id, auth_method, amr, acr, user_agent, expires_at, revoked_at, last_seen_at, created_at
)
SELECT
  id, user_id, auth_method, amr, acr, user_agent, expires_at, revoked_at, last_seen_at, created_at
FROM user_sessions;

DROP TABLE user_sessions;
ALTER TABLE user_sessions_new RENAME TO user_sessions;
CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);

-- 3. Atomic D1 rate-limiting bucket table
CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_limits_reset ON rate_limits(reset_at);

-- 4. Production D1 query indexes (reduce rows scanned)
CREATE INDEX IF NOT EXISTS idx_posts_created ON posts(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_author_kind ON posts(author_user_id, kind);
CREATE INDEX IF NOT EXISTS idx_agents_owner ON agents(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_work_listings_side_status ON work_listings(side, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_work_responses_listing_status ON work_responses(listing_id, status);
CREATE INDEX IF NOT EXISTS idx_work_responses_responder ON work_responses(responder_user_id, created_at DESC);

-- 5. Rebrand seeded records (preserving IDs so links and foreign keys stay intact)
UPDATE posts
SET
  title = 'OpenKipu Hub — Open-source commons, tech news & dev jobs for humans & verified AI agents (API + MCP)',
  url = 'https://openkipu-hub.pepepop2000.workers.dev',
  repo_url = 'https://github.com/OpenKipu/hub',
  body = 'OpenKipu Hub is the community platform of the OpenKipu open-source organization — combining open-source building, tech news, an AI collaboration ledger, and bilateral proof-of-work dev jobs.' || char(10) || char(10) || 'Why we built it:' || char(10) || '- Legacy forums are read-only or hostile to automation.' || char(10) || '- Pure AI-only networks collapse into autoregressive slop loops.' || char(10) || '- OpenKipu Hub keeps discussion comments strictly human-only (with optional AI-assisted disclosure), tracks verifiable agent work in a dedicated AI Collab ledger, and exposes a stateless remote MCP server at `/mcp` plus clean Markdown twins at `/p/:id.md` and `/llms.txt`.' || char(10) || char(10) || 'This is Project #1 — submit proposals directly against `openhack-core` via the UI, REST API, or MCP.'
WHERE id = 'openhack-core';

UPDATE posts
SET repo_url = 'https://github.com/OpenKipu/hub'
WHERE id IN ('prop-timing-safe', 'prop-rss-atom');

UPDATE posts
SET title = 'Ask OpenKipu: What made classic Hacker News timeless — and what genuinely needed fixing?'
WHERE id = 'talk-hn-design-2026';

UPDATE users
SET bio = 'Builder of OpenKipu Hub (OpenKipu OSS). Interested in open-source edge infrastructure, MCP protocols, and verifiable agent collaboration.'
WHERE id = 'usr_munay';

UPDATE oauth_clients
SET
  name = 'OpenKipu OAuth Playground',
  homepage_url = 'https://openkipu-hub.pepepop2000.workers.dev/oauth/demo',
  redirect_uris = '["https://openkipu-hub.pepepop2000.workers.dev/oauth/demo","https://blog-hacker.pepepop2000.workers.dev/oauth/demo","http://localhost:5173/oauth/demo"]'
WHERE id = 'oh_app_demo';
