import { Marked } from "marked";

function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function slugify(value) {
  return value
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "") || "section";
}

const LINK_CLASS = "font-medium text-cyan-300 underline decoration-cyan-500/50 underline-offset-4 hover:text-cyan-200";

const HEADING_CLASSES = {
  1: "mt-2 text-4xl font-bold tracking-tight text-white",
  2: "mt-10 text-2xl font-semibold tracking-tight text-white",
  3: "mt-8 text-xl font-semibold text-slate-100",
  4: "mt-6 text-lg font-semibold text-slate-100",
  5: "mt-4 text-base font-semibold uppercase tracking-wide text-slate-300",
  6: "mt-4 text-sm font-semibold uppercase tracking-wide text-slate-400",
};

function renderLink(url, labelHtml, title = "") {
  const titleAttribute = title ? ` title="${escapeHtml(title)}"` : "";
  return `<a href="${escapeHtml(url)}"${titleAttribute} class="${LINK_CLASS}" target="_blank" rel="noreferrer">${labelHtml}</a>`;
}

// Report text comes from a model and web pages, so raw HTML is shown as text,
// only http(s) links are kept, and images are never loaded.
function createRenderer(headings) {
  const idCounts = new Map();

  return {
    html({ text }) {
      return escapeHtml(text);
    },
    link({ href, tokens }) {
      const label = this.parser.parseInline(tokens);
      return /^https?:\/\//i.test(href) ? renderLink(href, label) : label;
    },
    image({ text }) {
      return escapeHtml(text);
    },
    heading({ tokens, depth, text }) {
      const baseId = slugify(text);
      const seen = idCounts.get(baseId) ?? 0;
      idCounts.set(baseId, seen + 1);
      const id = seen === 0 ? baseId : `${baseId}-${seen + 1}`;
      headings.push({ level: depth, text: text.replaceAll(/\*\*|`/g, ""), id });
      return `<h${depth} id="${id}" class="scroll-mt-24 ${HEADING_CLASSES[depth]}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
    },
    paragraph({ tokens }) {
      return `<p class="mt-4 text-base leading-7 text-slate-300">${this.parser.parseInline(tokens)}</p>\n`;
    },
    list(token) {
      const tag = token.ordered ? "ol" : "ul";
      const start = token.ordered && token.start !== 1 ? ` start="${Number(token.start)}"` : "";
      const items = token.items.map((item) => `<li class="pl-1 leading-7">${this.parser.parse(item.tokens)}</li>`).join("");
      return `<${tag}${start} class="mt-4 ${token.ordered ? "list-decimal" : "list-disc"} space-y-2 pl-6 text-slate-300 marker:text-slate-500">${items}</${tag}>\n`;
    },
    code({ text }) {
      return `<pre class="mt-4 overflow-x-auto rounded-2xl border border-slate-800 bg-slate-950 px-4 py-4 text-sm leading-6 text-slate-200"><code>${escapeHtml(text)}</code></pre>\n`;
    },
    codespan({ text }) {
      return `<code class="rounded bg-slate-800/90 px-1.5 py-0.5 text-[0.9em] text-cyan-300">${escapeHtml(text)}</code>`;
    },
    blockquote({ tokens }) {
      return `<blockquote class="mt-4 border-l-2 border-slate-700 pl-4">${this.parser.parse(tokens)}</blockquote>\n`;
    },
    hr() {
      return '<hr class="my-8 border-slate-800">\n';
    },
    strong({ tokens }) {
      return `<strong class="font-semibold text-slate-50">${this.parser.parseInline(tokens)}</strong>`;
    },
    em({ tokens }) {
      return `<em class="italic text-slate-200">${this.parser.parseInline(tokens)}</em>`;
    },
    table({ header, rows, align }) {
      const cell = (tag, className) => ({ tokens }, i) =>
        `<${tag} class="${className} ${{ center: "text-center", right: "text-right" }[align[i]] ?? "text-left"}">${this.parser.parseInline(tokens)}</${tag}>`;
      const head = header.map(cell("th", "px-4 py-2 font-semibold text-slate-100")).join("");
      const body = rows.map((row) => `<tr class="border-t border-slate-800">${row.map(cell("td", "px-4 py-2 align-top")).join("")}</tr>`).join("");
      return `<div class="mt-4 overflow-x-auto rounded-2xl border border-slate-800"><table class="w-full text-sm leading-6 text-slate-300"><thead class="bg-slate-800/60"><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>\n`;
    },
  };
}

// Turns "[Source 3]", "[Source 3, 7]" and "[3]" into links to those sources.
// Numbers that aren't in the source list stay as plain text.
function createCitationExtension(sources) {
  const byId = new Map(sources.map((source) => [source.sourceId, source]));

  return {
    name: "citation",
    level: "inline",
    start: (src) => src.match(/\[(?:Sources?\s*)?\d/i)?.index,
    tokenizer(src) {
      const match = /^\[(Sources?\s*)?(\d+(?:\s*,\s*\d+)*)\](?!\()/i.exec(src);
      if (!match) return undefined;
      const ids = match[2].split(",").map(Number);
      if (!ids.some((id) => byId.has(id))) return undefined;
      return { type: "citation", raw: match[0], prefix: match[1] ?? "", ids };
    },
    renderer({ prefix, ids }) {
      const links = ids.map((id, i) => {
        const label = i === 0 ? `${prefix}${id}` : String(id);
        const source = byId.get(id);
        return source ? renderLink(source.url, escapeHtml(label), source.title) : escapeHtml(label);
      });
      return `[${links.join(", ")}]`;
    },
  };
}

function renderMarkdownToHtml(markdown, sources) {
  const headings = [];
  const marked = new Marked({
    renderer: createRenderer(headings),
    extensions: [createCitationExtension(sources)],
  });
  const html = marked.parse(markdown);
  return { html, headings };
}

function buildTableOfContents(headings) {
  const visibleHeadings = headings.filter((heading) => heading.level <= 3);

  if (visibleHeadings.length === 0) {
    return '<p class="text-sm text-slate-500">No sections detected.</p>';
  }

  return visibleHeadings
    .map((heading) => {
      const spacing = heading.level === 1 ? "" : heading.level === 2 ? "ml-0" : "ml-4";
      const textClass = heading.level === 1 ? "text-slate-200 font-medium" : "text-slate-400";
      return `<a href="#${heading.id}" class="block rounded-lg px-3 py-2 text-sm transition hover:bg-slate-800/80 hover:text-cyan-300 ${spacing} ${textClass}">${escapeHtml(heading.text)}</a>`;
    })
    .join("\n");
}

export function buildHtmlReport({ topic, markdown, markdownFilename, sources = [], generatedAt = new Date() }) {
  const { html, headings } = renderMarkdownToHtml(markdown, sources);
  const toc = buildTableOfContents(headings);
  const generatedLabel = generatedAt.toLocaleString();

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(topic)} · Research Report</title>
    <script src="https://cdn.tailwindcss.com"></script>
    <script>
      tailwind.config = {
        theme: {
          extend: {
            boxShadow: {
              glow: "0 10px 40px rgba(34, 211, 238, 0.15)",
            },
          },
        },
      };
    </script>
    <style>
      html { scroll-behavior: smooth; }
      body {
        background:
          radial-gradient(circle at top, rgba(34, 211, 238, 0.12), transparent 35%),
          linear-gradient(to bottom, #020617, #0f172a 35%, #020617 100%);
      }
    </style>
  </head>
  <body class="min-h-screen bg-slate-950 text-slate-100 antialiased">
    <div class="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <header class="mb-6 rounded-3xl border border-slate-800/80 bg-slate-900/70 p-6 shadow-glow backdrop-blur">
        <div class="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
          <div class="max-w-3xl">
            <p class="text-sm font-medium uppercase tracking-[0.2em] text-cyan-300">Deep Research Report</p>
            <h1 class="mt-3 text-3xl font-bold tracking-tight text-white sm:text-4xl">${escapeHtml(topic)}</h1>
            <p class="mt-4 max-w-2xl text-sm leading-6 text-slate-400 sm:text-base">
              Generated ${escapeHtml(generatedLabel)}. Includes the same content as the markdown report in a polished single-page view.
            </p>
          </div>
          <div class="flex flex-wrap gap-3">
            <a href="${escapeHtml(markdownFilename)}" class="inline-flex items-center justify-center rounded-xl border border-cyan-400/30 bg-cyan-400/10 px-4 py-2 text-sm font-medium text-cyan-200 transition hover:border-cyan-300/60 hover:bg-cyan-300/10 hover:text-cyan-100">
              Open markdown
            </a>
            <a href="${escapeHtml(markdownFilename)}" download class="inline-flex items-center justify-center rounded-xl border border-slate-700 bg-slate-800/80 px-4 py-2 text-sm font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800 hover:text-white">
              Download .md
            </a>
          </div>
        </div>
      </header>

      <div class="grid gap-6 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <aside class="lg:sticky lg:top-6 lg:self-start">
          <div class="rounded-3xl border border-slate-800/80 bg-slate-900/70 p-5 backdrop-blur">
            <h2 class="text-sm font-semibold uppercase tracking-[0.18em] text-slate-400">On this page</h2>
            <nav class="mt-4 space-y-1">
              ${toc}
            </nav>
          </div>
        </aside>

        <main>
          <article class="rounded-3xl border border-slate-800/80 bg-slate-900/70 px-6 py-8 shadow-2xl backdrop-blur sm:px-10 sm:py-10">
            ${html}
          </article>
        </main>
      </div>
    </div>
  </body>
</html>
`;
}
