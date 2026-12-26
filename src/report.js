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

function renderInlineMarkdown(text) {
  const codeTokens = [];

  let output = text.replace(/`([^`]+)`/g, (_, code) => {
    const token = `@@CODE_${codeTokens.length}@@`;
    codeTokens.push(`<code class="rounded bg-slate-800/90 px-1.5 py-0.5 text-[0.9em] text-cyan-300">${escapeHtml(code)}</code>`);
    return token;
  });

  output = escapeHtml(output);

  output = output.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    (_, label, url) => `<a href="${escapeHtml(url)}" class="font-medium text-cyan-300 underline decoration-cyan-500/50 underline-offset-4 hover:text-cyan-200" target="_blank" rel="noreferrer">${escapeHtml(label)}</a>`
  );

  output = output.replace(
    /(?<!\*)\*\*([^*]+)\*\*(?!\*)/g,
    (_, strong) => `<strong class="font-semibold text-slate-50">${strong}</strong>`
  );

  output = output.replace(
    /(^|\s)\*([^*]+)\*(?=\s|$)/g,
    (_, prefix, emphasis) => `${prefix}<em class="italic text-slate-200">${emphasis}</em>`
  );

  output = output.replace(
    /(?<!["=>])(https?:\/\/[^\s<]+)/g,
    (url) => `<a href="${escapeHtml(url)}" class="font-medium text-cyan-300 underline decoration-cyan-500/50 underline-offset-4 hover:text-cyan-200" target="_blank" rel="noreferrer">${escapeHtml(url)}</a>`
  );

  for (const [index, html] of codeTokens.entries()) {
    output = output.replaceAll(`@@CODE_${index}@@`, html);
  }

  return output;
}

function renderMarkdownToHtml(markdown) {
  const lines = markdown.replaceAll("\r\n", "\n").split("\n");
  const html = [];
  const headings = [];
  const idCounts = new Map();
  let paragraph = [];
  let listType = null;
  let listItems = [];
  let inCodeBlock = false;
  let codeLines = [];

  function flushParagraph() {
    if (paragraph.length === 0) return;
    const text = paragraph.join(" ").trim();
    if (text) {
      html.push(`<p class="mt-4 text-base leading-7 text-slate-300">${renderInlineMarkdown(text)}</p>`);
    }
    paragraph = [];
  }

  function flushList() {
    if (!listType || listItems.length === 0) {
      listType = null;
      listItems = [];
      return;
    }

    const tag = listType === "ol" ? "ol" : "ul";
    const listClass = listType === "ol"
      ? "mt-4 list-decimal space-y-2 pl-6 text-slate-300 marker:text-slate-500"
      : "mt-4 list-disc space-y-2 pl-6 text-slate-300 marker:text-slate-500";

    html.push(
      `<${tag} class="${listClass}">${listItems
        .map((item) => `<li class="pl-1 leading-7">${renderInlineMarkdown(item)}</li>`)
        .join("")}</${tag}>`
    );

    listType = null;
    listItems = [];
  }

  function flushCodeBlock() {
    if (codeLines.length === 0) {
      html.push('<pre class="mt-4 overflow-x-auto rounded-2xl border border-slate-800 bg-slate-950 px-4 py-4 text-sm leading-6 text-slate-200"><code></code></pre>');
    } else {
      html.push(`<pre class="mt-4 overflow-x-auto rounded-2xl border border-slate-800 bg-slate-950 px-4 py-4 text-sm leading-6 text-slate-200"><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
    }
    codeLines = [];
  }

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();

    if (trimmed.startsWith("```")) {
      flushParagraph();
      flushList();

      if (inCodeBlock) {
        flushCodeBlock();
      }

      inCodeBlock = !inCodeBlock;
      continue;
    }

    if (inCodeBlock) {
      codeLines.push(rawLine);
      continue;
    }

    if (!trimmed) {
      flushParagraph();
      flushList();
      continue;
    }

    if (/^-{3,}$/.test(trimmed)) {
      flushParagraph();
      flushList();
      html.push('<hr class="my-8 border-slate-800">');
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      flushParagraph();
      flushList();

      const level = headingMatch[1].length;
      const text = headingMatch[2].trim();
      const baseId = slugify(text);
      const seen = idCounts.get(baseId) ?? 0;
      idCounts.set(baseId, seen + 1);
      const id = seen === 0 ? baseId : `${baseId}-${seen + 1}`;
      headings.push({ level, text, id });

      const classMap = {
        1: "mt-2 text-4xl font-bold tracking-tight text-white",
        2: "mt-10 text-2xl font-semibold tracking-tight text-white",
        3: "mt-8 text-xl font-semibold text-slate-100",
        4: "mt-6 text-lg font-semibold text-slate-100",
        5: "mt-4 text-base font-semibold uppercase tracking-wide text-slate-300",
        6: "mt-4 text-sm font-semibold uppercase tracking-wide text-slate-400",
      };

      html.push(`<h${level} id="${id}" class="scroll-mt-24 ${classMap[level]}">${renderInlineMarkdown(text)}</h${level}>`);
      continue;
    }

    const unorderedMatch = trimmed.match(/^[-*]\s+(.*)$/);
    if (unorderedMatch) {
      flushParagraph();
      if (listType && listType !== "ul") flushList();
      listType = "ul";
      listItems.push(unorderedMatch[1]);
      continue;
    }

    const orderedMatch = trimmed.match(/^\d+\.\s+(.*)$/);
    if (orderedMatch) {
      flushParagraph();
      if (listType && listType !== "ol") flushList();
      listType = "ol";
      listItems.push(orderedMatch[1]);
      continue;
    }

    paragraph.push(trimmed);
  }

  flushParagraph();
  flushList();

  if (inCodeBlock) {
    flushCodeBlock();
  }

  return {
    html: html.join("\n"),
    headings,
  };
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

export function buildHtmlReport({ topic, markdown, markdownFilename, generatedAt = new Date() }) {
  const { html, headings } = renderMarkdownToHtml(markdown);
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
