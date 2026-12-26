import { backoffDelayMs, sleep } from "./async.js";
import { formatError, isRetriableError } from "./http.js";
import { readCache, writeCache } from "./cache.js";
import { exaSearch } from "./exa.js";
import { runResponse } from "./synthesis.js";

const TRACKING_PARAM_PREFIXES = ["utm_"];
const TRACKING_PARAMS = new Set([
  "fbclid", "gclid", "mc_cid", "mc_eid", "igshid", "mkt_tok",
]);

function uniquePreservingOrder(values) {
  const seen = new Set();
  const unique = [];
  for (const value of values) {
    const key = value.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(value.trim());
  }
  return unique;
}

function templatedQueries(topic) {
  const year = new Date().getFullYear();
  return [
    `${topic} latest developments`,
    `${topic} ${year} trends`,
    `${topic} expert analysis`,
    `${topic} benchmarks`,
    `${topic} case studies`,
    `${topic} adoption challenges`,
  ];
}

export async function suggestQueries(openai, topic, count, config) {
  const text = await runResponse(openai, {
    model: config.scoutModel,
    reasoningEffort: config.reasoningEffort,
    system: `You write web search queries for a research assistant.

Rules:
- Return exactly ${count} queries, one per line, no numbering, bullets, quotes, or commentary.
- Each query should target a different angle of the topic (e.g. official docs, how-tos, comparisons, known problems, recent news).
- Keep queries short (3-10 words) and phrased the way a person types into a search engine.
- Today's date is ${new Date().toISOString().slice(0, 10)}; prefer recent framing when the topic is time-sensitive.`,
    user: `Research topic: "${topic}"`,
  });

  return text
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").replace(/^["']|["']$/g, "").trim())
    .filter(Boolean)
    .slice(0, count);
}

async function buildSearchQueries(topic, config, openai) {
  const slots = Math.max(0, config.maxSearchQueries - 1 - config.extraSearchQueries.length);
  let generated = [];

  if (config.llmSearchQueries && slots > 0) {
    // Cache the suggestions so a re-run reuses the same queries and hits the search cache.
    const cacheKey = JSON.stringify([topic, slots, config.scoutModel]);
    generated = readCache(config, "queries", cacheKey, config.searchCacheTtlHours) ?? [];
    try {
      if (generated.length === 0) {
        generated = await suggestQueries(openai, topic, slots, config);
        writeCache(config, "queries", cacheKey, generated);
      }
    } catch (error) {
      console.log(`  ⚠ Query suggestion failed, using templates — ${formatError(error)}`);
    }
  }

  return uniquePreservingOrder([
    topic,
    ...config.extraSearchQueries,
    ...generated,
    ...templatedQueries(topic),
  ]).slice(0, config.maxSearchQueries);
}

function canonicalizeUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;

    url.hash = "";
    url.hostname = url.hostname.toLowerCase();

    const filteredParams = [];
    for (const [key, value] of url.searchParams.entries()) {
      const lk = key.toLowerCase();
      if (!TRACKING_PARAM_PREFIXES.some((p) => lk.startsWith(p)) && !TRACKING_PARAMS.has(lk)) {
        filteredParams.push([key, value]);
      }
    }
    filteredParams.sort((a, b) => a[0].localeCompare(b[0]));
    url.search = "";
    for (const [k, v] of filteredParams) url.searchParams.append(k, v);

    url.pathname = url.pathname.replace(/\/+$/, "") || "/";
    return url.toString();
  } catch {
    return null;
  }
}

function extractDomain(urlString) {
  try {
    return new URL(urlString).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "unknown-domain";
  }
}

function candidatePriority(c) {
  return c.queryIndex * 1_000 + c.rank;
}

function dedupeCandidates(candidates) {
  const map = new Map();
  for (const c of candidates) {
    const existing = map.get(c.canonicalUrl);
    if (!existing || candidatePriority(c) < candidatePriority(existing)) {
      map.set(c.canonicalUrl, c);
    }
  }
  return Array.from(map.values()).sort((a, b) => candidatePriority(a) - candidatePriority(b));
}

function selectDiverseCandidates(candidates, maxCandidates, maxPerDomain) {
  const selected = [];
  const overflow = [];
  const counts = new Map();

  for (const c of candidates) {
    const n = counts.get(c.domain) ?? 0;
    if (n < maxPerDomain) {
      selected.push(c);
      counts.set(c.domain, n + 1);
      if (selected.length >= maxCandidates) return selected;
    } else {
      overflow.push(c);
    }
  }

  for (const c of overflow) {
    if (selected.length >= maxCandidates) break;
    selected.push(c);
  }

  return selected;
}

