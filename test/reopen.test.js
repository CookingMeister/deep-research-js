import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { makeWorkspace, runApp } from "./support/run-app.js";

describe("reopening a report", { concurrency: 4 }, () => {
  test("continues with its sources, suggestions and totals", async (t) => {
    const dir = makeWorkspace(t);
    const first = await runApp(dir, { answers: ["1", ""] });
    const second = await runApp(dir, { args: ["--open"], answers: ["1", "what about cost?", "d my own thread", ""] });

    assert.equal(second.code, 0, second.output);
    assert.deepEqual(second.files, first.files);
    assert.match(second.output, /1\. test topic \(.*, 1 follow-up\)/);
    assert.match(second.output, /1\. ✓ First thread/); // done in the first run
    assert.match(second.output, /3\. Narrower thread/); // suggested by that deep dive

    const report = second.markdown[0];
    assert.equal(report.match(/^## Deep Dive: /gm).length, 2);
    assert.match(report, /^## Follow-up: what about cost\?$/m);
    assert.match(report, /\*\*Total\*\* \| 10 \|/); // 7 calls in the first run, 3 more here
    assert.doesNotMatch(second.output, /was changed since/);

    // The answer used the saved source text, and pages already used weren't fetched again.
    assert.match(second.to("openai")[0].input, /\[Source 1\][^]*ordinary words/);
    const used = JSON.parse(readFileSync(join(dir, "reports", second.files.find((f) => f.endsWith(".json"))), "utf-8")).sources;
    assert.equal(new Set(used.map((s) => s.canonicalUrl)).size, used.length);
    assert.deepEqual(used.map((s) => s.sourceId), used.map((_, i) => i + 1));
  });

  test("finds a report by words or file name", async (t) => {
    const dir = makeWorkspace(t);
    await runApp(dir, { topic: "blue whales" });
    const { files } = await runApp(dir, { topic: "red foxes" });
    const foxes = files.find((f) => f.includes("foxes") && f.endsWith(".html"));

    for (const args of [["--open", "red", "foxes"], ["--open", foxes], ["--open", join(dir, "reports", foxes)]]) {
      assert.match((await runApp(dir, { args, answers: [""] })).output, /Reopened "red foxes"/, args.join(" "));
    }
    assert.match((await runApp(dir, { args: ["--open", "research"], answers: ["9", ""] })).output, /Enter a number from 1 to 2/);
  });

  test("keeps a copy of a report edited by hand", async (t) => {
    const dir = makeWorkspace(t);
    const { files } = await runApp(dir);
    writeFileSync(join(dir, "reports", files.find((f) => f.endsWith(".md"))), "My own notes");
    const run = await runApp(dir, { args: ["--open"], answers: ["1", "a question", ""] });

    assert.equal(run.code, 0, run.output);
    assert.equal(run.markdown.length, 2);
    assert.ok(run.markdown.includes("My own notes"));
    assert.ok(run.markdown.some((text) => /Follow-up: a question/.test(text)));
  });

  test("explains why nothing can be reopened", async (t) => {
    const dir = makeWorkspace(t);
    const none = await runApp(dir, { args: ["--open"], answers: [] });
    assert.equal(none.code, 1);
    assert.match(none.output, /No saved reports in .*can't be reopened/);

    const { files } = await runApp(dir);
    assert.match((await runApp(dir, { args: ["--open", "nothing like it"], answers: [] })).output, /No saved report matches "nothing like it"/);
    assert.match((await runApp(dir, { args: ["--open"] })).output, /needs an interactive terminal/);

    writeFileSync(join(dir, "reports", files.find((f) => f.endsWith(".json"))), "{ damaged");
    assert.match((await runApp(dir, { args: ["--open"], answers: [] })).output, /No saved reports/);
  });
});
