export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function backoffDelayMs(attempt, baseMs) {
  const exponential = baseMs * 2 ** (attempt - 1);
  const jitter = Math.floor(Math.random() * Math.max(100, baseMs));
  return exponential + jitter;
}

export async function mapWithConcurrency(items, concurrency, worker) {
  if (items.length === 0) return [];

  const results = new Array(items.length);
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  let nextIndex = 0;

  async function runWorker() {
    while (true) {
      const index = nextIndex++;
      if (index >= items.length) break;
      results[index] = await worker(items[index], index);
    }
  }

  await Promise.all(Array.from({ length: workerCount }, runWorker));
  return results;
}

export function chunkArray(items, chunkSize) {
  const chunks = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}