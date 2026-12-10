// Cooper: Integer internal system.
// Fill in from Cooper's API documentation (see _example.js for every option).
// Until "tools" has entries and COOPER_URL / COOPER_TOKEN are set in .env, this system is skipped.
export default {
  name: "Cooper",
  description: "TODO: one line on what Cooper is used for",
  requires: ["COOPER_URL", "COOPER_TOKEN"],
  baseUrl: "${COOPER_URL}",
  headers: { Authorization: "Bearer ${COOPER_TOKEN}" }, // TODO: match Cooper's auth (API key header, basic auth, ...)

  tools: [
    // TODO: 2-5 read-only tools for the questions people ask about Cooper. Example:
    // {
    //   name: "search_records",
    //   description: "Search Cooper for ... Returns ... Use when ...",
    //   params: { query: { type: "string", description: "Keyword", required: true } },
    //   path: "/api/TODO",
    //   query: { query: "q" },
    //   result: { path: "data", pick: ["id", "name"], limit: 20 },
    // },
  ],
};
