// Preloaded into the app by run-app.js. Replaces fetch with fake versions of Exa,
// Brave, OpenAI and web pages, so tests need no keys and never use the network.
//
// FAKE_LOG       file that gets one JSON line per request
// FAKE_EXA_FAIL  "first" (only the first request), "all", or text matching the queries to fail
// FAKE_BRAVE_FAIL  "all" to fail every Brave request
// FAKE_TTY       set to make the app show its interactive prompt
import { appendFileSync } from "node:fs";

const { FAKE_LOG, FAKE_EXA_FAIL, FAKE_BRAVE_FAIL, FAKE_TTY } = process.env;
if (FAKE_TTY) process.stdin.isTTY = true;

const pageHits = new Map();
let exaRequests = 0;

const log = (entry) => appendFileSync(FAKE_LOG, `${JSON.stringify(entry)}\n`);
const json = (data, status = 200) => Response.json(data, { status });

function searchResults(query) {
  const slug = query.replaceAll(/[^a-z0-9]+/gi, "-");
  return [
    ...Array.from({ length: 6 }, (_, i) => ({ title: `Result ${i} for ${query}`, url: `https://site${i}.example/${slug}/?utm_source=x` })),
    { title: "Missing page", url: "https://gone.example/missing" },
    { title: "Flaky page", url: "https://flaky.example/page" },
  ];
}

function exaFails(query) {
  exaRequests++;
  if (!FAKE_EXA_FAIL) return false;
  if (FAKE_EXA_FAIL === "first") return exaRequests === 1;
  return FAKE_EXA_FAIL === "all" || query.includes(FAKE_EXA_FAIL);
}

function exaMcp(body) {
  const { query, startPublishedDate } = body.params.arguments;
  log({ service: "exa-keyless", query, startPublishedDate });
  const result = exaFails(query)
    ? { isError: true, content: [{ type: "text", text: "You've hit Exa's free MCP rate limit." }] }
    : { content: [{ type: "text", text: JSON.stringify({ results: searchResults(query) }) }] };
  return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result })}\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}

function exaApi(body, headers) {
  log({ service: "exa-api", key: headers.get("x-api-key"), body });
  if (exaFails(body.query)) return json({ error: "Rate limit exceeded" }, 429);
  return json({ results: searchResults(body.query) });
}

function brave(url, headers) {
  const query = url.searchParams.get("q");
  log({ service: "brave", key: headers.get("x-subscription-token"), query, freshness: url.searchParams.get("freshness") });
  if (FAKE_BRAVE_FAIL === "all") return json({}, 401);
  return json({ web: { results: searchResults(query) } });
}

function modelText(instructions, input) {
  if (instructions.includes("web search queries")) {
    const about = input.includes("First thread") ? " first" : input.includes("my own thread") ? " own" : "";
    return ["alpha", "beta", "gamma", "delta"].map((name, i) => `${i + 1}. query ${name}${about}`).join("\n");
  }
  if (instructions.includes("focused deep dive")) {
    return "## Deep Dive: Fake\n### Summary\nDeeper [Source 1]\n### Suggested Deep Dives\n1. Narrower thread [Source 2]";
  }
  if (instructions.includes("answer follow-up questions")) return "Direct answer [Source 1].";
  if (instructions.includes("synthesizing a final brief")) {
    return "## Executive Summary\nFake brief [Source 1].\n\n## Suggested Deep Dives\n1. **First thread** [Source 1]\n2. Second thread [Source 2]";
  }
  return "**Key Facts**\n- A fact [Source 1]";
}

function openai(body) {
  log({ service: "openai", model: body.model, effort: body.reasoning.effort, input: body.input });
  const text = modelText(body.instructions, body.input);
  return json({
    id: "resp_fake",
    object: "response",
    status: "completed",
    output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text, annotations: [] }] }],
  });
}

function webPage(url) {
  log({ service: "page", url: url.href });
  const hits = (pageHits.get(url.href) ?? 0) + 1;
  pageHits.set(url.href, hits);
  if (url.hostname === "gone.example") return new Response("gone", { status: 404 });
  if (url.hostname === "flaky.example" && hits === 1) return new Response("busy", { status: 503 });
  const paragraphs = "<p>This paragraph has enough ordinary words to be treated as the text of a real article.</p>".repeat(12);
  if (url.hostname === "site5.example") {
    // Too long to use whole, with the useful part at the end.
    const filler = Array.from({ length: 150 }, (_, i) => `<p>Filler paragraph number ${i} talks about gardening and other unrelated things at some length.</p>`).join("");
    const answers = "<p>The alpha finding is 42 units.</p><p>The own thread finding is 43 units.</p>";
    return new Response(`<!DOCTYPE html><html><body><article>${filler}${answers}</article></body></html>`, { headers: { "content-type": "text/html" } });
  }
  return new Response(`<!DOCTYPE html><html><body><nav>Menu</nav><article><h1>Article</h1>${paragraphs}</article></body></html>`, {
    headers: { "content-type": "text/html" },
  });
}

globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const body = async () => JSON.parse(await request.text());

  switch (url.hostname) {
    case "mcp.exa.ai": return exaMcp(await body());
    case "api.exa.ai": return exaApi(await body(), request.headers);
    case "api.search.brave.com": return brave(url, request.headers);
    case "api.openai.com": return openai(await body());
  }
  if (url.hostname.endsWith(".example")) return webPage(url);
  throw new Error(`Test tried to reach ${url.hostname}`);
};
