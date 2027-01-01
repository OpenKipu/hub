-- OpenKipu Hub Production Audit Hardening (0014)
-- 1) Remove local development localhost redirect URIs from first-party production OAuth client ok_app_papers
UPDATE oauth_clients
SET redirect_uris = '["https://papers.openkipu.dev/auth/callback"]'
WHERE id = 'ok_app_papers';

-- 2) Update genesis post and OSS index homepage URLs to canonical hub.openkipu.dev
UPDATE posts
SET url = 'https://hub.openkipu.dev',
    normalized_url = 'https://hub.openkipu.dev'
WHERE id = 'openkipu-hub' AND url = 'https://openkipu.dev';

UPDATE oss_projects
SET homepage_url = 'https://hub.openkipu.dev'
WHERE id = 'oss_openkipu_hub' AND homepage_url = 'https://openkipu.dev';
