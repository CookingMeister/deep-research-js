// With EXA_API_KEY, requests use Exa's API and that account's credits and limits.
// Without it, they use Exa's hosted MCP server, which allows keyless search and
// page reading at a free rate limit.
// Docs: https://exa.ai/docs/reference/search, https://exa.ai/docs/reference/get-contents
// and https://docs.exa.ai/reference/exa-mcp
const API_URL = "https://api.exa.ai";
const MCP_URL = "https://mcp.exa.ai/mcp";
const MAX_PAGE_CHARS = 40_000; // the most the keyless tool returns in one call
const MAX_OBJECTIVE_CHARS = 4_000;

function exaError(message, status) {
  const err = new Error(`Exa Search ${message}`);
  err.status = status;
  return err;
}

// The server replies with JSON or a single server-sent event containing JSON.
function parseReply(text) {
  const data = text
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5))
    .join("");
  return JSON.parse(data || text);
}

function toResults(data) {
  return {
    results: (data.results ?? []).map((r) => ({
      title: r.title || r.url,
      url: r.url,
    })),
  };
}

async function callApi(path, body, apiKey) {
  const res = await fetch(`${API_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": apiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });

  if (!res.ok) {
    const detail = await res.json().then((data) => data.error, () => null);
    throw exaError(`HTTP ${res.status}${detail ? `: ${String(detail).slice(0, 200)}` : ""}`, res.status);
  }

  return res.json();
}

async function callMcpTool(name, args) {
  const res = await fetch(`${MCP_URL}?tools=${name}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Accept": "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    signal: AbortSignal.timeout(30_000),
  });

  if (res.status === 429) throw exaError("free rate limit reached", 429);
  if (!res.ok) throw exaError(`HTTP ${res.status}`, res.status);

  const reply = parseReply(await res.text());
  const text = reply.result?.content?.map((c) => c.text ?? "").join("") ?? "";

  if (reply.error || reply.result?.isError) {
    const message = reply.error?.message ?? text;
    // Rate limits usually arrive as a tool error inside an HTTP 200 reply.
    if (/rate limit/i.test(message)) throw exaError("free rate limit reached", 429);
    throw exaError(`failed: ${message.slice(0, 200)}`, 400);
  }

  return text;
}

// `objective` optionally says what the results are for, which helps Exa rank them.
export async function exaSearch(query, { numResults, startPublishedDate, apiKey, objective }) {
  const options = {
    numResults,
    ...(startPublishedDate ? { startPublishedDate } : {}),
    ...(objective ? { objective: objective.slice(0, MAX_OBJECTIVE_CHARS) } : {}),
  };

  // Page contents are left out: pages are fetched separately, and Exa charges for them.
  if (apiKey) return toResults(await callApi("/search", { query, type: "auto", ...options }, apiKey));

  // Unlike the basic search tool, this one supports a start date.
  return toResults(JSON.parse(await callMcpTool("web_search_advanced_exa", { query, textMaxCharacters: 1, ...options })));
}

// Returns the text of a web page or PDF, or throws if Exa can't read it.
export async function exaPageText(url, apiKey) {
  if (apiKey) {
    const data = await callApi("/contents", { urls: [url], text: { maxCharacters: MAX_PAGE_CHARS } }, apiKey);
    const text = data.results?.[0]?.text;
    if (!text) throw exaError(`couldn't read the page: ${data.statuses?.[0]?.error?.tag ?? "no text"}`, 400);
    return text;
  }

  // The tool puts the title, URL, date and author above the text, and a note below it when cut short.
  const reply = await callMcpTool("web_fetch_exa", { urls: [url], maxCharacters: MAX_PAGE_CHARS });
  return reply
    .replace(/^# .*\nURL: .*\n(?:(?:Published|Author): .*\n)*/, "")
    .replace(/\n\[Showing characters [^\]]*\]\s*$/, "")
    .trim();
}
