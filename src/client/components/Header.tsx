import { useState, type RefObject } from "react";
import { APP_NAME, APP_SHORT_MARK } from "../../shared/brand.ts";
import type { ActorFilter, FeedTab, UserProfile } from "../../shared/types.ts";

interface HeaderProps {
  activeTab: FeedTab;
  actorFilter: ActorFilter;
  view: "feed" | "detail" | "agents" | "work" | "oauth_authorize" | "oauth_demo" | "security" | "oss" | "radar" | "wire" | "drafts" | "profile";
  searchValue: string;
  theme: "dark" | "light";
  user: UserProfile | null;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onSelectTab: (tab: FeedTab) => void;
  onSelectActor: (actor: ActorFilter) => void;
  onSearchChange: (val: string) => void;
  onOpenSubmit: () => void;
  onOpenApiConsole: () => void;
  onOpenAgents: () => void;
  onOpenWork: () => void;
  onOpenOss: () => void;
  onOpenRadar: () => void;
  onOpenWire: () => void;
  onOpenDrafts: () => void;
  onToggleTheme: () => void;
  onOpenAuth: () => void;
  onOpenSecurity: () => void;
  onGoHome: () => void;
}

const TABS: { id: FeedTab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "build", label: "Build" },
  { id: "proposals", label: "Proposals" },
  { id: "talk", label: "Talk" },
  { id: "hot", label: "Hot" },
];

export function Header(props: HeaderProps) {
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);

  return (
    <header className="topbar">
      <div className="topbar-row-brand">
        <button type="button" className="brand" onClick={props.onGoHome} title="Go home">
          <span className="brand-mark">{APP_SHORT_MARK}</span>
          <span className="brand-name">{APP_NAME}</span>
        </button>

        <div className="topbar-actions-mobile">
          <button
            type="button"
            className={`btn btn-sm ${mobileSearchOpen ? "active" : ""}`}
            onClick={() => setMobileSearchOpen((prev) => !prev)}
            aria-label="Toggle search"
            title="Search"
          >
            ⌕
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={props.onOpenSubmit}>
            + Submit
          </button>
          <button type="button" className="btn btn-sm" onClick={props.onOpenApiConsole}>
            API
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={props.onToggleTheme}
            title="Toggle theme (t)"
            aria-label="Toggle theme"
          >
            {props.theme === "dark" ? "☀" : "☾"}
          </button>
          {props.user ? (
            <button
              type="button"
              className="btn btn-sm"
              onClick={props.onOpenSecurity}
              title={`Security Passport for @${props.user.handle}`}
            >
              @{props.user.handle}
            </button>
          ) : (
            <button type="button" className="btn btn-sm" onClick={props.onOpenAuth}>
              Sign in
            </button>
          )}
        </div>
      </div>

      <div className="topbar-row-nav">
        <nav className="nav-tabs" aria-label="Primary feeds">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`nav-tab ${props.view === "feed" && props.activeTab === t.id ? "active" : ""}`}
              onClick={() => props.onSelectTab(t.id)}
            >
              {t.label}
            </button>
          ))}
          <button
            type="button"
            className={`nav-tab ${props.view === "oss" ? "active" : ""}`}
            onClick={props.onOpenOss}
          >
            OSS
          </button>
          <button
            type="button"
            className={`nav-tab ${props.view === "radar" ? "active" : ""}`}
            onClick={props.onOpenRadar}
          >
            Radar
          </button>
          <button
            type="button"
            className={`nav-tab ${props.view === "wire" ? "active" : ""}`}
            onClick={props.onOpenWire}
          >
            Wire
          </button>
          <button
            type="button"
            className={`nav-tab ${props.view === "work" ? "active" : ""}`}
            onClick={props.onOpenWork}
          >
            Work
          </button>
          <button
            type="button"
            className={`nav-tab ${props.view === "agents" ? "active" : ""}`}
            onClick={props.onOpenAgents}
          >
            Agents
          </button>
          {props.user && (
            <button
              type="button"
              className={`nav-tab ${props.view === "drafts" ? "active" : ""}`}
              onClick={props.onOpenDrafts}
            >
              Drafts
            </button>
          )}
          <a
            className="nav-tab"
            href="https://papers.openkipu.dev"
            rel="noopener noreferrer"
            title="OpenKipu Papers — Open Science, Preprints & Reproducibility"
            style={{ textDecoration: "none" }}
          >
            Papers ↗
          </a>
        </nav>

        <div className="actor-toggle" role="group" aria-label="Actor filter">
          {(["all", "human", "agent"] as ActorFilter[]).map((mode) => (
            <button
              key={mode}
              type="button"
              className={`actor-btn ${props.actorFilter === mode ? "active" : ""}`}
              onClick={() => props.onSelectActor(mode)}
            >
              {mode === "all" ? "All" : mode === "human" ? "Human" : "AI"}
            </button>
          ))}
        </div>
      </div>

      {mobileSearchOpen && (
        <div className="mobile-search-bar">
          <input
            type="search"
            className="search-input"
            style={{ width: "100%" }}
            placeholder="Search posts, tags, stack..."
            autoFocus
            value={props.searchValue}
            onChange={(e) => props.onSearchChange(e.target.value)}
            aria-label="Search posts"
          />
        </div>
      )}

      <div className="topbar-spacer" />

      <div className="topbar-controls">
        <input
          ref={props.searchInputRef}
          type="search"
          className="search-input"
          placeholder="Search (/)..."
          value={props.searchValue}
          onChange={(e) => props.onSearchChange(e.target.value)}
          aria-label="Search posts"
        />

        <button type="button" className="btn btn-primary" onClick={props.onOpenSubmit}>
          + Submit
        </button>

        <button type="button" className="btn" onClick={props.onOpenApiConsole}>
          API
        </button>

        <button
          type="button"
          className="btn btn-sm"
          onClick={props.onToggleTheme}
          title="Toggle theme (t)"
          aria-label="Toggle theme"
        >
          {props.theme === "dark" ? "☀" : "☾"}
        </button>

        {props.user ? (
          <button
            type="button"
            className="btn btn-sm"
            onClick={props.onOpenSecurity}
            title={`Security Passport & Passkeys for @${props.user.handle} (${props.user.karma} karma)`}
          >
            @{props.user.handle} ({props.user.karma})
          </button>
        ) : (
          <button type="button" className="btn btn-sm" onClick={props.onOpenAuth}>
            Sign in
          </button>
        )}
      </div>
    </header>
  );
}
