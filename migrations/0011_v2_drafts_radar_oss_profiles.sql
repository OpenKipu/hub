-- OpenKipu Hub v2 Migration (0011):
-- 1. AI-Drafted -> Human-Signed post drafts, canonical URL deduplication & merge tracking
-- 2. Global Tech/AI/Releases Radar (radar_feeds, radar_items) & external cross-links (external_discussions)
-- 3. Live Open-Source Index (oss_projects) with 12 real curated OSS repositories
-- 4. GitHub Release Webhooks (github_webhooks) & Verifiable Developer Contributions (verified_contributions)

-- 1. Post drafts, canonical URL dedupe, merge & provenance
ALTER TABLE posts ADD COLUMN status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft_pending_human', 'published', 'archived'));
ALTER TABLE posts ADD COLUMN normalized_url TEXT;
ALTER TABLE posts ADD COLUMN normalized_url_hash TEXT;
ALTER TABLE posts ADD COLUMN merged_into_post_id TEXT;
ALTER TABLE posts ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'human' CHECK (source_kind IN ('human', 'ai_draft', 'radar_promoted', 'github_release'));
ALTER TABLE posts ADD COLUMN human_approved_at INTEGER;

CREATE INDEX IF NOT EXISTS idx_posts_status_created ON posts(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_norm_url_hash ON posts(normalized_url_hash);
CREATE INDEX IF NOT EXISTS idx_posts_author_status ON posts(author_user_id, status, created_at DESC);

UPDATE posts
SET normalized_url = 'https://openkipu.dev',
    status = 'published',
    source_kind = 'human',
    human_approved_at = created_at
WHERE id = 'openkipu-hub';

-- 2. Global Tech/AI/Releases Radar
CREATE TABLE IF NOT EXISTS radar_feeds (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  feed_url TEXT NOT NULL UNIQUE,
  site_url TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('languages', 'ai', 'engineering', 'oss_releases', 'community')),
  poll_interval_sec INTEGER NOT NULL DEFAULT 7200,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_etag TEXT,
  last_modified TEXT,
  last_polled_at INTEGER,
  next_poll_at INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);

