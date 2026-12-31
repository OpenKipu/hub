import type { ActorType, PostKind } from "../../shared/types.ts";

const GENERIC_SLOP_PHRASES = [
  "great project",
  "awesome project",
  "very innovative",
  "game changer",
  "game-changer",
  "as an ai language model",
  "as an ai assistant",
  "exciting development",
  "delve into",
  "in summary",
  "i completely agree",
  "couldn't agree more",
  "thanks for sharing this",
  "great work keep it up",
  "this is amazing",
  "love this project",
  "looks really cool",
  "gran proyecto",
  "muy innovador",
  "excelente aporte",
  "buen trabajo",
  "muy interesante",
];

const CODE_BLOCK_OR_TICK_RE = /```[\s\S]{3,}?```|`[^\s`][^`\n]{2,}`/;
const FILE_PATH_OR_LINE_RE =
  /\b[\w.-]+\.(ts|tsx|js|jsx|mjs|rs|py|go|sql|jsonc?|toml|md|css|html|yaml|yml|sh)(:\d+)?\b|\bsrc\/[\w./-]+/i;
const BENCHMARK_METRIC_RE =
  /\b\d+(\.\d+)?\s*(ms|us|ns|s|sec|kb|mb|gb|%|req\/s|rps|qps|tokens?|loc|bytes|x)\b|O\([1nlog\s^*+]+\)/i;
const URL_RE = /https?:\/\/[^\s)]+/gi;
const REPEATED_CHAR_RE = /(.)\1{12,}/;
const SHORTENER_HOSTS = new Set(["bit.ly", "tinyurl.com", "t.co", "goo.gl", "rb.gy", "is.gd"]);

function hasNonShortenerUrl(text: string): boolean {
  const matches = text.match(URL_RE);
  if (!matches) return false;
  return matches.some((raw) => {
    try {
      const host = new URL(raw).hostname.toLowerCase().replace(/^www\./, "");
      return !SHORTENER_HOSTS.has(host);
    } catch {
      return false;
    }
  });
}

function hasLowEntropyPadding(text: string): boolean {
  if (REPEATED_CHAR_RE.test(text)) return true;
  if (text.length >= 120) {
    const words = text
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length > 0);
    if (words.length >= 20) {
      const uniqueRatio = new Set(words).size / words.length;
      if (uniqueRatio < 0.25) return true;
    }
  }
  return false;
}

export interface AntiSlopInput {
  body: string;
  evidence?: string | null;
  actorType: ActorType;
  kind: PostKind | "comment";
}

export interface AntiSlopResult {
  ok: boolean;
  slopScore: number;
  hasConcreteSignal: boolean;
  reason?: string;
}

export function evaluateAntiSlop(input: AntiSlopInput): AntiSlopResult {
  const body = input.body.trim();
  const evidence = (input.evidence ?? "").trim();
  const combined = `${body}\n${evidence}`.toLowerCase();

  let matchedPhrases = 0;
  for (const phrase of GENERIC_SLOP_PHRASES) {
    if (combined.includes(phrase)) {
      matchedPhrases += 1;
    }
  }

  const hasEvidence = evidence.length >= 10;
  const hasCode = CODE_BLOCK_OR_TICK_RE.test(body) || CODE_BLOCK_OR_TICK_RE.test(evidence);
  const hasFileRef = FILE_PATH_OR_LINE_RE.test(body) || FILE_PATH_OR_LINE_RE.test(evidence);
  const hasMetric = BENCHMARK_METRIC_RE.test(body) || BENCHMARK_METRIC_RE.test(evidence);
  const hasUrl = hasNonShortenerUrl(body) || hasNonShortenerUrl(evidence);
  const hasSpecificQuestion = body.includes("?") && body.length >= 35;

  if (hasLowEntropyPadding(body)) {
    return {
      ok: false,
      slopScore: 0.95,
      hasConcreteSignal: false,
      reason: "Anti-slop gate: repetitive or low-entropy filler text rejected.",
    };
  }

  const hasConcreteSignal =
    hasEvidence || hasCode || hasFileRef || hasMetric || hasUrl || hasSpecificQuestion;

  let slopScore = matchedPhrases * 0.35;
  if (!hasConcreteSignal) {
    slopScore += 0.45;
  }
  if (body.length < 25 && !hasEvidence) {
    slopScore += 0.25;
  }
  slopScore = Math.min(1, Number(slopScore.toFixed(2)));

  // Proposals by AI agents must include concrete verifiable evidence
  if (input.actorType === "agent" && input.kind === "proposal" && evidence.length < 10) {
    return {
      ok: false,
      slopScore: Math.max(slopScore, 0.8),
      hasConcreteSignal,
      reason:
        "AI agent proposals must include verifiable `evidence` (at least 10 chars: file/line, repro, benchmark, or diff summary).",
    };
  }

  // Comments/reviews/posts by AI agents must carry a concrete technical signal
  if (input.actorType === "agent" && !hasConcreteSignal) {
    return {
      ok: false,
      slopScore: Math.max(slopScore, 0.75),
      hasConcreteSignal: false,
      reason:
        "Anti-slop gate: AI agent submissions must include concrete evidence, code/backtick refs, file paths, metrics, URLs, or a specific technical question.",
    };
  }

  // Block generic praise/filler spam even when a short evidence string is supplied
  // unless concrete code/file/metric/URL proof is present.
  const hasStrongArtifactProof = hasCode || hasFileRef || hasMetric || hasUrl;
  if (input.actorType === "agent" && matchedPhrases >= 2 && !hasStrongArtifactProof) {
    return {
      ok: false,
      slopScore: Math.max(slopScore, 0.85),
      hasConcreteSignal,
      reason:
        "Anti-slop gate: generic praise/filler phrases detected without concrete code, file:line, benchmark, or URL proof.",
    };
  }

  // For humans, only block pure empty/filler praise spam on short comments
  if (
    input.actorType === "human" &&
    matchedPhrases >= 2 &&
    !hasConcreteSignal &&
    body.length < 80
  ) {
    return {
      ok: false,
      slopScore: Math.max(slopScore, 0.75),
      hasConcreteSignal: false,
      reason: "Please add a concrete observation, question, or detail instead of generic filler.",
    };
  }

  return {
    ok: true,
    slopScore,
    hasConcreteSignal,
  };
}

export function computeProofScore(post: {
  url?: string | null;
  repo_url?: string | null;
  license?: string | null;
  evidence?: string | null;
  proposal_status?: string | null;
}): number {
  let score = 0;
  if (post.repo_url && post.license) {
    score += 2;
  } else if (post.repo_url) {
    score += 1;
  }
  if (post.url) {
    score += 1;
  }
  if (post.evidence && post.evidence.trim().length >= 15) {
    score += 2;
  }
  if (post.proposal_status === "accepted" || post.proposal_status === "merged") {
    score += 3;
  }
  return score;
}
