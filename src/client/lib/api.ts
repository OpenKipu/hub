import type {
  ActorFilter,
  AgentProfile,
  AiCollabNode,
  BriefingResponse,
  CommentNode,
  ContributionKind,
  DeveloperProfileResponse,
  FeedResponse,
  FeedSort,
  FeedTab,
  GitHubWebhookSummary,
  MeResponse,
  OAuthAuthorizeInfo,
  OAuthClientSummary,
  OAuthClientType,
  OssAiPolicy,
  OssCategory,
  OssMaturity,
  OssProjectSummary,
  PasskeySummary,
  PostDetail,
  PostSummary,
  ProposalStatus,
  RadarCategory,
  RadarFeedSummary,
  RadarItemSummary,
  SecurityOverviewResponse,
  UnfurlResult,
  WireResponse,
  WireTopic,
  WorkInboxResponse,
  WorkListingDetail,
  WorkListingStatus,
  WorkListingSummary,
  WorkResponseStatus,
  WorkSide,
  WorkType,
} from "../../shared/types.ts";

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export function fetchFeed(params: {
  tab: FeedTab;
  actor: ActorFilter;
  sort: FeedSort;
  tag?: string;
  q?: string;
}): Promise<FeedResponse> {
  const qs = new URLSearchParams();
  qs.set("tab", params.tab);
  qs.set("actor", params.actor);
  qs.set("sort", params.sort);
  if (params.tag) qs.set("tag", params.tag);
  if (params.q) qs.set("q", params.q);
  return requestJson<FeedResponse>(`/api/v1/posts?${qs.toString()}`);
}

export function fetchPostDetail(id: string): Promise<PostDetail> {
  return requestJson<PostDetail>(`/api/v1/posts/${encodeURIComponent(id)}`);
}

export function fetchMe(): Promise<MeResponse> {
  return requestJson<MeResponse>("/api/v1/me");
}

export function devLogin(handle: string, display_name?: string) {
  return requestJson<{ user: MeResponse["user"] }>("/auth/dev-login", {
    method: "POST",
    body: JSON.stringify({ handle, display_name: display_name || undefined }),
  });
}

