// Simple JSON-file storage for company settings and conversations.
// Swap for a real database when you move to multi-user hosting.
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const DATA_DIR = path.resolve("data");
const CONV_DIR = path.join(DATA_DIR, "conversations");
const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");

export const DEFAULT_SETTINGS = {
  assistantName: "Integer AI",
  company: {
    name: "",
    industry: "",
    whatWeDo: "",
    businessAreas: "",
    products: "",
    customers: "",
    regions: "",
    competitors: "",
    goals: "",
    futurePlans: "",
    constraints: "",
    notes: "",
  },
  researchDepth: "standard", // quick | standard | deep
};

async function ensureDirs() {
  await fs.mkdir(CONV_DIR, { recursive: true });
}

export async function getSettings() {
  await ensureDirs();
  try {
    const saved = JSON.parse(await fs.readFile(SETTINGS_FILE, "utf8"));
    return {
      ...DEFAULT_SETTINGS,
      ...saved,
      company: { ...DEFAULT_SETTINGS.company, ...(saved.company || {}) },
    };
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

export async function saveSettings(input) {
  const current = await getSettings();
  const next = {
    assistantName: String(input.assistantName ?? current.assistantName).trim().slice(0, 60) || "Integer AI",
    researchDepth: ["quick", "standard", "deep"].includes(input.researchDepth)
      ? input.researchDepth
      : current.researchDepth,
    company: { ...current.company },
  };
  for (const key of Object.keys(DEFAULT_SETTINGS.company)) {
    if (input.company && typeof input.company[key] === "string") {
      next.company[key] = input.company[key].slice(0, 5000);
    }
  }
  await ensureDirs();
  await fs.writeFile(SETTINGS_FILE, JSON.stringify(next, null, 2));
  return next;
}

// ---- Company knowledge (documents an admin uploads once in Settings) ----
// The text of every document goes into the assistant's instructions, so its
// size is capped to keep answers fast and costs predictable.

const KNOWLEDGE_DIR = path.join(DATA_DIR, "knowledge");
export const KNOWLEDGE_LIMIT_CHARS = 400_000; // roughly 100k tokens in total

export async function listKnowledge({ withText = false } = {}) {
  await fs.mkdir(KNOWLEDGE_DIR, { recursive: true });
  const docs = [];
  for (const f of (await fs.readdir(KNOWLEDGE_DIR)).filter((n) => n.endsWith(".json"))) {
    try {
      const d = JSON.parse(await fs.readFile(path.join(KNOWLEDGE_DIR, f), "utf8"));
      docs.push(withText ? d : { ...d, text: undefined });
    } catch {
      /* skip unreadable file */
    }
  }
  return docs.sort((a, b) => a.addedAt.localeCompare(b.addedAt));
}

export async function addKnowledge({ name, kind, detail, text }) {
  const used = (await listKnowledge()).reduce((n, d) => n + d.chars, 0);
  if (used + text.length > KNOWLEDGE_LIMIT_CHARS) {
    const err = new Error(
      `"${name}" is too large to add: company documents are limited to about ${Math.round(KNOWLEDGE_LIMIT_CHARS / 2000)} pages of text in total. Remove a document or upload a shorter version.`
    );
    err.userFacing = true;
    throw err;
  }
  const doc = { id: crypto.randomUUID(), name, kind, detail, chars: text.length, addedAt: new Date().toISOString(), text };
  await fs.writeFile(path.join(KNOWLEDGE_DIR, `${doc.id}.json`), JSON.stringify(doc));
  return { ...doc, text: undefined };
}

export async function deleteKnowledge(id) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("Bad document id");
  await fs.rm(path.join(KNOWLEDGE_DIR, `${id}.json`), { force: true });
}

// ---- Conversations ----
// Each conversation keeps two parallel histories:
//   apiMessages: exactly what is sent to Claude. It must be replayed unchanged,
//                including thinking and server-tool blocks.
//   turns:       what the chat UI shows.

function convPath(id) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("Bad conversation id");
  return path.join(CONV_DIR, `${id}.json`);
}

export async function createConversation() {
  await ensureDirs();
  const now = new Date().toISOString();
  const conv = {
    id: crypto.randomUUID(),
    title: "New research",
    createdAt: now,
    updatedAt: now,
    apiMessages: [],
    turns: [],
  };
  await saveConversation(conv);
  return conv;
}

export async function getConversation(id) {
  return JSON.parse(await fs.readFile(convPath(id), "utf8"));
}

export async function saveConversation(conv) {
  conv.updatedAt = new Date().toISOString();
  await fs.writeFile(convPath(conv.id), JSON.stringify(conv));
}

export async function deleteConversation(id) {
  await fs.rm(convPath(id), { force: true });
}

export async function listConversations() {
  await ensureDirs();
  const files = (await fs.readdir(CONV_DIR)).filter((f) => f.endsWith(".json"));
  const items = [];
  for (const f of files) {
    try {
      const c = JSON.parse(await fs.readFile(path.join(CONV_DIR, f), "utf8"));
      if (c.turns.length) items.push({ id: c.id, title: c.title, updatedAt: c.updatedAt });
    } catch {
      /* skip unreadable file */
    }
  }
  return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
