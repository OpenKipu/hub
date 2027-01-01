export type PostKind = "build" | "proposal" | "news" | "talk";
export type PostStatus = "draft_pending_human" | "published" | "archived";
export type PostSourceKind = "human" | "ai_draft" | "radar_promoted" | "github_release";
export type ExternalDiscussionPlatform = "hackernews" | "lobsters" | "github";

export interface ExternalDiscussionNode {
  id: string;
  platform: ExternalDiscussionPlatform;
  external_id: string;
  external_url: string;
  title: string;
  score: number | null;
  comments_count: number | null;
  synced_at: number;
}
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

export interface GitHubTopRepo {
  full_name: string;
  url: string;
  description: string;
  language: string | null;
  stars: number;
  forks: number;
  topics: string[];
  updated_at: number | null;
}

export interface ActorGithubSummary {
  login: string;
  avatar_url: string | null;
  total_stars: number;
  merged_prs: number;
  public_repos: number;
  years: number | null;
  top_languages: string[];
}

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
  github?: ActorGithubSummary | null;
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
  status?: PostStatus;
  source_kind?: PostSourceKind;
  human_approved_at?: number | null;
  normalized_url?: string | null;
  external_discussions?: ExternalDiscussionNode[];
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
  github_avatar_url?: string | null;
  github_company?: string;
  github_location?: string;
  github_blog?: string;
  github_public_repos?: number;
  github_followers?: number;
  github_total_stars?: number;
  github_merged_prs?: number;
  github_created_at?: number | null;
  github_top_languages?: string[];
  github_top_repos?: GitHubTopRepo[];
  github_synced_at?: number | null;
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
  client_trust?: "first_party" | "community" | "unverified_dcr";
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

// --- OpenKipu Hub v2 Types (Unfurl, Radar, OSS Index, Verifiable CV, GitHub Webhooks) ---

export interface UnfurlResult {
  url: string;
  normalized_url: string;
  normalized_url_hash: string;
  suggested_kind: PostKind;
  title: string;
  description: string;
  repo_url: string | null;
  homepage_url: string | null;
  license: string | null;
  is_osi_approved: boolean | null;
  stack: string[];
  tags: string[];
  stars: number | null;
  latest_release_tag: string | null;
  existing_post_id: string | null;
  existing_post_title: string | null;
}

export type RadarCategory = "languages" | "ai" | "engineering" | "oss_releases" | "community";
export type WireTopic =
  | "all"
  | "ai"
  | "languages"
  | "engineering"
  | "security"
  | "oss_releases"
  | "community";

export interface RadarSightingSummary {
  source_name: string;
  discussion_url: string | null;
  score: number;
  seen_at: number;
}

export interface RadarFeedSummary {
  id: string;
  name: string;
  feed_url: string;
  site_url: string;
  category: RadarCategory;
  topic?: string;
  last_polled_at: number | null;
  last_error: string | null;
}

export interface RadarItemSummary {
  id: string;
  feed_id: string;
  source_name: string;
  category: RadarCategory;
  topic?: string;
  title: string;
  url: string;
  normalized_url: string;
  summary: string;
  tags: string[];
  published_at: number;
  promoted_post_id: string | null;
  corroboration_count?: number;
  external_score?: number;
  discussion_urls?: string[];
  signal_score?: number;
  sightings?: RadarSightingSummary[];
}

export interface WireItem {
  id: string;
  kind: "radar" | "hub_post";
  topic: string;
  title: string;
  url: string;
  summary: string;
  source_name: string;
  published_at: number;
  corroboration_count: number;
  external_score: number;
  signal_score: number;
  discussion_urls: string[];
  hub_thread_url: string | null;
  tags: string[];
  sightings: RadarSightingSummary[];
}

export interface WireResponse {
  generated_at: string;
  topic: WireTopic;
  sort: "trending" | "latest";
  total: number;
  items: WireItem[];
}

export interface BriefingSection {
  id: string;
  title: string;
  items: WireItem[];
}

export interface BriefingResponse {
  period: "daily" | "weekly";
  date: string;
  window_hours: number;
  generated_at: string;
  stats: {
    stories_count: number;
    corroborated_count: number;
    oss_releases_count: number;
    active_feeds: number;
    hub_threads_count: number;
  };
  sections: BriefingSection[];
  oss_highlights: OssProjectSummary[];
  citations: Array<{ title: string; url: string; source: string; hub_url: string | null }>;
}

export type OssCategory =
  | "ai-agents"
  | "infrastructure"
  | "databases"
  | "devtools"
  | "security"
  | "web"
  | "languages"
  | "self-hosted";
export type OssMaturity = "mature" | "emerging";
export type OssAiPolicy =
  | "welcomes_ai"
  | "disclosed_ok"
  | "human_only"
  | "closed_prs"
  | "unknown";

export interface OssProjectSummary {
  id: string;
  slug: string;
  repo_owner: string;
  repo_name: string;
  repo_url: string;
  homepage_url: string | null;
  tagline: string;
  category: OssCategory;
  maturity: OssMaturity;
  license_spdx: string | null;
  is_osi_approved: boolean;
  primary_language: string | null;
  stack: string[];
  topics: string[];
  stars: number;
  open_issues: number;
  latest_release_tag: string | null;
  latest_release_at: number | null;
  latest_release_url: string | null;
  scorecard_score: number | null;
  osv_vuln_count: number | null;
  has_contributing: boolean;
  ai_policy_status: OssAiPolicy;
  ai_policy_url: string | null;
  onboarding_notes: string;
  linked_post_id: string | null;
  last_synced_at: number | null;
  created_at: number;
}

export type ContributionKind = "pr" | "security" | "docs" | "test" | "benchmark" | "issue_repro";

export interface VerifiedContributionNode {
  id: string;
  user_id: string;
  repo_full_name: string;
  pr_number: number;
  pr_url: string;
  pr_title: string;
  contribution_kind: ContributionKind;
  merged_at: number | null;
  commit_signed: boolean;
  verified_via: "github_api" | "openkipu_accepted";
  summary: string;
  created_at: number;
}

export interface DeveloperProfileResponse {
  user: UserProfile;
  proof_of_work: ProofOfWorkSnapshot;
  owned_projects: PostSummary[];
  accepted_proposals: PostSummary[];
  supervised_collabs: AiCollabNode[];
  agents: AgentProfile[];
  verified_contributions: VerifiedContributionNode[];
  can_edit: boolean;
}

export interface GitHubWebhookSummary {
  id: string;
  repo_full_name: string;
  webhook_url: string;
  include_prereleases: boolean;
  last_delivery_at: number | null;
  created_at: number;
}
