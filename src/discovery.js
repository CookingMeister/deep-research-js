import { backoffDelayMs, sleep } from "./async.js";
import { formatError, getErrorStatus, isRetriableError } from "./http.js";
import { readCache, writeCache } from "./cache.js";
import { exaSearch } from "./exa.js";
import { describeTopic, runResponse } from "./synthesis.js";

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

export async function suggestQueries(openai, topic, count, config, goal) {
  const text = await runResponse(openai, {
    model: config.scoutModel,
    reasoningEffort: config.reasoningEffort,
    system: `You write web search queries for a research assistant.

Rules:
- Return exactly ${count} queries, one per line, no numbering, bullets, quotes, or commentary.
- Each query should target a different angle of the topic (e.g. official docs, how-tos, comparisons, known problems, recent news).
- Keep queries short (3-10 words) and phrased the way a person types into a search engine.
- Today's date is ${new Date().toISOString().slice(0, 10)}; prefer recent framing when the topic is time-sensitive.`,
    user: describeTopic(topic, goal),
  });

  return text
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").replace(/^["']|["']$/g, "").trim())
    .filter(Boolean)
    .slice(0, count);
}

async function buildSearchQueries(topic, config, openai, goal) {
  const slots = Math.max(0, config.maxSearchQueries - 1 - config.extraSearchQueries.length);
  let generated = [];

  if (config.llmSearchQueries && slots > 0) {
    // Cache the suggestions so a re-run reuses the same queries and hits the search cache.
    const cacheKey = JSON.stringify([topic, slots, config.scoutModel, ...(goal ? [goal] : [])]);
    generated = readCache(config, "queries", cacheKey, config.searchCacheTtlHours) ?? [];
    try {
      if (generated.length === 0) {
        generated = await suggestQueries(openai, topic, slots, config, goal);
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

function searchOnce(provider, query, freshness, config, objective) {
  if (provider !== "exa") return braveSearch(query, config.searchResultsPerQuery, config.braveApiKey, freshness);
  return exaSearch(query, {
    numResults: config.searchResultsPerQuery,
    startPublishedDate: freshness?.slice(0, 10),
    apiKey: config.exaApiKey,
    objective,
  });
}

async function searchWithRetry(provider, query, freshness, config, objective) {
  const maxAttempts = config.searchRetryAttempts;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await searchOnce(provider, query, freshness, config, objective);
    } catch (error) {
      if (!isRetriableError(error) || attempt >= maxAttempts) throw error;
      const delay = backoffDelayMs(attempt, config.retryBaseDelayMs);
      console.log(`  ↺ Search retry (${attempt}/${maxAttempts}) for "${query}" in ${delay}ms — ${formatError(error)}`);
      await sleep(delay);
    }
  }
  throw new Error(`Search failed for query: ${query}`);
}

// Set once Exa's rate limit outlasts the retries. Brave then goes first for the rest
// of the run, so later searches don't wait for retries that are likely to fail too.
let exaLimitReached = false;

function searchProviders(config) {
  if (config.searchProvider !== "exa" || !config.braveApiKey) return [config.searchProvider];
  return exaLimitReached ? ["brave", "exa"] : ["exa", "brave"];
}

// Searches with the configured provider (with cache). If Exa keeps failing and a
// Brave key is set, the query runs on Brave instead. Without one, only Exa is tried.
async function searchWithFallback(query, freshness, config, objective) {
  const providers = searchProviders(config);
  const cacheKey = (provider) => JSON.stringify([
    provider, query, config.searchResultsPerQuery, config.searchFreshnessDays,
    ...(provider === "exa" && objective ? [objective] : []),
  ]);

  for (const provider of providers) {
    const cached = readCache(config, "searches", cacheKey(provider), config.searchCacheTtlHours);
    if (cached) return { results: cached.results, fromCache: true };
  }

  let lastError;
  for (const [i, provider] of providers.entries()) {
    try {
      const response = await searchWithRetry(provider, query, freshness, config, objective);
      writeCache(config, "searches", cacheKey(provider), response);
      return { results: response.results, fromCache: false };
    } catch (error) {
      lastError = error;
      const next = providers[i + 1];
      if (!next) break;
      const switching = provider === "exa" && getErrorStatus(error) === 429;
      if (switching) exaLimitReached = true;
      console.log(`    ⚠ ${formatError(error)}. ${switching ? `Using ${next} for the rest of this run` : `Trying ${next} for this query`}`);
    }
  }
  throw lastError;
}

export async function discoverCandidates(topic, config, openai, goal) {
  const queries = await buildSearchQueries(topic, config, openai, goal);
  return discoverFromQueries(queries, config);
}

// Runs the given queries, then dedupes and picks a domain-diverse fetch list.
// A query that fails is skipped; only all of them failing is an error.
// excludeUrls skips canonical URLs already in use. objective tells the search
// provider what the results are for, if it supports that.
export async function discoverFromQueries(queries, config, options = {}) {
  const { maxCandidates = config.maxCandidatesForFetch, excludeUrls = new Set(), objective } = options;
  const freshness = buildFreshness(config.searchFreshnessDays);
  const [provider] = searchProviders(config);
  const note = provider !== config.searchProvider ? " (Exa's limit was reached)" : provider === "exa" && !config.exaApiKey ? " (no API key)" : "";
  console.log(`  • Search provider: ${provider}${note}`);
  if (freshness) console.log(`  • Freshness filter: ${freshness}`);
  const candidates = [];
  let rawResultCount = 0;
  let cachedQueries = 0;
  const failedQueries = [];

  for (const [queryIndex, query] of queries.entries()) {
    console.log(`  • Query ${queryIndex + 1}/${queries.length}: ${query}`);
    let response;
    try {
      response = await searchWithFallback(query, freshness, config, objective);
    } catch (error) {
      failedQueries.push({ query, reason: formatError(error) });
      console.log(`    ⚠ Skipping this query: ${formatError(error)}`);
      continue;
    }

    if (response.fromCache) cachedQueries++;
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

    console.log(`    ${response.results.length} results${response.fromCache ? " (cached)" : ""}`);
  }

  if (failedQueries.length === queries.length) {
    throw new Error(`All ${queries.length} searches failed. Last error: ${failedQueries.at(-1).reason}`);
  }

  const uniqueCandidates = dedupeCandidates(candidates);
  const selectedCandidates = selectDiverseCandidates(
    uniqueCandidates,
    maxCandidates,
    config.maxPerDomain
  );

  return { queries, failedQueries, cachedQueries, rawResultCount, uniqueCandidates, selectedCandidates };
}