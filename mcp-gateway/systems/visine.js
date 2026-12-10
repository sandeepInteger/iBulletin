// Visine: Integer internal system.
// Fill in from Visine's API documentation (see _example.js for every option).
// Until "tools" has entries and VISINE_URL / VISINE_TOKEN are set in .env, this system is skipped.
export default {
  name: "Visine",
  description: "TODO: one line on what Visine is used for",
  requires: ["VISINE_URL", "VISINE_TOKEN"],
  baseUrl: "${VISINE_URL}",
  headers: { Authorization: "Bearer ${VISINE_TOKEN}" }, // TODO: match Visine's auth (API key header, basic auth, ...)

  tools: [
    // TODO: 2-5 read-only tools for the questions people ask about Visine. Example:
    // {
    //   name: "search_records",
    //   description: "Search Visine for ... Returns ... Use when ...",
    //   params: { query: { type: "string", description: "Keyword", required: true } },
    //   path: "/api/TODO",
    //   query: { query: "q" },
    //   result: { path: "data", pick: ["id", "name"], limit: 20 },
    // },
  ],
};
