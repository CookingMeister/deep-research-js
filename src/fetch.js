import * as cheerio from "cheerio";
import { backoffDelayMs, sleep } from "./async.js";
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

const NOISE = [
  "script", "style", "noscript", "nav", "footer", "header", "aside", "form", "button",
  "svg", "canvas", "iframe", "[role='navigation']", "[aria-hidden='true']",
];

function extractTextFromHtml(html) {
  const $ = cheerio.load(html);
  $(NOISE.join(",")).remove();

  const blockText = $("article p, main p, p, li, h1, h2, h3, blockquote")
    .map((_, el) => $(el).text().trim())
    .get()
    .filter(Boolean)
    .join("\n");

  const fallback = $("body").text();
  return normalizeWhitespace(blockText.length >= 300 ? blockText : fallback);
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
  return normalizeWhitespace(content);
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

export async function fetchCandidateWithRetry(bb, candidate, config) {
  for (let attempt = 1; attempt <= config.maxFetchAttempts; attempt++) {
    const useProxy = config.proxyRetryEnabled && attempt >= config.proxyRetryAttempt;

    try {
      const response = await bb.fetchAPI.create({
        url: candidate.url,
        allowRedirects: true,
        proxies: useProxy,
      });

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

      const extractedText = extractText(response.content, response.contentType);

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
        usedProxy: useProxy,
        statusCode: response.statusCode,
        contentType: response.contentType,
        page: {
          title: candidate.title,
          url: candidate.url,
          canonicalUrl: candidate.canonicalUrl,
          domain: candidate.domain,
          query: candidate.query,
          extractedCharCount: extractedText.length,
          content: truncateText(extractedText, config.maxCharsPerPage),
        },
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
