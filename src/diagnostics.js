export function buildRetrievalDiagnostics(topic, config, discovery, outcomes, includedSources, goal) {
  const successfulFetches = outcomes.filter((o) => o.ok).length;
  const recovered = outcomes.filter((o) => o.ok && o.page.extractor === "exa").length;
  const failedFetches = outcomes.filter((o) => !o.ok);
  const failedSearches = new Map(discovery.failedQueries.map((f) => [f.query, f.reason]));
  const domains = new Set(includedSources.map((s) => s.domain));

  const lines = [
    "## Retrieval Diagnostics",
    `- Topic: ${topic}`,
    ...(goal ? [`- Goal: ${goal}`] : []),
    `- Search queries executed: ${discovery.queries.length}`,
    ...(failedSearches.size > 0 ? [`- Search queries failed: ${failedSearches.size}`] : []),
    `- Search results collected (raw): ${discovery.rawResultCount}`,
    `- Unique URLs after canonicalization + dedupe: ${discovery.uniqueCandidates.length}`,
    `- Candidates selected for fetch: ${discovery.selectedCandidates.length}`,
    `- Successful fetches: ${successfulFetches}`,
    ...(recovered > 0 ? [`- Pages read through Exa: ${recovered}`] : []),
    `- Failed/skipped fetches: ${failedFetches.length}`,
    `- Sources included in synthesis: ${includedSources.length}`,
    `- Distinct domains in synthesis: ${domains.size}`,
    `- Fetch concurrency: ${config.fetchConcurrency}`,
    `- Max fetch attempts: ${config.maxFetchAttempts}`,
    "",
    "### Search Queries",
    ...discovery.queries.map((q, i) => `${i + 1}. ${q}${failedSearches.has(q) ? ` (failed: ${failedSearches.get(q)})` : ""}`),
    "",
    "### Included Sources",
    ...includedSources.map(
      (s) => `${s.sourceId}. [Source ${s.sourceId}] ${s.title} — ${s.url} (${s.domain})`
    ),
  ];

  if (failedFetches.length > 0) {
    lines.push(
      "",
      "### Failed Or Skipped Fetches",
      ...failedFetches.slice(0, 15).map((o, i) => {
        const status = o.statusCode ? ` [${o.statusCode}]` : "";
        return `${i + 1}. ${o.candidate.title}${status} — ${o.reason} (${o.candidate.url})`;
      })
    );
  }

  return lines.join("\n");
}