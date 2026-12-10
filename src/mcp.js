// MCP (Model Context Protocol) client: connects the assistant to your company's
// MCP servers so it can call their tools for live data during a conversation.
//
// Servers come from two places:
//   1. mcp-servers.json in the project folder, edited by a developer. Same format
//      as Claude Desktop's config, and the only place local "command" servers
//      can be defined (they start programs on this machine).
//   2. Settings → Connected systems in the app, for remote HTTP servers (URL).
//
// Header values may reference environment variables: "Bearer ${CRM_TOKEN}"
// reads CRM_TOKEN from .env, so secrets don't have to be stored in the app.
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mcpTool } from "@anthropic-ai/sdk/helpers/beta/mcp";

const FILE_CONFIG = path.resolve("mcp-servers.json");
const UI_CONFIG = path.resolve("data", "mcp.json");
const CONNECT_TIMEOUT_MS = 20_000;
const CALL_TIMEOUT_MS = 60_000;
const MAX_RESULT_CHARS = 60_000; // keep one tool result from flooding the conversation

/** live connections: server id -> { client, tools, error, connectedAt, key } */
const connections = new Map();

// ───────── Configuration ─────────

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch (err) {
    if (err.code !== "ENOENT") console.error(`Couldn't read ${path.basename(file)}: ${err.message}`);
    return fallback;
  }
}

async function readUiConfig() {
  const c = await readJson(UI_CONFIG, {});
  return { servers: c.servers ?? [], overrides: c.overrides ?? {} };
}

async function writeUiConfig(cfg) {
  await fs.mkdir(path.dirname(UI_CONFIG), { recursive: true });
  await fs.writeFile(UI_CONFIG, JSON.stringify(cfg, null, 2));
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 20) || "server";

/** All configured servers, with per-server settings (enabled, disabled tools) applied. */
export async function listServerConfigs() {
  const file = await readJson(FILE_CONFIG, {});
  const ui = await readUiConfig();
  const servers = [];

  for (const [name, s] of Object.entries(file.mcpServers ?? {})) {
    const id = `file:${name}`;
    servers.push({
      id,
      name,
      source: "file",
      type: s.command ? "stdio" : "http",
      url: s.url,
      headers: s.headers ?? {},
      command: s.command,
      args: s.args ?? [],
      env: s.env ?? {},
      cwd: s.cwd,
      description: s.description ?? "",
      enabled: ui.overrides[id]?.enabled ?? s.enabled !== false,
      disabledTools: ui.overrides[id]?.disabledTools ?? [],
    });
  }
  for (const s of ui.servers) {
    servers.push({ ...s, source: "ui", type: "http", enabled: s.enabled !== false, disabledTools: s.disabledTools ?? [] });
  }

  // A short, unique prefix per server keeps tool names from colliding.
  const used = new Set();
  for (const s of servers) {
    let p = slug(s.name);
    for (let i = 2; used.has(p); i++) p = `${slug(s.name)}${i}`;
    used.add(p);
    s.prefix = p;
  }
  return servers;
}

const expandEnv = (v) => String(v).replace(/\$\{(\w+)\}/g, (_, k) => process.env[k] ?? "");

/** Fingerprint of everything that affects the connection, to know when to reconnect. */
const connectionKey = (s) => JSON.stringify([s.type, s.url, s.headers, s.command, s.args, s.env]);

// ───────── Connections ─────────

function withTimeout(promise, ms, what) {
  let t;
  return Promise.race([
    promise,
    new Promise((_, rej) => (t = setTimeout(() => rej(new Error(`${what} timed out after ${ms / 1000}s`)), ms))),
  ]).finally(() => clearTimeout(t));
}

async function openClient(server) {
  const client = new Client({ name: "integer-ai", version: "0.1.0" });

  if (server.type === "stdio") {
    const transport = new StdioClientTransport({
      command: server.command,
      args: server.args.map(expandEnv),
      env: { ...getDefaultEnvironment(), ...Object.fromEntries(Object.entries(server.env).map(([k, v]) => [k, expandEnv(v)])) },
      stderr: "pipe",
      cwd: path.resolve(server.cwd ?? "."), // relative paths in args resolve from the project folder
    });
    await withTimeout(client.connect(transport), CONNECT_TIMEOUT_MS, "Starting the server");
    return client;
  }

  const url = new URL(server.url);
  const headers = Object.fromEntries(Object.entries(server.headers).map(([k, v]) => [k, expandEnv(v)]));
  try {
    // Current MCP servers speak "Streamable HTTP" ...
    await withTimeout(client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } })), CONNECT_TIMEOUT_MS, "Connecting");
    return client;
  } catch (err) {
    // ... older ones use HTTP + Server-Sent Events.
    const legacy = new Client({ name: "integer-ai", version: "0.1.0" });
    try {
      await withTimeout(
        legacy.connect(new SSEClientTransport(url, { requestInit: { headers } })),
        CONNECT_TIMEOUT_MS,
        "Connecting"
      );
      return legacy;
    } catch {
      throw err; // report the Streamable HTTP error, it is usually the more useful one
    }
  }
}

