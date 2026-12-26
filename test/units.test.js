import assert from "node:assert/strict";
import { basename } from "node:path";
import { test } from "node:test";
import { createReportPaths } from "../src/config.js";
import { buildHtmlReport } from "../src/report.js";
import { parseSuggestedDeepDives } from "../src/synthesis.js";

test("report names combine the topic, date and time", () => {
  const name = (topic) => basename(createReportPaths(topic, "reports", new Date(2026, 0, 2, 3, 4, 5)).markdown);

  assert.equal(name("Rust vs. Go?"), "research-rust-vs-go-2026-01-02-030405.md");
  assert.equal(name("???"), "research-brief-2026-01-02-030405.md");
  assert.equal(name("a".repeat(80)), `research-${"a".repeat(50)}-2026-01-02-030405.md`);
});

test("suggested deep dives are read from their section only", () => {
  const brief = "## Sources\n1. Not this\n\n## Suggested Deep Dives\n1. **First** [Source 1]\n2) Second\n\n## Later\n1. Nor this";

  assert.deepEqual(parseSuggestedDeepDives(brief), ["First [Source 1]", "Second"]);
  assert.deepEqual(parseSuggestedDeepDives("## Sources\n1. Only a source"), []);
});

test("the HTML report escapes page and topic text", () => {
  const html = buildHtmlReport({ topic: "<script>alert(1)</script>", markdown: "Text <img src=x onerror=alert(1)>", markdownFilename: "r.md" });

  assert.doesNotMatch(html, /<script>alert|<img/);
  assert.match(html, /&lt;img src=x/);
});
