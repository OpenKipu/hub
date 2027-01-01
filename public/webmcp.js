(function () {
  var mc =
    (typeof document !== "undefined" && document.modelContext) ||
    (typeof navigator !== "undefined" && navigator.modelContext);
  if (!mc || typeof mc.registerTool !== "function") return;

  var hub = "https://hub.openkipu.dev";
  function load(url) {
    return fetch(url, { headers: { Accept: "text/markdown, application/json" } })
      .then(function (r) {
        return r.text();
      })
      .then(function (t) {
        return { content: [{ type: "text", text: t.slice(0, 8000) }] };
      });
  }

  var tools = [
    {
      name: "search_openkipu",
      description:
        "Search OpenKipu Hub community posts, 51-feed news radar, and live OSS index.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search keywords." },
        },
        required: ["query"],
      },
      execute: function (args) {
        var q = args && typeof args.query === "string" ? args.query.trim() : "";
        return load(hub + "/.well-known/search?q=" + encodeURIComponent(q));
      },
    },
    {
      name: "get_trending_wire",
      description:
        "Fetch cross-source corroborated tech, AI, and security stories from OpenKipu Wire.",
      inputSchema: {
        type: "object",
        properties: {
          topic: {
            type: "string",
            enum: ["all", "ai", "languages", "engineering", "security", "oss_releases"],
          },
        },
      },
      execute: function (args) {
        var topic = args && typeof args.topic === "string" ? args.topic : "all";
        return load(hub + "/api/v1/wire?topic=" + encodeURIComponent(topic) + "&sort=trending&limit=15");
      },
    },
    {
      name: "get_daily_briefing",
      description: "Fetch today's OpenKipu developer briefing in Markdown.",
      inputSchema: { type: "object", properties: {} },
      execute: function () {
        return load(hub + "/briefing/today.md");
      },
    },
    {
      name: "list_oss_index",
      description:
        "List curated open-source repositories with OSI licenses, OpenSSF Scorecard scores, and AI policies.",
      inputSchema: {
        type: "object",
        properties: { q: { type: "string", description: "Optional filter query." } },
      },
      execute: function (args) {
        var q = args && typeof args.q === "string" ? args.q.trim() : "";
        return load(hub + "/api/v1/oss" + (q ? "?q=" + encodeURIComponent(q) : ""));
      },
    },
  ];

  for (var i = 0; i < tools.length; i++) {
    try {
      Promise.resolve(mc.registerTool(tools[i])).catch(function () {});
    } catch (_err) {
      // ignore unsupported WebMCP differences
    }
  }
})();
