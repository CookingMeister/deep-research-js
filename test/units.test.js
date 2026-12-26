import assert from "node:assert/strict";
import { basename } from "node:path";
import { test } from "node:test";
import { buildConfig, createReportPaths } from "../src/config.js";
import { selectPassages } from "../src/passages.js";
import { buildHtmlReport } from "../src/report.js";
import { parseSuggestedDeepDives, withSourceList } from "../src/synthesis.js";
import { estimateCost } from "../src/usage.js";

test("costs count cached and cache-write tokens at their own prices", () => {
  const cost = estimateCost({ model: "gpt-6.2-sol", input: 1_000_000, cached: 200_000, cacheWrite: 300_000, output: 100_000 });
  assert.equal(cost.toFixed(4), (0.5 * 2 + 0.2 * 0.1 + 0.3 * 2.5 + 0.1 * 10).toFixed(4));
  assert.equal(estimateCost({ model: "unknown", input: 1, cached: 0, cacheWrite: 0, output: 1 }), null);
});

test("blank settings use their defaults", () => {
  const names = [
    "OPENAI_SCOUT_MODEL", "OPENAI_MODEL", "OPENAI_REASONING_EFFORT", "OPENAI_DEEP_MODEL",
    "OPENAI_DEEP_REASONING_EFFORT", "REPORTS_DIR", "CACHE_DIR", "SEARCH_PROVIDER",
  ];
  const original = { ...process.env };
  try {
    for (const name of names) delete process.env[name];
    const defaults = buildConfig();
    for (const blank of ["", "  "]) {
      for (const name of names) process.env[name] = blank;
      assert.deepEqual(buildConfig(), defaults);
    }
  } finally {
    for (const name of names) {
      if (original[name] === undefined) delete process.env[name];
      else process.env[name] = original[name];
    }
  }
});

test("report names combine the topic, date and time", () => {
  const name = (topic) => basename(createReportPaths(topic, "reports", new Date(2026, 0, 2, 3, 4, 5)).markdown);

  assert.equal(name("Rust vs. Go?"), "research-rust-vs-go-2026-01-02-030405.md");
  assert.equal(name("???"), "research-brief-2026-01-02-030405.md");
  assert.equal(name("a".repeat(80)), `research-${"a".repeat(50)}-2026-01-02-030405.md`);
});

test("long pages keep their opening and the passages that match the queries", () => {
  const filler = (from) => Array.from({ length: 40 }, (_, i) => `Paragraph ${from + i} covers general background that nobody asked about in this case.`);
  const text = ["Intro line.", ...filler(0), "WAL mode allows one writer and many readers.", ...filler(100), "x".repeat(5) + "A1b2".repeat(40)].join("\n");
  const picked = selectPassages(text, ["sqlite wal writer limits", "sqlite concurrent readers"], 2000);

  assert.ok(picked.length <= 2000, `${picked.length} characters`);
  assert.ok(picked.startsWith("Intro line."));
  assert.match(picked, /\n\[…\]\n(.*\n)*WAL mode allows one writer/);
  assert.doesNotMatch(picked, /A1b2A1b2/);
});

test("page text stays within the limit whatever its shape", () => {
  assert.equal(selectPassages("Short page.", ["anything"], 500), "Short page.");
  for (const text of ["word ".repeat(2000), "a".repeat(9000), "Sentence one. ".repeat(900), "é".repeat(80) + "\n".repeat(9000)]) {
    const picked = selectPassages(text, ["word", "nothing here"], 1000);
    assert.ok(picked.length > 0 && picked.length <= 1000, `${picked.length} characters`);
  }
  assert.ok(selectPassages("Nothing matches here at all. ".repeat(200), [], 700).startsWith("Nothing matches"));
});

test("text extracted twice is only kept once", () => {
  const line = "This sentence was extracted from a list item and from its paragraph.";
  const text = [line, line, ...Array.from({ length: 80 }, (_, i) => `Other text number ${i} fills the page with words.`)].join("\n");
  assert.equal(selectPassages(text, ["sentence list item"], 1500).split(line).length, 2);
});

test("the source list has only cited sources and keeps the other sections", () => {
  const sources = [1, 2, 3].map((n) => ({ sourceId: n, title: `T${n}`, url: `https://${n}.example/` }));
  const list = "## Sources\n\n- [Source 1] T1 — https://1.example/\n- [Source 3] T3 — https://3.example/";

  assert.equal(withSourceList("Fact [Source 3, 1] [Source 9]", sources, "##"), `Fact [Source 3, 1] [Source 9]\n\n${list}`);
  assert.equal(
    withSourceList("A [Source 1]\n\n## **Sources**\n1. [Source 2] made up\n\n## Data sources compared\nB [Source 3]", sources, "##"),
    `A [Source 1]\n\n## Data sources compared\nB [Source 3]\n\n${list}`
  );
  assert.equal(withSourceList("Nothing cited", sources, "##"), "Nothing cited");
});