// Brave Search API: https://api.search.brave.com/res/v1/web/search
// Brave accepts a date range for freshness: "YYYY-MM-DDtoYYYY-MM-DD".
function buildFreshness(days) {
  if (!days) return null;
  const to = new Date();
  const from = new Date(to.getTime() - days * 86_400_000);
  return `${from.toISOString().slice(0, 10)}to${to.toISOString().slice(0, 10)}`;
}

async function braveSearch(query, numResults, apiKey, freshness) {
  const url = new URL("https://api.search.brave.com/res/v1/web/search");
  url.searchParams.set("q", query);
  url.searchParams.set("count", String(Math.min(numResults, 20))); // Brave max is 20
  if (freshness) url.searchParams.set("freshness", freshness);

  const res = await fetch(url.toString(), {
    headers: {
      "Accept": "application/json",
      "Accept-Encoding": "gzip",
      "X-Subscription-Token": apiKey,
    },
  });

  if (!res.ok) {
    const err = new Error(`Brave Search HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }

  const data = await res.json();

  return {
    results: (data.web?.results ?? []).map((r) => ({
      title: r.title ?? r.url,
      url: r.url,
    })),
  };
}

async function searchWithRetry(provider, query, numResults, apiKey, freshness, maxAttempts, baseDelayMs) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      if (provider === "exa") return await exaSearch(query, numResults, freshness?.slice(0, 10), apiKey);
      return await braveSearch(query, numResults, apiKey, freshness);
    } catch (error) {
      if (!isRetriableError(error) || attempt >= maxAttempts) throw error;
      const delay = backoffDelayMs(attempt, baseDelayMs);
      console.log(`  ↺ Search retry (${attempt}/${maxAttempts}) for "${query}" in ${delay}ms — ${formatError(error)}`);
      await sleep(delay);
    }
  }
  throw new Error(`Search failed for query: ${query}`);
}

export async function discoverCandidates(topic, config, searchApiKey, openai) {
  const queries = await buildSearchQueries(topic, config, openai);
  return discoverFromQueries(queries, config, searchApiKey);
}

// Runs the given queries through the search provider (with cache), then dedupes and picks a
// domain-diverse fetch list. excludeUrls skips canonical URLs already in use.
export async function discoverFromQueries(queries, config, searchApiKey, options = {}) {
  const { maxCandidates = config.maxCandidatesForFetch, excludeUrls = new Set() } = options;
  const freshness = buildFreshness(config.searchFreshnessDays);
  const keyless = config.searchProvider === "exa" && !searchApiKey;
  console.log(`  • Search provider: ${config.searchProvider}${keyless ? " (no API key)" : ""}`);
  if (freshness) console.log(`  • Freshness filter: ${freshness}`);
  const candidates = [];
  let rawResultCount = 0;
  let cachedQueries = 0;

  for (const [queryIndex, query] of queries.entries()) {
    console.log(`  • Query ${queryIndex + 1}/${queries.length}: ${query}`);
    const cacheKey = JSON.stringify([config.searchProvider, query, config.searchResultsPerQuery, config.searchFreshnessDays]);
    const cachedResponse = readCache(config, "searches", cacheKey, config.searchCacheTtlHours);
    let response = cachedResponse;
    if (response) {
      cachedQueries++;
    } else {
      response = await searchWithRetry(
        config.searchProvider,
        query,
        config.searchResultsPerQuery,
        searchApiKey,
        freshness,
        config.searchRetryAttempts,
        config.retryBaseDelayMs
      );
      writeCache(config, "searches", cacheKey, response);
    }

    rawResultCount += response.results.length;

    for (const [rank, result] of response.results.entries()) {
      const canonicalUrl = canonicalizeUrl(result.url);
      if (!canonicalUrl || excludeUrls.has(canonicalUrl)) continue;
      candidates.push({
        title: result.title?.trim() || result.url,
        url: result.url,
        canonicalUrl,
        domain: extractDomain(canonicalUrl),
        query,
        queryIndex,
        rank,
      });
    }

    console.log(`    ${response.results.length} results${response === cachedResponse ? " (cached)" : ""}`);
  }

  const uniqueCandidates = dedupeCandidates(candidates);
  const selectedCandidates = selectDiverseCandidates(
    uniqueCandidates,
    maxCandidates,
    config.maxPerDomain
  );

  return { queries, cachedQueries, rawResultCount, uniqueCandidates, selectedCandidates };
}