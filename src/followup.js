import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { mapWithConcurrency } from "./async.js";
import { discoverFromQueries, suggestQueries } from "./discovery.js";
import { fetchCandidateWithRetry, logFetchOutcome, selectDiversePages } from "./fetch.js";
import { formatError } from "./http.js";
import { formatSourceBlock, parseSuggestedDeepDives, runResponse } from "./synthesis.js";
import { callCount, costSince } from "./usage.js";

function addThreads(session, threads) {
  const known = new Set(session.threads.map((t) => t.toLowerCase()));
  for (const thread of threads) {
    if (!known.has(thread.toLowerCase())) session.threads.push(thread);
  }
}

// Source IDs mentioned in a thread, e.g. "[Source 2]", "[Source 2, 7]", "[2][7]".
function citedSourceIds(text) {
  const ids = new Set();
  for (const match of text.matchAll(/\[(?:Sources?\s*)?([\d,\s]+)\]/gi)) {
    for (const id of match[1].split(/[,\s]+/)) {
      if (id) ids.add(Number(id));
    }
  }
  return ids;
}

function stripCitations(text) {
  return text.replaceAll(/\[(?:Sources?\s*)?[\d,\s]+\]/gi, "").replaceAll(/\s{2,}/g, " ").trim();
}

function modelLabel(config) {
  return `${config.deepModel} (${config.deepReasoningEffort})`;
}

// ── Ask: answer from sources already collected ──────────────────────────────

export async function answerQuestion(openai, session, question, config) {
  const callsBefore = callCount();
  console.log(`\n  • Answering from ${session.sources.length} collected sources with ${modelLabel(config)}…`);

  const answer = await runResponse(openai, {
    model: config.deepModel,
    reasoningEffort: config.deepReasoningEffort,
    system: `You answer follow-up questions about a research topic using only the provided sources.

Output markdown:
- Start with a direct answer (1-3 sentences), then supporting detail as bullets.
- Cite every non-trivial claim with [Source N], using only source IDs present in the input.
- If the sources don't cover the question, say so plainly and name what would need to be researched.
- Do not include a heading; one is added for you.`,
    user: `Research topic: "${session.topic}"

Question: ${question}

Sources:
${session.sources.map(formatSourceBlock).join("\n\n---\n\n")}`,
  });

  return `## Follow-up: ${question}\n\n${answer}\n\n_Answered from existing sources with ${modelLabel(config)}; ${costSince(callsBefore)}._`;
}

// ── Deep dive: new focused search, fetch, and synthesis ─────────────────────

export async function runDeepDive(openai, session, thread, config) {
  const callsBefore = callCount();
  const focus = stripCitations(thread);
  console.log(`\n── Deep dive: ${focus}`);

  let queries;
  try {
    queries = await suggestQueries(openai, `${focus} (context: ${session.topic})`, config.deepDiveQueries, config);
  } catch (error) {
    console.log(`  ⚠ Query suggestion failed, using the thread as the query — ${formatError(error)}`);
  }
  if (!queries?.length) queries = [`${session.topic} ${focus}`];

  const discovery = await discoverFromQueries(queries, config, {
    maxCandidates: config.deepDiveCandidates,
    excludeUrls: session.usedUrls,
  });

  console.log(`\n  Fetching ${discovery.selectedCandidates.length} new candidates`);
  const outcomes = await mapWithConcurrency(
    discovery.selectedCandidates,
    config.fetchConcurrency,
    async (candidate, index) => {
      const outcome = await fetchCandidateWithRetry(candidate, config, [focus, ...discovery.queries]);
      logFetchOutcome(outcome, index, discovery.selectedCandidates.length);
      return outcome;
    }
  );

  const pages = selectDiversePages(
    outcomes.filter((o) => o.ok).map((o) => o.page),
    config.deepDiveMaxSources,
    config.maxPerDomain
  );
  const firstId = session.sources.length + 1;
  const newSources = pages.map((page, i) => ({ ...page, sourceId: firstId + i }));

  const relatedIds = citedSourceIds(thread);
  const relatedSources = session.sources.filter((s) => relatedIds.has(s.sourceId));

  if (newSources.length === 0 && relatedSources.length === 0) {
    console.log("  ⚠ No usable sources found for this deep dive.");
    return null;
  }

  console.log(`\n  • Synthesizing ${newSources.length} new + ${relatedSources.length} earlier sources with ${modelLabel(config)}…`);

  const section = await runResponse(openai, {
    model: config.deepModel,
    reasoningEffort: config.deepReasoningEffort,
    system: `You are a research analyst writing a focused deep dive that extends an existing research brief.

Output markdown with exactly this structure:
## Deep Dive: <short title for the focus>
### Summary — 2-4 sentences answering the focus directly
### Detailed Findings — bullets, specific and concrete (versions, numbers, configurations, trade-offs)
### Practical Implications — what this means for someone acting on the topic
### Open Questions — what remains unsettled or weakly supported
### Sources — numbered list of the sources you cited: [Source N] title — URL
### Suggested Deep Dives — numbered list of 2-3 narrower threads worth researching next, with citations

Rules:
- Cite every non-trivial claim with [Source N], using only source IDs present in the input.
- Go deeper than the existing brief; don't repeat it except where needed for context.
- Point out where sources disagree or where evidence is thin.`,
    user: `Research topic: "${session.topic}"
Deep dive focus: ${focus}

Existing brief (for context, don't repeat):
${session.sections[0]}

${relatedSources.length ? `Earlier sources related to this focus:\n${relatedSources.map(formatSourceBlock).join("\n\n---\n\n")}\n\n` : ""}New sources:
${newSources.length ? newSources.map(formatSourceBlock).join("\n\n---\n\n") : "(none found)"}`,
  });

  session.sources.push(...newSources);
  for (const s of newSources) session.usedUrls.add(s.canonicalUrl);
  session.doneThreads.add(thread);
  addThreads(session, parseSuggestedDeepDives(section));

  const fetched = outcomes.filter((o) => o.ok).length;
  const stats = `_Deep dive retrieval: ${discovery.queries.length} searches (${discovery.cachedQueries} cached), ${fetched}/${outcomes.length} pages fetched, ${newSources.length} new sources; synthesized with ${modelLabel(config)}; ${costSince(callsBefore)}._`;
  return `${section}\n\n${stats}`;
}