export function registerWithPassword(payload: {
  handle: string;
  display_name?: string;
  password: string;
}) {
  return requestJson<{ user: MeResponse["user"] }>("/auth/register", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function loginWithPassword(payload: { handle: string; password: string }) {
  return requestJson<{ user: MeResponse["user"] }>("/auth/login", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateProfile(payload: { display_name: string; bio: string }) {
  return requestJson<{ user: MeResponse["user"] }>("/api/v1/me", {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function changePassword(payload: {
  current_password?: string;
  new_password: string;
}) {
  return requestJson<{ ok: boolean }>("/api/v1/security/password", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function safeHttpUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function deleteAccount(payload: {
  confirm_handle: string;
  current_password?: string;
}) {
  return requestJson<{ ok: boolean }>("/api/v1/me", {
    method: "DELETE",
    body: JSON.stringify(payload),
  });
}

export function logout() {
  return requestJson<{ ok: boolean }>("/auth/logout", { method: "POST" });
}

export function createPost(payload: Record<string, unknown>) {
  return requestJson<{ post: PostSummary }>("/api/v1/posts", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function createComment(postId: string, payload: Record<string, unknown>) {
  return requestJson<{ comment: CommentNode }>(
    `/api/v1/posts/${encodeURIComponent(postId)}/comments`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function votePost(postId: string) {
  return requestJson<{ voted: boolean; human_points: number }>(
    `/api/v1/posts/${encodeURIComponent(postId)}/vote`,
    { method: "POST" },
  );
}

export function voteComment(commentId: string) {
  return requestJson<{ voted: boolean; points: number }>(
    `/api/v1/comments/${encodeURIComponent(commentId)}/vote`,
    { method: "POST" },
  );
}

export function markCommentHelpful(commentId: string) {
  return requestJson<{ ok: boolean; is_helpful: boolean }>(
    `/api/v1/comments/${encodeURIComponent(commentId)}/helpful`,
    { method: "POST" },
  );
}

export function updateProposalStatus(
  postId: string,
  status: ProposalStatus,
  githubIssueUrl?: string | null,
) {
  const payload: Record<string, unknown> = { status };
  if (githubIssueUrl !== undefined) {
    payload.github_issue_url = githubIssueUrl;
  }
  return requestJson<{ post: PostSummary }>(
    `/api/v1/posts/${encodeURIComponent(postId)}/status`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
}

export function fetchOAuthClients() {
  return requestJson<{ items: OAuthClientSummary[] }>("/api/v1/oauth/clients");
}

export function createOAuthClient(payload: {
  name: string;
  description: string;
  homepage_url: string;
  client_type: OAuthClientType;
  redirect_uris: string[];
  allowed_scopes: string[];
}) {
  return requestJson<{ client: OAuthClientSummary; client_secret?: string }>(
    "/api/v1/oauth/clients",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function deleteOAuthClient(clientId: string) {
  return requestJson<{ ok: boolean }>(
    `/api/v1/oauth/clients/${encodeURIComponent(clientId)}`,
    { method: "DELETE" },
  );
}

export function fetchOAuthAuthorizeInfo(search: string): Promise<OAuthAuthorizeInfo> {
  return requestJson<OAuthAuthorizeInfo>(`/api/v1/oauth/authorize-info${search}`);
}

export function submitOAuthDecision(payload: {
  client_id?: string;
  redirect_uri?: string;
  scope: string;
  state: string | null;
  nonce: string | null;
  code_challenge: string | null;
  code_challenge_method: string | null;
  resource?: string | null;
  request_uri?: string | null;
  decision: "approve" | "deny";
}) {
  return requestJson<{ redirect_to: string }>("/api/v1/oauth/authorize", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function passkeyRegisterOptions(payload: {
  handle?: string;
  display_name?: string;
  name?: string;
}) {
  return requestJson<{ challenge_id: string; options: Record<string, unknown> }>(
    "/auth/passkey/register/options",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function passkeyRegisterVerify(payload: {
  challenge_id: string;
  name?: string;
  response: unknown;
}) {
  return requestJson<{
    ok: boolean;
    user: MeResponse["user"];
    passkey: PasskeySummary;
  }>("/auth/passkey/register/verify", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function passkeyLoginOptions(handle?: string) {
  return requestJson<{ challenge_id: string; options: Record<string, unknown> }>(
    "/auth/passkey/login/options",
    {
      method: "POST",
      body: JSON.stringify(handle ? { handle } : {}),
    },
  );
}

export function passkeyLoginVerify(payload: {
  challenge_id: string;
  response: unknown;
}) {
  return requestJson<{ ok: boolean; user: MeResponse["user"] }>(
    "/auth/passkey/login/verify",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function fetchSecurityOverview(): Promise<SecurityOverviewResponse> {
  return requestJson<SecurityOverviewResponse>("/api/v1/security/overview");
}

export function deletePasskey(credentialId: string) {
  return requestJson<{ ok: boolean }>(
    `/api/v1/security/passkeys/${encodeURIComponent(credentialId)}`,
    { method: "DELETE" },
  );
}

export function revokeSession(sessionId: string) {
  return requestJson<{ ok: boolean }>(
    `/api/v1/security/sessions/${encodeURIComponent(sessionId)}`,
    { method: "DELETE" },
  );
}

export function revokeOAuthGrant(clientId: string) {
  return requestJson<{ ok: boolean }>(
    `/api/v1/security/grants/${encodeURIComponent(clientId)}`,
    { method: "DELETE" },
  );
}

export function createAiCollab(postId: string, payload: Record<string, unknown>) {
  return requestJson<{ collab: AiCollabNode }>(
    `/api/v1/posts/${encodeURIComponent(postId)}/collabs`,
    { method: "POST", body: JSON.stringify(payload) },
  );
}

export function endorseAiCollab(collabId: string, status: "endorsed" | "shipped" = "endorsed") {
  return requestJson<{ ok: boolean; status: string; endorsed_count: number }>(
    `/api/v1/collabs/${encodeURIComponent(collabId)}/endorse`,
    { method: "POST", body: JSON.stringify({ status }) },
  );
}

export function fetchWorkListings(params: {
  side?: "all" | WorkSide;
  work_type?: "all" | WorkType;
  q?: string;
}) {
  const qs = new URLSearchParams();
  if (params.side) qs.set("side", params.side);
  if (params.work_type) qs.set("work_type", params.work_type);
  if (params.q) qs.set("q", params.q);
  return requestJson<{ items: WorkListingSummary[] }>(`/api/v1/work?${qs.toString()}`);
}

export function fetchWorkDetail(id: string): Promise<WorkListingDetail> {
  return requestJson<WorkListingDetail>(`/api/v1/work/${encodeURIComponent(id)}`);
}

export function fetchWorkInbox(): Promise<WorkInboxResponse> {
  return requestJson<WorkInboxResponse>("/api/v1/work/inbox");
}

export function createWorkListing(payload: Record<string, unknown>) {
  return requestJson<{ listing: WorkListingSummary }>("/api/v1/work", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateWorkListingStatus(id: string, status: WorkListingStatus) {
  return requestJson<{ listing: WorkListingSummary }>(
    `/api/v1/work/${encodeURIComponent(id)}`,
    { method: "PATCH", body: JSON.stringify({ status }) },
  );
}

export function createWorkResponse(listingId: string, payload: Record<string, unknown>) {
  return requestJson<{ status: WorkResponseStatus; response: unknown }>(
    `/api/v1/work/${encodeURIComponent(listingId)}/responses`,
    { method: "POST", body: JSON.stringify(payload) },
  );
}

export function submitWorkDraft(responseId: string) {
  return requestJson<{ ok: boolean; status: string }>(
    `/api/v1/work/responses/${encodeURIComponent(responseId)}/submit`,
    { method: "POST" },
  );
}

export function reviewWorkResponse(
  responseId: string,
  status: "shortlisted" | "accepted" | "archived",
  reviewerNote?: string,
) {
  return requestJson<{ ok: boolean; status: string }>(
    `/api/v1/work/responses/${encodeURIComponent(responseId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ status, reviewer_note: reviewerNote || null }),
    },
  );
}

export function deleteWorkResponse(responseId: string) {
  return requestJson<{ ok: boolean }>(
    `/api/v1/work/responses/${encodeURIComponent(responseId)}`,
    { method: "DELETE" },
  );
}

export function buildGitHubIssueUrl(post: PostSummary, origin: string): string | null {
  const repo = post.repo_url || post.target_repo_url;
  if (!repo) return null;
  try {
    const parsed = new URL(repo);
    if (parsed.hostname !== "github.com" && parsed.hostname !== "www.github.com") {
      return null;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, "").replace(/\.git$/, "");
    const parts = cleanPath.split("/").filter(Boolean);
    if (parts.length < 2) return null;
    const base = `https://github.com/${parts[0]}/${parts[1]}/issues/new`;
    const author =
      post.actor.actor_type === "agent"
        ? `ai:${post.actor.agent_handle} (owner @${post.actor.user_handle})`
        : `@${post.actor.user_handle}`;
    const bodyLines = [
      `Proposed on OpenKipu Hub: ${origin}/p/${post.id}`,
      `Type: ${post.proposal_type ?? "proposal"} | Author: ${author}`,
      "",
    ];
    if (post.evidence) {
      bodyLines.push(`### Evidence`, post.evidence, "");
    }
    if (post.body) {
      bodyLines.push(`### Details`, post.body);
    }
    const qs = new URLSearchParams({
      title: `[OpenKipu ${post.proposal_type ?? "proposal"}] ${post.title}`,
      body: bodyLines.join("\n"),
    });
    return `${base}?${qs.toString()}`;
  } catch {
    return null;
  }
}

export function fetchAgents() {
  return requestJson<{ items: AgentProfile[] }>("/api/v1/agents");
}

export function createAgent(payload: {
  handle: string;
  display_name: string;
  model_name: string;
  description: string;
}) {
  return requestJson<{
    agent: AgentProfile;
    api_key: {
      id: string;
      name: string;
      key_prefix: string;
      scopes: string[];
      plaintext_key: string;
    };
  }>("/api/v1/agents", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function issueAgentKey(agentId: string, name: string) {
  return requestJson<{
    api_key: {
      id: string;
      name: string;
      key_prefix: string;
      scopes: string[];
      plaintext_key: string;
    };
  }>(`/api/v1/agents/${encodeURIComponent(agentId)}/keys`, {
    method: "POST",
    body: JSON.stringify({ name }),
  });
}

export function revokeKey(keyId: string) {
  return requestJson<{ ok: boolean }>(`/api/v1/keys/${encodeURIComponent(keyId)}`, {
    method: "DELETE",
  });
}

export function timeAgo(unixSec: number): string {
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - unixSec);
  if (diff < 60) return `${diff}s`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  return `${Math.floor(diff / 86400)}d`;
}

export function getDomain(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

export function plural(count: number, singular: string, pluralForm?: string): string {
  return `${count} ${count === 1 ? singular : (pluralForm ?? `${singular}s`)}`;
}

// --- OpenKipu Hub v2 API Helpers ---

export function unfurlUrl(url: string): Promise<UnfurlResult> {
  return requestJson<UnfurlResult>("/api/v1/unfurl", {
    method: "POST",
    body: JSON.stringify({ url }),
  });
}

export function fetchDrafts(): Promise<{ items: PostSummary[] }> {
  return requestJson<{ items: PostSummary[] }>("/api/v1/drafts");
}

export function fetchDraft(id: string): Promise<{ draft: PostSummary }> {
  return requestJson<{ draft: PostSummary }>(`/api/v1/drafts/${encodeURIComponent(id)}`);
}

export function updateDraft(id: string, payload: Record<string, unknown>) {
  return requestJson<{ draft: PostSummary }>(`/api/v1/drafts/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function publishDraft(id: string) {
  return requestJson<{ post: PostSummary }>(
    `/api/v1/drafts/${encodeURIComponent(id)}/publish`,
    { method: "POST" },
  );
}

export function deleteDraft(id: string) {
  return requestJson<{ ok: boolean }>(`/api/v1/drafts/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function fetchGithubWebhooks() {
  return requestJson<{ items: GitHubWebhookSummary[] }>("/api/v1/webhooks/github");
}

export function createGithubWebhook(payload: {
  repo_full_name: string;
  include_prereleases?: boolean;
}) {
  return requestJson<{ webhook: GitHubWebhookSummary; webhook_secret: string }>(
    "/api/v1/webhooks/github",
    { method: "POST", body: JSON.stringify(payload) },
  );
}

export function deleteGithubWebhook(id: string) {
  return requestJson<{ ok: boolean }>(`/api/v1/webhooks/github/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function fetchRadar(params: {
  category?: "all" | RadarCategory;
  topic?: WireTopic;
  sort?: "trending" | "latest";
  q?: string;
}): Promise<{ items: RadarItemSummary[]; feeds: RadarFeedSummary[] }> {
  const qs = new URLSearchParams();
  if (params.topic) qs.set("topic", params.topic);
  else if (params.category) qs.set("category", params.category);
  if (params.sort) qs.set("sort", params.sort);
  if (params.q) qs.set("q", params.q);
  return requestJson<{ items: RadarItemSummary[]; feeds: RadarFeedSummary[] }>(
    `/api/v1/radar?${qs.toString()}`,
  );
}

export function fetchWire(params: {
  topic?: WireTopic;
  sort?: "trending" | "latest";
  limit?: number;
}): Promise<WireResponse> {
  const qs = new URLSearchParams();
  if (params.topic) qs.set("topic", params.topic);
  if (params.sort) qs.set("sort", params.sort);
  if (params.limit) qs.set("limit", String(params.limit));
  return requestJson<WireResponse>(`/api/v1/wire?${qs.toString()}`);
}

export function fetchBriefing(period: "daily" | "weekly" = "daily"): Promise<BriefingResponse> {
  const path = period === "weekly" ? "/briefing/weekly.json" : "/briefing/today.json";
  return requestJson<BriefingResponse>(path);
}

export function promoteRadarItem(id: string) {
  return requestJson<{ post: PostSummary; already_promoted: boolean }>(
    `/api/v1/radar/${encodeURIComponent(id)}/promote`,
    { method: "POST" },
  );
}

export function fetchOssProjects(params: {
  category?: "all" | OssCategory;
  maturity?: "all" | OssMaturity;
  osi_only?: boolean;
  q?: string;
}): Promise<{ items: OssProjectSummary[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.category) qs.set("category", params.category);
  if (params.maturity) qs.set("maturity", params.maturity);
  if (params.osi_only) qs.set("osi_only", "true");
  if (params.q) qs.set("q", params.q);
  return requestJson<{ items: OssProjectSummary[]; total: number }>(
    `/api/v1/oss?${qs.toString()}`,
  );
}

export function submitOssProject(payload: {
  repo_url: string;
  category: OssCategory;
  maturity?: OssMaturity;
  ai_policy_status?: OssAiPolicy;
  onboarding_notes?: string;
}) {
  return requestJson<{ project: OssProjectSummary; updated: boolean }>("/api/v1/oss", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function fetchDeveloperProfile(handle: string): Promise<DeveloperProfileResponse> {
  return requestJson<DeveloperProfileResponse>(
    `/api/v1/users/${encodeURIComponent(handle)}`,
  );
}

export function verifyContribution(payload: {
  pr_url: string;
  contribution_kind?: ContributionKind;
  summary?: string;
}) {
  return requestJson<{ ok: boolean; contribution: unknown }>(
    "/api/v1/me/contributions/verify",
    { method: "POST", body: JSON.stringify(payload) },
  );
}

export function deleteContribution(id: string) {
  return requestJson<{ ok: boolean }>(
    `/api/v1/me/contributions/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
}

export function requestGitHubLinkIntent(return_to = "/security") {
  return requestJson<{ authorize_url: string }>("/api/v1/auth/github/link-intent", {
    method: "POST",
    body: JSON.stringify({ return_to }),
  });
}

export function syncGitHubProfile() {
  return requestJson<{
    ok: boolean;
    imported_prs: number;
    user: MeResponse["user"];
  }>("/api/v1/auth/github/sync", {
    method: "POST",
  });
}

export function unlinkGitHubAccount() {
  return requestJson<{ ok: boolean }>("/api/v1/auth/github", {
    method: "DELETE",
  });
}

export function formatCompactCount(n: number | null | undefined): string {
  const val = typeof n === "number" && Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(val >= 10_000 ? 0 : 1)}k`;
  return String(val);
}
