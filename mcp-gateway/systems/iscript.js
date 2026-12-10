// IScript: Integer internal system.
// Fill in from IScript's API documentation (see _example.js for every option).
// Until "tools" has entries and ISCRIPT_URL / ISCRIPT_TOKEN are set in .env, this system is skipped.
export default {
  name: "IScript",
  description: "TODO: one line on what IScript is used for",
  requires: ["ISCRIPT_URL", "ISCRIPT_TOKEN"],
  baseUrl: "${ISCRIPT_URL}",
  headers: { Authorization: "Bearer ${ISCRIPT_TOKEN}" }, // TODO: match IScript's auth (API key header, basic auth, ...)

  tools: [
    // TODO: 2-5 read-only tools for the questions people ask about IScript. Example:
    // {
    //   name: "search_records",
    //   description: "Search IScript for ... Returns ... Use when ...",
    //   params: { query: { type: "string", description: "Keyword", required: true } },
    //   path: "/api/TODO",
    //   query: { query: "q" },
    //   result: { path: "data", pick: ["id", "name"], limit: 20 },
    // },
  ],
};
