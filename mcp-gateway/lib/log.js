// Audit log: one JSON line per tool call in mcp-gateway/logs/calls.log.
// Never writes to stdout (that channel carries MCP messages in stdio mode).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "logs");
fs.mkdirSync(DIR, { recursive: true });
const FILE = path.join(DIR, "calls.log");

export function logCall({ system, tool, input, ms, ok, error }) {
  const entry = { at: new Date().toISOString(), system, tool, input: JSON.stringify(input ?? {}).slice(0, 500), ms, ok, ...(error && { error }) };
  fs.appendFile(FILE, JSON.stringify(entry) + "\n", () => {});
}

export function logInfo(message) {
  process.stderr.write(`[integer-gateway] ${message}\n`);
}
