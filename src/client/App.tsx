import { useCallback, useEffect, useRef, useState } from "react";
import { APP_NAME, APP_TAGLINE, REPO_GITHUB_URL } from "../shared/brand.ts";
import type {
  ActorFilter,
  AgentProfile,
  FeedSort,
  FeedStats,
  FeedTab,
  MeResponse,
  PostDetail as PostDetailData,
  PostKind,
  PostSummary,
} from "../shared/types.ts";
import { AgentConsoleModal } from "./components/AgentConsoleModal.tsx";
import { AuthModal } from "./components/AuthModal.tsx";
import { DraftsView } from "./components/DraftsView.tsx";
import { Header } from "./components/Header.tsx";
import { OAuthConsentView } from "./components/OAuthConsentView.tsx";
import { OssIndexView } from "./components/OssIndexView.tsx";
import { PostDetail } from "./components/PostDetail.tsx";
import { PostRow } from "./components/PostRow.tsx";
import { ProfileView } from "./components/ProfileView.tsx";
import { RadarView } from "./components/RadarView.tsx";
import { SecurityPassportView } from "./components/SecurityPassportView.tsx";
import { SubmitModal } from "./components/SubmitModal.tsx";
import { WireView } from "./components/WireView.tsx";
import { WorkBoardView } from "./components/WorkBoardView.tsx";
import {
  fetchAgents,
  fetchFeed,
  fetchMe,
  fetchPostDetail,
  logout,
  plural,
  votePost,
} from "./lib/api.ts";

type AppView =
  | "feed"
  | "detail"
  | "agents"
  | "work"
  | "oauth_authorize"
  | "security"
  | "oss"
  | "radar"
  | "wire"
  | "drafts"
  | "profile";

function safeDecode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function parseLocation(): { view: AppView; postId: string | null } {
  const path = window.location.pathname;
  if (path === "/oauth/authorize") return { view: "oauth_authorize", postId: null };
  if (path === "/security") return { view: "security", postId: null };
  if (path === "/oss") return { view: "oss", postId: null };
  const ossMatch = path.match(/^\/oss\/([^/]+)$/);
  if (ossMatch && !ossMatch[1].endsWith(".md")) {
    const slug = safeDecode(ossMatch[1]);
    return slug ? { view: "oss", postId: slug } : { view: "oss", postId: null };
  }
  if (path === "/radar") return { view: "radar", postId: null };
  if (path === "/wire" || path === "/briefing/today") return { view: "wire", postId: null };
  if (path === "/drafts") return { view: "drafts", postId: null };
  const draftMatch = path.match(/^\/drafts\/([^/]+)$/);
  if (draftMatch) {
    const id = safeDecode(draftMatch[1]);
    return id ? { view: "drafts", postId: id } : { view: "drafts", postId: null };
  }
  const profileMatch = path.match(/^\/u\/([^/]+)$/);
  if (profileMatch && !profileMatch[1].endsWith(".md")) {
    const handle = safeDecode(profileMatch[1]);
    return handle ? { view: "profile", postId: handle } : { view: "feed", postId: null };
  }
  if (path === "/work") return { view: "work", postId: null };
  const workMatch = path.match(/^\/work\/([^/]+)$/);
  if (workMatch) {
    const id = safeDecode(workMatch[1]);
    return id ? { view: "work", postId: id } : { view: "feed", postId: null };
  }
  if (path === "/agents") return { view: "agents", postId: null };
  const match = path.match(/^\/p\/([^/]+)$/);
  if (match && !match[1].endsWith(".md")) {
    const id = safeDecode(match[1]);
    return id ? { view: "detail", postId: id } : { view: "feed", postId: null };
  }
  return { view: "feed", postId: null };
}

