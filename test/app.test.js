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
    assert.deepEqual(run.files.map((f) => f.split(".").at(-1)), ["html", "md"]);
    assert.match(run.markdown[0], /Fake brief \[Source 1\]/);
    assert.match(run.markdown[0], /- Failed\/skipped fetches: 1\n/); // the 404; the 503 is retried
    assert.doesNotMatch(run.markdown[0], /Search queries failed/);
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

describe("failed searches", { concurrency: 4 }, () => {
  test("retries a rate limited search", async (t) => {
    const run = await runApp(makeWorkspace(t), { env: { FAKE_EXA_FAIL: "first" } });

    assert.equal(run.code, 0, run.output);
    assert.equal(run.to("exa-keyless").length, 6);
    assert.doesNotMatch(run.markdown[0], /Search queries failed/);
  });

  test("skips a search that keeps failing and reports it", async (t) => {
    const run = await runApp(makeWorkspace(t), { env: { FAKE_EXA_FAIL: "query beta" } });

    assert.equal(run.code, 0, run.output);
    assert.equal(run.to("exa-keyless").length, 7); // 4 that work, 3 attempts at the other
    assert.match(run.markdown[0], /- Search queries failed: 1\n/);
    assert.match(run.markdown[0], /query beta \(failed: Exa Search free rate limit reached\)/);
  });

  test("runs only the failing search on Brave when a Brave key is set", async (t) => {
    const run = await runApp(makeWorkspace(t), { env: { FAKE_EXA_FAIL: "query beta", BRAVE_API_KEY: "fake-brave" } });

    assert.equal(run.code, 0, run.output);
    assert.deepEqual(run.to("brave").map((r) => r.query), ["query beta"]);
    assert.doesNotMatch(run.markdown[0], /Search queries failed/);
  });

  test("stops when every search fails", async (t) => {
    const run = await runApp(makeWorkspace(t), {
      env: { FAKE_EXA_FAIL: "all", FAKE_BRAVE_FAIL: "all", BRAVE_API_KEY: "fake-brave" },
    });

    assert.equal(run.code, 1);
    assert.match(run.output, /Error: All 5 searches failed\. Last error: Brave Search HTTP 401/);
    assert.deepEqual(run.files, []);
  });
});

test("follow-ups are added to the same report", async (t) => {
  const run = await runApp(makeWorkspace(t), {
    env: { OPENAI_DEEP_MODEL: "deep" },
    answers: ["1", "what about cost?", '"d my own thread"', ""],
  });

  assert.equal(run.code, 0, run.output);
  assert.equal(run.markdown.length, 1);
  assert.equal(run.markdown[0].match(/^## Deep Dive: /gm)?.length, 2);
  assert.match(run.markdown[0], /^## Follow-up: what about cost\?$/m);
  assert.equal(run.to("openai").filter((r) => r.model === "deep").length, 3);
  assert.match(run.to("openai").filter((r) => r.model === "deep").at(-1).input, /own thread finding is 43 units/);
  assert.match(run.html[0], /href="https:\/\/site0\.example\/[^"]+" title="[^"]+"[^>]*>Source 1<\/a>/);
});
