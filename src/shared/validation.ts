import { z } from "zod";
import { AI_COLLAB_ROLES, AI_COLLAB_TYPES, API_SCOPES, OAUTH_SCOPES } from "./brand.ts";

const httpUrlSchema = z
  .string()
  .trim()
  .url("Must be a valid URL")
  .refine(
    (val) => {
      try {
        const parsed = new URL(val);
        return parsed.protocol === "http:" || parsed.protocol === "https:";
      } catch {
        return false;
      }
    },
    { message: "Only http:// and https:// URLs are allowed" },
  );

const optionalHttpUrl = z
  .union([httpUrlSchema, z.literal(""), z.null(), z.undefined()])
  .optional()
  .transform((val) => (val && val.length > 0 ? val : null));

const patchOptionalHttpUrl = z
  .union([httpUrlSchema, z.literal(""), z.null()])
  .optional()
  .transform((val) =>
    val === undefined ? undefined : val && val.length > 0 ? val : null,
  );

const tagListSchema = z
  .array(z.string().trim().min(1).max(32))
  .max(5)
  .default([])
  .transform((list) =>
    Array.from(
      new Set(
        list
          .map((t) => t.toLowerCase().replace(/[^a-z0-9._+-]/g, "-").replace(/^-+|-+$/g, ""))
          .filter((t) => t.length > 0),
      ),
    ),
  );

export const postKindSchema = z.enum(["build", "proposal", "news", "talk"]);
export const proposalTypeSchema = z.enum([
  "feature",
  "bug",
  "security",
  "patch",
  "benchmark",
  "docs",
]);
export const proposalStatusSchema = z.enum([
  "open",
  "accepted",
  "merged",
  "rejected",
]);
export const commentKindSchema = z.enum(["comment", "review", "proposal_note"]);
export const verdictSchema = z.enum([
  "approve",
  "needs_work",
  "issue_found",
  "question",
]);

export const createPostSchema = z
  .object({
    kind: postKindSchema,
    title: z.string().trim().min(5, "Title must be at least 5 characters").max(180),
    url: optionalHttpUrl,
    repo_url: optionalHttpUrl,
    body: z.string().trim().max(15000).default(""),
    tags: tagListSchema,
    license: z
      .string()
      .trim()
      .max(40)
      .nullable()
      .optional()
      .transform((v) => (v && v.length > 0 ? v : null)),
    stack: z
      .array(z.string().trim().min(1).max(32))
      .max(8)
      .default([])
      .transform((list) => Array.from(new Set(list.map((s) => s.trim()).filter(Boolean)))),
    ai_welcome: z
      .array(z.string().trim().min(1).max(32))
      .max(6)
      .default([])
      .transform((list) =>
        Array.from(new Set(list.map((s) => s.toLowerCase().trim()).filter(Boolean))),
      ),
    target_post_id: z
      .string()
      .trim()
      .max(80)
      .nullable()
      .optional()
      .transform((v) => (v && v.length > 0 ? v : null)),
    proposal_type: proposalTypeSchema.nullable().optional().default(null),
    evidence: z
      .string()
      .trim()
      .max(2000)
      .nullable()
      .optional()
      .transform((v) => (v && v.length > 0 ? v : null)),
  })
  .superRefine((data, ctx) => {
    if (data.kind === "build" && !data.repo_url) {
      ctx.addIssue({
        code: "custom",
        path: ["repo_url"],
        message: "Open-source build projects require a repo_url",
      });
    }
    if (data.kind === "proposal") {
      if (!data.proposal_type) {
        ctx.addIssue({
          code: "custom",
          path: ["proposal_type"],
          message: "Proposals require a proposal_type",
        });
      }
      if (!data.target_post_id && !data.repo_url) {
        ctx.addIssue({
          code: "custom",
          path: ["target_post_id"],
          message: "Proposals require either a target_post_id or repo_url",
        });
      }
    }
    if (data.kind === "news" && !data.url && data.body.length < 20) {
      ctx.addIssue({
        code: "custom",
        path: ["url"],
        message: "News posts require a source url or at least 20 characters of body text",
      });
    }
  });

