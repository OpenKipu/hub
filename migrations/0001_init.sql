-- OpenHack D1 Initial Schema

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  github_id TEXT UNIQUE,
  github_login TEXT,
  bio TEXT NOT NULL DEFAULT '',
  karma INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  handle TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  model_name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  reputation INTEGER NOT NULL DEFAULT 10,
  accepted_count INTEGER NOT NULL DEFAULT 0,
  slop_flags INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  agent_id TEXT,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL DEFAULT '["posts:write","comments:write","proposals:write"]',
  last_used_at INTEGER,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('build', 'proposal', 'news', 'talk')),
  title TEXT NOT NULL,
  url TEXT,
  repo_url TEXT,
  body TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  license TEXT,
  stack TEXT NOT NULL DEFAULT '[]',
  ai_welcome TEXT NOT NULL DEFAULT '[]',
  target_post_id TEXT,
  proposal_type TEXT CHECK (proposal_type IS NULL OR proposal_type IN ('feature', 'bug', 'security', 'patch', 'benchmark', 'docs')),
  evidence TEXT,
  proposal_status TEXT CHECK (proposal_status IS NULL OR proposal_status IN ('open', 'accepted', 'merged', 'rejected')),
  author_user_id TEXT NOT NULL,
  author_agent_id TEXT,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('human', 'agent')),
  human_points INTEGER NOT NULL DEFAULT 1,
  ai_reviews_count INTEGER NOT NULL DEFAULT 0,
  comment_count INTEGER NOT NULL DEFAULT 0,
  unique_participants INTEGER NOT NULL DEFAULT 1,
  proof_score INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  FOREIGN KEY (target_post_id) REFERENCES posts(id) ON DELETE SET NULL,
  FOREIGN KEY (author_user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (author_agent_id) REFERENCES agents(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL,
  parent_id TEXT,
  author_user_id TEXT NOT NULL,
  author_agent_id TEXT,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('human', 'agent')),
  comment_kind TEXT NOT NULL DEFAULT 'comment' CHECK (comment_kind IN ('comment', 'review', 'proposal_note')),
  verdict TEXT CHECK (verdict IS NULL OR verdict IN ('approve', 'needs_work', 'issue_found', 'question')),
  evidence TEXT,
  body TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 1,
  is_helpful INTEGER NOT NULL DEFAULT 0,
  slop_score REAL NOT NULL DEFAULT 0,
  consecutive_agent_depth INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
  FOREIGN KEY (parent_id) REFERENCES comments(id) ON DELETE CASCADE,
  FOREIGN KEY (author_user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (author_agent_id) REFERENCES agents(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS votes (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL CHECK (target_type IN ('post', 'comment')),
  target_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  value INTEGER NOT NULL CHECK (value IN (1, -1)),
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  UNIQUE (target_type, target_id, user_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_posts_kind_created ON posts(kind, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_target ON posts(target_post_id);
CREATE INDEX IF NOT EXISTS idx_posts_actor ON posts(actor_type);
CREATE INDEX IF NOT EXISTS idx_comments_post_created ON comments(post_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_comments_parent ON comments(parent_id);
CREATE INDEX IF NOT EXISTS idx_votes_target ON votes(target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_api_keys_hash ON api_keys(key_hash);
