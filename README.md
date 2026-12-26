# Research App

Web research brief generator. Searches via Brave Search API, fetches pages with native `fetch`, synthesizes a structured markdown report with OpenAI.

## Setup

Requires Node 18+.

```bash
npm install
```

## Environment Variables

Required:
```
BRAVE_API_KEY=      # https://brave.com/search/api
OPENAI_API_KEY=     # https://platform.openai.com/api-keys
```

> **Brave pricing:** Brave no longer has a free query tier. It's $5 per 1,000 requests, with $5 of free credit each month (~1,000 searches), and a credit card is required. Each run uses `MAX_SEARCH_QUERIES` requests (5 by default), so the monthly credit covers roughly 200 runs.

Optional tuning (defaults shown):
```
OPENAI_MODEL=gpt-6-luna
OPENAI_REASONING_EFFORT=medium   # low | medium | high
SEARCH_RESULTS_PER_QUERY=15
MAX_SEARCH_QUERIES=5
SEARCH_FRESHNESS_DAYS=730        # only results from the last N days; 0 = no filter
MAX_FETCH_CANDIDATES=30
MAX_RESULTS_PER_DOMAIN=2
FETCH_CONCURRENCY=5
MAX_FETCH_ATTEMPTS=3
SEARCH_RETRY_ATTEMPTS=3
RETRY_BASE_DELAY_MS=500
MIN_CONTENT_CHARS=200
MAX_CHARS_PER_PAGE=5000
MAX_SOURCES_FOR_SUMMARY=18
SUMMARY_CHUNK_SIZE=6
SUMMARY_CONCURRENCY=4            # chunk summaries run in parallel
LLM_SEARCH_QUERIES=true          # model suggests search queries; false = fixed templates
EXTRA_SEARCH_QUERIES=my custom query|another query
REPORTS_DIR=reports
```

## Usage

```bash
# Default topic
node index.js

# Custom topic
npm run research -- "state of WebAssembly in 2026"
node index.js "rust vs go for backend services"
```

Output is printed to the console and saved in `REPORTS_DIR` (defaults to `./reports`) as both:
- a `.md` report
- a styled single-page `.html` report powered by Tailwind CSS

## Dependencies

| Package | Purpose |
|---|---|
| `openai` | OpenAI Responses API client |
| `@mozilla/readability` | Isolates the main article content (Firefox Reader View engine) |
| `linkedom` | Lightweight DOM for Readability to run on |
| `node-html-parser` | HTML → plain text extraction, and fallback when Readability finds no article |
| `dotenv` | Loads `.env` |

Search calls the Brave Search API and pages are fetched with Node's built-in `fetch`.

## Acknowledgements

This project is based on [aarondfrancis/deep-research](https://github.com/aarondfrancis/deep-research) by Aaron Francis (MIT License), a TypeScript proof of concept that uses Browserbase Search and Fetch with OpenAI. Its pipeline (multi-query discovery, URL canonicalization and dedupe, domain-diverse selection, chunked synthesis with citations, and retrieval diagnostics) is the foundation of this version.

Changes in this version:

- Rewritten in plain JavaScript (ES modules, no build step)
- Brave Search API replaces Browserbase Search, with a configurable freshness window
- Node's built-in `fetch` replaces Browserbase Fetch
- Mozilla Readability and `node-html-parser` replace `cheerio` for HTML text extraction
- Model-suggested search queries instead of fixed templates
- Chunk summaries run in parallel; configurable reasoning effort
- Styled HTML report alongside the markdown report, saved to a reports folder