test("suggested deep dives are read from their section only", () => {
  const brief = "## Sources\n1. Not this\n\n## Suggested Deep Dives\n1. **First** [Source 1]\n2) Second\n\n## Later\n1. Nor this";

  assert.deepEqual(parseSuggestedDeepDives(brief), ["First [Source 1]", "Second"]);
  assert.deepEqual(parseSuggestedDeepDives("## Sources\n1. Only a source"), []);
});

const renderHtml = (markdown, options = {}) => {
  const html = buildHtmlReport({ topic: "Topic", markdown, markdownFilename: "r.md", ...options });
  return html.slice(html.indexOf("<article"), html.indexOf("</article>"));
};

test("the HTML report doesn't trust page, model or topic text", () => {
  const topic = "<script>alert(1)</script>";
  assert.doesNotMatch(buildHtmlReport({ topic, markdown: "", markdownFilename: "r.md" }), /<script>alert/);

  const html = renderHtml([
    "Text <img src=x onerror=alert(1)>",
    "<script>alert(2)</script>",
    "[bad](javascript:alert(3)) ![pic](https://tracker.example/p.png) `<b>`",
    "[quote](https://a.example/?q=\"onmouseover=alert(4))",
  ].join("\n\n"));
  assert.doesNotMatch(html, /<script|<img|<b>|href="javascript:|"onmouseover/);
  assert.match(html, /&lt;img src=x/);
  assert.match(html, /bad/);
});

test("the HTML report renders tables, including inside a list", () => {
  const table = ["| Name | Cost |", "|---|--:|", "| `a` | 1 |", "| b \\| c | **2** |"];
  for (const markdown of [table.join("\n"), ["- Item:", "", ...table.map((line) => `  ${line}`)].join("\n")]) {
    const html = renderHtml(markdown);
    assert.equal(html.match(/<th /g)?.length, 2);
    assert.equal(html.match(/<tr/g)?.length, 3);
    assert.match(html, /text-right">1<\/td>/);
    assert.match(html, />b \| c<\/td>/);
    assert.doesNotMatch(html, /---/);
  }
});

test("the HTML report keeps nested lists and code blocks in list items", () => {
  const html = renderHtml("- Parent\n  - Child\n\n  ```yaml\n  a:\n    b: 1\n  ```\n- Next");
  assert.match(html, /<li[^>]*>.*Parent.*<ul[^>]*><li[^>]*>.*Child.*<\/ul>/s);
  assert.match(html, /<code>a:\n {2}b: 1\n?<\/code>/);
  assert.equal(html.match(/<li/g).length, 3);
});

test("the HTML report has its styles built in and loads nothing from the network", () => {
  const html = buildHtmlReport({ topic: "Topic", markdown: "# Title", markdownFilename: "r.md" });
  assert.match(html, /<style>[^<]*--radius:[^<]*<\/style>/);
  assert.doesNotMatch(html, /<script|<link|@import|url\(/);
});

test("the HTML report links citations to their sources", () => {
  const sources = [
    { sourceId: 1, title: 'One "quoted"', url: "https://one.example/?a=1&b=2" },
    { sourceId: 2, title: "Two", url: "https://two.example/" },
  ];
  const render = (markdown) => renderHtml(markdown, { sources });
  const hrefs = (html) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);

  assert.deepEqual(hrefs(render("Fact [Source 1] **[Source 2]**")), ["https://one.example/?a=1&amp;b=2", "https://two.example/"]);
  assert.match(render("Fact [Source 1]"), /title="One &quot;quoted&quot;"[^>]*>Source 1<\/a>\]/);
  assert.deepEqual(hrefs(render("Both [Source 1, 2] and [2][1]")).length, 4);
  assert.deepEqual(hrefs(render("Unknown [Source 9], code `[Source 1]`, index a[0]")), []);
  assert.deepEqual(hrefs(render("A [2](https://other.example/) link")), ["https://other.example/"]);
});

test("the HTML report links URLs with several parameters correctly", () => {
  assert.match(renderHtml("See https://a.example/?x=1&y=2 now"), /href="https:\/\/a\.example\/\?x=1&amp;y=2"/);
});