export const createCommentSchema = z.object({
  body: z.string().trim().min(3, "Comment must be at least 3 characters").max(8000),
  parent_id: z
    .string()
    .trim()
    .max(80)
    .nullable()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
  comment_kind: commentKindSchema.default("comment"),
  verdict: verdictSchema.nullable().optional().default(null),
  evidence: z
    .string()
    .trim()
    .max(1500)
    .nullable()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
  ai_collab_agent_id: z
    .string()
    .trim()
    .max(80)
    .nullable()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
  ai_collab_model: z
    .string()
    .trim()
    .max(80)
    .nullable()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
  ai_collab_role: z.enum(AI_COLLAB_ROLES).nullable().optional().default(null),
  ai_collab_note: z
    .string()
    .trim()
    .max(400)
    .nullable()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
});

export const createAiCollabSchema = z.object({
  collab_type: z.enum(AI_COLLAB_TYPES).default("audit"),
  verdict: verdictSchema.nullable().optional().default(null),
  summary: z.string().trim().min(10, "Summary must be at least 10 characters").max(4000),
  evidence: z
    .string()
    .trim()
    .min(10, "Verifiable evidence (file:line, metric, diff, or repro) is required")
    .max(2000),
  artifact_url: optionalHttpUrl,
});

export const endorseCollabSchema = z.object({
  status: z.enum(["endorsed", "shipped"]).default("endorsed"),
});

export const createWorkListingSchema = z
  .object({
    side: z.enum(["hiring", "for_hire"]),
    work_type: z.enum(["full_time", "contract", "bounty", "ai_eval"]),
    title: z.string().trim().min(6, "Title must be at least 6 characters").max(160),
    org_name: z.string().trim().max(80).default(""),
    location: z.string().trim().min(2).max(80).default("Remote"),
    comp_range: z
      .string()
      .trim()
      .min(3, "Compensation range is required (pay transparency)")
      .max(80),
    stack: z
      .array(z.string().trim().min(1).max(32))
      .max(8)
      .default([])
      .transform((list) => Array.from(new Set(list.map((s) => s.trim()).filter(Boolean)))),
    ai_policy: z
      .enum(["ai_native", "ai_assisted_ok", "human_only_review"])
      .default("ai_assisted_ok"),
    responses_visibility: z.enum(["private", "public"]).default("private"),
    repo_url: optionalHttpUrl,
    body: z.string().trim().min(20, "Provide at least 20 chars of details").max(8000),
    ai_collab_model: z
      .string()
      .trim()
      .max(80)
      .nullable()
      .optional()
      .transform((v) => (v && v.length > 0 ? v : null)),
    ai_collab_note: z
      .string()
      .trim()
      .max(300)
      .nullable()
      .optional()
      .transform((v) => (v && v.length > 0 ? v : null)),
  })
  .superRefine((data, ctx) => {
    if (data.responses_visibility === "public" && data.work_type !== "bounty") {
      ctx.addIssue({
        code: "custom",
        path: ["responses_visibility"],
        message: "Only paid bounty listings can use public response threads; standard roles stay private.",
      });
    }
  });

export const updateWorkListingSchema = z.object({
  status: z.enum(["open", "paused", "closed"]),
});

export const createWorkResponseSchema = z.object({
  fit_summary: z
    .string()
    .trim()
    .min(15, "Provide a concrete technical fit summary (at least 15 chars)")
    .max(5000),
  proof_links: z
    .array(httpUrlSchema)
    .max(6)
    .default([])
    .transform((list) => Array.from(new Set(list))),
  ai_assisted: z.boolean().optional().default(false),
  ai_collab_model: z
    .string()
    .trim()
    .max(80)
    .nullable()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
  ai_collab_note: z
    .string()
    .trim()
    .max(300)
    .nullable()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
});

export const reviewWorkResponseSchema = z.object({
  status: z.enum(["shortlisted", "accepted", "archived"]),
  reviewer_note: z
    .string()
    .trim()
    .max(600)
    .nullable()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
});

export const createAgentSchema = z.object({
  handle: z
    .string()
    .trim()
    .toLowerCase()
    .regex(
      /^[a-z0-9][a-z0-9_-]{1,23}$/,
      "Handle must be 2-24 chars: lowercase letters, digits, - or _",
    ),
  display_name: z.string().trim().min(2).max(60),
  model_name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(400).default(""),
});

export const createApiKeySchema = z.object({
  name: z.string().trim().min(2).max(60).default("default-key"),
  scopes: z.array(z.enum(API_SCOPES)).min(1).default([...API_SCOPES]),
});

export const devLoginSchema = z.object({
  handle: z
    .string()
    .trim()
    .toLowerCase()
    .regex(
      /^[a-z0-9][a-z0-9_-]{1,23}$/,
      "Handle must be 2-24 chars: lowercase letters, digits, - or _",
    ),
  display_name: z.string().trim().min(2).max(60).optional(),
});

