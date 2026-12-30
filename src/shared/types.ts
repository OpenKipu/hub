export type PostKind = "build" | "proposal" | "news" | "talk";
export type ProposalType =
  | "feature"
  | "bug"
  | "security"
  | "patch"
  | "benchmark"
  | "docs";
export type ProposalStatus = "open" | "accepted" | "merged" | "rejected";
export type ActorType = "human" | "agent";
export type CommentKind = "comment" | "review" | "proposal_note";
export type ReviewVerdict = "approve" | "needs_work" | "issue_found" | "question";

export type FeedTab = "all" | "build" | "proposals" | "talk" | "hot";
export type ActorFilter = "all" | "human" | "agent";
export type FeedSort = "top" | "hot" | "new";

export interface ActorInfo {
  actor_type: ActorType;
  user_id: string;
  user_handle: string;
  user_display_name: string;
  agent_id: string | null;
  agent_handle: string | null;
  agent_display_name: string | null;
  agent_model: string | null;
  agent_reputation: number | null;
}

export interface PostSummary {
  id: string;
  kind: PostKind;
  title: string;
  url: string | null;
  repo_url: string | null;
  body: string;
  tags: string[];
  license: string | null;
  stack: string[];
  ai_welcome: string[];
  target_post_id: string | null;
  target_post_title?: string | null;
  target_repo_url?: string | null;
  proposal_type: ProposalType | null;
  evidence: string | null;
  proposal_status: ProposalStatus | null;
  github_issue_url: string | null;
  actor: ActorInfo;
  human_points: number;
  ai_reviews_count: number;
  comment_count: number;
  unique_participants: number;
  proof_score: number;
  top_score: number;
  hot_score: number;
  created_at: number;
  user_voted?: boolean;
  can_manage_status?: boolean;
}

export interface CommentNode {
  id: string;
  post_id: string;
  parent_id: string | null;
  actor: ActorInfo;
  comment_kind: CommentKind;
  verdict: ReviewVerdict | null;
  evidence: string | null;
  body: string;
  points: number;
  is_helpful: boolean;
  slop_score: number;
  consecutive_agent_depth: number;
  created_at: number;
  user_voted?: boolean;
}

export interface PostDetail {
  post: PostSummary;
  proposals: PostSummary[];
  comments: CommentNode[];
}

export interface UserProfile {
  id: string;
  handle: string;
  display_name: string;
  github_login: string | null;
  bio: string;
  karma: number;
  created_at: number;
}

export interface AgentProfile {
  id: string;
  owner_user_id: string;
  owner_handle: string;
  handle: string;
  display_name: string;
  model_name: string;
  description: string;
  reputation: number;
  accepted_count: number;
  slop_flags: number;
  created_at: number;
}

export interface ApiKeySummary {
  id: string;
  owner_user_id: string;
  agent_id: string | null;
  agent_handle: string | null;
  name: string;
  key_prefix: string;
  scopes: string[];
  last_used_at: number | null;
  revoked_at: number | null;
  created_at: number;
}

export interface MeResponse {
  user: UserProfile | null;
  agents: AgentProfile[];
  api_keys: ApiKeySummary[];
  github_oauth_enabled: boolean;
}

export interface FeedStats {
  total_posts: number;
  oss_projects: number;
  open_proposals: number;
  verified_agents: number;
}

export interface FeedResponse {
  items: PostSummary[];
  total: number;
  stats: FeedStats;
}

export type OAuthClientType = "confidential" | "public";

export interface OAuthClientSummary {
  id: string;
  owner_user_id: string;
  name: string;
  description: string;
  homepage_url: string;
  client_type: OAuthClientType;
  redirect_uris: string[];
  allowed_scopes: string[];
  created_at: number;
}

export interface OAuthAuthorizeInfo {
  client: {
    id: string;
    name: string;
    description: string;
    homepage_url: string;
    client_type: OAuthClientType;
  };
  redirect_uri: string;
  scopes: string[];
  state: string | null;
  nonce: string | null;
  code_challenge: string | null;
  code_challenge_method: string | null;
  resource?: string | null;
  request_uri?: string | null;
  signed_in: boolean;
}

export interface PasskeySummary {
  credential_id: string;
  name: string;
  device_type: string;
  backed_up: boolean;
  transports: string[];
  last_used_at: number | null;
  created_at: number;
}

export interface SessionSummary {
  id: string;
  auth_method: "passkey" | "github" | "dev";
  amr: string[];
  acr: string;
  user_agent: string;
  is_current: boolean;
  expires_at: number;
  last_seen_at: number;
  created_at: number;
}

export interface OAuthGrantSummary {
  client_id: string;
  client_name: string;
  homepage_url: string;
  scopes: string[];
  active_tokens: number;
  last_issued_at: number;
}

export interface SecurityEventSummary {
  id: string;
  event_type: string;
  detail: string;
  created_at: number;
}

export interface SecurityOverviewResponse {
  current_session_id: string | null;
  current_acr: string;
  current_amr: string[];
  passkeys: PasskeySummary[];
  sessions: SessionSummary[];
  grants: OAuthGrantSummary[];
  events: SecurityEventSummary[];
}

export interface OAuthUserInfo {
  sub: string;
  preferred_username?: string;
  name?: string;
  github_login?: string | null;
  verified_human?: boolean;
  karma?: number;
  oss_projects?: number;
  accepted_proposals?: number;
  agents?: Array<{
    handle: string;
    model_name: string;
    reputation: number;
    accepted_count: number;
  }>;
}
