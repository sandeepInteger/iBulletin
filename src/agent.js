// The research loop: streams one assistant turn from Claude, including
// server-side web search / fetch, citations, and (optional) company tools.
import Anthropic from "@anthropic-ai/sdk";
import { buildSystemPrompt } from "./prompt.js";
import { getCompanyToolset } from "./companyTools.js";
import { listKnowledge } from "./store.js";

export const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-5";

// "Research depth" in Settings -> how hard Claude thinks and how much it may search.
const DEPTH = {
  // The model often runs searches in batches from code; each one counts against max_uses,
  // so these are generous. A competitor scan over several market areas needs 40+.
  quick: { effort: "low", searches: 15, fetches: 5 },
  standard: { effort: "medium", searches: 40, fetches: 12 },
  deep: { effort: "high", searches: 80, fetches: 25 },
};

const MAX_LOOPS = 12; // safety cap on pause_turn resumes + company-tool rounds

// Context window management. The model's window is 1M tokens, but long chats get slower,
// costlier and less focused well before that. When a request's input reaches COMPACT_AT,
// the API summarizes the earlier part of the chat (server-side compaction) and continues
// from the summary. The API requires at least 50K.
export const CONTEXT_LIMIT = 1_000_000;
export const COMPACT_AT = Math.min(900_000, Math.max(50_000, Number(process.env.CONTEXT_COMPACT_AT) || 150_000));

/** Tokens the model read for the last sampling step: the size of the conversation's context. */
function contextTokens(usage) {
  if (!usage) return 0;
  const steps = (usage.iterations ?? []).filter((it) => it.type !== "compaction");
  const u = steps.at(-1) ?? usage;
  return (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0);
}

let client;
function getClient() {
  client ??= new Anthropic(); // reads ANTHROPIC_API_KEY from the environment
  return client;
}

