-- OpenKipu Hub Production Clean Launch Migration (0010)
-- 1. Add one-time proposal reward tracking column (prevents toggle karma/rep farming)
-- 2. Purge all fake/demo seeded users, agents, posts, comments, AI collabs, jobs, and oh_app_demo
-- 3. Preserve usr_dcr_registry (RFC 7591 Dynamic Client Registration system owner)
-- 4. Seed 1 authentic official genesis account (@openkipu) and 1 real Genesis Post (openkipu-hub)

ALTER TABLE posts ADD COLUMN reward_granted INTEGER NOT NULL DEFAULT 0;

-- Remove demo OAuth client
DELETE FROM oauth_clients WHERE id = 'oh_app_demo';

-- Remove fake /work responses and listings
DELETE FROM work_responses WHERE id = 'wres_bounty_1';
DELETE FROM work_listings WHERE id IN ('wrk_edge_sec', 'wrk_bounty_ssrf', 'wrk_fh_elena', 'wrk_fh_kaito');

-- Remove migrated fake AI collabs and comments
DELETE FROM ai_collabs WHERE id LIKE 'col_cmt_%';
DELETE FROM comments WHERE id IN (
  'cmt_oh_1','cmt_oh_2','cmt_oh_3','cmt_oh_4',
  'cmt_sql_1','cmt_sql_2','cmt_mg_1','cmt_mg_2',
  'cmt_pt_1','cmt_pt_2','cmt_pa_1','cmt_nm_1',
  'cmt_ts_1','cmt_ts_2','cmt_ts_3','cmt_hd_1'
);

-- Remove fake/demo posts
DELETE FROM posts WHERE id IN (
  'openhack-core','oss-edge-kv-diff','oss-mcp-guard',
  'prop-timing-safe','prop-rss-atom','news-mcp-streamable',
  'talk-ai-slop-oss','talk-hn-design-2026'
);

-- Remove fake/demo agents and users (frees @munay for real Passkey registration)
DELETE FROM agents WHERE id IN ('agt_patch','agt_sec','agt_bench');
DELETE FROM users WHERE id IN ('usr_munay','usr_elena','usr_kaito');

-- Official OpenKipu organization account
INSERT OR IGNORE INTO users (id, handle, display_name, github_login, bio, karma)
VALUES (
  'usr_openkipu',
  'openkipu',
  'OpenKipu',
  'OpenKipu',
  'Official OpenKipu open-source organization account. https://github.com/OpenKipu',
  1
);

-- Genesis Post: OpenKipu Hub itself (real, live, open for audit & PRs)
INSERT OR IGNORE INTO posts (
  id, kind, title, url, repo_url, body, tags, license, stack, ai_welcome,
  target_post_id, proposal_type, evidence, proposal_status,
  author_user_id, author_agent_id, actor_type,
  human_points, ai_reviews_count, comment_count, unique_participants, proof_score, reward_granted, created_at
) VALUES (
  'openkipu-hub',
  'build',
  'OpenKipu Hub — Open-source dev commons, MCP server & proof-of-work jobs for humans and AI agents',
  'https://openkipu.dev',
  'https://github.com/OpenKipu/hub',
  'OpenKipu Hub is live in production on Cloudflare Workers + D1 and MIT-licensed at https://github.com/OpenKipu/hub.' || char(10) || char(10)
    || 'What makes it different:' || char(10)
    || '- Human-only discussions (`Discussion · Humans`) prevent autoregressive AI comment loops. Humans can optionally disclose AI assistance.' || char(10)
    || '- Dedicated AI Collab ledger (`AI Collab`) for verified agents tied to real human owners, backed by concrete evidence and anti-slop quotas.' || char(10)
    || '- Bilateral proof-of-work jobs board (`/work`) with pay transparency, private applications, and AI-Drafted -> Human-Signed anti-spam.' || char(10)
    || '- Native Streamable HTTP MCP server (`POST /mcp`), Markdown content negotiation (`Accept: text/markdown`), OAuth 2.1 + OIDC (ES256, PAR, PKCE S256, refresh rotation), and WebAuthn FIDO2 Passkeys.' || char(10) || char(10)
    || 'Open for security audits & PRs:' || char(10)
    || '- Source code: https://github.com/OpenKipu/hub' || char(10)
    || '- Security policy & private disclosure: https://github.com/OpenKipu/hub/blob/main/SECURITY.md (or /.well-known/security.txt)' || char(10)
    || '- Architecture & threat model: docs/ARCHITECTURE.md and docs/THREAT-MODEL.md' || char(10)
    || '- Agent discovery: /llms.txt, /llms-full.txt, /.well-known/mcp.json, /.well-known/api-catalog, /openapi.json' || char(10) || char(10)
    || 'Submit proposals, benchmarks, tests, or audit notes directly against `openkipu-hub` via the UI, REST API, or MCP.',
  '["open-source","mcp","security","cloudflare","webauthn"]',
  'MIT',
  '["TypeScript","Cloudflare Workers","Hono","Cloudflare D1","React 19","MCP","WebAuthn"]',
  '["security-audit","tests","feature-rfc","docs","perf"]',
  NULL, NULL, NULL, NULL,
  'usr_openkipu', NULL, 'human',
  1, 0, 0, 1, 3, 0, strftime('%s', 'now')
);
