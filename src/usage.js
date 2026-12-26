// Counts the OpenAI tokens this run has used and estimates their cost.

// US dollars per million tokens, from https://developers.openai.com/api/docs/pricing
const PRICES_AS_OF = "December 2026";
const PRICES = {
  "gpt-6.3-astra": { input: 8, cached: 0.4, cacheWrite: 10, output: 40 },
  "gpt-6.2-astra": { input: 8, cached: 0.4, cacheWrite: 10, output: 40 },
  "gpt-6-astra": { input: 10, cached: 1, cacheWrite: 12.5, output: 50 },
  "gpt-6.2-sol": { input: 2, cached: 0.1, cacheWrite: 2.5, output: 10 },
  "gpt-6.1-sol": { input: 2, cached: 0.1, cacheWrite: 2.5, output: 10 },
  "gpt-6-sol": { input: 2, cached: 0.2, cacheWrite: 2.5, output: 10 },
  "gpt-6.1-terra": { input: 1, cached: 0.05, cacheWrite: 1.25, output: 5 },
  "gpt-6-luna": { input: 0.1, cached: 0.01, cacheWrite: 0.125, output: 0.5 },
};

let calls = [];

export function recordUsage(model, usage) {
  const details = usage?.input_tokens_details ?? {};
  calls.push({
    model,
    input: usage?.input_tokens ?? 0,
    cached: details.cached_tokens ?? 0,
    cacheWrite: details.cache_write_tokens ?? 0,
    output: usage?.output_tokens ?? 0,
  });
}

// For saving with a report, so its totals continue when it is reopened.
export function getCalls() {
  return calls;
}

export function restoreCalls(saved = []) {
  calls = [...saved];
}

export function callCount() {
  return calls.length;
}

// Returns null when the model's price isn't known.
export function estimateCost({ model, input, cached, cacheWrite, output }) {
  const price = PRICES[model];
  if (!price) return null;
  const regular = input - cached - cacheWrite;
  return (regular * price.input + cached * price.cached + cacheWrite * price.cacheWrite + output * price.output) / 1_000_000;
}

function total(list) {
  const costs = list.map(estimateCost);
  return {
    calls: list.length,
    input: list.reduce((sum, call) => sum + call.input, 0),
    output: list.reduce((sum, call) => sum + call.output, 0),
    cost: costs.includes(null) ? null : costs.reduce((sum, cost) => sum + cost, 0),
  };
}

const formatCost = (cost) => (cost === null ? "unknown price" : `about $${cost.toFixed(3)}`);
const formatCount = (n) => n.toLocaleString("en-US");

// Cost of the calls made since callCount() returned `start`.
export function costSince(start) {
  return formatCost(total(calls.slice(start)).cost);
}

export function usageSummary() {
  const { calls: count, input, output, cost } = total(calls);
  return `${count} OpenAI calls, ${formatCount(input)} input and ${formatCount(output)} output tokens, ${formatCost(cost)}`;
}

export function renderUsage() {
  const row = (name, t) => `| ${name} | ${t.calls} | ${formatCount(t.input)} | ${formatCount(t.output)} | ${formatCost(t.cost)} |`;
  const models = [...new Set(calls.map((call) => call.model))];

  return [
    "### OpenAI Usage",
    "",
    "| Model | Calls | Input tokens | Output tokens | Cost |",
    "|---|--:|--:|--:|--:|",
    ...models.map((model) => row(model, total(calls.filter((call) => call.model === model)))),
    ...(models.length > 1 ? [row("**Total**", total(calls))] : []),
    "",
    `_Estimated from OpenAI's standard prices in ${PRICES_AS_OF}. Search costs are not included._`,
  ].join("\n");
}
