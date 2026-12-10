// Calls an internal REST API on behalf of a gateway tool, and trims the
// response down to what the AI actually needs.

export const expandEnv = (v) => String(v ?? "").replace(/\$\{(\w+)\}/g, (_, k) => process.env[k] ?? "");

const userError = (msg) => new Error(msg);

/**
 * tool fields used here:
 *   method   GET (default). Anything else needs write: true.
 *   path     "/api/customers/{id}"  {name} is filled from the tool input
 *   query    { inputName: "queryParamName" }   adds ?queryParamName=value
 *   body     ["inputName", ...]  JSON body fields (for POST search endpoints)
 *   result   { path, pick, omit, limit }  see shape() below
 */
export async function runRestTool(system, tool, input = {}) {
  const method = (tool.method ?? "GET").toUpperCase();
  if (method !== "GET" && !tool.write && !tool.readOnlyPost) {
    throw userError(`${tool.name} uses ${method}; mark it write: true (or readOnlyPost: true for search endpoints) to allow that.`);
  }

  const base = expandEnv(system.baseUrl);
  if (!base) throw userError("baseUrl is not set. Check the system file and .env.");
  const urlPath = String(tool.path ?? "").replace(/\{(\w+)\}/g, (_, k) => {
    if (input[k] === undefined || input[k] === "") throw userError(`missing "${k}"`);
    return encodeURIComponent(input[k]);
  });
  const url = new URL(urlPath.replace(/^\//, ""), base.endsWith("/") ? base : `${base}/`);
  for (const [inputName, queryName] of Object.entries(tool.query ?? {})) {
    const v = input[inputName];
    if (v !== undefined && v !== "") url.searchParams.set(queryName, String(v));
  }
  for (const [k, v] of Object.entries(tool.fixedQuery ?? {})) url.searchParams.set(k, expandEnv(v));

  const headers = { Accept: "application/json" };
  for (const [k, v] of Object.entries(system.headers ?? {})) headers[k] = expandEnv(v);
  let body;
  if (tool.body && method !== "GET") {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(Object.fromEntries(tool.body.filter((k) => input[k] !== undefined).map((k) => [k, input[k]])));
  }

  let res;
  try {
    res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(system.timeoutMs ?? 20_000) });
  } catch (err) {
    throw userError(err.name === "TimeoutError" ? "the system took too long to answer" : `couldn't reach the system (${err.cause?.code ?? err.message})`);
  }

  const text = await res.text();
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) throw userError(`access denied (${res.status}). The gateway's credentials may be wrong or expired.`);
    if (res.status === 404) throw userError("nothing found (404).");
    throw userError(`the system returned an error (${res.status}): ${text.slice(0, 200)}`);
  }

  // A web page instead of data almost always means a login/SSO redirect or a wrong URL.
  const type = res.headers.get("content-type") ?? "";
  if (/text\/html/i.test(type) || /^\s*<(!doctype|html)/i.test(text)) {
    const title = text.match(/<title>([^<]*)<\/title>/i)?.[1]?.trim();
    throw userError(
      `returned a web page${title ? ` ("${title}")` : ""} instead of data. The URL may point to the website rather than the API, or the login token is missing or expired.`
    );
  }

  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    return text.slice(0, 20_000);
  }
  return shape(data, tool.result);
}

const getPath = (obj, p) => (p ? p.split(".").reduce((o, k) => (o == null ? o : o[k]), obj) : obj);

function pickFields(item, pick, omit) {
  if (item === null || typeof item !== "object") return item;
  let out = item;
  if (pick?.length) out = Object.fromEntries(pick.map((f) => [f, getPath(item, f)]).filter(([, v]) => v !== undefined));
  if (omit?.length) {
    out = { ...out };
    for (const f of omit) delete out[f];
  }
  return out;
}

/**
 * result.path   where the useful data sits, e.g. "data.items"
 * result.pick   fields to keep, e.g. ["id", "name", "owner.name"]
 * result.omit   fields to always drop, e.g. ["salary", "phone"]
 * result.limit  max list items (default 25) so a big list can't flood the AI
 */
export function shape(data, result = {}) {
  const value = getPath(data, result.path);
  if (Array.isArray(value)) {
    const limit = result.limit ?? 25;
    const items = value.slice(0, limit).map((i) => pickFields(i, result.pick, result.omit));
    return value.length > limit ? { items, shown: limit, total: value.length, note: "More results exist; ask with a narrower search." } : { items, total: value.length };
  }
  return pickFields(value, result.pick, result.omit);
}
