// Preloaded into the app by run-app.js. Replaces fetch with fake versions of Exa,
// Brave, OpenAI and web pages, so tests need no keys and never use the network.
//
// FAKE_LOG       file that gets one JSON line per request
// FAKE_EXA_FAIL  "first" (only the first request), "all", or text matching the queries to fail
// FAKE_EXA_ERROR  message for failed Exa searches without a key (default: rate limited)
// FAKE_EXA_PAGES  "unavailable" (Exa can't read any page) or "limited" (first request rate limited)
// FAKE_BRAVE_FAIL  "all" to fail every Brave request
// FAKE_CHOICES   replies to "which deep dive next?", separated by |; "fail" for an error
// FAKE_TTY       set to make the app show its interactive prompt
import { appendFileSync } from "node:fs";

const { FAKE_LOG, FAKE_EXA_FAIL, FAKE_EXA_ERROR, FAKE_EXA_PAGES, FAKE_BRAVE_FAIL, FAKE_CHOICES, FAKE_TTY } = process.env;
if (FAKE_TTY) process.stdin.isTTY = true;

const pageHits = new Map();
let exaRequests = 0;
let exaPageRequests = 0;
const choices = FAKE_CHOICES?.split("|") ?? [];

const EXA_PAGE_TEXT = `Text of a page that only Exa could read. ${"It has plenty of ordinary words. ".repeat(12)}`;

const log = (entry) => appendFileSync(FAKE_LOG, `${JSON.stringify(entry)}\n`);
const json = (data, status = 200) => Response.json(data, { status });

function searchResults(query) {
  const slug = query.replaceAll(/[^a-z0-9]+/gi, "-");
  return [
    ...Array.from({ length: 6 }, (_, i) => ({ title: `Result ${i} for ${query}`, url: `https://site${i}.example/${slug}/?utm_source=x` })),
    { title: "Missing page", url: "https://gone.example/missing" },
    { title: "Flaky page", url: "https://flaky.example/page" },
    { title: "Blocked page", url: "https://blocked.example/page" },
    { title: "PDF paper", url: "https://papers.example/paper.pdf" },
  ];
}

function exaFails(query) {
  exaRequests++;
  if (!FAKE_EXA_FAIL) return false;
  if (FAKE_EXA_FAIL === "first") return exaRequests === 1;
  return FAKE_EXA_FAIL === "all" || query.includes(FAKE_EXA_FAIL);
}

function mcpReply(result) {
  return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result })}\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}

function exaPage(url) {
  log({ service: "exa-page", url });
  exaPageRequests++;
  if (FAKE_EXA_PAGES === "limited" && exaPageRequests === 1) {
    return mcpReply({ isError: true, content: [{ type: "text", text: "You've hit Exa's free MCP rate limit." }] });
  }
  if (FAKE_EXA_PAGES === "unavailable") {
    return mcpReply({ isError: true, content: [{ type: "text", text: `Error fetching URL(s): ${url}: SOURCE_NOT_AVAILABLE` }] });
  }
  const text = `# Page title\nURL: ${url}\nPublished: 2026-01-01\nAuthor: Someone\n\n${EXA_PAGE_TEXT}\n\n[Showing characters 0 to 500. Call web_fetch_exa with this URL and offset=500 to read more.]`;
  return mcpReply({ content: [{ type: "text", text }] });
}

function exaContents(body, headers) {
  log({ service: "exa-contents", key: headers.get("x-api-key"), url: body.urls[0] });
  return json({ results: [{ url: body.urls[0], text: EXA_PAGE_TEXT }], statuses: [{ id: body.urls[0], status: "success" }] });
}

function exaMcp(body) {
  if (body.params.name === "web_fetch_exa") return exaPage(body.params.arguments.urls[0]);
  const { query, startPublishedDate, objective } = body.params.arguments;
  log({ service: "exa-keyless", query, startPublishedDate, objective });
  const result = exaFails(query)
    ? { isError: true, content: [{ type: "text", text: FAKE_EXA_ERROR ?? "You've hit Exa's free MCP rate limit." }] }
    : { content: [{ type: "text", text: JSON.stringify({ results: searchResults(query) }) }] };
  return mcpReply(result);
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
  if (instructions.includes("choose the next deep dive")) return choices.shift() ?? "DONE";
  if (instructions.includes("web search queries")) {
    const about = input.includes("First thread") ? " first" : input.includes("my own thread") ? " own" : "";
    return ["alpha", "beta", "gamma", "delta"].map((name, i) => `${i + 1}. query ${name}${about}`).join("\n");
  }
  if (instructions.includes("focused deep dive")) {
    return "## Deep Dive: Fake\n### Summary\nDeeper [Source 1]\n### Sources\n1. [Source 1] Title — https://misspelled.example/\n### Suggested Deep Dives\n1. Narrower thread [Source 2]";
  }
  if (instructions.includes("answer follow-up questions")) return "Direct answer [Source 1].";
  if (instructions.includes("synthesizing a final brief")) {
    return "## Executive Summary\nFake brief [Source 1].\n\n## Sources\n1. [Source 1] Title — https://misspelled.example/\n\n## Suggested Deep Dives\n1. **First thread** [Source 1]\n2. Second thread [Source 2]";
  }
  return "**Key Facts**\n- A fact [Source 1]";
}

function openai(body) {
  log({ service: "openai", model: body.model, effort: body.reasoning.effort, input: body.input });
  const text = modelText(body.instructions, body.input);
  if (text === "fail") return json({ error: { message: "Bad request" } }, 400);
  return json({
    id: "resp_fake",
    object: "response",
    status: "completed",
    usage: { input_tokens: 10_000, output_tokens: 1_000, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } },
    output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text, annotations: [] }] }],
  });
}

function webPage(url) {
  log({ service: "page", url: url.href });
  const hits = (pageHits.get(url.href) ?? 0) + 1;
  pageHits.set(url.href, hits);
  if (url.hostname === "gone.example") return new Response("gone", { status: 404 });
  if (url.hostname === "blocked.example") return new Response("no bots", { status: 403 });
  if (url.hostname === "papers.example") return new Response("%PDF-1.7", { headers: { "content-type": "application/pdf" } });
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
    case "api.exa.ai": return (url.pathname === "/contents" ? exaContents : exaApi)(await body(), request.headers);
    case "api.search.brave.com": return brave(url, request.headers);
    case "api.openai.com": return openai(await body());
  }
  if (url.hostname.endsWith(".example")) return webPage(url);
  throw new Error(`Test tried to reach ${url.hostname}`);
};
