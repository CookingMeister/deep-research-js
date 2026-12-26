import { parse } from "node-html-parser";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import { backoffDelayMs, sleep } from "./async.js";
import { readCache, writeCache } from "./cache.js";
import { formatError, getErrorStatus, isRetriableError, shouldRetryStatus } from "./http.js";

// ── Text extraction ──────────────────────────────────────────────────────────

function normalizeWhitespace(text) {
  return text
    .replace(/\r/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractBlockText(html) {
  const root = parse(html);

  const NOISE = ["script", "style", "noscript", "nav", "footer", "header", "aside", "form", "button", "svg", "canvas", "iframe"];
  for (const sel of NOISE) {
    root.querySelectorAll(sel).forEach((el) => el.remove());
  }

  const blockText = root
    .querySelectorAll("p, li, h1, h2, h3, h4, blockquote, pre, td")
    .map((el) => el.text.trim())
    .filter(Boolean)
    .join("\n");

  const fallback = root.querySelector("body")?.text ?? root.text;
  return normalizeWhitespace(blockText.length >= 300 ? blockText : fallback);
}

// Mozilla Readability (Firefox Reader View) isolates the main article body.
// Its HTML output is run through extractBlockText to keep paragraph breaks.
function extractWithReadability(html) {
  try {
    const { document } = parseHTML(html);
    const article = new Readability(document, { charThreshold: 300 }).parse();
    if (!article?.content) return null;
    return extractBlockText(article.content);
  } catch {
    return null;
  }
}

function extractTextFromHtml(html) {
  const readable = extractWithReadability(html);
  if (readable && readable.length >= 300) return { text: readable, extractor: "readability" };
  return { text: extractBlockText(html), extractor: "fallback" };
}

function isSupportedContentType(contentType) {
  if (!contentType) return true;
  const n = contentType.toLowerCase();
  return (
    n.includes("text/html") ||
    n.includes("application/xhtml+xml") ||
    n.includes("text/plain") ||
    n.includes("text/markdown") ||
    n.includes("application/xml") ||
    n.includes("text/xml") ||
    n.startsWith("text/")
  );
}

function extractText(content, contentType) {
  const n = (contentType ?? "").toLowerCase();
  if (n.includes("html") || content.trimStart().startsWith("<!DOCTYPE") || content.includes("<html")) {
    return extractTextFromHtml(content);
  }
  return { text: normalizeWhitespace(content), extractor: "plain" };
}

function truncateText(text, maxChars) {
  if (text.length <= maxChars) return text;
  const sliced = text.slice(0, maxChars);
  const breakpoints = [
    sliced.lastIndexOf(". "),
    sliced.lastIndexOf("! "),
    sliced.lastIndexOf("? "),
    sliced.lastIndexOf("\n"),
  ];
  const last = Math.max(...breakpoints);
  if (last > maxChars * 0.65) return sliced.slice(0, last + 1).trim();
  return sliced.trim();
}

// ── Page diversity selection ─────────────────────────────────────────────────

export function selectDiversePages(pages, maxSources, maxPerDomain) {
  const selected = [];
  const overflow = [];
  const counts = new Map();

  for (const page of pages) {
    const n = counts.get(page.domain) ?? 0;
    if (n < maxPerDomain) {
      selected.push(page);
      counts.set(page.domain, n + 1);
      if (selected.length >= maxSources) return selected;
    } else {
      overflow.push(page);
    }
  }

  for (const page of overflow) {
    if (selected.length >= maxSources) break;
    selected.push(page);
  }

  return selected;
}

// ── Fetching ─────────────────────────────────────────────────────────────────

async function fetchUrl(url) {
  const res = await fetch(url, {
    redirect: "follow",
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; ResearchBot/1.0; +https://github.com/your-repo)",
      "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
    },
    signal: AbortSignal.timeout(15_000),
  });

  const contentType = res.headers.get("content-type") ?? "";
  const content = await res.text();

  return { statusCode: res.status, contentType, content };
}

function buildPage(candidate, extractedText, extractor, config) {
  return {
    title: candidate.title,
    url: candidate.url,
    canonicalUrl: candidate.canonicalUrl,
    domain: candidate.domain,
    query: candidate.query,
    extractedCharCount: extractedText.length,
    extractor,
    content: truncateText(extractedText, config.maxCharsPerPage),
  };
}

// Only successful extractions are cached; failures are retried on the next run.
export async function fetchCandidateWithRetry(candidate, config) {
  const cached = readCache(config, "pages", candidate.canonicalUrl, config.pageCacheTtlHours);
  if (cached && cached.text.length >= config.minContentChars) {
    return {
      ok: true, candidate, attempts: 0, fromCache: true,
      page: buildPage(candidate, cached.text, cached.extractor, config),
    };
  }

  const outcome = await fetchAndExtract(candidate, config);
  if (outcome.ok) {
    writeCache(config, "pages", candidate.canonicalUrl, { text: outcome.extractedText, extractor: outcome.page.extractor });
    delete outcome.extractedText;
  }
  return outcome;
}

async function fetchAndExtract(candidate, config) {
  for (let attempt = 1; attempt <= config.maxFetchAttempts; attempt++) {
    try {
      const response = await fetchUrl(candidate.url);

      if (response.statusCode < 200 || response.statusCode >= 300) {
        if (shouldRetryStatus(response.statusCode) && attempt < config.maxFetchAttempts) {
          await sleep(backoffDelayMs(attempt, config.retryBaseDelayMs));
          continue;
        }
        return {
          ok: false, candidate, attempts: attempt,
          reason: `HTTP ${response.statusCode}`,
          statusCode: response.statusCode,
          contentType: response.contentType,
        };
      }

      if (!isSupportedContentType(response.contentType)) {
        return {
          ok: false, candidate, attempts: attempt,
          reason: `unsupported content type: ${response.contentType || "unknown"}`,
          statusCode: response.statusCode,
          contentType: response.contentType,
        };
      }

      const { text: extractedText, extractor } = extractText(response.content, response.contentType);

      if (extractedText.length < config.minContentChars) {
        return {
          ok: false, candidate, attempts: attempt,
          reason: `too little content (${extractedText.length} chars)`,
          statusCode: response.statusCode,
          contentType: response.contentType,
        };
      }

      return {
        ok: true,
        candidate,
        attempts: attempt,
        statusCode: response.statusCode,
        contentType: response.contentType,
        extractedText,
        page: buildPage(candidate, extractedText, extractor, config),
      };
    } catch (error) {
      const message = formatError(error);
      const status = getErrorStatus(error);

      if (!isRetriableError(error) || attempt >= config.maxFetchAttempts) {
        return { ok: false, candidate, attempts: attempt, reason: message, statusCode: status };
      }

      await sleep(backoffDelayMs(attempt, config.retryBaseDelayMs));
    }
  }

  return { ok: false, candidate, attempts: config.maxFetchAttempts, reason: "fetch retries exhausted" };
}
export function logFetchOutcome(outcome, index, total) {
  const progress = `[${index + 1}/${total}]`;
  if (outcome.ok) {
    const cached = outcome.fromCache ? ", cached" : "";
    console.log(`  ✓ ${progress} ${outcome.candidate.title} (${outcome.page.extractedCharCount.toLocaleString()} chars, ${outcome.page.extractor}${cached})`);
  } else {
    const status = outcome.statusCode ? ` [${outcome.statusCode}]` : "";
    console.log(`  ✗ ${progress} ${outcome.candidate.title}${status} — ${outcome.reason}`);
  }
}
