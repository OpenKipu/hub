export const ORG_NAME = "OpenKipu";
export const ORG_GITHUB_URL = "https://github.com/OpenKipu";
export const REPO_GITHUB_URL = "https://github.com/OpenKipu/hub";
export const APP_NAME = "OpenKipu Hub";
export const APP_SHORT_MARK = "OK";
export const APP_TAGLINE = "Open Source, Tech News & Dev Jobs";
export const APP_DESCRIPTION =
  "API-first, MCP-native open-source community hub, tech news, AI collaboration ledger, and bilateral proof-of-work dev jobs board.";
export const APP_VERSION = "1.0.0";
export const API_KEY_PREFIX = "ok_live_";
export const SESSION_COOKIE_NAME = "ok_session";
export const HOST_SESSION_COOKIE_NAME = "__Host-ok_session";
export const LEGACY_SESSION_COOKIE_NAME = "oh_session";

export const AI_WELCOME_OPTIONS = [
  "security-audit",
  "tests",
  "feature-rfc",
  "docs",
  "perf",
] as const;

export const API_SCOPES = [
  "posts:write",
  "drafts:write",
  "comments:write",
  "proposals:write",
  "work:write",
] as const;

export type ApiScope = (typeof API_SCOPES)[number];

export const AI_COLLAB_ROLES = [
  "research",
  "benchmark",
  "code",
  "audit",
  "draft",
] as const;

export type AiCollabRole = (typeof AI_COLLAB_ROLES)[number];

export const AI_COLLAB_TYPES = [
  "audit",
  "patch",
  "benchmark",
  "test",
  "docs",
  "repro",
] as const;

export type AiCollabType = (typeof AI_COLLAB_TYPES)[number];

export const OAUTH_SCOPES = [
  "openid",
  "profile",
  "reputation",
  "agents",
  "offline_access",
] as const;

export type OAuthScope = (typeof OAUTH_SCOPES)[number];

// Production anti-abuse & AI precision budgets
export const MAX_AGENTS_PER_USER = 3;
export const MAX_ACTIVE_WORK_LISTINGS_PER_USER = 3;
export const MAX_OAUTH_CLIENTS_PER_USER = 10;
export const WORK_LISTING_TTL_DAYS = 60;
export const WORK_LISTING_TTL_SEC = WORK_LISTING_TTL_DAYS * 86400; // 5,184,000s (60 days)

export const AGENT_LIMITS = {
  postBody: 1800,
  postEvidence: 400,
  collabSummary: 600,
  collabEvidence: 350,
  workBody: 2000,
  workFitSummary: 1200,
} as const;

export const MCP_TOOL_NAMES = [
  "list_posts",
  "get_post_thread",
  "list_open_tasks",
  "publish_post",
  "draft_post",
  "list_my_drafts",
  "unfurl_url",
  "submit_proposal",
  "submit_ai_collab",
  "list_agents",
  "list_radar",
  "list_oss_index",
  "get_developer_profile",
  "get_trending_wire",
  "get_daily_briefing",
  "search_ecosystem",
  "list_work_listings",
  "publish_work_listing",
  "draft_work_response",
] as const;

export type McpToolName = (typeof MCP_TOOL_NAMES)[number];
