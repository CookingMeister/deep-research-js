import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { autoDeepDiveCount, parseArgs } from "../src/args.js";
import { parseChoice } from "../src/auto.js";
import { makeWorkspace, runApp } from "./support/run-app.js";

const deepDives = (run) => run.markdown[0].match(/^## Deep Dive: /gm)?.length ?? 0;
const choiceCalls = (run) => run.to("openai").filter((r) => r.input.includes("Suggested threads:"));

test("options can be anywhere around the topic", () => {
  assert.deepEqual(parseArgs(["3", "node", "cluster"]), { topic: "3 node cluster", auto: undefined, goal: undefined });
  assert.deepEqual(parseArgs(["--auto", "3 node cluster"]), { topic: "3 node cluster", auto: true, goal: undefined });
  assert.deepEqual(parseArgs(["a topic", "--goal", "pick one", "--auto=3"]), { topic: "a topic", auto: 3, goal: "pick one" });
  assert.equal(parseArgs(["--goal=pick a=b", "topic"]).goal, "pick a=b");

  for (const args of [["--auto=9", "x"], ["--auto=", "x"], ["--auto=two", "x"]]) assert.throws(() => parseArgs(args), /0 to 5/);
  assert.throws(() => parseArgs(["x", "--goal"]), /needs a text/);
  assert.throws(() => parseArgs(["--goal", "--auto", "x"]), /needs a text/);
  assert.throws(() => parseArgs(["--goal", "pick one"]), /topic too/);
  assert.throws(() => parseArgs(["--atuo", "x"]), /Unknown option --atuo/);
});

test("--auto overrides the setting", () => {
  assert.equal(autoDeepDiveCount(undefined, 0), 0);
  assert.equal(autoDeepDiveCount(undefined, 3), 3);
  assert.equal(autoDeepDiveCount(true, 0), 2);
  assert.equal(autoDeepDiveCount(true, 3), 3);
  assert.equal(autoDeepDiveCount(0, 3), 0);
});

test("reads the model's choice of deep dive", () => {
  const threads = ["One", "Two"];
  assert.deepEqual(parseChoice("2\nIt matters.", threads), { thread: "Two", reason: "It matters." });
  assert.deepEqual(parseChoice("**1.** One\n\nReason: Key claim.", threads), { thread: "One", reason: "Key claim." });
  assert.deepEqual(parseChoice("NEW: Why? [Source 3]\nGap.", threads), { thread: "Why? [Source 3]", reason: "Gap." });
  assert.deepEqual(parseChoice("DONE\nCovered.", threads), { thread: null, reason: "Covered." });
  for (const text of ["7\nNo such thread", "I would pick the first", "2024 was a good year", ""]) assert.equal(parseChoice(text, threads), null, text);
});

describe("automatic deep dives", { concurrency: 4 }, () => {
  test("are off by default", async (t) => {
    const run = await runApp(makeWorkspace(t), { env: { FAKE_CHOICES: "1" } });
    assert.equal(choiceCalls(run).length, 0);
    assert.equal(deepDives(run), 0);
  });

  test("run the chosen threads without a terminal and say why", async (t) => {
    const run = await runApp(makeWorkspace(t), {
      args: ["--auto", "test topic"],
      env: { FAKE_CHOICES: "2\nWeak evidence.|NEW: my own thread [Source 1]\nNobody measured it.|1" },
    });

    assert.equal(run.code, 0, run.output);
    assert.equal(deepDives(run), 2); // the third choice is over the limit
    assert.match(run.markdown[0], /_Chosen automatically\._ Weak evidence\./);
    assert.match(run.markdown[0], /_Chosen automatically\._ Nobody measured it\./);

    const [first, second] = choiceCalls(run).map((r) => r.input);
    assert.match(first, /1\. First thread .*\n2\. Second thread/);
    assert.match(second, /1\. First thread .*\n2\. Narrower thread/); // done ones are gone, new ones added
    assert.match(second, /## Deep Dive: Fake/); // it reads the report so far
    assert.equal(run.to("exa-keyless").at(-1).objective, "my own thread");
  });

  test("stop early when no important gap is left", async (t) => {
    const run = await runApp(makeWorkspace(t), { env: { AUTO_DEEP_DIVES: "3", FAKE_CHOICES: "1|DONE\nAll covered." } });
    assert.equal(deepDives(run), 1);
    assert.equal(choiceCalls(run).length, 2);
    assert.match(run.output, /No important gap left: All covered\./);
  });

  test("use the first suggestion if the choice is unclear, and keep the report if it fails", async (t) => {
    const run = await runApp(makeWorkspace(t), { args: ["--auto=3", "test topic"], env: { FAKE_CHOICES: "Hmm, hard to say|fail" } });
    assert.equal(run.code, 0, run.output);
    assert.equal(deepDives(run), 1);
    assert.match(run.output, /Deep dive: First thread/);
    assert.match(run.output, /Automatic deep dives stopped: /);
  });

  test("lead into the follow-up prompt", async (t) => {
    const run = await runApp(makeWorkspace(t), { args: ["--auto=1", "test topic"], env: { FAKE_CHOICES: "1" }, answers: ["2", ""] });
    assert.match(run.output, /1\. ✓ First thread/);
    assert.equal(deepDives(run), 2);
  });

  test("a goal reaches every step, and is kept when the report is reopened", async (t) => {
    const dir = makeWorkspace(t);
    const goal = /Goal of the research: pick a database/;
    const run = await runApp(dir, { args: ["--auto=1", "--goal", "pick a database", "test topic"], env: { FAKE_CHOICES: "1" } });

    assert.equal(run.code, 0, run.output);
    assert.equal(run.to("openai").length, 8); // queries, 3 summaries, brief, choice, deep dive queries, deep dive
    for (const { input } of run.to("openai")) assert.match(input, goal);
    assert.equal(run.to("exa-keyless")[0].query, "test topic");
    assert.match(run.markdown[0], /^- Goal: pick a database$/m);

    const reopened = await runApp(dir, { args: ["--open", "test"], answers: ["a question", ""] });
    assert.match(reopened.to("openai")[0].input, goal);

    const without = await runApp(dir);
    assert.equal(without.to("openai").filter((r) => goal.test(r.input)).length, 0);
    assert.equal(without.to("openai").length, 5); // the goal's cached queries aren't reused
  });

  test("a mistyped option stops before anything is requested", async (t) => {
    const run = await runApp(makeWorkspace(t), { args: ["--atuo", "test topic"] });
    assert.equal(run.code, 1);
    assert.match(run.output, /Unknown option --atuo/);
    assert.equal(run.requests.length, 0);
  });
});
