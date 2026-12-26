# Research App

Web research brief generator. Searches with Exa (no API key needed) or the Brave Search API, fetches pages with native `fetch`, and writes a cited report in Markdown and HTML with OpenAI.

![HTML report on the official TrueNAS plugin for Proxmox VE 9: a table of contents on the left, and an executive summary and key findings with linked sources on the right](docs/report.png)

_From a real run in December 2026 with [a goal](#stating-a-goal) and two [automatic deep dives](#automatic-deep-dives): 1 minute 51 seconds, and about $0.23 of OpenAI usage._

## Setup

Requires Node 22+.

```bash
npm install
cp .env.example .env
```

Then open `.env` and put in your OpenAI API key. Everything else in it is optional.

## Environment Variables

Required:
```
OPENAI_API_KEY=     # https://platform.openai.com/api-keys
```

### Search providers

| Option | Settings | Cost |
|---|---|---|
| Exa, no key (default) | none | Free, with a limited rate |
| Exa with a key | `EXA_API_KEY` ([create one](https://dashboard.exa.ai/api-keys)) | Paid by usage, higher limits |
| Brave | `SEARCH_PROVIDER=brave` and `BRAVE_API_KEY` ([create one](https://brave.com/search/api)) | Paid by usage |

- **Exa, no key:** uses [Exa's hosted MCP server](https://docs.exa.ai/reference/exa-mcp). The free rate limit isn't published and is easy to hit. The app retries, but the limit can last for a whole run, so add a key if you use the app often. It needs a direct IPv4 connection and isn't available through Exa's EU endpoint.
- **Exa with a key:** uses that account's credits. As of December 2026, Exa charges $7 per 1,000 searches plus $1 per 1,000 results beyond the first 10 of each search, so a search with the default 15 results costs 1.2 cents: about 6 cents for a run's first 5 searches, and 5 cents for each deep dive. Free accounts include $10 of credit a month, enough for about 60 runs with two deep dives each. See [Exa pricing](https://exa.ai/pricing).
- **Brave:** Brave no longer has a free query tier. As of December 2026, it's $5 per 1,000 requests, with $5 of free credit each month (~1,000 searches), and a credit card is required. That covers roughly 200 runs without deep dives, or 75 with two each.

By default, a run makes 5 searches (`MAX_SEARCH_QUERIES`) and each deep dive makes 4 more (`DEEP_DIVE_QUERIES`).

A search that still fails after its retries is skipped, and the report's diagnostics list it. With Exa, if `BRAVE_API_KEY` is also set, that search runs on Brave instead, using Brave credit. If the reason was Exa's rate limit, Brave is used for the rest of the run, and Exa only if Brave fails.

Pages that refuse the app's request, need a browser, or are PDFs are read through Exa instead, with either search provider. Without a key this counts toward the same free rate limit; with one, Exa charges $1 per 1,000 pages (December 2026). Set `EXA_PAGE_FALLBACK=false` to skip those pages.

Optional tuning (defaults shown; a blank value also means the default):
```
OPENAI_SCOUT_MODEL=gpt-6.1-terra # writes search queries and summarizes sources
OPENAI_MODEL=gpt-6.2-sol         # writes the final brief and chooses automatic deep dives
OPENAI_REASONING_EFFORT=medium   # low | medium | high
OPENAI_DEEP_MODEL=gpt-6.2-sol    # used for follow-up questions and deep dives
OPENAI_DEEP_REASONING_EFFORT=high
FOLLOW_UPS=true                  # show the follow-up prompt after a run
AUTO_DEEP_DIVES=0                # deep dives to run without asking, 0 to 5
DEEP_DIVE_QUERIES=4
DEEP_DIVE_FETCH_CANDIDATES=15
DEEP_DIVE_MAX_SOURCES=10
SEARCH_PROVIDER=exa              # exa | brave
EXA_API_KEY=                     # optional; Exa works without it
EXA_PAGE_FALLBACK=true           # read blocked pages and PDFs through Exa
BRAVE_API_KEY=                   # required for SEARCH_PROVIDER=brave; optional fallback for exa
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
MAX_CHARS_PER_PAGE=7000          # longer pages keep the passages that best match the search queries
MAX_SOURCES_FOR_SUMMARY=18
SUMMARY_CHUNK_SIZE=6
SUMMARY_CONCURRENCY=4            # chunk summaries run in parallel
LLM_SEARCH_QUERIES=true          # model suggests search queries; false = fixed templates
EXTRA_SEARCH_QUERIES=my custom query|another query
REPORTS_DIR=reports
CACHE_ENABLED=true
CACHE_DIR=.cache
PAGE_CACHE_TTL_HOURS=168         # extracted page text, 7 days
SEARCH_CACHE_TTL_HOURS=24        # search results + suggested queries, 1 day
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
- a styled single-page `.html` report with citations linked to their sources. Its styles come from `src/report.css` and are built into the page, so it also works offline

The report ends with the tokens used by each OpenAI model and their estimated cost, updated after every follow-up. Prices are listed in `src/usage.js`; a model that isn't there shows as "unknown price". Search costs aren't included.

File names include the topic, date and time, so running a topic again keeps the earlier report.

## Follow-up Research

The brief ends with a numbered **Suggested Deep Dives** list. After the report is saved, an interactive prompt lets you keep going:

- **`<number>`**: deep dive on that suggested thread. Runs new focused searches, fetches pages not already used, and writes an in-depth section with `OPENAI_DEEP_MODEL`. Each deep dive suggests further threads, which are added to the list.
- **`d <topic>`**: deep dive on a topic you type.
- **Any other text**: a question answered only from the sources already collected (no new searches).
- **Enter**: finish.

Each follow-up is added to the same `.md` and `.html` report as it completes, with source numbers continuing from the original brief. With Exa, deep dive searches also state the question being researched, which finds more relevant pages. A deep dive uses `DEEP_DIVE_QUERIES` search requests (4 by default); questions use none. The prompt only appears in an interactive terminal; set `FOLLOW_UPS=false` to skip it.

### Automatic deep dives

Let the app choose and run deep dives itself, before the follow-up prompt appears:

```bash
node index.js --auto "sqlite vs postgresql for small web apps"     # up to 2 deep dives
node index.js --auto=3 "sqlite vs postgresql for small web apps"   # up to 3, at most 5
```

The options also work with npm, after an extra `--`: `npm run research -- --auto "your topic"`.

Before each one, `OPENAI_MODEL` reads the report so far and picks the gap that matters most: a suggested deep dive or a question of its own. It stops early if more research would add little. Each section says why it was chosen, and the report is saved after each one. The brief at the top isn't rewritten afterwards.

Every automatic deep dive costs about as much as one you start yourself, plus one call to choose it. Set `AUTO_DEEP_DIVES` to run them every time; `--auto=0` skips them for one run. They also run without an interactive terminal, but not when you reopen a report.

### Stating a goal

A goal is optional, with or without `--auto`. It tells the app what you want from the research, which guides the searches, the brief and the choice of deep dives:

```bash
node index.js --auto --goal "choose a database for a 50-user internal app on one server" "sqlite vs postgresql"
```

Keep the topic short, since it is also used as a search query, and put your situation, limits and the decision you face in the goal. The goal is saved with the report and used again when you reopen it.

### Reopening a report

Continue a saved report later, with the same sources and suggestions:

```bash
npm run reopen                      # choose from your saved reports
npm run reopen -- sqlite postgresql # find one by words from its name
```

Follow-ups are added to the same report files, and its token totals continue. This uses the `.json` file saved next to each report, which holds the source text, so keep the files together. If you edited the `.md` file by hand, your version is copied before the report is updated. Reports without a `.json` file can't be reopened.

## Caching

Extracted page text, search results, and model-suggested queries are cached as small JSON files in `CACHE_DIR`. Re-running the same topic within the TTL makes no search requests and skips page downloads; a URL found by a different topic is also reused. Only the extracted text is stored (not raw HTML), usually 150–300 KB per run, or more when it includes very long pages. Expired entries are deleted at the start of each run. Delete the folder or set `CACHE_ENABLED=false` to bypass it.

## Tests

```bash
npm test
```

The tests run the whole app against fake versions of Exa, Brave, OpenAI and web pages, so they need no API keys, make no network requests and cost nothing. GitHub runs them on every push to `main` and on pull requests.

## Dependencies

| Package | Purpose |
|---|---|
| `openai` | OpenAI Responses API client |
| `@mozilla/readability` | Isolates the main article content (Firefox Reader View engine) |
| `linkedom` | Lightweight DOM for Readability to run on |
| `marked` | Markdown → HTML for the HTML report |
| `node-html-parser` | HTML → plain text extraction, and fallback when Readability finds no article |
| `dotenv` | Loads `.env` |

Search calls Exa (its API with a key, its MCP server without) or the Brave Search API, and pages are fetched with Node's built-in `fetch`.

## Acknowledgements

This project is based on [aarondfrancis/deep-research](https://github.com/aarondfrancis/deep-research) by Aaron Francis (MIT License), a TypeScript proof of concept that uses Browserbase Search and Fetch with OpenAI. Its pipeline (multi-query discovery, URL canonicalization and dedupe, domain-diverse selection, chunked synthesis with citations, and retrieval diagnostics) is the foundation of this version.

Changes in this version:

- Rewritten in plain JavaScript (ES modules, no build step)
- Exa or the Brave Search API replaces Browserbase Search, with a configurable freshness window
- Node's built-in `fetch` replaces Browserbase Fetch
- Mozilla Readability and `node-html-parser` replace `cheerio` for HTML text extraction
- Blocked pages and PDFs are read through Exa
- Long pages are cut to their most relevant passages instead of their first part
- Model-suggested search queries instead of fixed templates
- Separate scout model for search queries and source summaries
- Chunk summaries run in parallel; configurable reasoning effort
- Optional automatic deep dives, guided by an optional research goal
- Interactive follow-up questions and deep dives, with their own model and reasoning effort settings
- Local cache for page text, search results, and suggested queries
- Token use and estimated cost in each report
- Saved reports can be reopened for more follow-ups
- Styled HTML report alongside the markdown report, saved to a reports folder
