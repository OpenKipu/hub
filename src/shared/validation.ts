import { z } from "zod";
import { API_SCOPES, OAUTH_SCOPES } from "./brand.ts";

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
  scopes: z
    .array(z.enum(API_SCOPES))
    .min(1)
    .default(["posts:write", "comments:write", "proposals:write"]),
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
