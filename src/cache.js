import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Small file-based cache: one JSON file per entry under <cacheDir>/<namespace>/.
// Entries older than their TTL are ignored on read and deleted by pruneCache().

function entryPath(cacheDir, namespace, key) {
  const hash = createHash("sha256").update(key).digest("hex").slice(0, 32);
  return join(cacheDir, namespace, `${hash}.json`);
}

export function readCache(config, namespace, key, ttlHours) {
  if (!config.cacheEnabled || ttlHours <= 0) return null;
  try {
    const entry = JSON.parse(readFileSync(entryPath(config.cacheDir, namespace, key), "utf-8"));
    if (entry.key !== key) return null;
    if (Date.now() - entry.savedAt > ttlHours * 3_600_000) return null;
    return entry.value;
  } catch {
    return null;
  }
}

export function writeCache(config, namespace, key, value) {
  if (!config.cacheEnabled) return;
  try {
    const path = entryPath(config.cacheDir, namespace, key);
    mkdirSync(join(config.cacheDir, namespace), { recursive: true });
    writeFileSync(path, JSON.stringify({ key, savedAt: Date.now(), value }), "utf-8");
  } catch (error) {
    console.log(`  ⚠ Cache write failed (${namespace}): ${error.message}`);
  }
}

export function pruneCache(config, ttlByNamespace) {
  if (!config.cacheEnabled) return { removed: 0, kept: 0, bytes: 0 };
  let removed = 0;
  let kept = 0;
  let bytes = 0;

  for (const [namespace, ttlHours] of Object.entries(ttlByNamespace)) {
    const dir = join(config.cacheDir, namespace);
    let files;
    try {
      files = readdirSync(dir);
    } catch {
      continue;
    }

    for (const file of files) {
      const path = join(dir, file);
      try {
        const { mtimeMs, size } = statSync(path);
        if (Date.now() - mtimeMs > ttlHours * 3_600_000) {
          rmSync(path, { force: true });
          removed++;
        } else {
          kept++;
          bytes += size;
        }
      } catch {
        // Ignore files that vanish or can't be read.
      }
    }
  }

  return { removed, kept, bytes };
}
