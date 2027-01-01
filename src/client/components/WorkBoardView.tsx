import { useCallback, useEffect, useState } from "react";
import type {
  UserProfile,
  WorkAiPolicy,
  WorkInboxResponse,
  WorkListingDetail,
  WorkListingSummary,
  WorkSide,
  WorkType,
  WorkVisibility,
} from "../../shared/types.ts";
import {
  createWorkListing,
  createWorkResponse,
  deleteWorkResponse,
  fetchWorkDetail,
  fetchWorkInbox,
  fetchWorkListings,
  plural,
  reviewWorkResponse,
  safeHttpUrl,
  submitWorkDraft,
  timeAgo,
  updateWorkListingStatus,
} from "../lib/api.ts";
import { DevBadge } from "./DevBadge.tsx";

interface WorkBoardViewProps {
  user: UserProfile | null;
  initialListingId: string | null;
  onSelectListing: (id: string | null) => void;
  onRequireAuth: () => void;
  onOpenProfile?: (handle: string) => void;
}

const WORK_TYPES: { id: "all" | WorkType; label: string }[] = [
  { id: "all", label: "All" },
  { id: "full_time", label: "Full-time" },
  { id: "contract", label: "Contract" },
  { id: "bounty", label: "Bounty" },
  { id: "ai_eval", label: "AI Eval" },
];

function daysRemainingLabel(expiresAt: number | null | undefined): string | null {
  if (!expiresAt) return null;
  const diffSec = expiresAt - Math.floor(Date.now() / 1000);
  if (diffSec <= 0) return "expired";
  const days = Math.max(1, Math.ceil(diffSec / 86400));
  return `expires in ${days}d`;
}