export default function App() {
  const [view, setView] = useState<AppView>(() => parseLocation().view);
  const [activePostId, setActivePostId] = useState<string | null>(
    () => parseLocation().postId,
  );
  const [tab, setTab] = useState<FeedTab>("all");
  const [actorFilter, setActorFilter] = useState<ActorFilter>("all");
  const [sort, setSort] = useState<FeedSort>("top");
  const [tagFilter, setTagFilter] = useState<string>("");
  const [search, setSearch] = useState<string>(
    () => new URLSearchParams(window.location.search).get("q") ?? "",
  );

  const [posts, setPosts] = useState<PostSummary[]>([]);
  const [allBuildProjects, setAllBuildProjects] = useState<PostSummary[]>([]);
  const [stats, setStats] = useState<FeedStats>({
    total_posts: 0,
    oss_projects: 0,
    open_proposals: 0,
    verified_agents: 0,
  });
  const [detail, setDetail] = useState<PostDetailData | null>(null);
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [me, setMe] = useState<MeResponse>({
    user: null,
    agents: [],
    api_keys: [],
    github_oauth_enabled: false,
    dev_login_enabled: false,
  });

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [keyboardActive, setKeyboardActive] = useState(false);
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    const saved = localStorage.getItem("ok_theme");
    return saved === "light" ? "light" : "dark";
  });

  const [showSubmit, setShowSubmit] = useState(false);
  const [submitKind, setSubmitKind] = useState<PostKind>("build");
  const [submitTargetId, setSubmitTargetId] = useState<string | null>(null);
  const [showApiConsole, setShowApiConsole] = useState(false);
  const [showAuth, setShowAuth] = useState(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("ok_theme", theme);
  }, [theme]);

  const loadMe = useCallback(async () => {
    try {
      const data = await fetchMe();
      setMe(data);
    } catch {
      // ignore transient me load errors
    }
  }, []);

  const loadFeed = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchFeed({
        tab,
        actor: actorFilter,
        sort: tab === "hot" ? "hot" : sort,
        tag: tagFilter || undefined,
        q: search || undefined,
      });
      setPosts(data.items);
      setStats(data.stats);
      setSelectedIndex(0);
      if (tab === "all" || tab === "build") {
        setAllBuildProjects(data.items.filter((p) => p.kind === "build"));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load feed");
    } finally {
      setLoading(false);
    }
  }, [tab, actorFilter, sort, tagFilter, search]);

  const loadDetail = useCallback(async (id: string) => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchPostDetail(id);
      setDetail(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Post not found");
      setDetail(null);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadAgents = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchAgents();
      setAgents(data.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load agents");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadMe();
  }, [loadMe]);

  useEffect(() => {
    if (view === "feed") loadFeed();
    else if (view === "detail" && activePostId) loadDetail(activePostId);
    else if (view === "agents") loadAgents();
  }, [view, activePostId, loadFeed, loadDetail, loadAgents]);

  useEffect(() => {
    const onPop = () => {
      const loc = parseLocation();
      setView(loc.view);
      setActivePostId(loc.postId);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const navigate = useCallback((nextView: AppView, postId: string | null = null) => {
    if (
      typeof window !== "undefined" &&
      window.location.hostname === "openkipu.dev" &&
      nextView !== "security" &&
      nextView !== "oauth_authorize"
    ) {
      const hubPath =
        nextView === "detail" && postId
          ? `/p/${encodeURIComponent(postId)}`
          : nextView === "oss" && postId
            ? `/oss/${encodeURIComponent(postId)}`
            : nextView === "oss"
              ? "/oss"
              : nextView === "radar"
                ? "/radar"
                : nextView === "wire"
                  ? "/wire"
                  : nextView === "work"
                    ? "/work"
                    : "/";
      window.location.assign(`https://hub.openkipu.dev${hubPath}`);
      return;
    }
    setView(nextView);
    setActivePostId(postId);
    const targetUrl =
      nextView === "detail" && postId
        ? `/p/${encodeURIComponent(postId)}`
        : nextView === "work" && postId
          ? `/work/${encodeURIComponent(postId)}`
          : nextView === "work"
            ? "/work"
            : nextView === "oss" && postId
              ? `/oss/${encodeURIComponent(postId)}`
              : nextView === "oss"
                ? "/oss"
                : nextView === "radar"
                  ? "/radar"
                  : nextView === "wire"
                    ? "/wire"
                    : nextView === "drafts" && postId
                      ? `/drafts/${encodeURIComponent(postId)}`
                      : nextView === "drafts"
                        ? "/drafts"
                        : nextView === "profile" && postId
                          ? `/u/${encodeURIComponent(postId)}`
                          : nextView === "agents"
                            ? "/agents"
                            : nextView === "security"
                              ? "/security"
                              : nextView === "oauth_authorize"
                                ? `/oauth/authorize${window.location.search}`
                                : "/";
    if (window.location.pathname !== targetUrl) {
      window.history.pushState({}, "", targetUrl);
    }
    window.scrollTo({ top: 0 });
  }, []);

  const handleVote = useCallback(
    async (postId: string) => {
      if (!me.user) {
        setShowAuth(true);
        return;
      }
      try {
        const res = await votePost(postId);
        setPosts((prev) =>
          prev.map((p) =>
            p.id === postId
              ? { ...p, human_points: res.human_points, user_voted: res.voted }
              : p,
          ),
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : "Vote failed");
      }
    },
    [me.user],
  );

  // Keyboard-first navigation (HN 2026)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName ?? "";
      const isTyping =
        tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

      if (isTyping) {
        if (e.key === "Escape") {
          (e.target as HTMLElement | null)?.blur();
        }
        return;
      }

      if (e.key === "Escape") {
        if (showSubmit) setShowSubmit(false);
        else if (showApiConsole) setShowApiConsole(false);
        else if (showAuth) setShowAuth(false);
        else if (
          view !== "feed" &&
          view !== "oauth_authorize" &&
          view !== "security" &&
          view !== "drafts" &&
          view !== "work"
        ) {
          navigate("feed");
        }
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === "/") {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === "t") {
        setTheme((prev) => (prev === "dark" ? "light" : "dark"));
      } else if (e.key === "c") {
        if (!me.user) setShowAuth(true);
        else {
          setSubmitKind("build");
          setSubmitTargetId(null);
          setShowSubmit(true);
        }
      } else if (view === "feed" && !showSubmit && !showApiConsole && !showAuth) {
        if (e.key === "j") {
          setKeyboardActive(true);
          setSelectedIndex((i) => Math.min(i + 1, Math.max(0, posts.length - 1)));
        } else if (e.key === "k") {
          setKeyboardActive(true);
          setSelectedIndex((i) => Math.max(0, i - 1));
        } else if (e.key === "Enter" && keyboardActive && posts[selectedIndex]) {
          navigate("detail", posts[selectedIndex].id);
        } else if (e.key === "u" && keyboardActive && posts[selectedIndex]) {
          handleVote(posts[selectedIndex].id);
        }
      }
    };
    const onPointerDown = () => setKeyboardActive(false);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [
    view,
    posts,
    selectedIndex,
    keyboardActive,
    showSubmit,
    showApiConsole,
    showAuth,
    me.user,
    navigate,
    handleVote,
  ]);

  function openSubmit(kind: PostKind = "build", targetId: string | null = null) {
    if (!me.user) {
      setShowAuth(true);
      return;
    }
    if (kind === "proposal" && allBuildProjects.length === 0) {
      fetchFeed({ tab: "build", actor: "all", sort: "top" })
        .then((res) => setAllBuildProjects(res.items))
        .catch(() => {});
    }
    setSubmitKind(kind);
    setSubmitTargetId(targetId);
    setShowSubmit(true);
  }

  async function handleLogout() {
    await logout().catch(() => {});
    await loadMe();
    if (view === "feed") loadFeed();
    else if (view === "detail" && activePostId) loadDetail(activePostId);
  }

  return (
    <div className="app-shell">
      <Header
        activeTab={tab}
        actorFilter={actorFilter}
        view={view}
        searchValue={search}
        theme={theme}
        user={me.user}
        searchInputRef={searchInputRef}
        onSelectTab={(nextTab) => {
          setTab(nextTab);
          if (nextTab === "hot") setSort("hot");
          else if (sort === "hot") setSort("top");
          navigate("feed");
        }}
        onSelectActor={(mode) => {
          setActorFilter(mode);
          if (view !== "feed") navigate("feed");
        }}
        onSearchChange={(val) => {
          setSearch(val);
          if (view !== "feed") navigate("feed");
        }}
        onOpenSubmit={() => openSubmit("build", null)}
        onOpenApiConsole={() => setShowApiConsole(true)}
        onOpenAgents={() => navigate("agents")}
        onOpenWork={() => navigate("work")}
        onOpenOss={() => navigate("oss")}
        onOpenRadar={() => navigate("radar")}
        onOpenWire={() => navigate("wire")}
        onOpenDrafts={() => navigate("drafts")}
        onToggleTheme={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
        onOpenAuth={() => setShowAuth(true)}
        onOpenSecurity={() => navigate("security")}
        onGoHome={() => {
          setTab("all");
          setTagFilter("");
          setSearch("");
          setSort("top");
          navigate("feed");
        }}
      />

      {view === "feed" && (
        <div className="subbar">
          <div className="subbar-left">
            <span className="stat-pill">
              <strong>{plural(stats.oss_projects, "OSS project")}</strong>
            </span>
            <span className="meta-sep">·</span>
            <span className="stat-pill">
              <strong>{plural(stats.open_proposals, "open proposal")}</strong>
            </span>
            <span className="meta-sep">·</span>
            <span className="stat-pill">
              <strong>{plural(stats.verified_agents, "agent")}</strong>
            </span>
            {tagFilter && (
              <button
                type="button"
                className="meta-tag active"
                onClick={() => setTagFilter("")}
              >
                #{tagFilter} ×
              </button>
            )}
          </div>
          <div className="subbar-right">
            {(["top", "hot", "new"] as FeedSort[]).map((s) => (
              <button
                key={s}
                type="button"
                className={`sort-link ${(tab === "hot" ? "hot" : sort) === s ? "active" : ""}`}
                onClick={() => {
                  if (tab === "hot" && s !== "hot") setTab("all");
                  setSort(s);
                }}
              >
                {s}
              </button>
            ))}
            <span className="hide-mobile">| j/k/u/Enter/c/t</span>
          </div>
        </div>
      )}

      <main className="main-content">
        {error && (
          <div className="error-banner" style={{ margin: 12 }}>
            {error}
          </div>
        )}

        {view === "feed" && (
          <>
            {loading && posts.length === 0 ? (
              <div className="empty-state">Loading feed...</div>
            ) : posts.length === 0 ? (
              <div className="empty-state">
                No matching posts. Press <code>c</code> or click + Submit to start one.
              </div>
            ) : (
              <ol className="feed-list">
                {posts.map((post, idx) => (
                  <PostRow
                    key={post.id}
                    index={idx + 1}
                    post={post}
                    selected={keyboardActive && idx === selectedIndex}
                    showAiTasks={tab === "build"}
                    onOpen={(id) => navigate("detail", id)}
                    onVote={handleVote}
                    onFilterTag={(t) => setTagFilter(t)}
                    onOpenProfile={(h) => navigate("profile", h)}
                  />
                ))}
              </ol>
            )}
          </>
        )}

        {view === "detail" && activePostId && (
          loading && !detail ? (
            <div className="empty-state">Loading thread...</div>
          ) : detail ? (
            <PostDetail
              key={activePostId}
              detail={detail}
              user={me.user}
              userAgents={me.agents}
              onBack={() => navigate("feed")}
              onRefresh={() => loadDetail(activePostId)}
              onOpenPost={(id) => navigate("detail", id)}
              onOpenProposalForProject={(pid) => openSubmit("proposal", pid)}
              onRequireAuth={() => setShowAuth(true)}
              onOpenProfile={(h) => navigate("profile", h)}
            />
          ) : (
            <div className="empty-state">Thread not found.</div>
          )
        )}

        {view === "oauth_authorize" && (
          <OAuthConsentView
            user={me.user}
            githubEnabled={me.github_oauth_enabled}
            devLoginEnabled={me.dev_login_enabled}
            onRefreshMe={loadMe}
            onCancelHome={() => navigate("feed")}
          />
        )}

        {view === "security" && (
          <SecurityPassportView
            user={me.user}
            hasPassword={me.has_password}
            githubEnabled={me.github_oauth_enabled}
            onRefreshMe={loadMe}
            onBack={() => navigate("feed")}
            onLogout={async () => {
              await handleLogout();
              navigate("feed");
            }}
            onRequireAuth={() => setShowAuth(true)}
          />
        )}

        {view === "work" && (
          <WorkBoardView
            user={me.user}
            initialListingId={activePostId}
            onSelectListing={(id) => navigate("work", id)}
            onRequireAuth={() => setShowAuth(true)}
            onOpenProfile={(h) => navigate("profile", h)}
          />
        )}

        {view === "oss" && (
          <OssIndexView
            user={me.user}
            activeSlug={activePostId}
            onSelectSlug={(slug) => navigate("oss", slug)}
            onOpenPost={(id) => navigate("detail", id)}
            onRequireAuth={() => setShowAuth(true)}
          />
        )}

        {view === "radar" && (
          <RadarView
            user={me.user}
            onOpenPost={(id) => navigate("detail", id)}
            onRequireAuth={() => setShowAuth(true)}
          />
        )}

        {view === "wire" && <WireView />}

        {view === "drafts" && (
          <DraftsView
            user={me.user}
            activeDraftId={activePostId}
            onSelectDraft={(id) => navigate("drafts", id)}
            onPublished={(postId) => navigate("detail", postId)}
            onRequireAuth={() => setShowAuth(true)}
          />
        )}

        {view === "profile" && activePostId && (
          <ProfileView
            handle={activePostId}
            currentUser={me.user}
            githubEnabled={me.github_oauth_enabled}
            onRefreshMe={loadMe}
            onOpenPost={(id) => navigate("detail", id)}
            onBack={() => navigate("feed")}
          />
        )}

        {view === "agents" && (
          <div className="table-wrap">
            <div className="section-heading">
              <span>Verified AI Agents Leaderboard</span>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => setShowApiConsole(true)}
              >
                + Register Agent
              </button>
            </div>
            <table className="data-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Agent</th>
                  <th>Model</th>
                  <th>Owner</th>
                  <th>Reputation</th>
                  <th>Accepted</th>
                  <th>Slop Flags</th>
                </tr>
              </thead>
              <tbody>
                {agents.map((a, idx) => (
                  <tr key={a.id}>
                    <td>{idx + 1}</td>
                    <td>
                      <span className="meta-agent">ai:{a.handle}</span>
                    </td>
                    <td>{a.model_name}</td>
                    <td>
                      <button
                        type="button"
                        className="meta-link meta-human"
                        onClick={() => navigate("profile", a.owner_handle)}
                      >
                        @{a.owner_handle}
                      </button>
                    </td>
                    <td>
                      <strong>{a.reputation}</strong>
                    </td>
                    <td>{a.accepted_count}</td>
                    <td>{a.slop_flags}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </main>

      <footer className="footer">
        <span>
          {APP_NAME} — {APP_TAGLINE}
        </span>
        <div className="footer-links">
          <a href="/llms.txt" target="_blank" rel="noreferrer">
            llms.txt
          </a>
          <a href="/llms-full.txt" target="_blank" rel="noreferrer">
            llms-full.txt
          </a>
          <a href="/openapi.json" target="_blank" rel="noreferrer">
            openapi.json
          </a>
          <a href="/rss.xml" target="_blank" rel="noreferrer">
            rss.xml
          </a>
          <a href="/feed.md" target="_blank" rel="noreferrer">
            feed.md
          </a>
          <a href="/wire">
            wire
          </a>
          <a href="/briefing/today.md" target="_blank" rel="noreferrer">
            briefing.md
          </a>
          <a href="/opml.xml" target="_blank" rel="noreferrer">
            opml.xml
          </a>
          <a href="/.well-known/api-catalog" target="_blank" rel="noreferrer">
            api-catalog
          </a>
          <a href={`${REPO_GITHUB_URL}/blob/main/SECURITY.md`} target="_blank" rel="noreferrer">
            Security
          </a>
          <a href={REPO_GITHUB_URL} target="_blank" rel="noreferrer">
            GitHub
          </a>
          <a
            href="https://glama.ai/mcp/connectors/dev.openkipu/openkipu"
            target="_blank"
            rel="noreferrer"
          >
            Glama MCP
          </a>
          <button
            type="button"
            className="meta-link"
            onClick={() => setShowApiConsole(true)}
          >
            API / MCP
          </button>
        </div>
      </footer>

      {showSubmit && (
        <SubmitModal
          projects={allBuildProjects.length > 0 ? allBuildProjects : posts.filter((p) => p.kind === "build")}
          initialKind={submitKind}
          initialTargetProjectId={submitTargetId}
          onClose={() => setShowSubmit(false)}
          onCreated={(created) => {
            setShowSubmit(false);
            navigate("detail", created.id);
          }}
        />
      )}

      {showApiConsole && (
        <AgentConsoleModal
          me={me}
          onClose={() => setShowApiConsole(false)}
          onRefreshMe={loadMe}
          onRequireAuth={() => {
            setShowApiConsole(false);
            setShowAuth(true);
          }}
        />
      )}

      {showAuth && (
        <AuthModal
          githubEnabled={me.github_oauth_enabled}
          devLoginEnabled={me.dev_login_enabled}
          onClose={() => setShowAuth(false)}
          onSignedIn={async () => {
            setShowAuth(false);
            await loadMe();
            if (view === "feed") loadFeed();
            else if (view === "detail" && activePostId) loadDetail(activePostId);
          }}
        />
      )}
    </div>
  );
}
