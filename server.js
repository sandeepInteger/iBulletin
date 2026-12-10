import "dotenv/config";
import express from "express";
import multer from "multer";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runResearchTurn, friendlyError, MODEL, COMPACT_AT, CONTEXT_LIMIT } from "./src/agent.js";
import { fileToContentBlock, fileToText, ACCEPTED_EXTENSIONS, KNOWLEDGE_EXTENSIONS } from "./src/files.js";
import { companyTools } from "./src/companyTools.js";
import {
  listServerConfigs,
  listServersWithStatus,
  addServer,
  updateServer,
  reconnectServer,
  removeServer,
  getMcpToolset,
  closeAll,
} from "./src/mcp.js";
import {
  getSettings,
  saveSettings,
  createConversation,
  getConversation,
  saveConversation,
  deleteConversation,
  listConversations,
  listKnowledge,
  addKnowledge,
  deleteKnowledge,
  KNOWLEDGE_LIMIT_CHARS,
} from "./src/store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024, files: 5 },
});

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));
// Front-end libraries served from node_modules (no CDN needed).
app.use("/vendor/marked", express.static(path.join(__dirname, "node_modules/marked/lib")));
app.use("/vendor/dompurify", express.static(path.join(__dirname, "node_modules/dompurify/dist")));

const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

// ---- Status & settings ----

app.get("/api/status", wrap(async (_req, res) => {
  const settings = await getSettings();
  res.json({
    hasKey: Boolean(process.env.ANTHROPIC_API_KEY),
    model: MODEL,
    assistantName: settings.assistantName,
    companyName: settings.company.name,
    companyConfigured: Object.values(settings.company).some((v) => v.trim()) || (await listKnowledge()).length > 0,
    companyToolCount: companyTools.length,
    systemCount: (await listServerConfigs()).filter((s) => s.enabled).length,
    acceptedExtensions: ACCEPTED_EXTENSIONS,
  });
}));

app.get("/api/settings", wrap(async (_req, res) => res.json(await getSettings())));
app.put("/api/settings", wrap(async (req, res) => res.json(await saveSettings(req.body ?? {}))));

// ---- Connected systems (MCP servers) ----

const mcpError = (res, err) => {
  if (!err.userFacing) console.error(err);
  res.status(400).json({ error: err.userFacing ? err.message : `Something went wrong: ${err.message}` });
};

app.get("/api/mcp", wrap(async (_req, res) => res.json(await listServersWithStatus())));

app.post("/api/mcp", wrap(async (req, res) => {
  try {
    res.json(await addServer(req.body ?? {}));
  } catch (err) {
    mcpError(res, err);
  }
}));

app.patch("/api/mcp/:id", wrap(async (req, res) => {
  try {
    res.json(await updateServer(req.params.id, req.body ?? {}));
  } catch (err) {
    mcpError(res, err);
  }
}));

app.post("/api/mcp/:id/reconnect", wrap(async (req, res) => {
  try {
    res.json(await reconnectServer(req.params.id));
  } catch (err) {
    mcpError(res, err);
  }
}));

