import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { makeWorkspace, runApp } from "./support/run-app.js";

describe("pages the app can't read itself", { concurrency: 4 }, () => {
  const UNREADABLE = ["https://blocked.example/page", "https://papers.example/paper.pdf"];

  test("are read through Exa and cached, but missing pages are not", async (t) => {
    const dir = makeWorkspace(t);
    const run = await runApp(dir);

    assert.equal(run.code, 0, run.output);
    assert.deepEqual(run.to("exa-page").map((r) => r.url).sort(), UNREADABLE);
    assert.match(run.markdown[0], /- Pages read through Exa: 2\n/);
    const read = run.to("openai").map((r) => r.input).join("\n");
    assert.match(read, /Text of a page that only Exa could read/);
    assert.doesNotMatch(read, /Showing characters|Author: Someone/);

    assert.equal((await runApp(dir)).to("exa-page").length, 0);
  });

  test("use Exa's API when a key is set", async (t) => {
    const run = await runApp(makeWorkspace(t), { env: { EXA_API_KEY: "fake-exa" } });

    assert.deepEqual(run.to("exa-contents").map((r) => r.url).sort(), UNREADABLE);
    assert.equal(run.to("exa-contents")[0].key, "fake-exa");
    assert.equal(run.to("exa-page").length, 0);
    assert.match(run.markdown[0], /- Pages read through Exa: 2\n/);
  });

  test("are tried again after a rate limit", async (t) => {
    const run = await runApp(makeWorkspace(t), { env: { FAKE_EXA_PAGES: "limited" } });

    assert.equal(run.to("exa-page").length, 3);
    assert.match(run.markdown[0], /- Pages read through Exa: 2\n/);
  });

  test("keep their original error when Exa can't read them either", async (t) => {
    const run = await runApp(makeWorkspace(t), { env: { FAKE_EXA_PAGES: "unavailable" } });

    assert.equal(run.code, 0, run.output);
    assert.equal(run.to("exa-page").length, 2);
    assert.match(run.markdown[0], /- Failed\/skipped fetches: 3\n/);
    assert.match(run.markdown[0], /Blocked page \[403\] — HTTP 403/);
    assert.match(run.markdown[0], /unsupported content type: application\/pdf/);
  });

  test("are skipped when the setting is off", async (t) => {
    const run = await runApp(makeWorkspace(t), { env: { EXA_PAGE_FALLBACK: "false" } });

    assert.equal(run.to("exa-page").length, 0);
    assert.match(run.markdown[0], /- Failed\/skipped fetches: 3\n/);
  });
});
