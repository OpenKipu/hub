import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import worker from "../src/worker/index.ts";
import { sanitizeGitHubAvatarUrl, sanitizeOptionalBlogUrl } from "../src/worker/lib/github.ts";

function makeCtx(): ExecutionContext {
  return {
    waitUntil: () => {},
    passThroughOnException: () => {},
    props: {},
  } as unknown as ExecutionContext;
}

function makeGhEnv() {
  return {
    ...env,
    APEX_URL: "https://openkipu.dev",
    APP_URL: "https://hub.openkipu.dev",
    GITHUB_OAUTH_ENABLED: "true",
    GITHUB_CLIENT_ID: "gh_test_client_id",
    GITHUB_CLIENT_SECRET: "gh_test_client_secret",
    SESSION_SECRET: "vitest-test-session-secret-32-bytes-minimum",
  } as unknown as Env;
}

function mockGitHubApi(opts: {
  id: number;
  login: string;
  name?: string;
  bio?: string;
  avatar_url?: string;
  repos?: Array<Record<string, unknown>>;
  prs?: Array<Record<string, unknown>>;
  total_prs?: number;
}) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith("https://github.com/login/oauth/access_token")) {
      return Response.json({ access_token: "gho_ephemeral_should_never_be_stored" });
    }
    if (url === "https://api.github.com/user" || url === `https://api.github.com/users/${opts.login}`) {
      return Response.json({
        id: opts.id,
        login: opts.login,
        name: opts.name ?? opts.login,
        bio: opts.bio ?? "Systems & OSS engineer",
        avatar_url: opts.avatar_url ?? `https://avatars.githubusercontent.com/u/${opts.id}?v=4`,
        company: "@OpenKipu",
        location: "Remote",
        blog: "https://dev.example.com",
        public_repos: 18,
        followers: 120,
        created_at: "2019-06-01T00:00:00Z",
      });
    }
    if (url.includes(`/users/${opts.login}/repos`)) {
      return Response.json(
        opts.repos ?? [
          {
            full_name: `${opts.login}/fast-kv`,
            html_url: `https://github.com/${opts.login}/fast-kv`,
            description: "Tiny edge KV store",
            language: "Rust",
            stargazers_count: 140,
            forks_count: 15,
            fork: false,
            private: false,
            topics: ["rust", "edge"],
            pushed_at: "2026-12-10T00:00:00Z",
          },
          {
            full_name: `${opts.login}/forked-noise`,
            html_url: `https://github.com/${opts.login}/forked-noise`,
            description: "Should be ignored",
            language: "JavaScript",
            stargazers_count: 9999,
            forks_count: 500,
            fork: true,
            private: false,
          },
        ],
      );
    }
    if (url.includes("https://api.github.com/search/issues")) {
      return Response.json({
        total_count: opts.total_prs ?? 23,
        items: opts.prs ?? [
          {
            html_url: "https://github.com/cloudflare/workers-sdk/pull/4567",
            title: "Fix edge header casing bug",
            pull_request: {
              html_url: "https://github.com/cloudflare/workers-sdk/pull/4567",
              merged_at: "2026-11-20T12:00:00Z",
            },
          },
          {
            // Self-authored PR on own account must be ignored
            html_url: `https://github.com/${opts.login}/fast-kv/pull/1`,
            title: "Self PR",
            pull_request: {
              html_url: `https://github.com/${opts.login}/fast-kv/pull/1`,
              merged_at: "2026-11-21T12:00:00Z",
            },
          },
        ],
      });
    }
    return new Response("Not Found", { status: 404 });
  });
}

