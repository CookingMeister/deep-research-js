import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { buildHtmlReport } from "./report.js";
import { parseSuggestedDeepDives } from "./synthesis.js";
import { getCalls, renderUsage, restoreCalls, usageSummary } from "./usage.js";

// A session is everything behind one report: its text, the sources and the deep
// dives suggested so far. It is saved as a .json file next to the report, so the
// report can be reopened for more follow-ups.

const SESSION_VERSION = 1;

export function createSession({ topic, goal, sources, brief, diagnostics }) {
  return {
    topic,
    goal,
    sources: [...sources],
    sections: [brief],
    diagnostics,
    threads: parseSuggestedDeepDives(brief),
    doneThreads: new Set(),
    usedUrls: new Set(sources.map((s) => s.canonicalUrl)),
  };
}

export function renderReport(session) {
  return `${session.sections.join("\n\n---\n\n")}\n\n---\n\n${session.diagnostics}\n\n${renderUsage()}\n`;
}

// Writes the report and its session data. Follow-ups save again to the same files.
export function saveReport(session, paths) {
  const report = renderReport(session);
  const htmlReport = buildHtmlReport({
    topic: session.topic,
    markdown: report,
    sources: session.sources,
    markdownFilename: basename(paths.markdown),
  });
  const { topic, goal, sources, sections, diagnostics, threads, doneThreads } = session;
  const data = { version: SESSION_VERSION, topic, goal, sources, sections, diagnostics, threads, doneThreads: [...doneThreads], calls: getCalls() };

  mkdirSync(dirname(paths.markdown), { recursive: true });
  writeFileSync(paths.markdown, report, "utf-8");
  writeFileSync(paths.html, htmlReport, "utf-8");
  writeFileSync(paths.session, JSON.stringify(data), "utf-8");
  console.log(`\n📄 Saved markdown to ${paths.markdown}`);
  console.log(`🌐 Saved HTML to ${paths.html}`);
  console.log(`💰 So far: ${usageSummary()}`);
}

function readSession(file) {
  let data;
  try {
    data = JSON.parse(readFileSync(file, "utf-8"));
  } catch (error) {
    throw new Error(`Can't read ${file}: ${error.message}`);
  }
  if (data?.version !== SESSION_VERSION || !Array.isArray(data.sources) || !Array.isArray(data.sections)) {
    throw new Error(`${file} isn't a report this version can reopen`);
  }
  return data;
}

function pathsFor(sessionFile) {
  const base = sessionFile.replace(/\.json$/, "");
  return { markdown: `${base}.md`, html: `${base}.html`, session: sessionFile };
}

export function openSession(sessionFile) {
  const { version, calls, ...data } = readSession(sessionFile);
  restoreCalls(calls);
  const session = {
    ...data,
    doneThreads: new Set(data.doneThreads),
    usedUrls: new Set(data.sources.map((s) => s.canonicalUrl)),
  };
  const paths = pathsFor(sessionFile);

  // The next save rewrites the report, so keep a copy if it was edited by hand.
  if (existsSync(paths.markdown) && readFileSync(paths.markdown, "utf-8") !== renderReport(session)) {
    const copy = paths.markdown.replace(/\.md$/, `.edited-${Date.now()}.md`);
    copyFileSync(paths.markdown, copy);
    console.log(`\n📝 The report was changed since it was saved. Your version is kept in ${copy}`);
  }

  return { session, paths };
}

// Finds saved reports, newest first. `search` can be a path to any of a report's
// files, or words from its name.
export function findSessions(reportsDir, search = "") {
  const wanted = search.replace(/\.(md|html|json)$/i, "");
  if (wanted) {
    for (const base of [resolve(wanted), join(reportsDir, wanted)]) {
      if (existsSync(`${base}.json`)) return [describe(`${base}.json`)].filter(Boolean);
    }
  }

  const words = basename(wanted).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const files = existsSync(reportsDir) ? readdirSync(reportsDir) : [];
  return files
    .filter((name) => name.endsWith(".json") && words.every((word) => name.toLowerCase().includes(word)))
    .map((name) => describe(join(reportsDir, name)))
    .filter(Boolean)
    .sort((a, b) => b.savedAt - a.savedAt);
}

function describe(file) {
  try {
    const { topic, sections } = readSession(file);
    return { file, topic, followUps: sections.length - 1, savedAt: statSync(file).mtime };
  } catch {
    return null; // not a session file, or damaged
  }
}