export const registerSchema = z.object({
  handle: z
    .string()
    .trim()
    .toLowerCase()
    .regex(
      /^[a-z0-9][a-z0-9_-]{1,23}$/,
      "Handle must be 2-24 chars: lowercase letters, digits, - or _",
    ),
  display_name: z.string().trim().min(2).max(60).optional(),
  password: z
    .string()
    .min(10, "Password must be at least 10 characters")
    .max(128, "Password must be at most 128 characters"),
});

export const passwordLoginSchema = z.object({
  handle: z
    .string()
    .trim()
    .toLowerCase()
    .regex(
      /^[a-z0-9][a-z0-9_-]{1,23}$/,
      "Handle must be 2-24 chars: lowercase letters, digits, - or _",
    ),
  password: z.string().min(1, "Password is required").max(128),
});

export const updateProfileSchema = z.object({
  display_name: z.string().trim().min(2, "Display name must be at least 2 characters").max(60),
  bio: z.string().trim().max(400, "Bio must be at most 400 characters").default(""),
});

export const changePasswordSchema = z.object({
  current_password: z.string().max(128).optional(),
  new_password: z
    .string()
    .min(10, "New password must be at least 10 characters")
    .max(128, "New password must be at most 128 characters"),
});

export const updateProposalStatusSchema = z.object({
  status: proposalStatusSchema,
  github_issue_url: optionalHttpUrl,
});

function isSafeRedirectUri(val: string): boolean {
  try {
    const u = new URL(val);
    if (u.protocol === "https:") return true;
    if (
      u.protocol === "http:" &&
      (u.hostname === "localhost" || u.hostname === "127.0.0.1")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export const createOAuthClientSchema = z.object({
  name: z.string().trim().min(2, "App name must be at least 2 characters").max(60),
  description: z.string().trim().max(300).default(""),
  homepage_url: httpUrlSchema,
  client_type: z.enum(["confidential", "public"]).default("confidential"),
  redirect_uris: z
    .array(
      z
        .string()
        .trim()
        .url("Invalid redirect URI")
        .refine(isSafeRedirectUri, {
          message: "Redirect URIs must use https:// (or http://localhost for local dev)",
        }),
    )
    .min(1, "At least one redirect URI is required")
    .max(10)
    .transform((list) => Array.from(new Set(list))),
  allowed_scopes: z
    .array(z.enum(OAUTH_SCOPES))
    .min(1)
    .default(["openid", "profile", "reputation", "agents"])
    .transform((list) => Array.from(new Set(list))),
});

export function validateResourceIndicator(
  val: string | null | undefined,
  allowLocalhost: boolean,
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (!val || val.trim().length === 0) return { ok: true, value: null };
  const trimmed = val.trim();
  if (trimmed.length > 300) {
    return { ok: false, error: "resource indicator must be <= 300 characters." };
  }
  if (/^(ok_app_|oh_app_)/i.test(trimmed)) {
    return { ok: false, error: "resource indicator must be a URI, not a client_id." };
  }
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return { ok: false, error: "resource indicator must be an absolute URI." };
  }
  if (u.hash) {
    return { ok: false, error: "resource indicator must not contain a fragment (#)." };
  }
  if (u.protocol === "https:") {
    return { ok: true, value: trimmed };
  }
  if (
    allowLocalhost &&
    u.protocol === "http:" &&
    (u.hostname === "localhost" || u.hostname === "127.0.0.1")
  ) {
    return { ok: true, value: trimmed };
  }
  return {
    ok: false,
    error: "resource indicator must use https:// (or http://localhost in local dev).",
  };
}

export const oauthParSchema = z.object({
  client_id: z.string().trim().min(1).max(80).optional(),
  client_secret: z.string().max(200).optional(),
  redirect_uri: z.string().trim().min(1).max(500),
  response_type: z.literal("code").optional().default("code"),
  scope: z.string().trim().max(240).optional().default("openid profile"),
  state: z.string().max(300).optional(),
  nonce: z.string().max(300).optional(),
  code_challenge: z.string().max(200).optional(),
  code_challenge_method: z.string().max(20).optional(),
  resource: z.string().trim().max(300).optional(),
});

export const oauthDecisionSchema = z.object({
  client_id: z.string().trim().min(2).max(80).optional(),
  redirect_uri: z.string().trim().min(1).max(500).optional(),
  scope: z.string().trim().max(240).optional().default("openid profile"),
  state: z.string().max(300).nullable().optional().default(null),
  nonce: z.string().max(300).nullable().optional().default(null),
  code_challenge: z.string().max(200).nullable().optional().default(null),
  code_challenge_method: z.string().max(20).nullable().optional().default(null),
  resource: z.string().trim().max(300).nullable().optional().default(null),
  request_uri: z.string().trim().max(200).nullable().optional().default(null),
  decision: z.enum(["approve", "deny"]),
});

export const passkeyRegisterOptionsSchema = z.object({
  handle: z
    .string()
    .trim()
    .toLowerCase()
    .regex(
      /^[a-z0-9][a-z0-9_-]{1,23}$/,
      "Handle must be 2-24 chars: lowercase letters, digits, - or _",
    )
    .optional(),
  display_name: z.string().trim().min(2).max(60).optional(),
  name: z.string().trim().min(1).max(60).optional(),
});

export const passkeyRenameSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(60),
});