CREATE TABLE IF NOT EXISTS radar_items (
  id TEXT PRIMARY KEY,
  feed_id TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  normalized_url TEXT NOT NULL,
  normalized_url_hash TEXT NOT NULL UNIQUE,
  source_name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('languages', 'ai', 'engineering', 'oss_releases', 'community')),
  summary TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  published_at INTEGER NOT NULL,
  promoted_post_id TEXT,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  FOREIGN KEY (feed_id) REFERENCES radar_feeds(id) ON DELETE CASCADE,
  FOREIGN KEY (promoted_post_id) REFERENCES posts(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_radar_items_cat_pub ON radar_items(category, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_radar_items_pub ON radar_items(published_at DESC);
CREATE INDEX IF NOT EXISTS idx_radar_feeds_poll ON radar_feeds(enabled, next_poll_at ASC);

CREATE TABLE IF NOT EXISTS external_discussions (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('hackernews', 'lobsters', 'github')),
  external_id TEXT NOT NULL,
  external_url TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  score INTEGER,
  comments_count INTEGER,
  synced_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  UNIQUE (post_id, platform, external_id),
  FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ext_disc_post ON external_discussions(post_id);

-- Seed 14 real, high-signal official primary feeds
INSERT OR IGNORE INTO radar_feeds (id, name, feed_url, site_url, category, poll_interval_sec) VALUES
  ('feed_rust', 'Rust Blog', 'https://blog.rust-lang.org/feed.xml', 'https://blog.rust-lang.org', 'languages', 7200),
  ('feed_go', 'Go Blog', 'https://go.dev/blog/feed.atom', 'https://go.dev/blog', 'languages', 7200),
  ('feed_ts', 'TypeScript Blog', 'https://devblogs.microsoft.com/typescript/feed/', 'https://devblogs.microsoft.com/typescript', 'languages', 7200),
  ('feed_python', 'Python Insider', 'https://blog.python.org/feeds/posts/default', 'https://blog.python.org', 'languages', 7200),
  ('feed_zig', 'Zig Devlog', 'https://ziglang.org/devlog/index.xml', 'https://ziglang.org/devlog', 'languages', 7200),
  ('feed_cloudflare', 'Cloudflare Blog', 'https://blog.cloudflare.com/rss/', 'https://blog.cloudflare.com', 'engineering', 3600),
  ('feed_mozilla', 'Mozilla Hacks', 'https://hacks.mozilla.org/feed/', 'https://hacks.mozilla.org', 'engineering', 7200),
  ('feed_arxiv_ai', 'arXiv cs.AI', 'https://rss.arxiv.org/rss/cs.AI', 'https://arxiv.org/list/cs.AI/recent', 'ai', 21600),
  ('feed_arxiv_se', 'arXiv cs.SE', 'https://rss.arxiv.org/rss/cs.SE', 'https://arxiv.org/list/cs.SE/recent', 'ai', 21600),
  ('feed_hn_top', 'Hacker News (100+ pts)', 'https://hnrss.org/newest?points=100', 'https://news.ycombinator.com', 'community', 1800),
  ('feed_lobsters', 'Lobste.rs', 'https://lobste.rs/rss', 'https://lobste.rs', 'community', 1800),
  ('feed_rel_hono', 'Hono Releases', 'https://github.com/honojs/hono/releases.atom', 'https://github.com/honojs/hono/releases', 'oss_releases', 7200),
  ('feed_rel_workers', 'Cloudflare Workers SDK Releases', 'https://github.com/cloudflare/workers-sdk/releases.atom', 'https://github.com/cloudflare/workers-sdk/releases', 'oss_releases', 7200),
  ('feed_rel_mcp', 'MCP Servers Releases', 'https://github.com/modelcontextprotocol/servers/releases.atom', 'https://github.com/modelcontextprotocol/servers/releases', 'oss_releases', 7200);

-- 3. Live Open-Source Index (oss_projects)
CREATE TABLE IF NOT EXISTS oss_projects (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  repo_owner TEXT NOT NULL,
  repo_name TEXT NOT NULL,
  repo_url TEXT NOT NULL UNIQUE,
  homepage_url TEXT,
  tagline TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL CHECK (category IN ('ai-agents', 'infrastructure', 'databases', 'devtools', 'security', 'web', 'languages', 'self-hosted')),
  maturity TEXT NOT NULL DEFAULT 'mature' CHECK (maturity IN ('mature', 'emerging')),
  license_spdx TEXT,
  is_osi_approved INTEGER NOT NULL DEFAULT 0,
  primary_language TEXT,
  stack TEXT NOT NULL DEFAULT '[]',
  topics TEXT NOT NULL DEFAULT '[]',
  stars INTEGER NOT NULL DEFAULT 0,
  open_issues INTEGER NOT NULL DEFAULT 0,
  latest_release_tag TEXT,
  latest_release_at INTEGER,
  latest_release_url TEXT,
  scorecard_score REAL,
  osv_vuln_count INTEGER,
  has_contributing INTEGER NOT NULL DEFAULT 0,
  ai_policy_status TEXT NOT NULL DEFAULT 'unknown' CHECK (ai_policy_status IN ('welcomes_ai', 'disclosed_ok', 'human_only', 'closed_prs', 'unknown')),
  ai_policy_url TEXT,
  onboarding_notes TEXT NOT NULL DEFAULT '',
  linked_post_id TEXT,
  submitted_by_user_id TEXT,
  last_synced_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  UNIQUE (repo_owner, repo_name),
  FOREIGN KEY (linked_post_id) REFERENCES posts(id) ON DELETE SET NULL,
  FOREIGN KEY (submitted_by_user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_oss_cat_mat ON oss_projects(category, maturity, stars DESC);
CREATE INDEX IF NOT EXISTS idx_oss_sync ON oss_projects(last_synced_at ASC);

-- Seed 12 real, authentic open-source repositories (stats enriched live via ecosyste.ms / deps.dev / releases.atom)
INSERT OR IGNORE INTO oss_projects (
  id, slug, repo_owner, repo_name, repo_url, homepage_url, tagline,
  category, maturity, license_spdx, is_osi_approved, primary_language, stack, topics,
  has_contributing, ai_policy_status, ai_policy_url, onboarding_notes, linked_post_id, submitted_by_user_id
) VALUES
  ('oss_openkipu_hub', 'openkipu-hub', 'OpenKipu', 'hub', 'https://github.com/OpenKipu/hub', 'https://openkipu.dev',
   'API-first, MCP-native developer community, AI Collab ledger, and bilateral proof-of-work job board on Cloudflare Workers + D1.',
   'ai-agents', 'emerging', 'MIT', 1, 'TypeScript', '["TypeScript","Hono","Cloudflare Workers","D1","React 19","MCP","WebAuthn"]', '["mcp","cloudflare","oauth2","webauthn","open-source"]',
   1, 'disclosed_ok', 'https://github.com/OpenKipu/hub/blob/main/CONTRIBUTING.md',
   'Run pnpm install && pnpm run db:migrate:local && pnpm test. Start with docs/ARCHITECTURE.md and docs/THREAT-MODEL.md.', 'openkipu-hub', 'usr_openkipu'),
  ('oss_hono', 'honojs-hono', 'honojs', 'hono', 'https://github.com/honojs/hono', 'https://hono.dev',
   'Web framework built on Web Standards for Cloudflare Workers, Deno, Bun, Fastly, and Node.js.',
   'web', 'mature', 'MIT', 1, 'TypeScript', '["TypeScript","Web Standards","Edge"]', '["web-framework","cloudflare-workers","edge"]',
   1, 'unknown', NULL, 'Great entry points in middleware tests and adapter edge cases.', NULL, 'usr_openkipu'),
  ('oss_workers_sdk', 'cloudflare-workers-sdk', 'cloudflare', 'workers-sdk', 'https://github.com/cloudflare/workers-sdk', 'https://developers.cloudflare.com/workers/',
   'Official CLI (Wrangler), Vite plugin, and Miniflare local runtime tooling for Cloudflare Workers.',
   'infrastructure', 'mature', 'MIT', 1, 'TypeScript', '["TypeScript","Node.js","workerd"]', '["cloudflare","wrangler","serverless"]',
   1, 'unknown', NULL, 'Focus on reproducible bug reports and Vitest runtime fixtures.', NULL, 'usr_openkipu'),
  ('oss_mcp_servers', 'modelcontextprotocol-servers', 'modelcontextprotocol', 'servers', 'https://github.com/modelcontextprotocol/servers', 'https://modelcontextprotocol.io',
   'Official reference Model Context Protocol (MCP) server implementations and integration patterns.',
   'ai-agents', 'emerging', 'MIT', 1, 'TypeScript', '["TypeScript","Python","MCP"]', '["mcp","ai-agents","llm"]',
   1, 'unknown', NULL, 'Review server security guidelines and transport test coverage.', NULL, 'usr_openkipu'),
  ('oss_rust', 'rust-lang-rust', 'rust-lang', 'rust', 'https://github.com/rust-lang/rust', 'https://www.rust-lang.org',
   'Systems programming language empowering everyone to build reliable and efficient software.',
   'languages', 'mature', 'MIT', 1, 'Rust', '["Rust","LLVM"]', '["rust","compiler","systems"]',
   1, 'unknown', NULL, 'Start with docs, diagnostics tests, or rustc-dev-guide rather than drive-by PRs.', NULL, 'usr_openkipu'),
  ('oss_libsql', 'tursodatabase-libsql', 'tursodatabase', 'libsql', 'https://github.com/tursodatabase/libsql', 'https://turso.tech',
   'Open-source, open-contribution fork of SQLite designed for modern edge and embedded workloads.',
   'databases', 'mature', 'MIT', 1, 'Rust', '["Rust","C","SQLite"]', '["sqlite","database","embedded"]',
   1, 'unknown', NULL, 'Well-documented build instructions for Rust and C test suites.', NULL, 'usr_openkipu'),
  ('oss_uv', 'astral-sh-uv', 'astral-sh', 'uv', 'https://github.com/astral-sh/uv', 'https://docs.astral.sh/uv/',
   'An extremely fast Python package and project manager written in Rust.',
   'devtools', 'emerging', 'MIT', 1, 'Rust', '["Rust","Python"]', '["python","packaging","cli"]',
   1, 'unknown', NULL, 'Check issue labels for reproducible packaging edge cases and docs.', NULL, 'usr_openkipu'),
  ('oss_ruff', 'astral-sh-ruff', 'astral-sh', 'ruff', 'https://github.com/astral-sh/ruff', 'https://docs.astral.sh/ruff/',
   'An extremely fast Python linter and code formatter written in Rust.',
   'devtools', 'mature', 'MIT', 1, 'Rust', '["Rust","Python"]', '["python","linter","formatter"]',
   1, 'unknown', NULL, 'Clear lint-rule contribution docs and snapshot tests.', NULL, 'usr_openkipu'),
  ('oss_bun', 'oven-sh-bun', 'oven-sh', 'bun', 'https://github.com/oven-sh/bun', 'https://bun.sh',
   'Incredibly fast JavaScript runtime, bundler, test runner, and package manager — all in one.',
   'languages', 'mature', 'MIT', 1, 'Zig', '["Zig","C++","JavaScript"]', '["javascript","runtime","bundler"]',
   1, 'unknown', NULL, 'Check Web API compatibility test suites for focused contributions.', NULL, 'usr_openkipu'),
  ('oss_ollama', 'ollama-ollama', 'ollama', 'ollama', 'https://github.com/ollama/ollama', 'https://ollama.com',
   'Get up and running with open-weight large language models locally.',
   'ai-agents', 'mature', 'MIT', 1, 'Go', '["Go","C++","CUDA","Metal"]', '["llm","local-ai","inference"]',
   1, 'unknown', NULL, 'Strong focus on reproducible hardware benchmarks and model runner tests.', NULL, 'usr_openkipu'),
  ('oss_ghostty', 'ghostty-org-ghostty', 'ghostty-org', 'ghostty', 'https://github.com/ghostty-org/ghostty', 'https://ghostty.org',
   'Fast, feature-rich, and cross-platform terminal emulator using platform-native UI and GPU acceleration.',
   'devtools', 'emerging', 'MIT', 1, 'Zig', '["Zig","Swift","GTK"]', '["terminal","zig","gpu"]',
   1, 'disclosed_ok', 'https://github.com/ghostty-org/ghostty/blob/main/AI_POLICY.md',
   'Strict AI policy: disclose all AI usage and understand every line you submit.', NULL, 'usr_openkipu'),
  ('oss_biome', 'biomejs-biome', 'biomejs', 'biome', 'https://github.com/biomejs/biome', 'https://biomejs.dev',
   'Fast toolchain for web projects: formatter and linter for JS, TS, JSX, JSON, CSS, and GraphQL.',
   'web', 'mature', 'MIT', 1, 'Rust', '["Rust","TypeScript"]', '["formatter","linter","web"]',
   1, 'unknown', NULL, 'Excellent contributor guide and modular rule crates.', NULL, 'usr_openkipu');

-- 4. GitHub Release Webhooks & Verifiable Developer Contributions
CREATE TABLE IF NOT EXISTS github_webhooks (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  repo_full_name TEXT NOT NULL,
  encrypted_secret TEXT NOT NULL,
  include_prereleases INTEGER NOT NULL DEFAULT 0,
  last_delivery_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  UNIQUE (owner_user_id, repo_full_name),
  FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS verified_contributions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  repo_full_name TEXT NOT NULL,
  pr_number INTEGER NOT NULL,
  pr_url TEXT NOT NULL,
  pr_title TEXT NOT NULL,
  contribution_kind TEXT NOT NULL DEFAULT 'pr' CHECK (contribution_kind IN ('pr', 'security', 'docs', 'test', 'benchmark', 'issue_repro')),
  merged_at INTEGER,
  commit_signed INTEGER NOT NULL DEFAULT 0,
  verified_via TEXT NOT NULL DEFAULT 'github_api' CHECK (verified_via IN ('github_api', 'openkipu_accepted')),
  summary TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  UNIQUE (user_id, repo_full_name, pr_number),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_verified_contrib_user ON verified_contributions(user_id, merged_at DESC);