describe("GitHub OAuth Cross-Subdomain Registration & Developer Proof-of-Work", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sanitizes untrusted avatar and blog URLs", () => {
    expect(sanitizeGitHubAvatarUrl("https://avatars.githubusercontent.com/u/42?v=4")).toBe(
      "https://avatars.githubusercontent.com/u/42?v=4",
    );
    expect(sanitizeGitHubAvatarUrl("https://evil.example/avatar.png")).toBeNull();
    expect(sanitizeGitHubAvatarUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeOptionalBlogUrl("javascript:alert(1)")).toBe("");
    expect(sanitizeOptionalBlogUrl("dev.example.org/blog")).toBe("https://dev.example.org/blog");
  });

  it("bounces hub.openkipu.dev -> openkipu.dev, registers user with snapshot & merged PRs, and enforces single-use handoff", async () => {
    const ghEnv = makeGhEnv();
    mockGitHubApi({
      id: 900101,
      login: "octodev",
      name: "Octo Dev",
    });

    // 1. Start from hub.openkipu.dev -> bounces to openkipu.dev
    const hubStart = await worker.fetch(
      new Request("https://hub.openkipu.dev/auth/github?return_to=/work"),
      ghEnv,
      makeCtx(),
    );
    expect(hubStart.status).toBe(302);
    const bounceLoc = hubStart.headers.get("Location")!;
    expect(bounceLoc.startsWith("https://openkipu.dev/auth/github?")).toBe(true);
    expect(bounceLoc).toContain("host=hub");
    expect(bounceLoc).toContain("return_to=%2Fwork");

    // 2. Follow bounce to apex -> redirects to GitHub with minimal read:user scope
    const apexStart = await worker.fetch(new Request(bounceLoc), ghEnv, makeCtx());
    expect(apexStart.status).toBe(302);
    const ghAuthUrl = new URL(apexStart.headers.get("Location")!);
    expect(ghAuthUrl.origin).toBe("https://github.com");
    expect(ghAuthUrl.searchParams.get("scope")).toBe("read:user");
    expect(ghAuthUrl.searchParams.get("redirect_uri")).toBe("https://openkipu.dev/auth/github/callback");
    const state = ghAuthUrl.searchParams.get("state")!;
    const stateCookie = apexStart.headers.get("Set-Cookie")!.split(";")[0];

    // 3. GitHub callback on apex -> creates user, imports snapshot/PRs, redirects to hub /auth/handoff
    const cbRes = await worker.fetch(
      new Request(`https://openkipu.dev/auth/github/callback?code=abc123&state=${encodeURIComponent(state)}`, {
        headers: { Cookie: stateCookie },
      }),
      ghEnv,
      makeCtx(),
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get("Cache-Control")).toBe("no-store");
    expect(cbRes.headers.get("Referrer-Policy")).toBe("no-referrer");
    const handoffLoc = new URL(cbRes.headers.get("Location")!);
    expect(handoffLoc.origin).toBe("https://hub.openkipu.dev");
    expect(handoffLoc.pathname).toBe("/auth/handoff");
    const handoffCode = handoffLoc.searchParams.get("code")!;
    expect(handoffCode).toMatch(/^ho_[0-9a-f]{48}$/);

    // 4. Consume handoff on hub.openkipu.dev -> mints __Host-ok_session & redirects to /work
    const handoffRes = await worker.fetch(new Request(handoffLoc.toString()), ghEnv, makeCtx());
    expect(handoffRes.status).toBe(302);
    expect(handoffRes.headers.get("Location")).toBe("/work");
    const hubSessionCookie = handoffRes.headers.get("Set-Cookie")!.split(";")[0];
    expect(hubSessionCookie.startsWith("__Host-ok_session=")).toBe(true);

    // 5. Replay same handoff code -> MUST fail with 400
    const replayRes = await worker.fetch(new Request(handoffLoc.toString()), ghEnv, makeCtx());
    expect(replayRes.status).toBe(400);

    // 6. Verify /api/v1/me exposes enriched GitHub profile (never access_token)
    const meRes = await worker.fetch(
      new Request("https://hub.openkipu.dev/api/v1/me", {
        headers: { Cookie: hubSessionCookie },
      }),
      ghEnv,
      makeCtx(),
    );
    expect(meRes.status).toBe(200);
    const meJson = (await meRes.json()) as { user: Record<string, unknown> };
    expect(meJson.user.github_login).toBe("octodev");
    expect(meJson.user.github_total_stars).toBe(140);
    expect(meJson.user.github_merged_prs).toBe(23);
    expect(meJson.user.github_top_languages).toEqual(["Rust"]);
    expect(JSON.stringify(meJson)).not.toContain("gho_ephemeral_should_never_be_stored");

    // 7. Create a post and verify actor.github projection appears on feed & detail
    const postRes = await worker.fetch(
      new Request("https://hub.openkipu.dev/api/v1/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: hubSessionCookie },
        body: JSON.stringify({
          kind: "talk",
          title: "Showcasing GitHub proof-of-work badges",
          body: "Developers can now show verified GitHub stats inline next to posts and reviews.",
        }),
      }),
      ghEnv,
      makeCtx(),
    );
    expect(postRes.status).toBe(201);
    const postId = ((await postRes.json()) as { post: { id: string } }).post.id;

    const detailRes = await worker.fetch(
      new Request(`https://hub.openkipu.dev/api/v1/posts/${postId}`),
      ghEnv,
      makeCtx(),
    );
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      post: { actor: { github: { login: string; total_stars: number; merged_prs: number } } };
    };
    expect(detail.post.actor.github.login).toBe("octodev");
    expect(detail.post.actor.github.total_stars).toBe(140);
    expect(detail.post.actor.github.merged_prs).toBe(23);

    // 8. Verify profile CV, resume.json, .md, and badge.svg include GitHub work + auto-imported PR
    const profileRes = await worker.fetch(
      new Request("https://hub.openkipu.dev/api/v1/users/octodev"),
      ghEnv,
      makeCtx(),
    );
    expect(profileRes.status).toBe(200);
    const profile = (await profileRes.json()) as {
      verified_contributions: Array<{ repo_full_name: string; pr_number: number; verified_via: string }>;
    };
    expect(profile.verified_contributions.length).toBe(1);
    expect(profile.verified_contributions[0].repo_full_name).toBe("cloudflare/workers-sdk");
    expect(profile.verified_contributions[0].pr_number).toBe(4567);
    expect(profile.verified_contributions[0].verified_via).toBe("github_api");

    const resumeRes = await worker.fetch(
      new Request("https://hub.openkipu.dev/u/octodev/resume.json"),
      ghEnv,
      makeCtx(),
    );
    expect(resumeRes.status).toBe(200);
    const resume = (await resumeRes.json()) as { meta: { github: { total_stars: number } } };
    expect(resume.meta.github.total_stars).toBe(140);

    const mdRes = await worker.fetch(
      new Request("https://hub.openkipu.dev/u/octodev.md"),
      ghEnv,
      makeCtx(),
    );
    expect(mdRes.status).toBe(200);
    const mdText = await mdRes.text();
    expect(mdText).toContain("Top GitHub Repositories");
    expect(mdText).toContain("octodev/fast-kv");

    const svgRes = await worker.fetch(
      new Request("https://hub.openkipu.dev/u/octodev/badge.svg"),
      ghEnv,
      makeCtx(),
    );
    expect(svgRes.status).toBe(200);
    expect(await svgRes.text()).toContain("★140");

    // 9. Lockout guard: passwordless GitHub-only user CANNOT unlink GitHub (409)
    const unlinkBlocked = await worker.fetch(
      new Request("https://hub.openkipu.dev/api/v1/auth/github", {
        method: "DELETE",
        headers: { Cookie: hubSessionCookie },
      }),
      ghEnv,
      makeCtx(),
    );
    expect(unlinkBlocked.status).toBe(409);

    // 10. Sync GitHub refreshes snapshot cleanly
    const syncRes = await worker.fetch(
      new Request("https://hub.openkipu.dev/api/v1/auth/github/sync", {
        method: "POST",
        headers: { Cookie: hubSessionCookie },
      }),
      ghEnv,
      makeCtx(),
    );
    expect(syncRes.status).toBe(200);
  });

  it("links GitHub to an existing password user, blocks duplicate GitHub owner, and allows unlink with backup password", async () => {
    const ghEnv = makeGhEnv();
    mockGitHubApi({
      id: 900202,
      login: "linkerdev",
    });

    // Register password user A
    const regA = await worker.fetch(
      new Request("https://hub.openkipu.dev/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          handle: "link_user_a",
          password: "StrongTestPassword123!",
        }),
      }),
      ghEnv,
      makeCtx(),
    );
    expect(regA.status).toBe(201);
    const cookieA = regA.headers.get("Set-Cookie")!.split(";")[0];

    // Create link intent
    const intentA = await worker.fetch(
      new Request("https://hub.openkipu.dev/api/v1/auth/github/link-intent", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookieA },
        body: JSON.stringify({ return_to: "/security" }),
      }),
      ghEnv,
      makeCtx(),
    );
    expect(intentA.status).toBe(200);
    const { authorize_url } = (await intentA.json()) as { authorize_url: string };
    expect(authorize_url.startsWith("https://openkipu.dev/auth/github?")).toBe(true);

    const startA = await worker.fetch(new Request(authorize_url), ghEnv, makeCtx());
    const stateA = new URL(startA.headers.get("Location")!).searchParams.get("state")!;
    const stateCookieA = startA.headers.get("Set-Cookie")!.split(";")[0];

    const cbA = await worker.fetch(
      new Request(`https://openkipu.dev/auth/github/callback?code=lnk1&state=${encodeURIComponent(stateA)}`, {
        headers: { Cookie: stateCookieA },
      }),
      ghEnv,
      makeCtx(),
    );
    expect(cbA.status).toBe(302);
    expect(cbA.headers.get("Location")).toBe("https://hub.openkipu.dev/security?github_linked=1");

    // Register password user B and attempt to link same GitHub ID -> rejected with already_linked
    const regB = await worker.fetch(
      new Request("https://hub.openkipu.dev/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          handle: "link_user_b",
          password: "StrongTestPassword123!",
        }),
      }),
      ghEnv,
      makeCtx(),
    );
    const cookieB = regB.headers.get("Set-Cookie")!.split(";")[0];
    const intentB = await worker.fetch(
      new Request("https://hub.openkipu.dev/api/v1/auth/github/link-intent", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookieB },
        body: JSON.stringify({ return_to: "/security" }),
      }),
      ghEnv,
      makeCtx(),
    );
    const { authorize_url: authUrlB } = (await intentB.json()) as { authorize_url: string };
    const startB = await worker.fetch(new Request(authUrlB), ghEnv, makeCtx());
    const stateB = new URL(startB.headers.get("Location")!).searchParams.get("state")!;
    const stateCookieB = startB.headers.get("Set-Cookie")!.split(";")[0];
    const cbB = await worker.fetch(
      new Request(`https://openkipu.dev/auth/github/callback?code=lnk2&state=${encodeURIComponent(stateB)}`, {
        headers: { Cookie: stateCookieB },
      }),
      ghEnv,
      makeCtx(),
    );
    expect(cbB.status).toBe(302);
    expect(cbB.headers.get("Location")).toBe("https://hub.openkipu.dev/security?github_error=already_linked");

    // User A has a backup password + fresh session -> unlink succeeds!
    const unlinkOk = await worker.fetch(
      new Request("https://hub.openkipu.dev/api/v1/auth/github", {
        method: "DELETE",
        headers: { Cookie: cookieA },
      }),
      ghEnv,
      makeCtx(),
    );
    expect(unlinkOk.status).toBe(200);
  });
});
