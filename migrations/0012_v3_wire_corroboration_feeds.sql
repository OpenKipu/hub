-- OpenKipu Hub v3 Migration (0012):
-- 1. Cross-source corroboration ("Open Techmeme") via radar_sightings + signal_score
-- 2. Topic taxonomy (including security) on radar_feeds & radar_items
-- 3. Expand radar_feeds from 14 -> 51 official primary sources (AI labs, runtimes, cloud, security, OSS releases, HN)

-- 1. Additive columns on radar_feeds and radar_items (preserves live production rows)
ALTER TABLE radar_feeds ADD COLUMN topic TEXT NOT NULL DEFAULT '';
ALTER TABLE radar_items ADD COLUMN topic TEXT NOT NULL DEFAULT '';
ALTER TABLE radar_items ADD COLUMN corroboration_count INTEGER NOT NULL DEFAULT 1;
ALTER TABLE radar_items ADD COLUMN external_score INTEGER NOT NULL DEFAULT 0;
ALTER TABLE radar_items ADD COLUMN discussion_urls TEXT NOT NULL DEFAULT '[]';
ALTER TABLE radar_items ADD COLUMN signal_score REAL NOT NULL DEFAULT 10;

CREATE TABLE IF NOT EXISTS radar_sightings (
  id TEXT PRIMARY KEY,
  radar_item_id TEXT NOT NULL,
  feed_id TEXT NOT NULL,
  source_name TEXT NOT NULL,
  discussion_url TEXT,
  score INTEGER NOT NULL DEFAULT 0,
  seen_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  UNIQUE (radar_item_id, feed_id),
  FOREIGN KEY (radar_item_id) REFERENCES radar_items(id) ON DELETE CASCADE,
  FOREIGN KEY (feed_id) REFERENCES radar_feeds(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_radar_sightings_item ON radar_sightings(radar_item_id);
CREATE INDEX IF NOT EXISTS idx_radar_items_signal ON radar_items(signal_score DESC, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_radar_items_topic_pub ON radar_items(topic, published_at DESC);

UPDATE radar_feeds SET topic = category WHERE topic = '';
UPDATE radar_items SET topic = category WHERE topic = '';

-- 2. Seed 37 additional official primary feeds (14 existing + 37 = 51 total)
INSERT OR IGNORE INTO radar_feeds (id, name, feed_url, site_url, category, topic, poll_interval_sec) VALUES
  -- AI Labs & Research (8)
  ('feed_openai', 'OpenAI News', 'https://openai.com/news/rss.xml', 'https://openai.com/news', 'ai', 'ai', 3600),
  ('feed_huggingface', 'Hugging Face Blog', 'https://huggingface.co/blog/feed.xml', 'https://huggingface.co/blog', 'ai', 'ai', 3600),
  ('feed_deepmind', 'Google DeepMind Blog', 'https://deepmind.google/blog/rss.xml', 'https://deepmind.google/blog', 'ai', 'ai', 7200),
  ('feed_google_ai', 'Google AI Blog', 'https://blog.google/technology/ai/rss/', 'https://blog.google/technology/ai/', 'ai', 'ai', 7200),
  ('feed_pytorch', 'PyTorch Blog', 'https://pytorch.org/blog/feed.xml', 'https://pytorch.org/blog/', 'ai', 'ai', 7200),
  ('feed_arxiv_lg', 'arXiv cs.LG', 'https://rss.arxiv.org/rss/cs.LG', 'https://arxiv.org/list/cs.LG/recent', 'ai', 'ai', 21600),
  ('feed_arxiv_cl', 'arXiv cs.CL', 'https://rss.arxiv.org/rss/cs.CL', 'https://arxiv.org/list/cs.CL/recent', 'ai', 'ai', 21600),
  ('feed_simonw', 'Simon Willison Weblog', 'https://simonwillison.net/atom/everything/', 'https://simonwillison.net', 'ai', 'ai', 3600),

  -- Languages & Runtimes (5)
  ('feed_nodejs', 'Node.js Blog', 'https://nodejs.org/en/feed/blog.xml', 'https://nodejs.org/en/blog', 'languages', 'languages', 7200),
  ('feed_deno', 'Deno Blog', 'https://deno.com/feed', 'https://deno.com/blog', 'languages', 'languages', 7200),
  ('feed_bun', 'Bun Blog', 'https://bun.sh/rss.xml', 'https://bun.sh/blog', 'languages', 'languages', 7200),
  ('feed_swift', 'Swift.org Blog', 'https://www.swift.org/atom.xml', 'https://www.swift.org/blog', 'languages', 'languages', 14400),
  ('feed_kotlin', 'Kotlin Blog', 'https://blog.jetbrains.com/kotlin/feed/', 'https://blog.jetbrains.com/kotlin/', 'languages', 'languages', 14400),

  -- Engineering & Infrastructure (7)
  ('feed_github_blog', 'The GitHub Blog', 'https://github.blog/feed/', 'https://github.blog', 'engineering', 'engineering', 3600),
  ('feed_github_changelog', 'GitHub Changelog', 'https://github.blog/changelog/feed/', 'https://github.blog/changelog', 'engineering', 'engineering', 3600),
  ('feed_k8s', 'Kubernetes Blog', 'https://kubernetes.io/feed.xml', 'https://kubernetes.io/blog', 'engineering', 'engineering', 7200),
  ('feed_cncf', 'CNCF Blog', 'https://www.cncf.io/feed/', 'https://www.cncf.io/blog', 'engineering', 'engineering', 7200),
  ('feed_lwn', 'LWN.net', 'https://lwn.net/headlines/rss', 'https://lwn.net', 'engineering', 'engineering', 7200),
  ('feed_postgres', 'PostgreSQL News', 'https://www.postgresql.org/news.rss', 'https://www.postgresql.org', 'engineering', 'engineering', 14400),
  ('feed_meta_eng', 'Meta Engineering', 'https://engineering.fb.com/feed/', 'https://engineering.fb.com', 'engineering', 'engineering', 7200),

  -- Security (5)
  ('feed_gh_security', 'GitHub Security Blog', 'https://github.blog/security/feed/', 'https://github.blog/security/', 'engineering', 'security', 7200),
  ('feed_project_zero', 'Google Project Zero', 'https://googleprojectzero.blogspot.com/feeds/posts/default', 'https://googleprojectzero.blogspot.com', 'engineering', 'security', 14400),
  ('feed_trailofbits', 'Trail of Bits Blog', 'https://blog.trailofbits.com/feed/', 'https://blog.trailofbits.com', 'engineering', 'security', 14400),
  ('feed_openssf', 'OpenSSF Blog', 'https://openssf.org/feed/', 'https://openssf.org/blog', 'engineering', 'security', 14400),
  ('feed_cisa', 'CISA Advisories', 'https://www.cisa.gov/cybersecurity-advisories/all.xml', 'https://www.cisa.gov/news-events/cybersecurity-advisories', 'engineering', 'security', 3600),

  -- Major OSS Releases (10)
  ('feed_rel_ollama', 'Ollama Releases', 'https://github.com/ollama/ollama/releases.atom', 'https://github.com/ollama/ollama/releases', 'oss_releases', 'oss_releases', 7200),
  ('feed_rel_llamacpp', 'llama.cpp Releases', 'https://github.com/ggml-org/llama.cpp/releases.atom', 'https://github.com/ggml-org/llama.cpp/releases', 'oss_releases', 'oss_releases', 7200),
  ('feed_rel_vllm', 'vLLM Releases', 'https://github.com/vllm-project/vllm/releases.atom', 'https://github.com/vllm-project/vllm/releases', 'oss_releases', 'oss_releases', 7200),
  ('feed_rel_uv', 'Astral uv Releases', 'https://github.com/astral-sh/uv/releases.atom', 'https://github.com/astral-sh/uv/releases', 'oss_releases', 'oss_releases', 7200),
  ('feed_rel_ruff', 'Astral Ruff Releases', 'https://github.com/astral-sh/ruff/releases.atom', 'https://github.com/astral-sh/ruff/releases', 'oss_releases', 'oss_releases', 7200),
  ('feed_rel_bun', 'Bun Releases', 'https://github.com/oven-sh/bun/releases.atom', 'https://github.com/oven-sh/bun/releases', 'oss_releases', 'oss_releases', 7200),
  ('feed_rel_biome', 'Biome Releases', 'https://github.com/biomejs/biome/releases.atom', 'https://github.com/biomejs/biome/releases', 'oss_releases', 'oss_releases', 7200),
  ('feed_rel_libsql', 'libSQL Releases', 'https://github.com/tursodatabase/libsql/releases.atom', 'https://github.com/tursodatabase/libsql/releases', 'oss_releases', 'oss_releases', 7200),
  ('feed_rel_pytorch', 'PyTorch Releases', 'https://github.com/pytorch/pytorch/releases.atom', 'https://github.com/pytorch/pytorch/releases', 'oss_releases', 'oss_releases', 14400),
  ('feed_rel_ts', 'TypeScript Releases', 'https://github.com/microsoft/TypeScript/releases.atom', 'https://github.com/microsoft/TypeScript/releases', 'oss_releases', 'oss_releases', 14400),

  -- Community Pulse (2)
  ('feed_hn_show', 'Show HN', 'https://hnrss.org/show?points=30', 'https://news.ycombinator.com/show', 'community', 'community', 1800),
  ('feed_hn_best', 'Hacker News Best', 'https://hnrss.org/best', 'https://news.ycombinator.com/best', 'community', 'community', 3600);