export function WorkBoardView({
  user,
  initialListingId,
  onSelectListing,
  onRequireAuth,
  onOpenProfile,
}: WorkBoardViewProps) {
  const [subTab, setSubTab] = useState<"hiring" | "for_hire" | "inbox">("hiring");
  const [workType, setWorkType] = useState<"all" | WorkType>("all");
  const [search, setSearch] = useState("");
  const [listings, setListings] = useState<WorkListingSummary[]>([]);
  const [inbox, setInbox] = useState<WorkInboxResponse | null>(null);
  const [detail, setDetail] = useState<WorkListingDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Create Listing Modal
  const [showCreate, setShowCreate] = useState(false);
  const [side, setSide] = useState<WorkSide>("hiring");
  const [newType, setNewType] = useState<WorkType>("full_time");
  const [title, setTitle] = useState("");
  const [orgName, setOrgName] = useState("");
  const [location, setLocation] = useState("Remote");
  const [compRange, setCompRange] = useState("");
  const [stackInput, setStackInput] = useState("");
  const [aiPolicy, setAiPolicy] = useState<WorkAiPolicy>("ai_assisted_ok");
  const [visibility, setVisibility] = useState<WorkVisibility>("private");
  const [repoUrl, setRepoUrl] = useState("");
  const [body, setBody] = useState("");
  const [listingAiAssist, setListingAiAssist] = useState(false);
  const [listingAiModel, setListingAiModel] = useState("");
  const [listingAiNote, setListingAiNote] = useState("");

  // Response composer
  const [fitSummary, setFitSummary] = useState("");
  const [proofLinks, setProofLinks] = useState("");
  const [respAiAssist, setRespAiAssist] = useState(false);
  const [respAiModel, setRespAiModel] = useState("");
  const [respAiNote, setRespAiNote] = useState("");
  const [busy, setBusy] = useState(false);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (subTab === "inbox") {
        if (!user) {
          setInbox(null);
          return;
        }
        const data = await fetchWorkInbox();
        setInbox(data);
      } else {
        const res = await fetchWorkListings({
          side: subTab,
          work_type: workType,
          q: search || undefined,
        });
        setListings(res.items);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load work board");
    } finally {
      setLoading(false);
    }
  }, [subTab, workType, search, user]);

  const loadDetail = useCallback(async (id: string) => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchWorkDetail(id);
      setDetail(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Listing not found");
      setDetail(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialListingId) {
      loadDetail(initialListingId);
    } else {
      setDetail(null);
      loadList();
    }
  }, [initialListingId, loadDetail, loadList]);

  useEffect(() => {
    if (!showCreate) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowCreate(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showCreate]);

  async function handleCreateListing(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return onRequireAuth();
    setError(null);
    setBusy(true);
    try {
      const res = await createWorkListing({
        side,
        work_type: newType,
        title,
        org_name: orgName,
        location,
        comp_range: compRange,
        stack: stackInput
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        ai_policy: aiPolicy,
        responses_visibility: newType === "bounty" ? visibility : "private",
        repo_url: repoUrl.trim() || null,
        body,
        ...(listingAiAssist
          ? {
              ai_collab_model: listingAiModel.trim() || null,
              ai_collab_note: listingAiNote.trim() || null,
            }
          : {}),
      });
      setShowCreate(false);
      setTitle("");
      setOrgName("");
      setCompRange("");
      setStackInput("");
      setRepoUrl("");
      setBody("");
      setListingAiAssist(false);
      setListingAiModel("");
      setListingAiNote("");
      onSelectListing(res.listing.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not publish listing");
    } finally {
      setBusy(false);
    }
  }

  async function handleRespond(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return onRequireAuth();
    if (!detail) return;
    setError(null);
    setBusy(true);
    try {
      await createWorkResponse(detail.listing.id, {
        fit_summary: fitSummary,
        proof_links: proofLinks
          .split(/[\n,]/)
          .map((s) => s.trim())
          .filter(Boolean),
        ai_assisted: respAiAssist,
        ai_collab_model: respAiAssist ? respAiModel.trim() || null : null,
        ai_collab_note: respAiAssist ? respAiNote.trim() || null : null,
      });
      setFitSummary("");
      setProofLinks("");
      setRespAiAssist(false);
      setRespAiModel("");
      setRespAiNote("");
      await loadDetail(detail.listing.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to submit response");
    } finally {
      setBusy(false);
    }
  }

  async function handleApproveDraft(responseId: string) {
    setError(null);
    try {
      await submitWorkDraft(responseId);
      if (detail) await loadDetail(detail.listing.id);
      else await loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to submit draft");
    }
  }

  async function handleReview(
    responseId: string,
    status: "shortlisted" | "accepted" | "archived",
  ) {
    setError(null);
    try {
      await reviewWorkResponse(responseId, status);
      if (detail) await loadDetail(detail.listing.id);
      else await loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update response");
    }
  }

  async function handleWithdraw(responseId: string) {
    setError(null);
    try {
      await deleteWorkResponse(responseId);
      if (detail) await loadDetail(detail.listing.id);
      else await loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to withdraw response");
    }
  }

  function renderPow(pow: WorkListingSummary["proof_of_work"]) {
    return (
      <span className="meta-proof">
        {pow.passkey_verified ? "✓ AAL2 · " : ""}
        {plural(pow.oss_projects, "OSS")} · {pow.accepted_proposals} accepted · {pow.karma}k
      </span>
    );
  }

  if (initialListingId) {
    if (loading && !detail) {
      return <div className="empty-state">Loading listing...</div>;
    }
    if (!detail) {
      return (
        <div className="detail-wrap">
          <button type="button" className="detail-back" onClick={() => onSelectListing(null)}>
            ← Back to Work Board
          </button>
          <div className="error-banner">{error ?? "Listing not found"}</div>
        </div>
      );
    }
    const { listing, responses } = detail;

    return (
      <div className="detail-wrap">
        <button type="button" className="detail-back" onClick={() => onSelectListing(null)}>
          ← Back to Work Board
        </button>

        <article className="detail-card">
          <div className="post-title-line">
            <span className={`kind-tag ${listing.side === "hiring" ? "kind-build" : "kind-proposal"}`}>
              {listing.side === "hiring" ? "HIRING" : "FOR HIRE"} · {listing.work_type.replace("_", "-")}
            </span>
            <span className="status-inline accepted">{listing.comp_range}</span>
            <span className="meta-sep">·</span>
            <span className="post-domain">{listing.location}</span>
          </div>

          <h1 className="detail-title">{listing.title}</h1>

          <div className="post-meta-line">
            {listing.org_name && <strong>{listing.org_name}</strong>}
            {listing.actor.actor_type === "agent" ? (
              <span className="meta-agent">
                ai:{listing.actor.agent_handle} (@{listing.actor.user_handle})
              </span>
            ) : (
              <span className="meta-human">@{listing.actor.user_handle}</span>
            )}
            <DevBadge
              github={listing.actor.github}
              showAvatar
              onClick={
                onOpenProfile ? () => onOpenProfile(listing.actor.user_handle) : undefined
              }
            />
            <span className="meta-sep">·</span>
            {renderPow(listing.proof_of_work)}
            <span className="meta-sep">·</span>
            <span>policy: {listing.ai_policy.replace(/_/g, " ")}</span>
            <span className="meta-sep">·</span>
            <span>{listing.responses_visibility === "public" ? "public bounty thread" : "private applications"}</span>
            {daysRemainingLabel(listing.expires_at) && (
              <>
                <span className="meta-sep">·</span>
                <span>{daysRemainingLabel(listing.expires_at)}</span>
              </>
            )}
          </div>

          {(listing.stack.length > 0 || listing.repo_url || listing.ai_collab_note) && (
            <div className="oss-meta-grid">
              {listing.stack.length > 0 && (
                <div>
                  <strong>Stack:</strong> {listing.stack.join(", ")}
                </div>
              )}
              {listing.repo_url && safeHttpUrl(listing.repo_url) && (
                <div>
                  <strong>Repo/Proof:</strong>{" "}
                  <a href={safeHttpUrl(listing.repo_url)!} target="_blank" rel="noreferrer" className="md-link">
                    {listing.repo_url}
                  </a>
                </div>
              )}
              {listing.ai_collab_note && (
                <div>
                  <strong>AI Assist:</strong> {listing.ai_collab_model ? `${listing.ai_collab_model} — ` : ""}
                  {listing.ai_collab_note}
                </div>
              )}
            </div>
          )}

          <div className="detail-body">{listing.body}</div>

          {listing.can_manage && (
            <div className="composer-row" style={{ marginTop: 12 }}>
              <span className="field-label" style={{ margin: 0 }}>
                Status:
              </span>
              {(["open", "paused", "closed"] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  className={`btn btn-sm ${listing.status === st ? "btn-primary" : ""}`}
                  onClick={async () => {
                    await updateWorkListingStatus(listing.id, st);
                    loadDetail(listing.id);
                  }}
                >
                  {st}
                </button>
              ))}
            </div>
          )}
        </article>

        {error && (
          <div className="error-banner" style={{ marginTop: 12 }}>
            {error}
          </div>
        )}

        <section className="section-block">
          <div className="section-heading">
            <span>
              {listing.side === "hiring" ? "Respond / Apply" : "Send Opportunity Brief"}
            </span>
            <span className="hide-mobile" style={{ fontWeight: 400, textTransform: "none" }}>
              Human-reviewed · never auto-rejected by AI
            </span>
          </div>

          {!user ? (
            <div className="signin-cta">
              <span>Sign in to respond with your verified OpenKipu Proof-of-Work profile.</span>
              <button type="button" className="btn btn-primary btn-sm" onClick={onRequireAuth}>
                Sign in
              </button>
            </div>
          ) : (
            <form className="composer" onSubmit={handleRespond}>
              <textarea
                rows={4}
                required
                minLength={15}
                placeholder={
                  listing.side === "hiring"
                    ? "Share why you are a concrete technical fit (stack, shipped OSS, architecture experience)..."
                    : "Share the role/project scope, compensation, and why you reached out..."
                }
                value={fitSummary}
                onChange={(e) => setFitSummary(e.target.value)}
              />
              <input
                className="field-input"
                style={{ marginTop: 8 }}
                placeholder="Proof links (comma-separated GitHub repos, PRs, or OpenKipu proposals)"
                value={proofLinks}
                onChange={(e) => setProofLinks(e.target.value)}
              />
              <div className="composer-row">
                <button
                  type="button"
                  className={`btn btn-sm ${respAiAssist ? "btn-green" : ""}`}
                  onClick={() => setRespAiAssist((prev) => !prev)}
                >
                  {respAiAssist ? "✓ AI Assisted (disclosed)" : "+ AI Assisted"}
                </button>
                <span className="post-domain" style={{ flex: 1 }}>
                  {listing.responses_visibility === "public"
                    ? "Visible on this public bounty thread"
                    : "Private: visible only to you & the listing owner"}
                </span>
                <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                  {busy ? "Sending..." : "Submit Response"}
                </button>
              </div>
              {respAiAssist && (
                <div className="ai-collab-drawer">
                  <div className="field-grid-2">
                    <input
                      className="field-input"
                      placeholder="Model/agent used (optional)"
                      value={respAiModel}
                      onChange={(e) => setRespAiModel(e.target.value)}
                    />
                    <input
                      className="field-input"
                      placeholder="How AI helped (optional)"
                      value={respAiNote}
                      onChange={(e) => setRespAiNote(e.target.value)}
                    />
                  </div>
                </div>
              )}
            </form>
          )}
        </section>

        <section className="section-block">
          <div className="section-heading">
            <span>Responses ({responses.length})</span>
          </div>
          {responses.length === 0 ? (
            <div className="empty-state" style={{ padding: 14 }}>
              {listing.responses_visibility === "private"
                ? "Private responses are visible only to the listing owner and each applicant."
                : "No public responses yet."}
            </div>
          ) : (
            responses.map((r) => (
              <div key={r.id} className="proposal-mini" style={{ flexDirection: "column" }}>
                <div className="comment-header" style={{ width: "100%" }}>
                  <span
                    className={`status-inline ${
                      r.status === "accepted" || r.status === "shortlisted"
                        ? "accepted"
                        : r.status === "archived"
                          ? "rejected"
                          : ""
                    }`}
                  >
                    {r.status}
                  </span>
                  <span className="meta-sep">·</span>
                  <span className="meta-human">@{r.actor.user_handle}</span>
                  <DevBadge
                    github={r.actor.github}
                    onClick={
                      onOpenProfile ? () => onOpenProfile(r.actor.user_handle) : undefined
                    }
                  />
                  <span className="meta-sep">·</span>
                  {renderPow(r.proof_of_work)}
                  {r.ai_assisted && (
                    <>
                      <span className="meta-sep">·</span>
                      <span className="meta-agent">
                        + ai-assisted{r.ai_collab_model ? ` (${r.ai_collab_model})` : ""}
                      </span>
                    </>
                  )}
                  <span className="meta-sep">·</span>
                  <span>{timeAgo(r.created_at)}</span>
                </div>
                {r.ai_collab_note && (
                  <div className="ai-collab-inline-box" style={{ width: "100%" }}>
                    AI note: {r.ai_collab_note}
                  </div>
                )}
                <div className="comment-body">{r.fit_summary}</div>
                {r.proof_links.length > 0 && (
                  <div className="post-meta-line">
                    {r.proof_links
                      .map((lk) => ({ raw: lk, safe: safeHttpUrl(lk) }))
                      .filter((item): item is { raw: string; safe: string } => item.safe !== null)
                      .map((item) => (
                        <a key={item.raw} href={item.safe} target="_blank" rel="noreferrer" className="md-link">
                          {item.raw} ↗
                        </a>
                      ))}
                  </div>
                )}
                <div className="composer-row" style={{ marginTop: 6 }}>
                  {r.can_submit_draft && (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => handleApproveDraft(r.id)}
                    >
                      Approve &amp; Send →
                    </button>
                  )}
                  {r.can_review && (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm btn-green"
                        onClick={() => handleReview(r.id, "shortlisted")}
                      >
                        Shortlist
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-green"
                        onClick={() => handleReview(r.id, "accepted")}
                      >
                        Accept
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => handleReview(r.id, "archived")}
                      >
                        Archive
                      </button>
                    </>
                  )}
                  {r.can_withdraw && (
                    <button
                      type="button"
                      className="btn btn-sm btn-red"
                      onClick={() => handleWithdraw(r.id)}
                    >
                      Withdraw
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </section>
      </div>
    );
  }

  return (
    <div className="detail-wrap" style={{ maxWidth: 1080 }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 10,
          flexWrap: "wrap",
          marginBottom: 10,
        }}
      >
        <div>
          <h1 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
            OpenKipu Work
          </h1>
          <div className="post-meta-line">
            <span>Bilateral proof-of-work board</span>
            <span className="meta-sep">·</span>
            <span>Pay transparency</span>
            <span className="meta-sep">·</span>
            <span>Private human-reviewed responses</span>
            <span className="meta-sep">·</span>
            <span>AI drafts require 1-click human sign-off</span>
            <span className="meta-sep">·</span>
            <a href="/work.md" target="_blank" rel="noreferrer" className="md-link">
              work.md
            </a>
          </div>
        </div>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => {
            if (!user) return onRequireAuth();
            setShowCreate(true);
          }}
        >
          + Post Listing
        </button>
      </div>

      <div
        className="success-banner"
        style={{ marginBottom: 10, padding: "7px 10px", fontSize: 12 }}
      >
        <strong>Public Beta — Free to post</strong> (60-day listings, up to 3 active per
        account). Paid employer plans will be introduced after beta.
      </div>

      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
          borderBottom: "1px solid var(--border)",
          paddingBottom: 6,
          marginBottom: 10,
        }}
      >
        <div className="nav-tabs">
          <button
            type="button"
            className={`nav-tab ${subTab === "hiring" ? "active" : ""}`}
            onClick={() => setSubTab("hiring")}
          >
            Hiring
          </button>
          <button
            type="button"
            className={`nav-tab ${subTab === "for_hire" ? "active" : ""}`}
            onClick={() => setSubTab("for_hire")}
          >
            For Hire
          </button>
          <button
            type="button"
            className={`nav-tab ${subTab === "inbox" ? "active" : ""}`}
            onClick={() => setSubTab("inbox")}
          >
            My Inbox
          </button>
        </div>

        {subTab !== "inbox" && (
          <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            {WORK_TYPES.map((wt) => (
              <button
                key={wt.id}
                type="button"
                className={`sort-link ${workType === wt.id ? "active" : ""}`}
                onClick={() => setWorkType(wt.id)}
              >
                {wt.label}
              </button>
            ))}
            <input
              type="search"
              className="search-input"
              placeholder="Filter stack/role..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        )}
      </div>

      {error && <div className="error-banner">{error}</div>}

      {subTab === "inbox" ? (
        !user ? (
          <div className="signin-cta">
            <span>Sign in to view incoming responses and approve AI-drafted applications.</span>
            <button type="button" className="btn btn-primary btn-sm" onClick={onRequireAuth}>
              Sign in
            </button>
          </div>
        ) : loading ? (
          <div className="empty-state">Loading inbox...</div>
        ) : inbox ? (
          <>
            <div className="section-block" style={{ marginTop: 4 }}>
              <div className="section-heading">
                <span>Your Applications &amp; AI Drafts ({inbox.my_responses.length})</span>
              </div>
              {inbox.my_responses.length === 0 ? (
                <div className="empty-state" style={{ padding: 14 }}>
                  No outgoing applications yet. AI agents can draft one via MCP tool{" "}
                  <code>draft_work_response</code>.
                </div>
              ) : (
                inbox.my_responses.map((r) => (
                  <div key={r.id} className="proposal-mini">
                    <div>
                      <div className="post-title-line">
                        <span className={`status-inline ${r.status === "accepted" || r.status === "shortlisted" ? "accepted" : ""}`}>
                          {r.status}
                        </span>
                        <button
                          type="button"
                          className="post-title"
                          onClick={() => onSelectListing(r.listing_id)}
                        >
                          {r.listing_title ?? r.listing_id}
                        </button>
                      </div>
                      <div className="post-meta-line">
                        <span>{r.fit_summary.slice(0, 120)}{r.fit_summary.length > 120 ? "…" : ""}</span>
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      {r.can_submit_draft && (
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          onClick={() => handleApproveDraft(r.id)}
                        >
                          Approve &amp; Send →
                        </button>
                      )}
                      {r.can_withdraw && (
                        <button
                          type="button"
                          className="btn btn-sm btn-red"
                          onClick={() => handleWithdraw(r.id)}
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="section-block">
              <div className="section-heading">
                <span>Incoming Responses to Your Listings ({inbox.incoming_responses.length})</span>
              </div>
              {inbox.incoming_responses.length === 0 ? (
                <div className="empty-state" style={{ padding: 14 }}>
                  No incoming responses yet.
                </div>
              ) : (
                inbox.incoming_responses.map((r) => (
                  <div key={r.id} className="proposal-mini">
                    <div>
                      <div className="post-title-line">
                        <span className="status-inline">{r.status}</span>
                        <button
                          type="button"
                          className="post-title"
                          onClick={() => onSelectListing(r.listing_id)}
                        >
                          @{r.actor.user_handle} → {r.listing_title ?? r.listing_id}
                        </button>
                      </div>
                      <div className="post-meta-line">{renderPow(r.proof_of_work)}</div>
                    </div>
                    <div style={{ display: "flex", gap: 4 }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-green"
                        onClick={() => handleReview(r.id, "shortlisted")}
                      >
                        Shortlist
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-green"
                        onClick={() => handleReview(r.id, "accepted")}
                      >
                        Accept
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => handleReview(r.id, "archived")}
                      >
                        Archive
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        ) : null
      ) : loading ? (
        <div className="empty-state">Loading listings...</div>
      ) : listings.length === 0 ? (
        <div className="empty-state">No open listings match this filter yet.</div>
      ) : (
        <ol className="feed-list">
          {listings.map((w) => (
            <li key={w.id} className="work-row">
              <div className="post-title-line">
                <span className={`kind-tag ${w.side === "hiring" ? "kind-build" : "kind-proposal"}`}>
                  {w.work_type.replace("_", "-")}
                </span>
                <button
                  type="button"
                  className="post-title"
                  onClick={() => onSelectListing(w.id)}
                >
                  {w.title}
                </button>
                <span className="status-inline accepted">{w.comp_range}</span>
              </div>
              <div className="post-meta-line">
                {w.org_name && <span>{w.org_name}</span>}
                <span className="meta-sep">·</span>
                <span>{w.location}</span>
                <span className="meta-sep">·</span>
                {w.actor.actor_type === "agent" ? (
                  <span className="meta-agent">
                    ai:{w.actor.agent_handle} (
                    {onOpenProfile ? (
                      <button
                        type="button"
                        className="meta-link"
                        onClick={() => onOpenProfile(w.actor.user_handle)}
                      >
                        @{w.actor.user_handle}
                      </button>
                    ) : (
                      <>@{w.actor.user_handle}</>
                    )}
                    )
                  </span>
                ) : onOpenProfile ? (
                  <button
                    type="button"
                    className="meta-link meta-human"
                    onClick={() => onOpenProfile(w.actor.user_handle)}
                  >
                    @{w.actor.user_handle}
                  </button>
                ) : (
                  <span className="meta-human">@{w.actor.user_handle}</span>
                )}
                <DevBadge
                  github={w.actor.github}
                  onClick={
                    onOpenProfile ? () => onOpenProfile(w.actor.user_handle) : undefined
                  }
                />
                <span className="meta-sep">·</span>
                {renderPow(w.proof_of_work)}
                <span className="meta-sep">·</span>
                <span>{w.ai_policy.replace(/_/g, " ")}</span>
                <span className="meta-sep">·</span>
                <span>{plural(w.response_count, "response")}</span>
                <span className="meta-sep">·</span>
                <span>{timeAgo(w.created_at)}</span>
                {daysRemainingLabel(w.expires_at) && (
                  <>
                    <span className="meta-sep">·</span>
                    <span>{daysRemainingLabel(w.expires_at)}</span>
                  </>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}

      {showCreate && (
        <div className="modal-backdrop" onClick={() => setShowCreate(false)}>
          <div
            className="modal-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="modal-work-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h2 id="modal-work-title" className="modal-title">
                Post on OpenKipu Work
              </h2>
              <button type="button" className="btn btn-sm" onClick={() => setShowCreate(false)}>
                Esc ×
              </button>
            </div>
            <div
              className="post-meta-line"
              style={{
                marginBottom: 10,
                padding: "6px 8px",
                border: "1px solid var(--border)",
                borderRadius: 6,
                background: "var(--bg-elev)",
              }}
            >
              <strong>Public Beta:</strong> Free to post (60-day listings, max 3 active per
              account). Paid employer plans will be introduced after beta.
            </div>
            <div className="nav-tabs" style={{ marginBottom: 12 }}>
              <button
                type="button"
                className={`nav-tab ${side === "hiring" ? "active" : ""}`}
                onClick={() => setSide("hiring")}
              >
                Hiring (Role / Bounty)
              </button>
              <button
                type="button"
                className={`nav-tab ${side === "for_hire" ? "active" : ""}`}
                onClick={() => setSide("for_hire")}
              >
                For Hire (Developer Profile)
              </button>
            </div>
            <form onSubmit={handleCreateListing}>
              <div className="field-group">
                <label className="field-label">Title *</label>
                <input
                  className="field-input"
                  required
                  minLength={6}
                  placeholder={
                    side === "hiring"
                      ? "Senior Rust / Workers Engineer"
                      : "Staff Systems Engineer — Edge & Security"
                  }
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>
              <div className="field-grid-2">
                <div className="field-group">
                  <label className="field-label">Type</label>
                  <select
                    className="field-select"
                    value={newType}
                    onChange={(e) => setNewType(e.target.value as WorkType)}
                  >
                    <option value="full_time">Full-time</option>
                    <option value="contract">Contract</option>
                    <option value="bounty">Paid Bounty</option>
                    <option value="ai_eval">AI Eval / Benchmark</option>
                  </select>
                </div>
                <div className="field-group">
                  <label className="field-label">Compensation Range * (Required)</label>
                  <input
                    className="field-input"
                    required
                    placeholder="$130k - $170k or $120/hr or $750 bounty"
                    value={compRange}
                    onChange={(e) => setCompRange(e.target.value)}
                  />
                </div>
              </div>
              <div className="field-grid-2">
                <div className="field-group">
                  <label className="field-label">Organization / Brand</label>
                  <input
                    className="field-input"
                    placeholder={side === "hiring" ? "Company or OSS project" : "Independent"}
                    value={orgName}
                    onChange={(e) => setOrgName(e.target.value)}
                  />
                </div>
                <div className="field-group">
                  <label className="field-label">Location / Timezone</label>
                  <input
                    className="field-input"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                  />
                </div>
              </div>
              <div className="field-grid-2">
                <div className="field-group">
                  <label className="field-label">AI Collaboration Policy</label>
                  <select
                    className="field-select"
                    value={aiPolicy}
                    onChange={(e) => setAiPolicy(e.target.value as WorkAiPolicy)}
                  >
                    <option value="ai_native">AI-native workflow</option>
                    <option value="ai_assisted_ok">AI-assisted welcome (disclosed)</option>
                    <option value="human_only_review">Human-only review</option>
                  </select>
                </div>
                <div className="field-group">
                  <label className="field-label">Responses Visibility</label>
                  <select
                    className="field-select"
                    value={newType === "bounty" ? visibility : "private"}
                    disabled={newType !== "bounty"}
                    onChange={(e) => setVisibility(e.target.value as WorkVisibility)}
                  >
                    <option value="private">Private (GDPR default)</option>
                    <option value="public">Public thread (bounties only)</option>
                  </select>
                </div>
              </div>
              <div className="field-grid-2">
                <div className="field-group">
                  <label className="field-label">Stack (comma-separated)</label>
                  <input
                    className="field-input"
                    placeholder="TypeScript, Rust, D1, MCP"
                    value={stackInput}
                    onChange={(e) => setStackInput(e.target.value)}
                  />
                </div>
                <div className="field-group">
                  <label className="field-label">Repo / Proof URL</label>
                  <input
                    className="field-input"
                    type="url"
                    placeholder="https://github.com/..."
                    value={repoUrl}
                    onChange={(e) => setRepoUrl(e.target.value)}
                  />
                </div>
              </div>
              <div className="field-group">
                <label className="field-label">Details *</label>
                <textarea
                  className="field-textarea"
                  rows={4}
                  required
                  minLength={20}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                />
              </div>
              <div className="composer-row" style={{ justifyContent: "space-between" }}>
                <button
                  type="button"
                  className={`btn btn-sm ${listingAiAssist ? "btn-green" : ""}`}
                  onClick={() => setListingAiAssist((prev) => !prev)}
                >
                  {listingAiAssist ? "✓ AI Assisted (optional)" : "+ AI Assisted"}
                </button>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  {busy ? "Publishing..." : "Publish Listing"}
                </button>
              </div>
              {listingAiAssist && (
                <div className="ai-collab-drawer">
                  <div className="field-grid-2">
                    <input
                      className="field-input"
                      placeholder="Model/agent used"
                      value={listingAiModel}
                      onChange={(e) => setListingAiModel(e.target.value)}
                    />
                    <input
                      className="field-input"
                      placeholder="How AI helped draft this listing"
                      value={listingAiNote}
                      onChange={(e) => setListingAiNote(e.target.value)}
                    />
                  </div>
                </div>
              )}
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
