# Integer AI: research assistant

A chat app for people who aren't used to AI. Someone types an idea or uploads slides. The assistant researches what is happening in that space right now and answers with:

- a short summary
- current developments, with sources
- 2 to 4 options, each with effort, cost, time and risk
- a recommendation that fits your company
- next steps, plus follow-up buttons

## Run it

1. Copy `.env.example` to `.env` and set `ANTHROPIC_API_KEY`.
2. Run `npm install`, then `npm start`.
3. Open http://localhost:3000.
4. Open **Company profile & settings** in the sidebar and fill in your company details, including business areas and future plans.
5. In the **Company documents** tab, upload your company overview, strategy deck or annual plan. The assistant reads them before every answer and judges each new deck or idea against them. The total is capped at about 200 pages of text.

Web search must be enabled for your organization in the Claude Console (Settings → Privacy / web search).

## How it works

| Piece | File |
|---|---|
| Server and streaming endpoint (`/api/chat`, server-sent events) | `server.js` |
| Research loop: Claude, web search, web fetch, citations, company tools | `src/agent.js` |
| Instructions and answer format, built from the company profile | `src/prompt.js` |
| File reading: PPTX slides and speaker notes, PDF, DOCX, images, text | `src/files.js` |
| Settings and conversation storage (JSON files in `data/`) | `src/store.js` |
| Hook for your own company systems (CRM, wiki, …) | `src/companyTools.js` |
| Chat UI (plain HTML/CSS/JS, no build step) | `public/` |

- **Model:** `claude-opus-5-5`. Change it with `CLAUDE_MODEL` in `.env`.
- **Research depth:** Quick, Standard or Deep, picked in the top bar. Each level sets the model's effort and how many searches and page reads it may make.
- **Long chats:** the model holds 1M tokens. When a chat reaches 150K (`CONTEXT_COMPACT_AT` in `.env`), the API summarizes the earlier part automatically (server-side compaction) and the chat carries on from the summary. A small meter in the top bar shows how full the current chat is.
- **Refusal fallback:** turned on. If the model declines a request, the API retries it on a fallback model automatically.

## Connecting company systems (MCP)

The app is an MCP client. It connects to your company's MCP servers and gives their tools to the assistant, so it can look up live data (CRM, tickets, wiki, …) while it researches. Every tool call goes to your server at the moment of the question, so the data is always current.

You can add servers in two ways:

- **In the app:** Settings → **Connected systems** → *Connect a system*. Enter a name, the server URL and an optional auth header. The app tests the connection and lists the server's tools.
- **In `mcp-servers.json`:** use the same format as Claude Desktop. See `mcp-servers.example.json`. This is the only way to add local servers that run as a command (`command` / `args`).

In header and env values, `${NAME}` reads `NAME` from `.env`, so tokens stay out of the app's files.

Each server has an on/off switch and a checklist of its tools. Tools the server does not mark as read-only show a **may change data** badge. Untick any tool the assistant shouldn't use. The prompt also tells the assistant not to create, change, send or delete anything unless the user asks for exactly that.

Both Streamable HTTP and the older HTTP+SSE transports are supported. The app connects to your servers when it starts and reconnects automatically if a connection drops.

To add tools in code without an MCP server, use `src/companyTools.js`.

## Integer MCP Gateway (internal systems)

`mcp-gateway/` is one MCP server that connects the agent to Integer's internal systems: Cooper, Visine, ISmart, IScript and HRMS. The systems themselves don't change, because the gateway calls their existing APIs. It is already registered in `mcp-servers.json`, so Integer AI starts it automatically.

**To connect a system** (for example Cooper):

1. Open `mcp-gateway/systems/cooper.js` and fill in:
   - `description`: what the system is for
   - the auth header
   - 2 to 5 read-only `tools`. Each tool needs a plain description, its input `params`, the API `path` and `query`, and a `result` section (`pick` the useful fields, `omit` sensitive ones, `limit` the list length).

   `systems/_example.js` shows every option, including a custom `run()` function for logic that the simple API pattern can't express.
2. Add `COOPER_URL` and `COOPER_TOKEN` to `.env` (see `.env.example`).
3. In Integer AI, go to Settings → Connected systems and click reconnect (↻) on **Integer Gateway**. The new tools appear in the list.

**What the gateway handles for you:**

| Feature | Behaviour |
|---|---|
| Read-only by default | Anything except GET needs `write: true` |
| Trimmed results | Lists are capped at 25 items unless the tool sets its own `limit` |
| Clear errors | It reports a wrong token, "not found", a system that is down, or a login page returned instead of data |
| Audit log | Every call is written to `mcp-gateway/logs/calls.log` |

**HTTP mode:** `npm run gateway` serves the gateway at `http://localhost:4100/mcp`, for other MCP apps or a central server. Set `GATEWAY_TOKEN` to require a token.

**HRMS:** expose only data the business questions need. Keep personal data out; see the note in `systems/hrms.js`.

## Moving to production

- Replace the JSON files in `data/` with a database.
- Add sign-in. The app currently has no authentication, so run it only on a trusted network.