app.delete("/api/mcp/:id", wrap(async (req, res) => {
  try {
    await removeServer(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    mcpError(res, err);
  }
}));

// ---- Company documents (shared knowledge used in every answer) ----

app.get("/api/knowledge", wrap(async (_req, res) => {
  res.json({ docs: await listKnowledge(), limitChars: KNOWLEDGE_LIMIT_CHARS, accepted: KNOWLEDGE_EXTENSIONS });
}));

app.post("/api/knowledge", upload.array("files", 5), wrap(async (req, res) => {
  const added = [];
  const errors = [];
  for (const f of req.files ?? []) {
    try {
      added.push(await addKnowledge(await fileToText(f)));
    } catch (err) {
      if (!err.userFacing) console.error(err);
      const name = Buffer.from(f.originalname, "latin1").toString("utf8");
      errors.push(err.userFacing ? err.message : `Couldn't read "${name}". Is the file damaged or password-protected?`);
    }
  }
  res.json({ added, errors });
}));

app.delete("/api/knowledge/:id", wrap(async (req, res) => {
  await deleteKnowledge(req.params.id);
  res.json({ ok: true });
}));

// ---- Conversations ----

app.get("/api/conversations", wrap(async (_req, res) => res.json(await listConversations())));

app.get("/api/conversations/:id", wrap(async (req, res) => {
  const conv = await getConversation(req.params.id).catch(() => null);
  if (!conv) return res.status(404).json({ error: "Conversation not found" });
  res.json({ id: conv.id, title: conv.title, turns: conv.turns, context: contextInfo(conv) });
}));

/** How full this chat's context is, for the meter in the top bar. */
function contextInfo(conv) {
  const answers = conv.turns.filter((t) => t.role === "assistant");
  const last = answers.at(-1)?.context;
  if (!last) return null;
  return {
    tokens: last.tokens,
    compactAt: COMPACT_AT,
    limit: CONTEXT_LIMIT,
    summarized: answers.some((t) => t.context?.compacted),
  };
}

app.delete("/api/conversations/:id", wrap(async (req, res) => {
  await deleteConversation(req.params.id);
  res.json({ ok: true });
}));

// ---- Chat (Server-Sent Events stream) ----

const busy = new Set(); // one running turn per conversation

app.post("/api/chat", upload.array("files", 5), async (req, res) => {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
  });
  const emit = (type, data) => {
    if (!res.writableEnded) res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const abort = new AbortController();
  res.on("close", () => abort.abort());

  let conv;
  let snapshot = 0;
  try {
    const message = String(req.body.message ?? "").trim();
    const files = req.files ?? [];
    if (!message && !files.length) throw Object.assign(new Error("Type a question or attach a file to get started."), { userFacing: true });

    conv = req.body.conversationId ? await getConversation(req.body.conversationId).catch(() => null) : null;
    conv ??= await createConversation();
    if (busy.has(conv.id)) throw Object.assign(new Error("Still working on your previous message. Please wait for it to finish."), { userFacing: true });
    busy.add(conv.id);
    emit("conversation", { id: conv.id });

    // Build the user turn: attachments first, then the text.
    const content = [];
    const attachments = [];
    if (files.length) emit("activity", { kind: "file", text: `Reading ${files.length === 1 ? "your file" : `${files.length} files`}` });
    for (const f of files) {
      const { block, summary } = await fileToContentBlock(f).catch((e) => {
        throw Object.assign(new Error(e.message.includes(f.originalname) || e.message.startsWith('"') ? e.message : `Couldn't read "${f.originalname}". Is the file damaged or password-protected?`), { userFacing: true });
      });
      content.push(block);
      attachments.push(summary);
    }
    content.push({
      type: "text",
      text: message || "Please review the attached file(s): research what is happening around this topic right now, and give me the options I have.",
    });

    snapshot = conv.apiMessages.length;
    conv.apiMessages.push({ role: "user", content });

    if (!conv.turns.length) {
      conv.title = (message || attachments[0]?.name || "New research").replace(/\s+/g, " ").slice(0, 70);
    }

    const settings = await getSettings();
    const result = await runResearchTurn(conv, settings, emit, abort.signal);

    conv.turns.push({ role: "user", text: message, attachments, at: new Date().toISOString() });
    conv.turns.push({ role: "assistant", ...result, at: new Date().toISOString() });
    await saveConversation(conv);

    emit("done", {
      followups: result.followups,
      sources: result.sources,
      sourcesKind: result.sourcesKind,
      title: conv.title,
      context: contextInfo(conv),
    });
  } catch (err) {
    // Roll back the half-finished turn so the saved history stays valid.
    if (conv) {
      conv.apiMessages.length = snapshot;
      await saveConversation(conv).catch(() => {});
    }
    if (!err.userFacing) console.error(err);
    let message;
    try {
      message = err.userFacing ? err.message : friendlyError(err);
    } catch {
      message = "Something went wrong. Please try again.";
    }
    emit("error", { message });
  } finally {
    if (conv) busy.delete(conv.id);
    res.end();
  }
});

// Upload errors (too large, too many files) and anything unexpected.
app.use((err, _req, res, _next) => {
  console.error(err);
  const message =
    err.code === "LIMIT_FILE_SIZE" ? "That file is larger than 30 MB." :
    err.code === "LIMIT_FILE_COUNT" ? "Please attach at most 5 files at a time." :
    err.message || "Unexpected error";
  if (res.headersSent) {
    if (!res.writableEnded) {
      res.write(`event: error\ndata: ${JSON.stringify({ message })}\n\n`);
      res.end();
    }
    return;
  }
  res.status(400).json({ error: message });
});

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => {
  console.log(`\n  Research assistant running at http://localhost:${port}`);
  console.log(`  Model: ${MODEL}`);
  if (!process.env.ANTHROPIC_API_KEY) console.log("  ⚠  ANTHROPIC_API_KEY is not set. Copy .env.example to .env and add your key.");
  console.log();
  // Connect to company systems in the background so the first question is fast.
  getMcpToolset()
    .then(({ systems }) => systems.length && console.log(`  Connected systems: ${systems.map((s) => `${s.name} (${s.toolCount} tools)`).join(", ")}\n`))
    .catch((err) => console.error("MCP startup:", err.message));
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, async () => {
    await closeAll(); // stops any local MCP server processes
    process.exit(0);
  });
}
