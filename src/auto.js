import { addSection, runDeepDive } from "./followup.js";
import { formatError } from "./http.js";
import { describeTopic, runResponse } from "./synthesis.js";

// Reads the model's choice: a suggestion's number, a question of its own, or none.
// Returns null when the reply doesn't follow the format.
export function parseChoice(text, candidates) {
  const [first = "", ...rest] = text.trim().split("\n").map((line) => line.replaceAll("**", "").trim()).filter(Boolean);
  const reason = rest.join(" ").replace(/^reason:\s*/i, "");

  if (/^done\b/i.test(first)) return { thread: null, reason };
  const own = /^new:\s*(.+)$/i.exec(first);
  if (own) return { thread: own[1], reason };
  const number = /^#?(\d+)(?:[.):\s]|$)/.exec(first);
  const thread = number && candidates[Number(number[1]) - 1];
  return thread ? { thread, reason } : null;
}

export async function chooseThread(openai, session, candidates, config) {
  const text = await runResponse(openai, {
    model: config.openaiModel,
    reasoningEffort: config.reasoningEffort,
    system: `You choose the next deep dive for a research report. Find the gap whose answer could most change the report's main conclusion: an important question it leaves open, a conflict between sources, or a key claim with weak evidence.

Reply with two lines:
1. The number of the suggested thread that best closes that gap; or "NEW: <a narrow question>" if no suggestion does; or "DONE" if more research would add little.
2. One sentence giving the reason.

Rules:
- If a goal is given, choose what could most change the reader's decision, not a detail that would only refine it.
- Cover the breadth of the topic first. Don't dig further into an earlier deep dive while a broader question that matters is still open.
- Don't choose something the report already covers well, or that an earlier deep dive looked for and couldn't find.
- Prefer questions that public web sources can answer, not ones that need the reader's own tests or data.
- After a NEW question, add the related citations from the report, such as [Source 3].`,
    user: `${describeTopic(session.topic, session.goal)}

Suggested threads:
${candidates.map((thread, i) => `${i + 1}. ${thread}`).join("\n") || "(none)"}

Report so far:
${session.sections.join("\n\n---\n\n")}`,
  });
  return parseChoice(text, candidates);
}

// Runs up to `count` deep dives without asking, choosing each one from the report so
// far. Stops early when the model finds no important gap. Saves after every deep dive.
export async function runAutoDeepDives({ openai, session, config, save, count }) {
  const tried = new Set();

  for (let i = 1; i <= count; i++) {
    console.log(`\n── Automatic deep dive ${i}/${count} ───────────────`);
    try {
      const candidates = session.threads.filter((thread) => !session.doneThreads.has(thread) && !tried.has(thread));
      let choice = await chooseThread(openai, session, candidates, config);
      if (!choice) {
        console.log("  ⚠ Unclear choice, using the first suggestion");
        choice = { thread: candidates[0], reason: "" };
      }
      if (!choice.thread) {
        console.log(`  ✓ No important gap left${choice.reason ? `: ${choice.reason}` : "."}`);
        return;
      }
      if (choice.reason) console.log(`  • Why: ${choice.reason}`);

      tried.add(choice.thread);
      const section = await runDeepDive(openai, session, choice.thread, config);
      if (section) addSection(session, `${section}\n\n_Chosen automatically._ ${choice.reason}`.trim(), save);
    } catch (error) {
      console.log(`  ⚠ Automatic deep dives stopped: ${formatError(error)}`);
      return;
    }
  }
}
