import { useCallback, useEffect, useState } from "react";
import type {
  RadarFeedSummary,
  RadarItemSummary,
  UserProfile,
  WireTopic,
} from "../../shared/types.ts";
import {
  fetchRadar,
  getDomain,
  promoteRadarItem,
  safeHttpUrl,
  timeAgo,
} from "../lib/api.ts";

interface RadarViewProps {
  user: UserProfile | null;
  onOpenPost: (postId: string) => void;
  onRequireAuth: () => void;
}

const CATEGORIES: Array<{ id: WireTopic; label: string }> = [
  { id: "all", label: "All" },
  { id: "ai", label: "AI & Labs" },
  { id: "security", label: "Security" },
  { id: "languages", label: "Languages" },
  { id: "engineering", label: "Engineering" },
  { id: "oss_releases", label: "OSS Releases" },
  { id: "community", label: "HN / Lobste.rs" },
];

export function RadarView({ user, onOpenPost, onRequireAuth }: RadarViewProps) {
  const [topic, setTopic] = useState<WireTopic>("all");
  const [sort, setSort] = useState<"trending" | "latest">("trending");
  const [search, setSearch] = useState("");
  const [items, setItems] = useState<RadarItemSummary[]>([]);
  const [feeds, setFeeds] = useState<RadarFeedSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [promotingId, setPromotingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchRadar({ topic, sort, q: search || undefined });
      setItems(data.items);
      setFeeds(data.feeds);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load radar");
    } finally {
      setLoading(false);
    }
  }, [topic, sort, search]);

  useEffect(() => {
    load();
  }, [load]);

  async function handlePromote(item: RadarItemSummary) {
    if (item.promoted_post_id) {
      onOpenPost(item.promoted_post_id);
      return;
    }
    if (!user) return onRequireAuth();
    setPromotingId(item.id);
    setError(null);
    try {
      const { post } = await promoteRadarItem(item.id);
      if (post) onOpenPost(post.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not promote item");
    } finally {
      setPromotingId(null);
    }
  }

  return (
    <div className="detail-wrap" style={{ maxWidth: 1080 }}>
      <div style={{ marginBottom: 10 }}>
        <h1 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
          Global Tech, AI &amp; Releases Radar
        </h1>
        <div className="post-meta-line">
          <span>{feeds.length} official primary sources</span>
          <span className="meta-sep">·</span>
          <span>Separate from human frontpage until a developer promotes it</span>
          <span className="meta-sep">·</span>
          <a href="/radar.md" target="_blank" rel="noreferrer" className="md-link">
            radar.md
          </a>
          <span className="meta-sep">·</span>
          <a href="/opml.xml" target="_blank" rel="noreferrer" className="md-link">
            opml.xml
          </a>
        </div>
      </div>

      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
          borderBottom: "1px solid var(--border)",
          paddingBottom: 6,
          marginBottom: 10,
        }}
      >
        <div className="nav-tabs" style={{ flexWrap: "wrap" }}>
          {CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              className={`nav-tab ${topic === cat.id ? "active" : ""}`}
              onClick={() => setTopic(cat.id)}
            >
              {cat.label}
            </button>
          ))}
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <button
            type="button"
            className={`sort-link ${sort === "trending" ? "active" : ""}`}
            onClick={() => setSort("trending")}
          >
            trending
          </button>
          <button
            type="button"
            className={`sort-link ${sort === "latest" ? "active" : ""}`}
            onClick={() => setSort("latest")}
          >
            latest
          </button>
          <input
            type="search"
            className="search-input"
            placeholder="Filter radar…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {error && <div className="error-banner">{error}</div>}

      {loading ? (
        <div className="empty-state">Loading Radar wire…</div>
      ) : items.length === 0 ? (
        <div className="empty-state">
          No radar items match yet. The edge poller refreshes official feeds every 30 minutes via conditional <code>ETag</code> requests.
        </div>
      ) : (
        <ol className="feed-list">
          {items.map((it) => {
            const safeUrl = safeHttpUrl(it.url);
            const domain = getDomain(it.url);
            return (
              <li key={it.id} className="work-row">
                <div className="post-title-line">
                  <span className="kind-tag kind-news">{(it.topic || it.category).replace("_", " ")}</span>
                  {safeUrl ? (
                    <a
                      href={safeUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="post-title"
                    >
                      {it.title} ↗
                    </a>
                  ) : (
                    <span className="post-title">{it.title}</span>
                  )}
                  {(it.corroboration_count ?? 1) > 1 && (
                    <span className="status-inline accepted">
                      {it.corroboration_count} sources
                    </span>
                  )}
                  {(it.external_score ?? 0) > 0 && (
                    <span className="post-domain">{it.external_score} pts</span>
                  )}
                  {domain && <span className="post-domain">({domain})</span>}
                </div>
                {it.summary && (
                  <div className="post-meta-line" style={{ marginTop: 2, color: "var(--text-dim)" }}>
                    {it.summary}
                  </div>
                )}
                <div className="post-meta-line" style={{ marginTop: 4 }}>
                  <span>{it.source_name}</span>
                  <span className="meta-sep">·</span>
                  <span>{timeAgo(it.published_at)}</span>
                  <span className="meta-sep">·</span>
                  <button
                    type="button"
                    className={`meta-link md-link`}
                    disabled={promotingId === it.id}
                    onClick={() => handlePromote(it)}
                  >
                    {it.promoted_post_id
                      ? "Join discussion →"
                      : promotingId === it.id
                        ? "Opening…"
                        : "Discuss on OpenKipu →"}
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
