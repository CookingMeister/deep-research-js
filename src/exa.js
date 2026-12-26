// Exa's hosted MCP server allows search without an API key, at a free rate limit.
// Docs: https://docs.exa.ai/reference/exa-mcp
const TOOL = "web_search_advanced_exa"; // unlike the basic tool, supports a start date
const ENDPOINT = `https://mcp.exa.ai/mcp?tools=${TOOL}`;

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

export async function exaSearch(query, numResults, startPublishedDate) {
  const args = { query, numResults, textMaxCharacters: 1 }; // pages are fetched separately
  if (startPublishedDate) args.startPublishedDate = startPublishedDate;

  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Accept": "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: TOOL, arguments: args },
    }),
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

  return {
    results: (JSON.parse(text).results ?? []).map((r) => ({
      title: r.title || r.url,
      url: r.url,
    })),
  };
}
