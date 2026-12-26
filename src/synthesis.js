import OpenAI from "openai";
import { chunkArray } from "./async.js";

function formatSourceBlock(source) {
  return `[Source ${source.sourceId}] ${source.title}
URL: ${source.url}
Domain: ${source.domain}
Discovered via query: ${source.query}

${source.content}`;
}

async function complete(openai, { system, user, model }) {
  const completion = await openai.chat.completions.create({
    model,
    temperature: 0.2,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  });

  const text = completion.choices[0]?.message?.content?.trim();
  if (!text) throw new Error("OpenAI returned empty content");
  return text;
}

async function summarizeChunk(openai, topic, chunk, config) {
  const chunkContent = chunk.map(formatSourceBlock).join("\n\n---\n\n");

  return complete(openai, {
    model: config.openaiModel,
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
  const chunkSummaries = [];

  for (const [i, chunk] of chunks.entries()) {
    console.log(`  • Summarizing chunk ${i + 1}/${chunks.length} (${chunk.length} sources)`);
    chunkSummaries.push(await summarizeChunk(openai, topic, chunk, config));
  }

  const sourceCatalog = sources
    .map((s) => `[Source ${s.sourceId}] ${s.title}\nURL: ${s.url}\nDomain: ${s.domain}`)
    .join("\n\n");

  const chunkNotes = chunkSummaries
    .map((summary, i) => `[Chunk ${i + 1}]\n${summary}`)
    .join("\n\n---\n\n");

  const brief = await complete(openai, {
    model: config.openaiModel,
    system: `You are a research analyst synthesizing a final brief from evidence notes.

Produce a structured markdown brief with:
1. **Executive Summary** — 2-3 sentences
2. **Key Findings** — bullet points with citation(s) [Source N]
3. **Themes & Consensus** — what multiple sources agree on
4. **Open Questions & Contradictions** — unresolved issues and weak evidence
5. **Sources** — numbered list with source ID, title, and URL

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