// ── Interactive loop ─────────────────────────────────────────────────────────

function printMenu(session, config) {
  console.log("\n── Follow-up ───────────────────────────────");
  if (session.threads.length > 0) {
    console.log("Suggested deep dives:");
    session.threads.forEach((thread, i) => {
      const done = session.doneThreads.has(thread) ? " ✓" : "";
      console.log(`  ${i + 1}.${done} ${thread}`);
    });
  }
  console.log(`\nEnter a number to deep dive, d <topic> for your own deep dive,`);
  console.log(`type a question to ask about the ${session.sources.length} collected sources,`);
  console.log(`or press Enter to finish. (Model: ${modelLabel(config)})`);
}

// Accept a command typed inside quotes, e.g. "d my topic".
function unquote(input) {
  return input.replace(/^"([^"]+)"$/, "$1").trim();
}

// Asks which saved report to continue. Returns null if none is chosen.
export async function chooseSession(sessions) {
  console.log("\nSaved reports:");
  sessions.forEach(({ topic, followUps, savedAt }, i) => {
    const extra = followUps > 0 ? `, ${followUps} follow-up${followUps === 1 ? "" : "s"}` : "";
    console.log(`  ${i + 1}. ${topic} (${savedAt.toLocaleString()}${extra})`);
  });
  console.log("\nEnter a number to reopen a report, or press Enter to cancel.");

  const rl = createInterface({ input: stdin, output: stdout });
  try {
    while (true) {
      const input = (await rl.question("\n> ").catch(() => "")).trim();
      if (!input) return null;
      if (/^\d+$/.test(input) && sessions[Number(input) - 1]) return sessions[Number(input) - 1];
      console.log(`  Enter a number from 1 to ${sessions.length}.`);
    }
  } finally {
    rl.close();
  }
}

export async function runFollowUpLoop({ openai, session, config, save }) {
  if (!config.followUps || !stdin.isTTY) return;

  const rl = createInterface({ input: stdin, output: stdout });
  try {
    while (true) {
      printMenu(session, config);

      let input;
      try {
        input = unquote((await rl.question("\n> ")).trim());
      } catch {
        break; // Ctrl+C / closed input
      }
      if (!input || /^(q|quit|exit)$/i.test(input)) break;

      try {
        let section;
        if (/^\d+$/.test(input)) {
          const thread = session.threads[Number(input) - 1];
          if (!thread) {
            console.log(`  No deep dive #${input}.`);
            continue;
          }
          section = await runDeepDive(openai, session, thread, config);
        } else if (/^d(?:eep)?\s+/i.test(input)) {
          section = await runDeepDive(openai, session, input.replace(/^d(?:eep)?\s+/i, ""), config);
        } else {
          section = await answerQuestion(openai, session, input, config);
        }

        if (section) {
          session.sections.push(section);
          console.log(`\n${section}`);
          save();
        }
      } catch (error) {
        console.log(`  ⚠ Follow-up failed: ${formatError(error)}`);
      }
    }
  } finally {
    rl.close();
  }
}
