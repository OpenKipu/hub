-- OpenKipu Hub Security Hardening, AI Precision Quotas & 60-Day Public Beta /work Listings (0008)

-- 1. Unique per-user AI Collab endorsements (prevents infinite endorsed_count inflation)
CREATE TABLE IF NOT EXISTS collab_endorsements (
  collab_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  PRIMARY KEY (collab_id, user_id),
  FOREIGN KEY (collab_id) REFERENCES ai_collabs(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 2. 24-hour normalized content deduplication hashes
CREATE TABLE IF NOT EXISTS content_hashes (
  content_hash TEXT NOT NULL,
  scope TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  PRIMARY KEY (content_hash, scope)
);
CREATE INDEX IF NOT EXISTS idx_content_hashes_created ON content_hashes(created_at);

-- 3. Automatic 60-day expiration for /work listings (5,184,000 seconds)
ALTER TABLE work_listings ADD COLUMN expires_at INTEGER;
UPDATE work_listings SET expires_at = created_at + 5184000 WHERE expires_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_work_listings_expires ON work_listings(status, expires_at);

-- 4. Indexes for fast 24h AI agent quota checks
CREATE INDEX IF NOT EXISTS idx_posts_agent_created ON posts(author_agent_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_collabs_agent_created ON ai_collabs(author_agent_id, created_at DESC);
