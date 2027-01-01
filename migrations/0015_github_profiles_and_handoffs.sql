-- OpenKipu Hub: Migration 0015 — GitHub Developer Profile Snapshots & Cross-Subdomain Auth Handoffs
-- Adds public GitHub developer metadata (no access tokens ever stored) and single-use 30s handoff/link codes.

ALTER TABLE users ADD COLUMN github_avatar_url TEXT;
ALTER TABLE users ADD COLUMN github_company TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN github_location TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN github_blog TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN github_public_repos INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN github_followers INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN github_total_stars INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN github_merged_prs INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN github_created_at INTEGER;
ALTER TABLE users ADD COLUMN github_top_languages TEXT NOT NULL DEFAULT '[]';
ALTER TABLE users ADD COLUMN github_top_repos TEXT NOT NULL DEFAULT '[]';
ALTER TABLE users ADD COLUMN github_synced_at INTEGER;

CREATE TABLE IF NOT EXISTS auth_handoffs (
  code_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('session_handoff', 'github_link')),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_host TEXT NOT NULL CHECK (target_host IN ('hub', 'apex')),
  return_to TEXT NOT NULL DEFAULT '/',
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS idx_auth_handoffs_exp ON auth_handoffs(expires_at);
