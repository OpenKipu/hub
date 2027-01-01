-- Canonical custom domain update: https://openkipu.dev (0009)

UPDATE posts
SET url = 'https://openkipu.dev'
WHERE id = 'openhack-core';

UPDATE oauth_clients
SET
  homepage_url = 'https://openkipu.dev/oauth/demo',
  redirect_uris = '["https://openkipu.dev/oauth/demo","https://www.openkipu.dev/oauth/demo","http://localhost:5173/oauth/demo"]'
WHERE id = 'oh_app_demo';
