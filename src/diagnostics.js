export function buildRetrievalDiagnostics(topic, config, discovery, outcomes, includedSources) {
  const successfulFetches = outcomes.filter((o) => o.ok).length;
  const failedFetches = outcomes.filter((o) => !o.ok);
  const domains = new Set(includedSources.map((s) => s.domain));

  const lines = [
    "## Retrieval Diagnostics",
    `- Topic: ${topic}`,
    `- Search queries executed: ${discovery.queries.length}`,
    `- Search results collected (raw): ${discovery.rawResultCount}`,
    `- Unique URLs after canonicalization + dedupe: ${discovery.uniqueCandidates.length}`,
    `- Candidates selected for fetch: ${discovery.selectedCandidates.length}`,
    `- Successful fetches: ${successfulFetches}`,
    `- Failed/skipped fetches: ${failedFetches.length}`,
    `- Sources included in synthesis: ${includedSources.length}`,
    `- Distinct domains in synthesis: ${domains.size}`,
    `- Fetch concurrency: ${config.fetchConcurrency}`,
    `- Max fetch attempts: ${config.maxFetchAttempts}`,
    "",
    "### Search Queries",
    ...discovery.queries.map((q, i) => `${i + 1}. ${q}`),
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