// HRMS: Integer internal system.
// Fill in from HRMS's API documentation (see _example.js for every option).
// Until "tools" has entries and HRMS_URL / HRMS_TOKEN are set in .env, this system is skipped.
//
// PRIVACY: tool results are sent to the AI model. Expose only what business
// questions need (headcount, teams, skills, open positions). Keep salaries,
// personal contact details, IDs, health and performance data out: list them in
// result.omit, or better, use API endpoints that never return them.
export default {
  name: "HRMS",
  description: "TODO: one line on what HRMS is used for",
  requires: ["HRMS_URL", "HRMS_TOKEN"],
  baseUrl: "${HRMS_URL}",
  headers: { Authorization: "Bearer ${HRMS_TOKEN}" }, // TODO: match HRMS's auth (API key header, basic auth, ...)

  tools: [
    // TODO: 2-5 read-only tools for the questions people ask about HRMS. Example:
    // {
    //   name: "search_records",
    //   description: "Search HRMS for ... Returns ... Use when ...",
    //   params: { query: { type: "string", description: "Keyword", required: true } },
    //   path: "/api/TODO",
    //   query: { query: "q" },
    //   result: { path: "data", pick: ["id", "name"], omit: ["salary", "phone", "email", "address", "dateOfBirth", "bankAccount"], limit: 20 },
    // },
  ],
};
