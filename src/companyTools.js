// ─────────────────────────────────────────────────────────────────────────────
// Company tools written in code. For systems that already have an MCP server,
// connect them in Settings → Connected systems (or mcp-servers.json) instead.
// Plug other internal systems in here (CRM, ticketing, wiki,
// data warehouse, ...). Every tool you add becomes available to the agent,
// which uses it alongside web search when a question needs internal data.
//
// Each entry needs:
//   definition: a Claude tool definition (name, description, input_schema)
//   label(input): short text shown to the user while the tool runs
//   run(input):   async function returning a string or JSON-serializable value
//
// Tips
//  - Write the description for the model: say what data the tool returns and
//    when to use it ("Use this to look up a customer's open deals ...").
//  - Return compact, relevant data. Large dumps slow the agent down.
//  - Keep tools read-only unless you add an approval step.
// ─────────────────────────────────────────────────────────────────────────────

import { ToolError } from "@anthropic-ai/sdk/lib/tools/ToolError";
import { getMcpToolset } from "./mcp.js";

export const companyTools = [
  // Example: uncomment and point it at your system.
  //
  // {
  //   definition: {
  //     name: "search_crm_accounts",
  //     description:
  //       "Search the company CRM for customer accounts. Returns name, industry, " +
  //       "annual revenue, owner and open opportunities. Use when the user asks " +
  //       "about our customers, deals or pipeline.",
  //     input_schema: {
  //       type: "object",
  //       properties: { query: { type: "string", description: "Company name or keyword" } },
  //       required: ["query"],
  //       additionalProperties: false,
  //     },
  //     strict: true,
  //   },
  //   label: ({ query }) => `Checking CRM for "${query}"`,
  //   async run({ query }) {
  //     const res = await fetch(`https://crm.example.internal/api/accounts?q=${encodeURIComponent(query)}`, {
  //       headers: { Authorization: `Bearer ${process.env.CRM_TOKEN}` },
  //     });
  //     return await res.json();
  //   },
  // },
];

/**
 * Every tool the agent can use for company data this turn: the code-defined
 * tools above plus the tools of all connected MCP servers (see src/mcp.js).
 */
export async function getCompanyToolset() {
  const mcp = await getMcpToolset();
  const all = [
    ...companyTools.map((t) => ({
      definition: t.definition,
      label: t.label ?? (() => `Checking company data (${t.definition.name})`),
      run: t.run,
    })),
    ...mcp.tools,
  ];
  const byName = new Map(all.map((t) => [t.definition.name, t]));
  const systems = [...mcp.systems];
  if (companyTools.length) systems.push({ name: "Built-in company tools", description: "", toolCount: companyTools.length });

  return {
    definitions: all.map((t) => t.definition),
    systems,
    label: (name, input) => byName.get(name)?.label(input ?? {}) ?? `Checking company data (${name})`,
    async run(name, input) {
      const tool = byName.get(name);
      if (!tool) return { content: `Unknown tool: ${name}`, is_error: true };
      try {
        const result = await tool.run(input ?? {});
        return { content: typeof result === "string" || Array.isArray(result) ? result : JSON.stringify(result) };
      } catch (err) {
        // ToolError (from MCP servers reporting an error) carries ready-made content.
        if (err instanceof ToolError) return { content: err.content, is_error: true };
        return { content: `The tool failed: ${err.message}`, is_error: true };
      }
    },
  };
}
