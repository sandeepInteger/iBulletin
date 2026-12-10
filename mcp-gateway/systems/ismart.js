// ISmart: Integer internal system.
// Fill in from ISmart's API documentation (see _example.js for every option).
// Until "tools" has entries and ISMART_URL / ISMART_TOKEN are set in .env, this system is skipped.
export default {
  name: "ISmart",
  description: "TODO: one line on what ISmart is used for",
  requires: ["ISMART_URL", "ISMART_TOKEN"],
  baseUrl: "${ISMART_URL}",
  headers: { Authorization: "Bearer ${ISMART_TOKEN}" }, // TODO: match ISmart's auth (API key header, basic auth, ...)

  tools: [
    // TODO: 2-5 read-only tools for the questions people ask about ISmart. Example:
    // {
    //   name: "search_records",
    //   description: "Search ISmart for ... Returns ... Use when ...",
    //   params: { query: { type: "string", description: "Keyword", required: true } },
    //   path: "/api/TODO",
    //   query: { query: "q" },
    //   result: { path: "data", pick: ["id", "name"], limit: 20 },
    // },
  ],
};