const escapeHtml = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function hostname(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Splits the trailing <followups>[...]</followups> line off the reply text. */
export function splitFollowups(text) {
  const m = text.match(/<followups>([\s\S]*?)<\/followups>\s*$/);
  if (!m) return { text: text.replace(/<followups>[\s\S]*$/, "").trimEnd(), followups: [] };
  let followups = [];
  try {
    followups = JSON.parse(m[1]).filter((s) => typeof s === "string").slice(0, 4);
  } catch {
    /* ignore malformed suggestions */
  }
  return { text: text.slice(0, m.index).trimEnd(), followups };
}

/** Converts SDK errors into messages a non-technical user can act on. */
export function friendlyError(err) {
  if (!process.env.ANTHROPIC_API_KEY && /authentication method|api.?key/i.test(err?.message ?? ""))
    return "No API key is set. Add ANTHROPIC_API_KEY to the .env file and restart the app.";
  if (err instanceof Anthropic.AuthenticationError)
    return "The AI service rejected the API key. Ask your admin to check ANTHROPIC_API_KEY in the .env file.";
  if (err instanceof Anthropic.PermissionDeniedError)
    return "This API key isn't allowed to use the selected model or web search. Your admin can enable web search in the Claude Console.";
  if (err instanceof Anthropic.RateLimitError) return "The service is busy right now. Please wait a minute and try again.";
  if (err instanceof Anthropic.BadRequestError) return `The request couldn't be processed: ${err.message}`;
  if (err instanceof Anthropic.APIConnectionError) return "Couldn't reach the AI service. Please check the internet connection and try again.";
  if (err instanceof Anthropic.APIError && err.status >= 500)
    return "The AI service had a temporary problem. Please try again in a moment.";
  if (err?.name === "AbortError" || err instanceof Anthropic.APIUserAbortError) return "Stopped.";
  return `Something went wrong: ${err?.message ?? err}`;
}

/**
 * Runs one assistant turn. conv.apiMessages must already end with the new user message.
 * Appends Claude's replies (and any tool results) to conv.apiMessages.
 *
 * @param {object} conv      conversation (see store.js)
 * @param {object} settings  saved settings (company profile, depth)
 * @param {(type: string, data: object) => void} emit  sends progress to the browser
 * @param {AbortSignal} signal
 * @returns {Promise<{text: string, followups: string[], sources: object[], activity: object[]}>}
 */
export async function runResearchTurn(conv, settings, emit, signal) {
  const depth = DEPTH[settings.researchDepth] ?? DEPTH.standard;
  // Code-defined tools plus every connected MCP server's tools (fresh each turn).
  const toolset = await getCompanyToolset();
  const customTools = toolset.definitions;

  const system = buildSystemPrompt(settings, {
    budget: depth,
    systems: toolset.systems,
    knowledge: await listKnowledge({ withText: true }),
  });
  const tools = [
    { type: "web_search_20260209", name: "web_search", max_uses: depth.searches },
    { type: "web_fetch_20260209", name: "web_fetch", max_uses: depth.fetches },
    ...customTools,
  ];

  const sources = []; // cited sources, numbered in order of first citation
  const sourceIndex = new Map(); // url -> number
  const reviewed = new Map(); // url -> {title, domain}: every search result seen
  const activity = []; // research steps shown in the UI
  let display = ""; // reply text with citation markers, as shown to the user
  let compacted = false; // earlier turns were summarized during this turn
  let lastUsage;

  const recentSteps = [];
  const step = (item) => {
    // The search tool can report the same search twice; show each step once.
    const key = JSON.stringify(item);
    if (recentSteps.includes(key)) return;
    recentSteps.push(key);
    if (recentSteps.length > 4) recentSteps.shift();
    activity.push(item);
    emit("activity", item);
  };

  for (let loop = 0; loop < MAX_LOOPS; loop++) {
    const stream = getClient().beta.messages.stream(
      {
        model: MODEL,
        max_tokens: 64000,
        system,
        tools,
        messages: conv.apiMessages,
        output_config: { effort: depth.effort },
        cache_control: { type: "ephemeral" },
        // Summarize older turns once the chat gets long (see COMPACT_AT).
        context_management: {
          edits: [{ type: "compact_20260112", trigger: { type: "input_tokens", value: COMPACT_AT } }],
        },
        // If the model declines a request, the API retries it on a fallback model
        // chosen by the refusal category, inside the same call.
        betas: ["server-side-fallback-2026-07-01", "compact-2026-01-12"],
        fallbacks: "default",
      },
      { signal }
    );

    const toolInputJson = new Map(); // block index -> partial JSON for tool inputs
    const blockTypes = new Map(); // block index -> block snapshot at start
    const pendingCites = new Map(); // text block index -> citations to place after its text

    for await (const event of stream) {
      if (event.type === "content_block_start") {
        const block = event.content_block;
        blockTypes.set(event.index, block);

        if (block.type === "server_tool_use" || block.type === "tool_use") {
          toolInputJson.set(event.index, "");
        } else if (block.type === "web_search_tool_result") {
          const results = Array.isArray(block.content) ? block.content : [];
          for (const r of results) {
            if (r.url && !reviewed.has(r.url)) reviewed.set(r.url, { title: r.title || hostname(r.url), domain: hostname(r.url) });
          }
          step({
            kind: "results",
            text: results.length ? `Found ${results.length} sources` : "No results for that search",
            domains: [...new Set(results.map((r) => hostname(r.url)))].slice(0, 6),
          });
        } else if (block.type === "web_fetch_tool_result") {
          const ok = block.content?.type !== "web_fetch_tool_error";
          step({ kind: "results", text: ok ? "Read the page" : "Couldn't open that page" });
        } else if (block.type === "compaction") {
          compacted = true;
          step({ kind: "memory", text: "This chat is long, so I summarized the earlier part to stay fast and focused" });
        } else if (block.type === "text" && !display) {
          emit("writing", {});
        }
      } else if (event.type === "content_block_delta") {
        const d = event.delta;
        if (d.type === "text_delta") {
          // The browser hides the trailing <followups> line while it streams in.
          display += d.text;
          emit("text", { text: d.text });
        } else if (d.type === "input_json_delta" && toolInputJson.has(event.index)) {
          toolInputJson.set(event.index, toolInputJson.get(event.index) + d.partial_json);
        } else if (d.type === "citations_delta" && d.citation?.url) {
          const list = pendingCites.get(event.index) ?? [];
          list.push(d.citation);
          pendingCites.set(event.index, list);
        }
      } else if (event.type === "content_block_stop") {
        const block = blockTypes.get(event.index);
        if (!block) continue;

        if (block.type === "server_tool_use" || block.type === "tool_use") {
          // The input arrives either whole at block start or streamed as JSON fragments.
          let input = block.input && Object.keys(block.input).length ? block.input : {};
          try {
            const streamed = toolInputJson.get(event.index);
            if (streamed) input = JSON.parse(streamed);
          } catch {
            /* partial input; label falls back below */
          }
          if (block.name === "web_search") {
            step({ kind: "search", text: `Searching: ${input.query ?? "the web"}` });
          } else if (block.name === "web_fetch") {
            step({ kind: "read", text: `Reading ${input.url ? hostname(input.url) : "a page"}` });
          } else if (block.type === "tool_use") {
            step({ kind: "company", text: toolset.label(block.name, input) });
          }
        } else if (block.type === "text" && pendingCites.has(event.index)) {
          // Place numbered citation markers right after the text they support.
          const seen = new Set();
          let markers = "";
          for (const c of pendingCites.get(event.index)) {
            if (!sourceIndex.has(c.url)) {
              sourceIndex.set(c.url, sources.length + 1);
              sources.push({ n: sources.length + 1, url: c.url, title: c.title || hostname(c.url), domain: hostname(c.url) });
            }
            const n = sourceIndex.get(c.url);
            if (seen.has(n)) continue;
            seen.add(n);
            markers += `<sup class="cite"><a href="${escapeHtml(c.url)}" target="_blank" rel="noopener" title="${escapeHtml(c.title || c.url)}">${n}</a></sup>`;
          }
          if (markers) {
            display += markers;
            emit("text", { text: markers });
          }
        }
      }
    }

    const message = await stream.finalMessage();
    lastUsage = message.usage;
    // Replay Claude's content unchanged next time (thinking, tool, fallback and compaction
    // blocks included). The API ignores everything before the latest compaction block.
    conv.apiMessages.push({ role: "assistant", content: message.content });

    if (message.stop_reason === "refusal") {
      const err = new Error("I can't help with that request. Try rephrasing it, or ask about a different angle of the topic.");
      err.userFacing = true;
      throw err;
    }

    if (message.stop_reason === "pause_turn") continue; // server-side search loop paused: resume

    if (message.stop_reason === "tool_use") {
      const calls = message.content.filter((b) => b.type === "tool_use");
      const results = await Promise.all(
        calls.map(async (c) => ({ type: "tool_result", tool_use_id: c.id, ...(await toolset.run(c.name, c.input)) }))
      );
      conv.apiMessages.push({ role: "user", content: results });
      continue;
    }

    if (message.stop_reason === "max_tokens") {
      display += "\n\n_(The answer was cut off because it got very long. Ask me to continue.)_";
    }
    break;
  }

  const { text, followups } = splitFollowups(display);
  const context = { tokens: contextTokens(lastUsage), compacted };
  // When the answer carries no inline citations, still show what was read.
  if (!sources.length && reviewed.size) {
    const list = [...reviewed].slice(0, 10).map(([url, r], i) => ({ n: i + 1, url, ...r }));
    return { text, followups, sources: list, sourcesKind: "reviewed", activity, context };
  }
  return { text, followups, sources, sourcesKind: "cited", activity, context };
}
