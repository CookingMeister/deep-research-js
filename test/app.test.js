import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { makeWorkspace, runApp } from "./support/run-app.js";

describe("research run", { concurrency: 4 }, () => {
  test("uses Exa without a key by default and saves both reports", async (t) => {
    const run = await runApp(makeWorkspace(t));

    assert.equal(run.code, 0, run.output);
    assert.equal(run.to("exa-keyless").length, 5);
    assert.match(run.to("exa-keyless")[0].startPublishedDate, /^\d{4}-\d\d-\d\d$/);
    assert.equal(run.to("brave").length + run.to("exa-api").length, 0);
    assert.deepEqual(run.files.map((f) => f.split(".").at(-1)), ["html", "json", "md"]);
    assert.match(run.markdown[0], /Fake brief \[Source 1\]/);
    assert.match(run.markdown[0], /- Failed\/skipped fetches: 1\n/); // the 404; the 503 is retried
    assert.doesNotMatch(run.markdown[0], /Search queries failed/);
  });

  test("lists cited sources with the addresses that were really fetched", async (t) => {
    const run = await runApp(makeWorkspace(t), { answers: ["1", ""] });
    const [report] = run.markdown;

    assert.doesNotMatch(report, /misspelled\.example/);
    assert.match(report, /^## Sources\n\n- \[Source 1\] Result 0 for test topic — https:\/\/site0\.example\/test-topic\/\?utm_source=x\n- \[Source 2\] .*\n\n## Suggested Deep Dives$/m);
    assert.match(report, /^### Sources\n\n- \[Source 1\] .*\n- \[Source 2\] .*\n\n### Suggested Deep Dives$/m);
  });

  test("reports token use and cost for each model", async (t) => {
    const run = await runApp(makeWorkspace(t));

    assert.match(run.markdown[0], /\| gpt-6\.1-terra \| 4 \| 40,000 \| 4,000 \| about \$0\.060 \|/);
    assert.match(run.markdown[0], /\| gpt-6\.2-sol \| 1 \| 10,000 \| 1,000 \| about \$0\.030 \|/);
    assert.match(run.markdown[0], /\| \*\*Total\*\* \| 5 \| 50,000 \| 5,000 \| about \$0\.090 \|/);
    assert.match(run.output, /So far: 5 OpenAI calls, 50,000 input and 5,000 output tokens, about \$0\.090/);

    const unknown = await runApp(makeWorkspace(t), { env: { OPENAI_MODEL: "new-model" } });
    assert.match(unknown.markdown[0], /\| new-model \| 1 \| 10,000 \| 1,000 \| unknown price \|/);
  });

  test("uses the scout model for queries and summaries, the main model for the brief", async (t) => {
    const run = await runApp(makeWorkspace(t), { env: { OPENAI_SCOUT_MODEL: "scout", OPENAI_MODEL: "writer" } });

    const models = run.to("openai").map((r) => r.model);
    assert.deepEqual(models, ["scout", "scout", "scout", "scout", "writer"]);
  });

  test("uses Exa's API when a key is set, without paying for page contents", async (t) => {
    const run = await runApp(makeWorkspace(t), { env: { EXA_API_KEY: "fake-exa" } });

    assert.equal(run.code, 0, run.output);
    assert.equal(run.to("exa-api").length, 5);
    assert.equal(run.to("exa-keyless").length, 0);
    assert.equal(run.to("exa-api")[0].key, "fake-exa");
    assert.equal("contents" in run.to("exa-api")[0].body, false);
  });

  test("uses Brave when selected", async (t) => {
    const run = await runApp(makeWorkspace(t), { env: { SEARCH_PROVIDER: "brave", BRAVE_API_KEY: "fake-brave" } });

    assert.equal(run.code, 0, run.output);
    assert.equal(run.to("brave").length, 5);
    assert.equal(run.to("brave")[0].key, "fake-brave");
    assert.match(run.to("brave")[0].freshness, /^\d{4}-\d\d-\d\dto\d{4}-\d\d-\d\d$/);
  });

  test("stops with a clear message when settings are wrong", async (t) => {
    const noBraveKey = await runApp(makeWorkspace(t), { env: { SEARCH_PROVIDER: "brave" } });
    assert.equal(noBraveKey.code, 1);
    assert.match(noBraveKey.output, /Missing required environment variable: BRAVE_API_KEY/);

    const unknown = await runApp(makeWorkspace(t), { env: { SEARCH_PROVIDER: "bing" } });
    assert.equal(unknown.code, 1);
    assert.match(unknown.output, /Unknown SEARCH_PROVIDER "bing"/);
  });

  test("gives the model the relevant part of a long page, fetched or cached", async (t) => {
    const dir = makeWorkspace(t);
    for (const attempt of ["fetched", "cached"]) {
      const run = await runApp(dir, { env: { MAX_CHARS_PER_PAGE: "1500" } });
      const read = run.to("openai").map((r) => r.input).join("\n");
      assert.match(read, /The alpha finding is 42 units/, attempt);
      assert.doesNotMatch(read, /Filler paragraph number 100 /, attempt);
    }
  });

  test("reuses cached searches, queries and pages on a second run", async (t) => {
    const dir = makeWorkspace(t);
    await runApp(dir);
    const run = await runApp(dir);

    assert.equal(run.code, 0, run.output);
    assert.equal(run.to("exa-keyless").length, 0);
    assert.deepEqual(run.to("page").map((r) => r.url), ["https://gone.example/missing"]); // failures aren't cached
    assert.equal(run.to("openai").length, 4); // no query suggestions
  });

  test("keeps the earlier report when a topic is run again", async (t) => {
    const dir = makeWorkspace(t);
    await runApp(dir);
    await new Promise((resolve) => setTimeout(resolve, 1_000)); // names are precise to the second
    const run = await runApp(dir);

    assert.equal(run.markdown.length, 2, run.files.join(", "));
  });
});

test("follow-ups and their costs are added to the same report", async (t) => {
  const run = await runApp(makeWorkspace(t), {
    env: { OPENAI_DEEP_MODEL: "gpt-6.3-astra" },
    answers: ["1", "what about cost?", '"d my own thread"', ""],
  });

  assert.equal(run.code, 0, run.output);
  assert.equal(run.markdown.length, 1);
  assert.equal(run.markdown[0].match(/^## Deep Dive: /gm)?.length, 2);
  assert.match(run.markdown[0], /^## Follow-up: what about cost\?$/m);
  assert.equal(run.to("openai").filter((r) => r.model === "gpt-6.3-astra").length, 3);
  assert.match(run.to("openai").filter((r) => r.model === "gpt-6.3-astra").at(-1).input, /own thread finding is 43 units/);
  assert.match(run.html[0], /href="https:\/\/site0\.example\/[^"]+" title="[^"]+"[^>]*>Source 1<\/a>/);
  assert.match(run.markdown[0], /Answered from existing sources with gpt-6\.3-astra \(high\); about \$0\.120\._/);
  assert.match(run.markdown[0], /Deep dive retrieval: .*; about \$0\.135\._/); // one query call and one deep call
  assert.match(run.markdown[0], /\| gpt-6\.3-astra \| 3 \| 30,000 \| 3,000 \| about \$0\.360 \|/);
  assert.equal(run.markdown[0].match(/### OpenAI Usage/g).length, 1);
});
