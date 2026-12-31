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
export type AiCollabRole = "research" | "benchmark" | "code" | "audit" | "draft";
export type AiCollabType = "audit" | "patch" | "benchmark" | "test" | "docs" | "repro";
export type AiCollabStatus = "submitted" | "endorsed" | "shipped" | "dismissed";

export interface CommentAiCollab {
  agent_id: string | null;
  agent_handle: string | null;
  model: string | null;
  role: AiCollabRole | null;
  note: string | null;
}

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
  ai_collab?: CommentAiCollab | null;
}

export interface AiCollabNode {
  id: string;
  post_id: string;
  actor: ActorInfo;
  collab_type: AiCollabType;
  verdict: ReviewVerdict | null;
  summary: string;
  evidence: string;
  artifact_url: string | null;
  status: AiCollabStatus;
  endorsed_by_user_id: string | null;
  endorsed_count: number;
  created_at: number;
}

export interface PostDetail {
  post: PostSummary;
  proposals: PostSummary[];
  comments: CommentNode[];
  collabs: AiCollabNode[];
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
  dev_login_enabled: boolean;
  has_password?: boolean;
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
  auth_method: "passkey" | "password" | "github" | "dev";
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

export type WorkSide = "hiring" | "for_hire";
export type WorkType = "full_time" | "contract" | "bounty" | "ai_eval";
export type WorkAiPolicy = "ai_native" | "ai_assisted_ok" | "human_only_review";
export type WorkVisibility = "private" | "public";
export type WorkListingStatus = "open" | "paused" | "closed";
export type WorkResponseStatus =
  | "draft_pending_human"
  | "submitted"
  | "shortlisted"
  | "accepted"
  | "archived"
  | "withdrawn";

export interface ProofOfWorkSnapshot {
  passkey_verified: boolean;
  karma: number;
  oss_projects: number;
  accepted_proposals: number;
  agents_count: number;
}

export interface WorkListingSummary {
  id: string;
  side: WorkSide;
  work_type: WorkType;
  title: string;
  org_name: string;
  location: string;
  comp_range: string;
  stack: string[];
  ai_policy: WorkAiPolicy;
  responses_visibility: WorkVisibility;
  repo_url: string | null;
  body: string;
  status: WorkListingStatus;
  actor: ActorInfo;
  ai_collab_model: string | null;
  ai_collab_note: string | null;
  proof_of_work: ProofOfWorkSnapshot;
  response_count: number;
  created_at: number;
  expires_at: number | null;
  can_manage?: boolean;
}

export interface WorkResponseNode {
  id: string;
  listing_id: string;
  listing_title?: string;
  listing_side?: WorkSide;
  actor: ActorInfo;
  status: WorkResponseStatus;
  fit_summary: string;
  proof_links: string[];
  ai_assisted: boolean;
  ai_collab_model: string | null;
  ai_collab_note: string | null;
  reviewer_note: string | null;
  proof_of_work: ProofOfWorkSnapshot;
  created_at: number;
  updated_at: number;
  can_review?: boolean;
  can_submit_draft?: boolean;
  can_withdraw?: boolean;
}

export interface WorkListingDetail {
  listing: WorkListingSummary;
  responses: WorkResponseNode[];
}

export interface WorkInboxResponse {
  my_listings: WorkListingSummary[];
  incoming_responses: WorkResponseNode[];
  my_responses: WorkResponseNode[];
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
