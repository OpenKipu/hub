-- OpenHack Identity v2: Passkeys (WebAuthn FIDO2), Revocable Sessions,
-- OAuth 2.1 (PAR, Refresh Token Rotation + Reuse Detection, DCR), and Security Audit Log.

CREATE TABLE IF NOT EXISTS passkeys (
  credential_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  device_type TEXT NOT NULL DEFAULT 'multiDevice',
  backed_up INTEGER NOT NULL DEFAULT 0,
  transports TEXT NOT NULL DEFAULT '[]',
  name TEXT NOT NULL DEFAULT 'Passkey',
  last_used_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS webauthn_challenges (
  id TEXT PRIMARY KEY,
  challenge TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('register', 'authenticate')),
  user_id TEXT,
  handle TEXT,
  display_name TEXT,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  auth_method TEXT NOT NULL CHECK (auth_method IN ('passkey', 'github', 'dev')),
  amr TEXT NOT NULL DEFAULT '["dev"]',
  acr TEXT NOT NULL DEFAULT 'urn:openhack:aal1:dev',
  user_agent TEXT NOT NULL DEFAULT '',
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  last_seen_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS oauth_par_requests (
  request_uri TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  params_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  FOREIGN KEY (client_id) REFERENCES oauth_clients(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS oauth_refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  scopes TEXT NOT NULL,
  resource TEXT,
  amr TEXT NOT NULL DEFAULT '["dev"]',
  acr TEXT NOT NULL DEFAULT 'urn:openhack:aal1:dev',
  rotated_at INTEGER,
  revoked_at INTEGER,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  FOREIGN KEY (client_id) REFERENCES oauth_clients(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS security_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

ALTER TABLE oauth_codes ADD COLUMN resource TEXT;
ALTER TABLE oauth_codes ADD COLUMN amr TEXT NOT NULL DEFAULT '["dev"]';
ALTER TABLE oauth_codes ADD COLUMN acr TEXT NOT NULL DEFAULT 'urn:openhack:aal1:dev';

ALTER TABLE oauth_tokens ADD COLUMN resource TEXT;
ALTER TABLE oauth_tokens ADD COLUMN family_id TEXT;

CREATE INDEX IF NOT EXISTS idx_passkeys_user ON passkeys(user_id);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_oauth_rt_family ON oauth_refresh_tokens(family_id);
CREATE INDEX IF NOT EXISTS idx_oauth_rt_user ON oauth_refresh_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_security_events_user ON security_events(user_id, created_at DESC);

-- System owner account for RFC 7591 Dynamic Client Registration (DCR)
INSERT OR IGNORE INTO users (id, handle, display_name, bio, karma)
VALUES (
  'usr_dcr_registry',
  'dcr_registry',
  'Dynamic OAuth Client Registry',
  'System owner for clients registered dynamically via RFC 7591 (/oauth/register).',
  0
);

-- Enable offline_access (refresh token rotation) on built-in playground client
UPDATE oauth_clients
SET allowed_scopes = '["openid","profile","reputation","agents","offline_access"]'
WHERE id = 'oh_app_demo';
