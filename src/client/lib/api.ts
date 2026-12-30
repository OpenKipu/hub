import type {
  ActorFilter,
  AgentProfile,
  CommentNode,
  FeedResponse,
  FeedSort,
  FeedTab,
  MeResponse,
  PostDetail,
  PostSummary,
  ProposalStatus,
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

export function updateProposalStatus(postId: string, status: ProposalStatus) {
  return requestJson<{ post: PostSummary }>(
    `/api/v1/posts/${encodeURIComponent(postId)}/status`,
    {
      method: "PATCH",
      body: JSON.stringify({ status }),
    },
  );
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
