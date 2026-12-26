import { MAX_AUTO_DEEP_DIVES } from "./config.js";

const DEFAULT_AUTO = 2; // for --auto without a number

// Reads the command line: a topic, plus --auto, --auto=N and --goal "text" anywhere
// around it. A mistyped option is an error, so it isn't researched as a topic.
export function parseArgs(args) {
  const words = [];
  let auto;
  let goal;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const [, name, value] = /^--([a-z-]+)(?:=(.*))?$/is.exec(arg) ?? [];

    if (!name) {
      words.push(arg);
    } else if (name === "auto") {
      auto = value === undefined ? true : Number(value || NaN);
      if (auto !== true && !(Number.isInteger(auto) && auto >= 0 && auto <= MAX_AUTO_DEEP_DIVES)) {
        throw new Error(`--auto takes a number from 0 to ${MAX_AUTO_DEEP_DIVES}, such as --auto=2`);
      }
    } else if (name === "goal") {
      goal = (value ?? args[++i] ?? "").trim();
      if (!goal || goal.startsWith("--")) throw new Error('--goal needs a text in quotes, such as --goal "choose a database"');
    } else {
      throw new Error(`Unknown option --${name}. Options: --auto, --auto=N, --goal "text"`);
    }
  }

  const topic = words.join(" ").trim();
  if (goal && !topic) throw new Error("--goal needs a research topic too");
  return { topic, auto, goal };
}

// A plain --auto uses the AUTO_DEEP_DIVES setting if it is on.
export function autoDeepDiveCount(auto, setting) {
  if (auto === undefined) return setting;
  return auto === true ? setting || DEFAULT_AUTO : auto;
}
