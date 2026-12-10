// ─────────────────────────────────────────────────────────────────────────────
// EXAMPLE system definition. Files starting with "_" are ignored.
// Copy the pattern into cooper.js, visine.js, ... and fill in the real API.
// ─────────────────────────────────────────────────────────────────────────────
export default {
  name: "Example CRM",
  description: "Customer accounts, deals and activity",

  // Environment variables (in the project's .env) that must be set,
  // otherwise this system is skipped.
  requires: ["EXAMPLE_URL", "EXAMPLE_TOKEN"],

  // ${NAME} is replaced with the value from .env at call time.
  baseUrl: "${EXAMPLE_URL}",
  headers: { Authorization: "Bearer ${EXAMPLE_TOKEN}" },
  timeoutMs: 20000,

  tools: [
    // 1) Search: GET /api/customers?q=...&status=...
    {
      name: "search_customers",
      // The AI decides when to call a tool from this text: say what it returns and when to use it.
      description: "Search customers by name, city or industry. Returns id, name, industry, owner, annual revenue and status. Use for questions about our customers.",
      params: {
        query: { type: "string", description: "Name, city or industry keyword", required: true },
        status: { enum: ["active", "prospect", "churned"], description: "Optional status filter" },
      },
      path: "/api/customers",
      query: { query: "q", status: "status" }, // input name -> URL query parameter
      result: { path: "data", pick: ["id", "name", "industry", "owner.name", "annualRevenue", "status"], limit: 20 },
    },

    // 2) Details by id: GET /api/customers/{id}
    {
      name: "get_customer",
      description: "Full details of one customer by id (from search_customers): contacts, products in use, open deals.",
      params: { id: { type: "string", description: "Customer id", required: true } },
      path: "/api/customers/{id}",
      result: { omit: ["internalNotes", "bankDetails"] },
    },

    // 3) Anything the simple REST pattern can't express: write a run() function.
    //    ctx.fetchJson({ path, query, result }) calls this system's API with its auth.
    {
      name: "pipeline_summary",
      description: "Open sales pipeline totals by stage for the current quarter.",
      params: {},
      async run(input, ctx) {
        const deals = await ctx.fetchJson({ path: "/api/deals", fixedQuery: { status: "open" }, result: { path: "data", limit: 1000 } });
        const byStage = {};
        for (const d of deals.items ?? []) byStage[d.stage] = (byStage[d.stage] ?? 0) + (d.value ?? 0);
        return { asOf: new Date().toISOString(), byStage, openDeals: deals.total };
      },
    },

    // 4) Writes are off by default. Only add one when users really need the AI to act,
    //    and set write: true (the app then shows it as "may change data").
    // {
    //   name: "create_follow_up",
    //   description: "Create a follow-up task for a customer. Only when the user explicitly asks.",
    //   params: { customerId: { type: "string", required: true }, task: { type: "string", required: true } },
    //   method: "POST", path: "/api/customers/{customerId}/tasks", body: ["task"], write: true,
    // },
  ],
};
