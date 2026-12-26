import { readFileSync } from "node:fs";
import { Marked } from "marked";

const STYLES = readFileSync(new URL("./report.css", import.meta.url), "utf-8").trim();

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

function renderLink(url, labelHtml, title = "") {
  const titleAttribute = title ? ` title="${escapeHtml(title)}"` : "";
  return `<a href="${escapeHtml(url)}"${titleAttribute} target="_blank" rel="noreferrer">${labelHtml}</a>`;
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
      return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
    },
    paragraph({ tokens }) {
      return `<p>${this.parser.parseInline(tokens)}</p>\n`;
    },
    list(token) {
      const tag = token.ordered ? "ol" : "ul";
      const start = token.ordered && token.start !== 1 ? ` start="${Number(token.start)}"` : "";
      const items = token.items.map((item) => `<li>${this.parser.parse(item.tokens)}</li>`).join("");
      return `<${tag}${start}>${items}</${tag}>\n`;
    },
    code({ text }) {
      return `<pre><code>${escapeHtml(text)}</code></pre>\n`;
    },
    codespan({ text }) {
      return `<code>${escapeHtml(text)}</code>`;
    },
    blockquote({ tokens }) {
      return `<blockquote>${this.parser.parse(tokens)}</blockquote>\n`;
    },
    table({ header, rows, align }) {
      const cell = (tag) => ({ tokens }, i) =>
        `<${tag} class="${{ center: "text-center", right: "text-right" }[align[i]] ?? "text-left"}">${this.parser.parseInline(tokens)}</${tag}>`;
      const head = header.map(cell("th")).join("");
      const body = rows.map((row) => `<tr>${row.map(cell("td")).join("")}</tr>`).join("");
      return `<div class="table-scroll"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>\n`;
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
    return "<p>No sections detected.</p>";
  }

  return visibleHeadings
    .map((heading) => `<a href="#${heading.id}" class="toc-${heading.level}">${escapeHtml(heading.text)}</a>`)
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
    <style>
${STYLES}
    </style>
  </head>
  <body>
    <div class="page">
      <header class="masthead">
        <div>
          <p class="eyebrow">Deep Research Report</p>
          <h1>${escapeHtml(topic)}</h1>
          <p class="generated">Generated ${escapeHtml(generatedLabel)}</p>
        </div>
        <div class="actions">
          <a href="${escapeHtml(markdownFilename)}" class="button button-primary">Open markdown</a>
          <a href="${escapeHtml(markdownFilename)}" download class="button">Download .md</a>
        </div>
      </header>

      <div class="columns">
        <nav class="toc" aria-labelledby="toc-title">
          <h2 id="toc-title">On this page</h2>
          ${toc}
        </nav>

        <main>
          <article class="report">
            ${html}
          </article>
        </main>
      </div>
    </div>
  </body>
</html>
`;
}
