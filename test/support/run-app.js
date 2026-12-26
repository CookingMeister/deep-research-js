import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const APP = fileURLToPath(new URL("../../index.js", import.meta.url));
const FAKES = new URL("./fake-services.mjs", import.meta.url).href;

// A temporary working folder, so the app never sees the project's .env, reports or cache.
export function makeWorkspace(t) {
  const dir = mkdtempSync(join(tmpdir(), "deep-research-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Runs the app and returns its output, the requests it made and its reports.
// `answers` are typed one at a time at the follow-up prompt.
export async function runApp(cwd, { env = {}, topic = "test topic", args = [topic], answers = null } = {}) {
  const logFile = join(cwd, "requests.log");
  rmSync(logFile, { force: true });

  const child = spawn(process.execPath, ["--import", FAKES, APP, ...args], {
    cwd,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      OPENAI_API_KEY: "fake-openai",
      RETRY_BASE_DELAY_MS: "100",
      FAKE_LOG: logFile,
      ...(answers ? { FAKE_TTY: "1" } : {}),
      ...env,
    },
  });

  let output = "";
  let answered = 0;
  const onData = (chunk) => {
    output += chunk;
    const prompts = output.split("\n> ").length - 1;
    if (answers && prompts > answered) {
      child.stdin.write(`${answers[answered] ?? ""}\n`);
      answered = prompts;
    }
  };
  child.stdout.setEncoding("utf-8").on("data", onData);
  child.stderr.setEncoding("utf-8").on("data", onData);
  if (!answers) child.stdin.end();

  const timer = setTimeout(() => child.kill(), 45_000);
  const code = await new Promise((resolve) => child.on("close", resolve));
  clearTimeout(timer);

  const requests = existsSync(logFile)
    ? readFileSync(logFile, "utf-8").trim().split("\n").map((line) => JSON.parse(line))
    : [];
  const reportsDir = join(cwd, "reports");
  const files = existsSync(reportsDir) ? readdirSync(reportsDir).sort() : [];
  const markdown = files.filter((f) => f.endsWith(".md")).map((f) => readFileSync(join(reportsDir, f), "utf-8"));

  const html = files.filter((f) => f.endsWith(".html")).map((f) => readFileSync(join(reportsDir, f), "utf-8"));

  return { code, output, files, markdown, html, requests, to: (service) => requests.filter((r) => r.service === service) };
}
