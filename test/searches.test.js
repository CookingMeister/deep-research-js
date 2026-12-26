import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { makeWorkspace, runApp } from "./support/run-app.js";

describe("failed searches", { concurrency: 4 }, () => {
  test("retries a rate limited search", async (t) => {
    const run = await runApp(makeWorkspace(t), { env: { FAKE_EXA_FAIL: "first" } });

    assert.equal(run.code, 0, run.output);
    assert.equal(run.to("exa-keyless").length, 6);
    assert.doesNotMatch(run.markdown[0], /Search queries failed/);
  });

  test("tells Exa the goal of a deep dive, but not of the first searches", async (t) => {
    const run = await runApp(makeWorkspace(t), { answers: ["1", ""] });
    const goals = run.to("exa-keyless").map((r) => r.objective ?? null);

    assert.deepEqual(goals, [...Array(5).fill(null), ...Array(4).fill("First thread")]);

    const paid = await runApp(makeWorkspace(t), { env: { EXA_API_KEY: "fake-exa" }, answers: ["1", ""] });
    assert.deepEqual(paid.to("exa-api").map((r) => r.body.objective ?? null), goals);
  });

  test("skips a search that keeps failing and reports it", async (t) => {
    const run = await runApp(makeWorkspace(t), { env: { FAKE_EXA_FAIL: "query beta" } });

    assert.equal(run.code, 0, run.output);
    assert.equal(run.to("exa-keyless").length, 7); // 4 that work, 3 attempts at the other
    assert.match(run.markdown[0], /- Search queries failed: 1\n/);
    assert.match(run.markdown[0], /query beta \(failed: Exa Search free rate limit reached\)/);
  });

  test("uses Brave for the rest of the run once Exa's limit is reached", async (t) => {
    const dir = makeWorkspace(t);
    const env = { FAKE_EXA_FAIL: "query beta", BRAVE_API_KEY: "fake-brave" };
    const run = await runApp(dir, { env, answers: ["1", ""] });

    assert.equal(run.code, 0, run.output);
    assert.deepEqual(run.to("exa-keyless").map((r) => r.query), ["test topic", "query alpha", "query beta", "query beta", "query beta"]);
    assert.deepEqual(run.to("brave").map((r) => r.query), [
      "query beta", "query gamma", "query delta",
      "query alpha first", "query beta first", "query gamma first", "query delta first", // the deep dive
    ]);
    assert.equal(run.output.match(/Using brave for the rest of this run/g)?.length, 1);
    assert.match(run.output, /Search provider: brave \(Exa's limit was reached\)/);
    assert.doesNotMatch(run.markdown[0], /Search queries failed/);

    // The next run finds the results of both in the cache.
    const again = await runApp(dir, { env });
    assert.equal(again.to("exa-keyless").length + again.to("brave").length, 0);
  });

  test("goes back to Exa for a search that fails on Brave", async (t) => {
    const run = await runApp(makeWorkspace(t), { env: { FAKE_EXA_FAIL: "query beta", FAKE_BRAVE_FAIL: "all", BRAVE_API_KEY: "fake-brave" } });

    assert.equal(run.code, 0, run.output);
    assert.match(run.markdown[0], /- Search queries failed: 1\n/); // beta, which fails on both
  });

  test("runs only the failing search on Brave when the reason isn't Exa's limit", async (t) => {
    const run = await runApp(makeWorkspace(t), {
      env: { FAKE_EXA_FAIL: "query beta", FAKE_EXA_ERROR: "Something broke", BRAVE_API_KEY: "fake-brave" },
    });

    assert.equal(run.code, 0, run.output);
    assert.deepEqual(run.to("brave").map((r) => r.query), ["query beta"]);
    assert.doesNotMatch(run.markdown[0], /Search queries failed/);
  });

  test("stops when every search fails", async (t) => {
    const run = await runApp(makeWorkspace(t), {
      env: { FAKE_EXA_FAIL: "all", FAKE_BRAVE_FAIL: "all", BRAVE_API_KEY: "fake-brave" },
    });

    assert.equal(run.code, 1);
    assert.match(run.output, /Error: All 5 searches failed\. Last error: Exa Search free rate limit reached/);
    assert.deepEqual(run.files, []);
  });
});
