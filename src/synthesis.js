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

async function summarizeChunk(openai, topic, chunk, config) {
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
- Do not invent facts beyond provided source excerpts.`,
    user: `Research topic: "${topic}"\n\n${chunkContent}`,
  });
}

export async function synthesizeBrief(openai, topic, sources, config) {
  const chunks = chunkArray(sources, config.summaryChunkSize);

  console.log(`  • Summarizing ${chunks.length} chunks in parallel (concurrency ${config.summaryConcurrency})`);
  const chunkSummaries = await mapWithConcurrency(chunks, config.summaryConcurrency, async (chunk, i) => {
    const summary = await summarizeChunk(openai, topic, chunk, config);
    console.log(`    ✓ Chunk ${i + 1}/${chunks.length} done (${chunk.length} sources)`);
    return summary;
  });

  const sourceCatalog = sources
    .map((s) => `[Source ${s.sourceId}] ${s.title}\nURL: ${s.url}\nDomain: ${s.domain}`)
    .join("\n\n");

  const chunkNotes = chunkSummaries
    .map((summary, i) => `[Chunk ${i + 1}]\n${summary}`)
    .join("\n\n---\n\n");

  const brief = await runResponse(openai, {
    model: config.openaiModel,
    reasoningEffort: config.reasoningEffort,
    system: `You are a research analyst synthesizing a final brief from evidence notes.

Produce a structured markdown brief with:
1. **Executive Summary** — 2-3 sentences
2. **Key Findings** — bullet points with citation(s) [Source N]
3. **Themes & Consensus** — what multiple sources agree on
4. **Open Questions & Contradictions** — unresolved issues and weak evidence
5. **Sources** — numbered list with source ID, title, and URL
6. A final section headed exactly "## Suggested Deep Dives" — a numbered list of 3-5 specific threads worth researching further (a narrow question, comparison, or gap the sources raise but don't settle), one line each, with the related citations

Rules:
- Cite every non-trivial claim.
- Only use source IDs in the source catalog.
- Be specific and concrete.`,
    user: `Research topic: "${topic}"

Evidence notes:
${chunkNotes}

Source catalog:
${sourceCatalog}`,
  });

  return { brief, chunkSummaries };
}

// Pulls the numbered items under a "Suggested Deep Dives" heading.
export function parseSuggestedDeepDives(markdown) {
  const lines = markdown.replaceAll("\r\n", "\n").split("\n");
  const start = lines.findIndex((line) => /^#{1,6}\s.*suggested deep dives/i.test(line.trim()));
  if (start === -1) return [];

  const threads = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line.trim())) break;
    const match = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (match) threads.push(match[1].replaceAll("**", "").trim());
  }
  return threads;
}
