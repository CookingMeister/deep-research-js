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
