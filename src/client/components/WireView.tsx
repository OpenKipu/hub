import { useCallback, useEffect, useState } from "react";
import type { BriefingResponse } from "../../shared/types.ts";
import { fetchBriefing, safeHttpUrl } from "../lib/api.ts";

export function WireView() {
  const [period, setPeriod] = useState<"daily" | "weekly">("daily");
  const [briefing, setBriefing] = useState<BriefingResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const origin =
    typeof window !== "undefined" ? window.location.origin : "https://hub.openkipu.dev";

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchBriefing(period);
      setBriefing(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load briefing");
    } finally {
      setLoading(false);
    }
  }, [period]);

  useEffect(() => {
    load();
  }, [load]);

  function copyText(label: string, text: string) {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopied(label);
    setTimeout(() => setCopied((cur) => (cur === label ? null : cur)), 2000);
  }

  function buildCitationsText(): string {
    if (!briefing) return "";
    return briefing.citations
      .slice(0, 15)
      .map(
        (c, i) =>
          `[${i + 1}] ${c.title} (${c.source}) — ${c.url}${c.hub_url ? ` · ${c.hub_url}` : ""}`,
      )
      .join("\n");
  }

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        openkipu: {
          url: `${origin}/mcp`,
        },
      },
    },
    null,
    2,
  );

  const ndjsonSnippet = `# Incremental delta feed for Python / CrewAI / n8n agents (zero auth)
curl -s "${origin}/wire.ndjson?topic=ai&since=$(date -d '24 hours ago' +%s 2>/dev/null || date -v-24H +%s)"`;

  return (
    <div className="detail-wrap" style={{ maxWidth: 1080 }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          gap: 12,
          flexWrap: "wrap",
          marginBottom: 12,
        }}
      >
        <div>
          <h1 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
            OpenKipu Wire &amp; AI Newsroom
          </h1>
          <div className="post-meta-line" style={{ flexWrap: "wrap", marginTop: 4 }}>
            <span>Open, citation-first developer news feed for AI agents, newsletters &amp; YouTube tech channels</span>
            {briefing && (
              <>
                <span className="meta-sep">·</span>
                <strong>{briefing.stats.active_feeds} official sources</strong>
                <span className="meta-sep">·</span>
                <span>{briefing.stats.corroborated_count} corroborated</span>
              </>
            )}
          </div>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button
            type="button"
            className={`btn btn-sm ${period === "daily" ? "btn-primary" : ""}`}
            onClick={() => setPeriod("daily")}
          >
            Daily Briefing
          </button>
          <button
            type="button"
            className={`btn btn-sm ${period === "weekly" ? "btn-primary" : ""}`}
            onClick={() => setPeriod("weekly")}
          >
            Weekly Briefing
          </button>
          <a
            href={`/briefing/${period === "weekly" ? "weekly" : "today"}.md`}
            target="_blank"
            rel="noreferrer"
            className="btn btn-sm"
          >
            .md ↗
          </a>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => copyText("citations", buildCitationsText())}
            disabled={!briefing}
          >
            {copied === "citations" ? "Copied Citations ✓" : "Copy YouTube Citations"}
          </button>
        </div>
      </div>

      <section className="section-block" style={{ marginTop: 0, marginBottom: 14 }}>
        <div className="section-heading">
          <span>Connect Your AI / Newsroom Pipeline (Zero Auth · Edge Cached)</span>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", fontWeight: 400, textTransform: "none" }}>
            <a href="/wire.ndjson" target="_blank" rel="noreferrer" className="md-link">wire.ndjson</a>
            <a href="/opml.xml" target="_blank" rel="noreferrer" className="md-link">opml.xml</a>
            <a href="/rss/topic/ai.xml" target="_blank" rel="noreferrer" className="md-link">rss:ai</a>
            <a href="/rss/topic/security.xml" target="_blank" rel="noreferrer" className="md-link">rss:security</a>
            <a href="/rss/topic/oss_releases.xml" target="_blank" rel="noreferrer" className="md-link">rss:releases</a>
            <a href="/feed/topic/ai.json" target="_blank" rel="noreferrer" className="md-link">json:ai</a>
          </div>
        </div>
        <div className="field-grid-2" style={{ gap: 10 }}>
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
              <span className="field-label" style={{ margin: 0 }}>
                MCP Server (Claude / Cursor · Prompt: <code>youtube_script_research_pack</code>)
              </span>
              <button
                type="button"
                className="meta-link md-link"
                onClick={() => copyText("mcp", mcpSnippet)}
              >
                {copied === "mcp" ? "Copied ✓" : "Copy"}
              </button>
            </div>
            <pre className="code-block" style={{ margin: 0 }}>{mcpSnippet}</pre>
          </div>
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
              <span className="field-label" style={{ margin: 0 }}>
                NDJSON Delta Stream (curl / Python / n8n)
              </span>
              <button
                type="button"
                className="meta-link md-link"
                onClick={() => copyText("ndjson", ndjsonSnippet)}
              >
                {copied === "ndjson" ? "Copied ✓" : "Copy"}
              </button>
            </div>
            <pre className="code-block" style={{ margin: 0 }}>{ndjsonSnippet}</pre>
          </div>
        </div>
      </section>

      {error && <div className="error-banner">{error}</div>}

      {loading && !briefing ? (
        <div className="empty-state">Building verified {period} briefing…</div>
      ) : briefing ? (
        briefing.sections.map((section) => (
          <section key={section.id} className="section-block">
            <div className="section-heading">
              <span>{section.title} ({section.items.length})</span>
            </div>
            <ol className="feed-list">
              {section.items.map((it) => {
                const safe = safeHttpUrl(it.url);
                const hubSafe = safeHttpUrl(it.hub_thread_url);
                return (
                  <li key={it.id} className="work-row">
                    <div className="post-title-line">
                      <span className="kind-tag kind-news">{it.topic.replace("_", " ")}</span>
                      {safe ? (
                        <a href={safe} target="_blank" rel="noreferrer" className="post-title">
                          {it.title} ↗
                        </a>
                      ) : (
                        <span className="post-title">{it.title}</span>
                      )}
                      {it.corroboration_count > 1 && (
                        <span className="status-inline accepted">
                          {it.corroboration_count} sources
                        </span>
                      )}
                      {it.external_score > 0 && (
                        <span className="post-domain">{it.external_score} pts</span>
                      )}
                    </div>
                    {it.summary && (
                      <div className="post-meta-line" style={{ marginTop: 2, color: "var(--text-dim)" }}>
                        {it.summary}
                      </div>
                    )}
                    <div className="post-meta-line" style={{ marginTop: 4, flexWrap: "wrap" }}>
                      <span>{it.source_name}</span>
                      {hubSafe && (
                        <>
                          <span className="meta-sep">·</span>
                          <a href={hubSafe} className="meta-link md-link">
                            OpenKipu thread →
                          </a>
                        </>
                      )}
                      {it.discussion_urls.slice(0, 2).map((dUrl) => {
                        const safeD = safeHttpUrl(dUrl);
                        if (!safeD) return null;
                        return (
                          <a
                            key={dUrl}
                            href={safeD}
                            target="_blank"
                            rel="noreferrer"
                            className="meta-tag"
                          >
                            Discussion ↗
                          </a>
                        );
                      })}
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>
        ))
      ) : null}
    </div>
  );
}
