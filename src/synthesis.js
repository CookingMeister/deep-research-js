import OpenAI from "openai";
import { chunkArray, mapWithConcurrency } from "./async.js";
import { recordUsage } from "./usage.js";

export function formatSourceBlock(source) {
  return `[Source ${source.sourceId}] ${source.title}
URL: ${source.url}
Domain: ${source.domain}
Discovered via query: ${source.query}

${source.content}`;
}

function extractResponseText(data) {
  if (typeof data.output_text === "string" && data.output_text.trim()) {
    return data.output_text.trim();
  }

  const parts = [];

  for (const item of data.output ?? []) {
    if (item.type !== "message") continue;

    for (const content of item.content ?? []) {
      if (content.type === "output_text" && typeof content.text === "string") {
        parts.push(content.text);
      }
    }
  }

  const text = parts.join("\n").trim();
  if (!text) throw new Error("OpenAI returned empty content");
  return text;
}

export async function runResponse(openai, { system, user, model, reasoningEffort }) {
  const response = await openai.responses.create({
    model,
    reasoning: { effort: reasoningEffort },
    instructions: system,
    input: user,
    store: false,
  });

  recordUsage(model, response.usage);
  return extractResponseText(response);
}

// The topic, and what the reader wants from the research if they said so.
export function describeTopic(topic, goal) {
  return `Research topic: "${topic}"${goal ? `\nGoal of the research: ${goal}` : ""}`;
}

async function summarizeChunk(openai, topic, chunk, config, goal) {
  const chunkContent = chunk.map(formatSourceBlock).join("\n\n---\n\n");

  return runResponse(openai, {
    model: config.scoutModel,
    reasoningEffort: config.reasoningEffort,
    system: `You are preparing evidence notes from a subset of research sources.

Output markdown with these sections:
1. **Key Facts** — 4-8 bullets with source citations [Source N]
2. **Agreements** — 2-4 bullets where multiple sources align
3. **Disagreements & Caveats** — 1-3 bullets with citations

Rules:
- Every bullet must include citations.
- Only cite source IDs present in the input.
- Do not invent facts beyond provided source excerpts.${goal ? "\n- Favour evidence that helps with the goal." : ""}`,
    user: `${describeTopic(topic, goal)}\n\n${chunkContent}`,
  });
}

export async function synthesizeBrief(openai, topic, sources, config, goal) {
  const chunks = chunkArray(sources, config.summaryChunkSize);

  console.log(`  • Summarizing ${chunks.length} chunks in parallel (concurrency ${config.summaryConcurrency})`);
  const chunkSummaries = await mapWithConcurrency(chunks, config.summaryConcurrency, async (chunk, i) => {
    const summary = await summarizeChunk(openai, topic, chunk, config, goal);
    console.log(`    ✓ Chunk ${i + 1}/${chunks.length} done (${chunk.length} sources)`);
    return summary;
  });

  const sourceCatalog = sources
    .map((s) => `[Source ${s.sourceId}] ${s.title}\nURL: ${s.url}\nDomain: ${s.domain}`)
    .join("\n\n");

  const chunkNotes = chunkSummaries
    .map((summary, i) => `[Chunk ${i + 1}]\n${summary}`)
    .join("\n\n---\n\n");

  const text = await runResponse(openai, {
    model: config.openaiModel,
    reasoningEffort: config.reasoningEffort,
    system: `You are a research analyst synthesizing a final brief from evidence notes.

Produce a structured markdown brief with:
1. **Executive Summary** — 2-3 sentences
2. **Key Findings** — bullet points with citation(s) [Source N]
3. **Themes & Consensus** — what multiple sources agree on
4. **Open Questions & Contradictions** — unresolved issues and weak evidence
5. A final section headed exactly "## Suggested Deep Dives" — a numbered list of 3-5 specific threads worth researching further (a narrow question, comparison, or gap the sources raise but don't settle), one line each, with the related citations

Rules:
- Cite every non-trivial claim.
- Only use source IDs in the source catalog.
- Don't list the sources; that section is added for you.
- Be specific and concrete.${goal ? "\n- Address the goal directly in the Executive Summary, and suggest deep dives that help reach it." : ""}`,
    user: `${describeTopic(topic, goal)}

Evidence notes:
${chunkNotes}

Source catalog:
${sourceCatalog}`,
  });

  return { brief: withSourceList(text, sources, "##"), chunkSummaries };
}

// Source IDs mentioned in a text, e.g. "[Source 2]", "[Source 2, 7]", "[2][7]".
export function citedSourceIds(text) {
  const ids = new Set();
  for (const match of text.matchAll(/\[(?:Sources?\s*)?([\d,\s]+)\]/gi)) {
    for (const id of match[1].split(/[,\s]+/)) {
      if (id) ids.add(Number(id));
    }
  }
  return ids;
}

const SUGGESTED_HEADING = /^#{1,6}\s.*suggested deep dives/i;

// Adds the list of cited sources before the suggested deep dives. Models sometimes
// misspell URLs, so the list comes from the sources themselves and replaces any the
// model wrote anyway.
export function withSourceList(markdown, sources, headingLevel) {
  const kept = [];
  let inSources = false;
  for (const line of markdown.replaceAll("\r\n", "\n").trim().split("\n")) {
    if (/^#{1,6}\s/.test(line)) inSources = /^#{1,6}\s+\**sources\**:?\s*$/i.test(line);
    if (!inSources) kept.push(line);
  }

  const cited = citedSourceIds(kept.join("\n"));
  const list = sources
    .filter((source) => cited.has(source.sourceId))
    .map((source) => `- [Source ${source.sourceId}] ${source.title} — ${source.url}`);
  if (list.length === 0) return kept.join("\n").trim();

  const suggested = kept.findIndex((line) => SUGGESTED_HEADING.test(line.trim()));
  const at = suggested === -1 ? kept.length : suggested;
  const parts = [kept.slice(0, at), [`${headingLevel} Sources`, "", ...list], kept.slice(at)];
  return parts.map((lines) => lines.join("\n").trim()).filter(Boolean).join("\n\n");
}

// Pulls the numbered items under a "Suggested Deep Dives" heading.
export function parseSuggestedDeepDives(markdown) {
  const lines = markdown.replaceAll("\r\n", "\n").split("\n");
  const start = lines.findIndex((line) => SUGGESTED_HEADING.test(line.trim()));
  if (start === -1) return [];

  const threads = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line.trim())) break;
    const match = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (match) threads.push(match[1].replaceAll("**", "").trim());
  }
  return threads;
}
