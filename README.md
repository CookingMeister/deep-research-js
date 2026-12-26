# Deep Research

A command-line tool that researches a topic on the web and writes a cited report in Markdown and HTML. It searches with Exa (no API key needed) or Brave, reads the pages it finds, and uses OpenAI to write the report.

![HTML report on the official TrueNAS plugin for Proxmox VE 9: a table of contents on the left, and an executive summary and key findings with linked sources on the right](docs/report.png)

_This report is from a real run in December 2026, using [a goal](#stating-a-goal) and two [automatic deep dives](#automatic-deep-dives). It took 1 minute 51 seconds and about $0.23 of OpenAI usage._

## Setup

You need Node 22 or newer.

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

By default, a run makes 5 searches (`MAX_SEARCH_QUERIES`) and each deep dive makes 4 more (`DEEP_DIVE_QUERIES`). The prices below are from December 2026.

**Exa without a key** uses [Exa's hosted MCP server](https://docs.exa.ai/reference/exa-mcp). Exa doesn't publish the free rate limit, and it's easy to hit. The app retries, but the limit can last for a whole run, so add a key if you use the app often. You also need a direct IPv4 connection, and this option doesn't work with Exa's EU endpoint.

**Exa with a key** costs $7 per 1,000 searches, plus $1 per 1,000 results after the first 10 of each search. With the default 15 results, that's about 6 cents for a run's first 5 searches and 5 cents for each deep dive. Free accounts get $10 of credit a month, enough for about 60 runs with two deep dives each. See [Exa pricing](https://exa.ai/pricing).

**Brave** costs $5 per 1,000 searches. There's no free tier any more, but you get $5 of credit each month, which covers about 200 runs without deep dives or 75 with two each. You have to add a credit card.

If a search still fails after its retries, the app skips it and lists it in the report's diagnostics. If you use Exa and have also set `BRAVE_API_KEY`, the search runs on Brave instead and uses Brave credit. When the cause was Exa's rate limit, the rest of the run uses Brave too, and goes back to Exa only if Brave fails.

Some pages block the app, need a browser, or are PDFs. Those are read through Exa, whichever search provider you use. Without a key they count toward the same free limit. With a key, Exa charges $1 per 1,000 pages. Set `EXA_PAGE_FALLBACK=false` to skip them.

### Optional settings

These are the defaults. Leaving a value blank also gives you the default.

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
EXA_API_KEY=                     # optional, Exa works without it
EXA_PAGE_FALLBACK=true           # read blocked pages and PDFs through Exa
BRAVE_API_KEY=                   # required for SEARCH_PROVIDER=brave, optional fallback for exa
SEARCH_RESULTS_PER_QUERY=15
MAX_SEARCH_QUERIES=5
SEARCH_FRESHNESS_DAYS=730        # only results from the last N days, 0 = no filter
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
SUMMARY_CONCURRENCY=4            # how many groups of sources to summarize at once
LLM_SEARCH_QUERIES=true          # true = the model suggests search queries, false = fixed templates
EXTRA_SEARCH_QUERIES=my custom query|another query
REPORTS_DIR=reports
CACHE_ENABLED=true
CACHE_DIR=.cache
PAGE_CACHE_TTL_HOURS=168         # extracted page text, 7 days
SEARCH_CACHE_TTL_HOURS=24        # search results and suggested queries, 1 day
```

## Usage

```bash
# Default topic
node index.js

# Custom topic
npm run research -- "state of WebAssembly in 2026"
node index.js "rust vs go for backend services"
```

The report is printed to the console and saved in `./reports` (change this with `REPORTS_DIR`) as a `.md` file and an `.html` page. In the HTML version, citations link to their sources. The page has its styles built in from `src/report.css`, so it works offline.

At the end of the report you'll find the tokens each OpenAI model used and roughly what they cost. This is updated after every follow-up and doesn't include search costs. The prices come from `src/usage.js`, and a model that isn't listed there shows as "unknown price".

File names include the topic, date and time, so running a topic again won't overwrite the earlier report.

## Follow-up Research

Each brief ends with a numbered list of **Suggested Deep Dives**. Once the report is saved, you can type:

| Input | What happens |
|---|---|
| A number | Deep dive on that suggestion |
| `d <topic>` | Deep dive on your own topic |
| Any other text | Answers your question from the sources it already has, without searching |
| Enter | Finish |

A deep dive runs new searches, reads pages it hasn't used yet, and writes a detailed section with `OPENAI_DEEP_MODEL`. It also adds new suggestions to the list. With Exa, the searches include the question being researched, which finds more relevant pages.

Follow-ups are added to the same `.md` and `.html` files, and source numbers carry on from the original brief. The prompt only appears in an interactive terminal. Set `FOLLOW_UPS=false` to turn it off.

### Automatic deep dives

With `--auto`, the app picks and runs deep dives itself before showing the follow-up prompt:

```bash
node index.js --auto "sqlite vs postgresql for small web apps"     # up to 2 deep dives
node index.js --auto=3 "sqlite vs postgresql for small web apps"   # up to 3, at most 5
```

With npm, add an extra `--` first: `npm run research -- --auto "your topic"`.

Before each deep dive, `OPENAI_MODEL` reads the report so far and picks the gap that matters most. That can be one of the suggestions or a question of its own. It stops early if more research wouldn't add much. Each section says why it was chosen, and the report is saved after each one. The brief at the top isn't rewritten afterwards.

An automatic deep dive costs about the same as one you start yourself, plus one extra call to choose it. To run them every time, set `AUTO_DEEP_DIVES`. You can still skip them for a single run with `--auto=0`. They work without an interactive terminal, but don't run when you reopen a report.

### Stating a goal

You can also tell the app what the research is for, with or without `--auto`. It uses the goal when it searches, writes the brief and chooses deep dives:

```bash
node index.js --auto --goal "choose a database for a 50-user internal app on one server" "sqlite vs postgresql"
```

Keep the topic short, because it's also used as a search query. Put your situation, limits and the decision you're making in the goal. The goal is saved with the report, so it still applies when you reopen it.

### Reopening a report

You can come back to a saved report later, with the same sources and suggestions:

```bash
npm run reopen                      # choose from your saved reports
npm run reopen -- sqlite postgresql # find one by words from its name
```

New follow-ups go into the same files, and the token totals keep counting. This relies on the `.json` file saved next to each report, which holds the source text, so keep the files together. A report without its `.json` file can't be reopened. If you've edited the `.md` file by hand, the app saves a copy of your version before updating it.

## Caching

Page text, search results and suggested queries are saved as small JSON files in `CACHE_DIR`. If you run the same topic again before they expire, the app doesn't search again and skips the pages it has already read. Pages are also reused across topics.

Only the extracted text is kept, not the raw HTML. That's usually 150 to 300 KB per run, or more if some pages are very long. Expired files are deleted at the start of each run. To start fresh, delete the folder. To turn caching off, set `CACHE_ENABLED=false`.

## Tests

```bash
npm test
```

The tests run the whole app against fake versions of Exa, Brave, OpenAI and web pages. They don't need API keys, use the network or cost anything. GitHub runs them on every push to `main` and on pull requests.

## Dependencies

| Package | Purpose |
|---|---|
| `openai` | Calls the OpenAI Responses API |
| `@mozilla/readability` | Finds the main article on a page (the same code as Firefox Reader View) |
| `linkedom` | Gives Readability a lightweight DOM to work with |
| `marked` | Turns Markdown into HTML for the report |
| `node-html-parser` | Turns HTML into plain text, including when Readability finds no article |
| `dotenv` | Loads `.env` |

Searches and page downloads use Node's built-in `fetch`.

## Acknowledgements

This project is based on [aarondfrancis/deep-research](https://github.com/aarondfrancis/deep-research) by Aaron Francis (MIT License), a TypeScript proof of concept that uses Browserbase Search and Fetch with OpenAI. The overall pipeline comes from there: searching with several queries, removing duplicate URLs, picking sources from a mix of sites, summarizing them in groups with citations, and reporting how retrieval went.

Changes in this version:

- Rewritten in plain JavaScript (ES modules, no build step)
- Exa or Brave for search instead of Browserbase, with a setting for how recent results must be
- Node's built-in `fetch` instead of Browserbase Fetch
- Mozilla Readability and `node-html-parser` instead of `cheerio` for extracting text
- Blocked pages and PDFs are read through Exa
- Long pages are cut to their most relevant passages instead of their first part
- The model suggests search queries, instead of fixed templates
- A separate, cheaper model for search queries and source summaries
- Source summaries run in parallel, and reasoning effort is configurable
- Follow-up questions and deep dives, with their own model and reasoning effort settings
- Optional automatic deep dives and research goals
- A local cache for page text, search results and suggested queries
- Token use and estimated cost in each report
- Saved reports can be reopened for more follow-ups
- A styled HTML report alongside the Markdown one, saved to a reports folder
