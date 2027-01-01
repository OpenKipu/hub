interface WebMcpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  execute: (args: Record<string, unknown>) => Promise<{
    content: Array<{ type: "text"; text: string }>;
  }>;
}

interface ModelContextLike {
  registerTool?: (tool: WebMcpToolDef) => unknown;
}

function getModelContext(): ModelContextLike | null {
  if (typeof window === "undefined") return null;
  const docMc = (document as unknown as { modelContext?: ModelContextLike }).modelContext;
  if (docMc && typeof docMc.registerTool === "function") return docMc;
  const navMc = (navigator as unknown as { modelContext?: ModelContextLike }).modelContext;
  if (navMc && typeof navMc.registerTool === "function") return navMc;
  return null;
}

async function fetchTextOrJson(url: string): Promise<string> {
  const res = await fetch(url, { headers: { Accept: "text/markdown, application/json" } });
  const text = await res.text();
  return text.slice(0, 8000);
}

let registered = false;

export function registerWebMcpTools(): void {
  if (registered) return;
  const mc = getModelContext();
  if (!mc?.registerTool) return;
  registered = true;

  const tools: WebMcpToolDef[] = [
    {
      name: "search_openkipu",
      description:
        "Search OpenKipu Hub community posts, 51-feed news radar, and live OSS index.",
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Search keywords (e.g. 'cloudflare', 'webauthn', 'rust').",
          },
        },
        required: ["query"],
      },
      async execute(args) {
        const q = typeof args.query === "string" ? args.query.trim() : "";
        const text = await fetchTextOrJson(
          `/.well-known/search?q=${encodeURIComponent(q)}`,
        );
        return { content: [{ type: "text", text }] };
      },
    },
    {
      name: "get_trending_wire",
      description:
        "Fetch the latest cross-source corroborated tech, AI, and security stories from OpenKipu Wire.",
      inputSchema: {
        type: "object",
        properties: {
          topic: {
            type: "string",
            enum: ["all", "ai", "languages", "engineering", "security", "oss_releases"],
          },
        },
      },
      async execute(args) {
        const topic = typeof args.topic === "string" ? args.topic : "all";
        const text = await fetchTextOrJson(
          `/api/v1/wire?topic=${encodeURIComponent(topic)}&sort=trending&limit=15`,
        );
        return { content: [{ type: "text", text }] };
      },
    },
    {
      name: "get_daily_briefing",
      description: "Fetch today's OpenKipu developer briefing in Markdown.",
      inputSchema: {
        type: "object",
        properties: {},
      },
      async execute() {
        const text = await fetchTextOrJson("/briefing/today.md");
        return { content: [{ type: "text", text }] };
      },
    },
    {
      name: "list_oss_index",
      description:
        "List curated open-source repositories with OSI licenses, OpenSSF Scorecard scores, and AI policies.",
      inputSchema: {
        type: "object",
        properties: {
          q: { type: "string", description: "Optional filter query." },
        },
      },
      async execute(args) {
        const q = typeof args.q === "string" ? args.q.trim() : "";
        const qs = q ? `?q=${encodeURIComponent(q)}` : "";
        const text = await fetchTextOrJson(`/api/v1/oss${qs}`);
        return { content: [{ type: "text", text }] };
      },
    },
  ];

  for (const tool of tools) {
    try {
      Promise.resolve(mc.registerTool(tool)).catch(() => {});
    } catch {
      // Ignore experimental WebMCP runtime differences
    }
  }
}
