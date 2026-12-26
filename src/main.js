import OpenAI from "openai";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { mapWithConcurrency } from "./async.js";
import { pruneCache } from "./cache.js";
import { buildConfig, createFilename, createHtmlFilename, DEFAULT_TOPIC, requireEnv } from "./config.js";
import { buildRetrievalDiagnostics } from "./diagnostics.js";
import { discoverCandidates } from "./discovery.js";
import { fetchCandidateWithRetry, selectDiversePages } from "./fetch.js";
import { buildHtmlReport } from "./report.js";
import { synthesizeBrief } from "./synthesis.js";

function collectSuccessfulPages(outcomes) {
  return outcomes.filter((o) => o.ok).map((o) => o.page);
}

export async function main() {
  const config = buildConfig();
  const braveApiKey = requireEnv("BRAVE_API_KEY");
  const openaiApiKey = requireEnv("OPENAI_API_KEY");

  const openai = new OpenAI({
    apiKey: openaiApiKey,
  });

  const topic = process.argv.slice(2).join(" ").trim() || DEFAULT_TOPIC;

  console.log(`\n🔍 Researching: "${topic}"\n`);

  if (config.cacheEnabled) {
    const cache = pruneCache(config, {
      pages: config.pageCacheTtlHours,
      searches: config.searchCacheTtlHours,
      queries: config.searchCacheTtlHours,
    });
    console.log(`🗄  Cache: ${cache.kept} entries (${(cache.bytes / 1024).toFixed(0)} KB) in ${config.cacheDir}, ${cache.removed} expired removed\n`);
  }

  // ── Step 1: Search + Discover ──────────────────────────────────────────────
  console.log("── Step 1: Search + Discover ───────────────");

  const discovery = await discoverCandidates(topic, config, braveApiKey, openai);

  console.log(
    `\nDiscovery summary: ${discovery.cachedQueries}/${discovery.queries.length} searches from cache, ${discovery.rawResultCount} raw hits → ${discovery.uniqueCandidates.length} unique URLs → ${discovery.selectedCandidates.length} fetch candidates\n`
  );

  if (discovery.selectedCandidates.length === 0) {
    throw new Error("No valid candidates discovered from search results.");
  }

  // ── Step 2: Fetch ──────────────────────────────────────────────────────────
  console.log("── Step 2: Fetch ───────────────────────────");

  const outcomes = await mapWithConcurrency(
    discovery.selectedCandidates,
    config.fetchConcurrency,
    async (candidate, index) => {
      const outcome = await fetchCandidateWithRetry(candidate, config);
      const progress = `[${index + 1}/${discovery.selectedCandidates.length}]`;

      if (outcome.ok) {
        const cached = outcome.fromCache ? ", cached" : "";
        console.log(`  ✓ ${progress} ${candidate.title} (${outcome.page.extractedCharCount.toLocaleString()} chars, ${outcome.page.extractor}${cached})`);
      } else {
        const status = outcome.statusCode ? ` [${outcome.statusCode}]` : "";
        console.log(`  ✗ ${progress} ${candidate.title}${status} — ${outcome.reason}`);
      }

      return outcome;
    }
  );

  const successfulPages = collectSuccessfulPages(outcomes);

  if (successfulPages.length === 0) {
    throw new Error("No pages fetched with usable content.");
  }

  const selectedForSummary = selectDiversePages(
    successfulPages,
    config.maxSourcesForSummary,
    config.maxPerDomain
  );
  const sources = selectedForSummary.map((page, i) => ({ ...page, sourceId: i + 1 }));

  console.log(
    `\nFetch summary: ${successfulPages.length} successful pages, ${sources.length} selected for synthesis\n`
  );

  // ── Step 3: Synthesize ─────────────────────────────────────────────────────
  console.log("── Step 3: Summarize ───────────────────────\n");

  const { brief } = await synthesizeBrief(openai, topic, sources, config);

  const diagnostics = buildRetrievalDiagnostics(topic, config, discovery, outcomes, sources);
  const report = `${brief}\n\n---\n\n${diagnostics}\n`;

  console.log(report);
  saveReport(topic, report, config);
}

function saveReport(topic, report, config) {
  const markdownFilename = createFilename(topic, config.reportsDir);
  const htmlFilename = createHtmlFilename(topic, config.reportsDir);
  const htmlReport = buildHtmlReport({
    topic,
    markdown: report,
    markdownFilename: markdownFilename.split(/[/\\]/).pop() ?? markdownFilename,
  });

  mkdirSync(dirname(markdownFilename), { recursive: true });
  writeFileSync(markdownFilename, report, "utf-8");
  writeFileSync(htmlFilename, htmlReport, "utf-8");
  console.log(`\n📄 Saved markdown to ${markdownFilename}`);
  console.log(`🌐 Saved HTML to ${htmlFilename}`);
}
