import { join, resolve } from "node:path";

export const DEFAULT_TOPIC = "latest developments in local-first software";
export const MAX_AUTO_DEEP_DIVES = 5;

export function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

// A blank setting counts as not set, so `NAME=` in .env keeps the default.
function envText(name, fallback) {
  return process.env[name]?.trim() || fallback;
}

export function getReportsDir() {
  return resolve(envText("REPORTS_DIR", "reports"));
}

// Paths for one run's reports. The date and time keep earlier reports on the same topic.
export function createReportPaths(topic, reportsDir, date = new Date()) {
  const slug = topic
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .slice(0, 50)
    .replaceAll(/^-+|-+$/g, "") || "brief";
  const pad = (n) => String(n).padStart(2, "0");
  const day = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join("-");
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(pad).join("");
  const base = join(reportsDir, `research-${slug}-${day}-${time}`);
  return { markdown: `${base}.md`, html: `${base}.html`, session: `${base}.json` };
}

function envInt(name, fallback, bounds = {}) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = parseInt(raw, 10);
  if (isNaN(parsed)) return fallback;
  let value = parsed;
  if (bounds.min !== undefined) value = Math.max(bounds.min, value);
  if (bounds.max !== undefined) value = Math.min(bounds.max, value);
  return value;
}

function envBoolean(name, fallback) {
  const raw = process.env[name];
  if (!raw) return fallback;
  return ["1", "true", "yes", "on"].includes(raw.toLowerCase());
}

function parseListEnv(name) {
  const raw = process.env[name];
  if (!raw) return [];
  return raw.split("|").map((v) => v.trim()).filter(Boolean);
}

const SEARCH_PROVIDERS = ["exa", "brave"];

function getSearchProvider() {
  const provider = envText("SEARCH_PROVIDER", "exa").toLowerCase();
  if (!SEARCH_PROVIDERS.includes(provider)) {
    throw new Error(`Unknown SEARCH_PROVIDER "${provider}". Use one of: ${SEARCH_PROVIDERS.join(", ")}`);
  }
  return provider;
}

export function buildConfig() {
  return {
    searchProvider:        getSearchProvider(),
    braveApiKey:           process.env.BRAVE_API_KEY?.trim() || null,
    exaPageFallback:       envBoolean("EXA_PAGE_FALLBACK", true),
    exaApiKey:             process.env.EXA_API_KEY?.trim() || null,
    searchResultsPerQuery: envInt("SEARCH_RESULTS_PER_QUERY", 15, { min: 1, max: 20 }),
    maxSearchQueries:      envInt("MAX_SEARCH_QUERIES", 5, { min: 1, max: 8 }),
    searchFreshnessDays:   envInt("SEARCH_FRESHNESS_DAYS", 730, { min: 0, max: 3650 }),
    maxCandidatesForFetch: envInt("MAX_FETCH_CANDIDATES", 30, { min: 5, max: 100 }),
    maxPerDomain:          envInt("MAX_RESULTS_PER_DOMAIN", 2, { min: 1, max: 10 }),
    fetchConcurrency:      envInt("FETCH_CONCURRENCY", 5, { min: 1, max: 20 }),
    maxFetchAttempts:      envInt("MAX_FETCH_ATTEMPTS", 3, { min: 1, max: 8 }),
    searchRetryAttempts:   envInt("SEARCH_RETRY_ATTEMPTS", 3, { min: 1, max: 8 }),
    retryBaseDelayMs:      envInt("RETRY_BASE_DELAY_MS", 500, { min: 100, max: 5000 }),
    minContentChars:       envInt("MIN_CONTENT_CHARS", 200, { min: 50, max: 2000 }),
    maxCharsPerPage:       envInt("MAX_CHARS_PER_PAGE", 7000, { min: 500, max: 20000 }),
    maxSourcesForSummary:  envInt("MAX_SOURCES_FOR_SUMMARY", 18, { min: 3, max: 40 }),
    summaryChunkSize:      envInt("SUMMARY_CHUNK_SIZE", 6, { min: 2, max: 12 }),
    summaryConcurrency:    envInt("SUMMARY_CONCURRENCY", 4, { min: 1, max: 10 }),
    llmSearchQueries:      envBoolean("LLM_SEARCH_QUERIES", true),
    scoutModel:            envText("OPENAI_SCOUT_MODEL", "gpt-6.1-terra"),
    openaiModel:           envText("OPENAI_MODEL", "gpt-6.2-sol"),
    reasoningEffort:       envText("OPENAI_REASONING_EFFORT", "medium"),
    deepModel:             envText("OPENAI_DEEP_MODEL", "gpt-6.2-sol"),
    deepReasoningEffort:   envText("OPENAI_DEEP_REASONING_EFFORT", "high"),
    followUps:             envBoolean("FOLLOW_UPS", true),
    autoDeepDives:         envInt("AUTO_DEEP_DIVES", 0, { min: 0, max: MAX_AUTO_DEEP_DIVES }),
    deepDiveQueries:       envInt("DEEP_DIVE_QUERIES", 4, { min: 1, max: 8 }),
    deepDiveCandidates:    envInt("DEEP_DIVE_FETCH_CANDIDATES", 15, { min: 3, max: 50 }),
    deepDiveMaxSources:    envInt("DEEP_DIVE_MAX_SOURCES", 10, { min: 2, max: 25 }),
    reportsDir:            getReportsDir(),
    cacheEnabled:          envBoolean("CACHE_ENABLED", true),
    cacheDir:              resolve(envText("CACHE_DIR", ".cache")),
    pageCacheTtlHours:     envInt("PAGE_CACHE_TTL_HOURS", 168, { min: 0, max: 8760 }),
    searchCacheTtlHours:   envInt("SEARCH_CACHE_TTL_HOURS", 24, { min: 0, max: 8760 }),
    extraSearchQueries:    parseListEnv("EXTRA_SEARCH_QUERIES"),
  };
}