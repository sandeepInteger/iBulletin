#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// Integer MCP Gateway
//
// One MCP server that gives AI agents safe, read-only access to Integer's
// internal systems (Cooper, Visine, ISmart, IScript, HRMS, ...).
// Each system is described in mcp-gateway/systems/<name>.js. Nothing in the
// systems themselves needs to change: the gateway calls their existing APIs.
//
// Run modes
//   node mcp-gateway/server.js              stdio (Integer AI starts it for you)
//   node mcp-gateway/server.js --http 4100  HTTP at http://localhost:4100/mcp
//                                           (for other apps / a central server;
//                                           set GATEWAY_TOKEN to require a token)
// ─────────────────────────────────────────────────────────────────────────────
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { fileURLToPath, pathToFileURL } from "node:url";
import dotenv from "dotenv";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { runRestTool, expandEnv } from "./lib/rest.js";
import { logCall, logInfo } from "./lib/log.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Secrets live in the project's .env. quiet: stdout must carry only MCP messages.
dotenv.config({ path: path.join(HERE, "..", ".env"), quiet: true });

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
const humanize = (s) => s.replace(/[_-]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());

// ───────── Load system definitions ─────────

async function loadSystems() {
  const dir = path.join(HERE, "systems");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".js") && !f.startsWith("_")).sort();
  const systems = [];
  for (const file of files) {
    const def = (await import(pathToFileURL(path.join(dir, file)).href)).default;
    if (!def?.name) {
      logInfo(`skip ${file}: no default export with a name`);
      continue;
    }
    const missing = (def.requires ?? []).filter((v) => !process.env[v]);
    if (missing.length) {
      logInfo(`skip ${def.name}: set ${missing.join(", ")} in .env`);
      continue;
    }
    const tools = (def.tools ?? []).filter((t) => t && t.name);
    if (!tools.length) {
      logInfo(`skip ${def.name}: no tools defined yet`);
      continue;
    }
    systems.push({ ...def, tools });
  }
  return systems;
}

// Tool parameters are declared as plain objects; turn them into a zod schema.
function zodShape(params = {}) {
  const shape = {};
  for (const [key, p] of Object.entries(params)) {
    let s =
      p.type === "number" ? z.number() :
      p.type === "integer" ? z.number().int() :
      p.type === "boolean" ? z.boolean() :
      p.enum ? z.enum(p.enum) :
      z.string();
    if (p.description) s = s.describe(p.description);
    if (!p.required) s = s.optional();
    shape[key] = s;
  }
  return shape;
}

function buildServer(systems) {
  const server = new McpServer({ name: "integer-gateway", version: "1.0.0" });

  for (const system of systems) {
    for (const tool of system.tools) {
      const name = `${slug(system.name)}_${tool.name}`.slice(0, 64);
      const write = Boolean(tool.write);
      server.registerTool(
        name,
        {
          title: `${system.name}: ${tool.title ?? humanize(tool.name)}`,
          description: `[${system.name}] ${tool.description}`,
          inputSchema: zodShape(tool.params),
          annotations: { readOnlyHint: !write, destructiveHint: write ? true : undefined, openWorldHint: false },
        },
        async (input) => {
          const started = Date.now();
          try {
            const ctx = { env: process.env, expandEnv, fetchJson: (opts) => runRestTool(system, { ...tool, ...opts }, input) };
            const result = typeof tool.run === "function" ? await tool.run(input, ctx) : await runRestTool(system, tool, input);
            logCall({ system: system.name, tool: tool.name, input, ms: Date.now() - started, ok: true });
            return { content: [{ type: "text", text: typeof result === "string" ? result : JSON.stringify(result) }] };
          } catch (err) {
            logCall({ system: system.name, tool: tool.name, input, ms: Date.now() - started, ok: false, error: err.message });
            return { isError: true, content: [{ type: "text", text: `${system.name}: ${err.message}` }] };
          }
        }
      );
    }
  }
  return server;
}

// ───────── Start ─────────

const systems = await loadSystems();
logInfo(`ready: ${systems.map((s) => `${s.name} (${s.tools.length})`).join(", ") || "no systems configured yet"}`);

const httpFlag = process.argv.indexOf("--http");
if (httpFlag === -1) {
  await buildServer(systems).connect(new StdioServerTransport());
} else {
  const port = Number(process.argv[httpFlag + 1]) || 4100;
  const token = process.env.GATEWAY_TOKEN;
  http
    .createServer(async (req, res) => {
      if (!req.url.startsWith("/mcp")) return res.writeHead(404).end();
      if (token && req.headers.authorization !== `Bearer ${token}`) return res.writeHead(401).end("unauthorized");
      if (req.method !== "POST") return res.writeHead(405).end(); // stateless: no GET stream / DELETE session
      let body = "";
      for await (const chunk of req) body += chunk;
      // Stateless mode: a fresh server per request, so no session state to manage.
      const server = buildServer(systems);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on("close", () => {
        transport.close();
        server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined);
    })
    .listen(port, () => {
      console.log(`Integer MCP Gateway on http://localhost:${port}/mcp${token ? " (token required)" : " (no token set: use only on a trusted network)"}`);
    });
}