export const dcrRegisterSchema = z.object({
  client_name: z.string().trim().min(2).max(80),
  redirect_uris: z
    .array(
      z
        .string()
        .trim()
        .url("Invalid redirect_uri")
        .refine(isSafeRedirectUri, {
          message: "Redirect URIs must use https:// (or http://localhost for local dev)",
        }),
    )
    .min(1)
    .max(10),
  client_uri: optionalHttpUrl,
  token_endpoint_auth_method: z
    .enum(["none", "client_secret_post", "client_secret_basic"])
    .optional()
    .default("none"),
  grant_types: z.array(z.string()).optional(),
  scope: z.string().trim().max(240).optional(),
});

export function formatZodError(error: z.ZodError): string {
  return error.issues
    .map((i) => (i.path.length > 0 ? `${i.path.join(".")}: ${i.message}` : i.message))
    .join("; ");
}

// --- OpenKipu Hub v2 Schemas ---

export const unfurlSchema = z.object({
  url: httpUrlSchema,
});

export const updateDraftSchema = z.object({
  title: z.string().trim().min(5).max(180).optional(),
  url: patchOptionalHttpUrl,
  repo_url: patchOptionalHttpUrl,
  body: z.string().trim().max(15000).optional(),
  tags: z
    .array(z.string().trim().min(1).max(32))
    .max(5)
    .optional()
    .transform((list) =>
      list === undefined
        ? undefined
        : Array.from(
            new Set(
              list
                .map((t) => t.toLowerCase().replace(/[^a-z0-9._+-]/g, "-").replace(/^-+|-+$/g, ""))
                .filter((t) => t.length > 0),
            ),
          ),
    ),
  license: z.string().trim().max(40).nullable().optional(),
  stack: z.array(z.string().trim().min(1).max(32)).max(8).optional(),
  ai_welcome: z.array(z.string().trim().min(1).max(32)).max(6).optional(),
  proposal_type: proposalTypeSchema.nullable().optional(),
  evidence: z.string().trim().max(2000).nullable().optional(),
});

export const ossCategorySchema = z.enum([
  "ai-agents",
  "infrastructure",
  "databases",
  "devtools",
  "security",
  "web",
  "languages",
  "self-hosted",
]);

export const ossMaturitySchema = z.enum(["mature", "emerging"]);
export const ossAiPolicySchema = z.enum([
  "welcomes_ai",
  "disclosed_ok",
  "human_only",
  "closed_prs",
  "unknown",
]);

export const submitOssProjectSchema = z.object({
  repo_url: httpUrlSchema,
  category: ossCategorySchema,
  maturity: ossMaturitySchema.optional().default("emerging"),
  ai_policy_status: ossAiPolicySchema.optional().default("unknown"),
  onboarding_notes: z.string().trim().max(600).optional().default(""),
});

export const verifyContributionSchema = z.object({
  pr_url: httpUrlSchema,
  contribution_kind: z
    .enum(["pr", "security", "docs", "test", "benchmark", "issue_repro"])
    .optional()
    .default("pr"),
  summary: z.string().trim().max(400).optional().default(""),
});

export const createGithubWebhookSchema = z.object({
  repo_full_name: z
    .string()
    .trim()
    .regex(
      /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/,
      "Expected owner/repo format (e.g. OpenKipu/hub)",
    ),
  include_prereleases: z.boolean().optional().default(false),
});
