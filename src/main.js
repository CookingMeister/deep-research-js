import OpenAI from "openai";
import { stdin } from "node:process";
import { autoDeepDiveCount, parseArgs } from "./args.js";
import { mapWithConcurrency } from "./async.js";
import { runAutoDeepDives } from "./auto.js";
import { pruneCache } from "./cache.js";
import { buildConfig, createReportPaths, DEFAULT_TOPIC, requireEnv } from "./config.js";
import { buildRetrievalDiagnostics } from "./diagnostics.js";
import { discoverCandidates } from "./discovery.js";
import { fetchCandidateWithRetry, logFetchOutcome, selectDiversePages } from "./fetch.js";
import { chooseSession, runFollowUpLoop } from "./followup.js";
import { createSession, findSessions, openSession, renderReport, saveReport } from "./session.js";
import { synthesizeBrief } from "./synthesis.js";

function collectSuccessfulPages(outcomes) {
  return outcomes.filter((o) => o.ok).map((o) => o.page);
}

export async function main() {
  const args = process.argv.slice(2);
  const reopening = args[0] === "--open";
  const options = reopening ? {} : parseArgs(args);

  const config = buildConfig();
  if (config.searchProvider === "brave") requireEnv("BRAVE_API_KEY");
  const openaiApiKey = requireEnv("OPENAI_API_KEY");

  const openai = new OpenAI({
    apiKey: openaiApiKey,
  });

  if (reopening) return reopenReport(args.slice(1).join(" ").trim(), config, openai);

  const topic = options.topic || DEFAULT_TOPIC;
  const { goal } = options;
  const autoDeepDives = autoDeepDiveCount(options.auto, config.autoDeepDives);

  console.log(`\n🔍 Researching: "${topic}"${goal ? `\n🎯 Goal: ${goal}` : ""}\n`);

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

  const discovery = await discoverCandidates(topic, config, openai, goal);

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
      const outcome = await fetchCandidateWithRetry(candidate, config, discovery.queries);
      logFetchOutcome(outcome, index, discovery.selectedCandidates.length);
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

  const { brief } = await synthesizeBrief(openai, topic, sources, config, goal);

  const diagnostics = buildRetrievalDiagnostics(topic, config, discovery, outcomes, sources, goal);
  const session = createSession({ topic, goal, sources, brief, diagnostics });

  console.log(renderReport(session));

  const paths = createReportPaths(topic, config.reportsDir);
  const save = () => saveReport(session, paths);
  save();

  // ── Step 4: Automatic deep dives (optional) ────────────────────────────────
  await runAutoDeepDives({ openai, session, config, save, count: autoDeepDives });

  // ── Step 5: Follow-up (interactive) ────────────────────────────────────────
  await runFollowUpLoop({ openai, session, config, save });
}

async function reopenReport(search, config, openai) {
  if (!stdin.isTTY) throw new Error("Reopening a report needs an interactive terminal.");

  const matches = findSessions(config.reportsDir, search);
  if (matches.length === 0) {
    throw new Error(
      `No saved report${search ? ` matches "${search}"` : "s"} in ${config.reportsDir}. Reports made before reopening was added can't be reopened.`
    );
  }

  const chosen = matches.length === 1 && search ? matches[0] : await chooseSession(matches.slice(0, 20));
  if (!chosen) return;

  const { session, paths } = openSession(chosen.file);
  console.log(`\n📂 Reopened "${session.topic}" (${session.sources.length} sources)\n   ${paths.markdown}`);

  const save = () => saveReport(session, paths);
  await runFollowUpLoop({ openai, session, config: { ...config, followUps: true }, save });
}