async function listAllTools(client) {
  // A server with no tools (e.g. the gateway before any system is configured)
  // doesn't advertise the tools capability: that's "0 tools", not an error.
  if (!client.getServerCapabilities()?.tools) return [];
  const tools = [];
  let cursor;
  do {
    const page = await client.listTools(cursor ? { cursor } : undefined);
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  return tools;
}

function friendlyConnectError(err) {
  const m = err?.message ?? String(err);
  if (/401|unauthori[sz]ed/i.test(m)) return "The server rejected the credentials (401). Check the authorization header or token.";
  if (/403|forbidden/i.test(m)) return "Access denied (403). The token may lack permission.";
  if (/404/.test(m)) return "Nothing found at that URL (404). Check the server address, it often ends in /mcp.";
  if (/ENOTFOUND|ECONNREFUSED|fetch failed|EAI_AGAIN/i.test(m)) return "Couldn't reach the server. Check the URL and that this machine can access it.";
  if (/ENOENT|spawn/i.test(m)) return "Couldn't start the command. Check that it is installed on this machine.";
  return m;
}

/** Connects (or reuses the connection to) one server. Never throws: errors are stored. */
async function ensureConnected(server, { force = false } = {}) {
  const key = connectionKey(server);
  const existing = connections.get(server.id);
  if (existing && !force && existing.key === key && existing.client) return existing;
  if (existing?.client) await existing.client.close().catch(() => {});

  const entry = { key, client: null, tools: [], error: null, connectedAt: null };
  connections.set(server.id, entry);
  try {
    entry.client = await openClient(server);
    entry.client.onclose = () => {
      // Drop the connection so the next request reconnects.
      if (connections.get(server.id) === entry) entry.client = null;
    };
    entry.tools = (await withTimeout(listAllTools(entry.client), CONNECT_TIMEOUT_MS, "Listing tools")).sort((a, b) => a.name.localeCompare(b.name));
    entry.connectedAt = new Date().toISOString();
  } catch (err) {
    entry.error = friendlyConnectError(err);
    if (entry.client) await entry.client.close().catch(() => {});
    entry.client = null;
  }
  return entry;
}

export async function disconnect(id) {
  const c = connections.get(id);
  if (c?.client) await c.client.close().catch(() => {});
  connections.delete(id);
}

// ───────── What the agent uses ─────────

const humanize = (name) => name.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();

/** True when the server says a tool may change data (or doesn't say it's read-only). */
const mayChangeData = (t) => t.annotations?.readOnlyHint !== true;

/**
 * Tools from every enabled, connected server, ready for the agent loop.
 * @returns {Promise<{tools: {definition: object, label: Function, run: Function}[], systems: {name: string, description: string, toolCount: number}[]}>}
 */
export async function getMcpToolset() {
  const servers = (await listServerConfigs()).filter((s) => s.enabled);
  const tools = [];
  const systems = [];

  const entries = await Promise.all(servers.map((s) => ensureConnected(s).then((e) => [s, e])));
  for (const [server, entry] of entries) {
    if (!entry.client) continue;
    const enabled = entry.tools.filter((t) => !server.disabledTools.includes(t.name));
    if (!enabled.length) continue;
    systems.push({ name: server.name, description: server.description, toolCount: enabled.length });

    for (const t of enabled) {
      const name = `${server.prefix}__${t.name}`.slice(0, 64).replace(/[^a-zA-Z0-9_-]/g, "_");
      // The SDK helper converts the MCP tool into a Claude tool whose run() calls the server.
      const runnable = mcpTool(t, {
        callTool: (params) => {
          const live = connections.get(server.id)?.client;
          if (!live) throw new Error(`${server.name} is not connected right now.`);
          return live.callTool(params, undefined, { timeout: CALL_TIMEOUT_MS });
        },
      });
      const { run, parse, ...definition } = runnable;
      definition.name = name;
      definition.description = `[${server.name}] ${t.description || humanize(t.name)}`.slice(0, 4000);

      tools.push({
        definition,
        label: (input) => {
          const hint = Object.values(input ?? {}).find((v) => typeof v === "string" && v.length < 60);
          // Gateway tools already carry "System: Action" titles; others get the server name.
          const what = t.title?.includes(":") ? t.title : `${server.name}: ${humanize(t.title || t.name)}`;
          return `${what}${hint ? ` "${hint}"` : ""}`;
        },
        run: async (input) => {
          try {
            return limitResult(await run(input));
          } catch (err) {
            // Connection dropped: reconnect once and retry.
            if (!connections.get(server.id)?.client) {
              const again = await ensureConnected(server, { force: true });
              if (again.client) return limitResult(await run(input));
            }
            throw err;
          }
        },
      });
    }
  }
  return { tools, systems };
}

function limitResult(result) {
  if (typeof result === "string") {
    return result.length > MAX_RESULT_CHARS ? result.slice(0, MAX_RESULT_CHARS) + "\n…(result truncated)" : result;
  }
  let budget = MAX_RESULT_CHARS;
  return result.map((block) => {
    if (block.type !== "text") return block;
    const text = block.text.length > budget ? block.text.slice(0, Math.max(0, budget)) + "\n…(result truncated)" : block.text;
    budget -= text.length;
    return { ...block, text };
  });
}

// ───────── Settings screen ─────────

function describe(server, entry) {
  return {
    id: server.id,
    name: server.name,
    source: server.source,
    type: server.type,
    address: server.type === "stdio" ? [server.command, ...server.args].join(" ") : server.url,
    headerNames: Object.keys(server.headers ?? {}),
    description: server.description,
    enabled: server.enabled,
    status: !server.enabled ? "off" : entry?.client ? "connected" : entry?.error ? "error" : "not_connected",
    error: entry?.error ?? null,
    tools: (entry?.tools ?? []).map((t) => ({
      name: t.name,
      title: t.title || humanize(t.name),
      description: t.description ?? "",
      enabled: !server.disabledTools.includes(t.name),
      mayChangeData: mayChangeData(t),
    })),
  };
}

export async function listServersWithStatus({ connect = true } = {}) {
  const servers = await listServerConfigs();
  return Promise.all(
    servers.map(async (s) => describe(s, s.enabled && connect ? await ensureConnected(s) : connections.get(s.id)))
  );
}

export async function addServer({ name, url, headers = {}, description = "" }) {
  name = String(name ?? "").trim().slice(0, 40);
  if (!name) throw userError("Give the system a name, e.g. CRM.");
  try {
    const u = new URL(String(url).trim());
    if (!/^https?:$/.test(u.protocol)) throw new Error();
  } catch {
    throw userError("Enter the server's full web address, starting with https://");
  }
  const cfg = await readUiConfig();
  const all = await listServerConfigs();
  if (all.some((s) => s.name.toLowerCase() === name.toLowerCase())) throw userError(`A system called "${name}" already exists.`);
  const server = { id: `ui:${crypto.randomUUID()}`, name, url: String(url).trim(), headers: cleanHeaders(headers), description: String(description).slice(0, 500), enabled: true, disabledTools: [] };
  cfg.servers.push(server);
  await writeUiConfig(cfg);
  const full = (await listServerConfigs()).find((s) => s.id === server.id);
  return describe(full, await ensureConnected(full, { force: true }));
}

export async function updateServer(id, patch) {
  const cfg = await readUiConfig();
  const fields = {};
  if (typeof patch.enabled === "boolean") fields.enabled = patch.enabled;
  if (Array.isArray(patch.disabledTools)) fields.disabledTools = patch.disabledTools.map(String);

  if (id.startsWith("file:")) {
    cfg.overrides[id] = { ...cfg.overrides[id], ...fields };
  } else {
    const s = cfg.servers.find((x) => x.id === id);
    if (!s) throw userError("That system no longer exists.");
    Object.assign(s, fields);
    if (typeof patch.description === "string") s.description = patch.description.slice(0, 500);
  }
  await writeUiConfig(cfg);
  if (fields.enabled === false) await disconnect(id);
  const server = (await listServerConfigs()).find((s) => s.id === id);
  return describe(server, server.enabled ? await ensureConnected(server) : null);
}

export async function reconnectServer(id) {
  const server = (await listServerConfigs()).find((s) => s.id === id);
  if (!server) throw userError("That system no longer exists.");
  return describe(server, await ensureConnected(server, { force: true }));
}

export async function removeServer(id) {
  if (id.startsWith("file:")) throw userError("This system is defined in mcp-servers.json. Remove it there, or switch it off here.");
  const cfg = await readUiConfig();
  cfg.servers = cfg.servers.filter((s) => s.id !== id);
  await writeUiConfig(cfg);
  await disconnect(id);
}

function cleanHeaders(h) {
  const out = {};
  for (const [k, v] of Object.entries(h ?? {})) {
    const key = String(k).trim();
    if (key && /^[A-Za-z0-9-]+$/.test(key) && String(v).trim()) out[key] = String(v).trim();
  }
  return out;
}

const userError = (msg) => Object.assign(new Error(msg), { userFacing: true });

export async function closeAll() {
  await Promise.all([...connections.keys()].map(disconnect));
}
