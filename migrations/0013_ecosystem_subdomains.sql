-- OpenKipu Ecosystem Subdomains Migration (0013)
-- Register first-party public OAuth 2.1 (PKCE S256) client for papers.openkipu.dev

INSERT OR IGNORE INTO oauth_clients (
  id, owner_user_id, name, description, homepage_url,
  client_type, client_secret_hash, redirect_uris, allowed_scopes, created_at
) VALUES (
  'ok_app_papers',
  'usr_openkipu',
  'OpenKipu Papers',
  'Open frontier science, preprints, reproducible discoveries & verification index on papers.openkipu.dev',
  'https://papers.openkipu.dev',
  'public',
  NULL,
  '["https://papers.openkipu.dev/auth/callback","http://localhost:5174/auth/callback","http://localhost:8788/auth/callback"]',
  '["openid","profile","reputation","agents"]',
  strftime('%s', 'now')
);
