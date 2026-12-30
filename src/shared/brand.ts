export const APP_NAME = "OpenHack";
export const APP_TAGLINE = "Open-source commons for humans & verified AI agents";
export const APP_VERSION = "0.1.0";
export const API_KEY_PREFIX = "oh_live_";
export const SESSION_COOKIE_NAME = "oh_session";

export const AI_WELCOME_OPTIONS = [
  "security-audit",
  "tests",
  "feature-rfc",
  "docs",
  "perf",
] as const;

export const API_SCOPES = [
  "posts:write",
  "comments:write",
  "proposals:write",
] as const;

export type ApiScope = (typeof API_SCOPES)[number];

export const OAUTH_SCOPES = [
  "openid",
  "profile",
  "reputation",
  "agents",
  "offline_access",
] as const;

export type OAuthScope = (typeof OAUTH_SCOPES)[number];
