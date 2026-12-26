// Picks the parts of a long page that best match what is being researched, so the
// character budget isn't spent on whatever happens to come first.

const PASSAGE_CHARS = 600;
const GAP = "\n[…]\n";
const RELEVANT_SHARE = 0.3; // of the best passage's score
const ENCODED_DATA = /[A-Za-z0-9+/=]{60,}/; // signatures, hashes, inline images
const STOP_WORDS = new Set(
  "a an and are as at be best by can do does for from had has have how i in into is it its more most not of on or our should so than that the their them then there these they this to use used using vs was we what when where which who why will with you your".split(" ")
);

function toTerms(text) {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((word) => !STOP_WORDS.has(word))
    .map((word) => (word.length > 3 ? word.replace(/s$/, "") : word));
}

// Breaks a block that is too long for one passage at sentence ends, or at a
// fixed length when there are none.
function splitLongBlock(block) {
  if (block.length <= PASSAGE_CHARS * 1.5) return [block];
  const pieces = [];
  let current = "";
  for (const sentence of block.split(/(?<=[.!?])\s+/)) {
    for (let i = 0; i < sentence.length; i += PASSAGE_CHARS) {
      const part = sentence.slice(i, i + PASSAGE_CHARS);
      if (current && current.length + part.length + 1 > PASSAGE_CHARS) {
        pieces.push(current);
        current = part;
      } else {
        current = current ? `${current} ${part}` : part;
      }
    }
  }
  if (current) pieces.push(current);
  return pieces;
}

// Groups lines (headings, paragraphs, list items) into passages of similar size.
function splitPassages(text) {
  const passages = [];
  let current = "";
  let previousLine = "";
  const seenLines = new Set();

  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line || ENCODED_DATA.test(line)) continue;
    // Text inside nested elements, such as a paragraph in a list item, is extracted twice.
    // Short repeats are kept: they are often table cells.
    if (line.length > 40 && (seenLines.has(line) || previousLine.includes(line))) continue;
    seenLines.add(line);
    previousLine = line;

    for (const block of splitLongBlock(line)) {
      if (current && current.length + block.length + 1 > PASSAGE_CHARS) {
        passages.push(current);
        current = block;
      } else {
        current = current ? `${current}\n${block}` : block;
      }
    }
  }
  if (current) passages.push(current);
  return passages;
}

// BM25 relevance of each passage. Words that are rare on the page count for more,
// and words that appear in several of the queries count more than once.
function scorePassages(passages, queries) {
  const queryWeights = new Map();
  for (const term of queries.flatMap((query) => [...new Set(toTerms(query))])) {
    queryWeights.set(term, (queryWeights.get(term) ?? 0) + 1);
  }

  const counts = passages.map((passage) => {
    const terms = toTerms(passage);
    const byTerm = new Map();
    for (const term of terms) if (queryWeights.has(term)) byTerm.set(term, (byTerm.get(term) ?? 0) + 1);
    return { length: terms.length, byTerm };
  });
  const averageLength = counts.reduce((sum, c) => sum + c.length, 0) / counts.length || 1;

  return counts.map(({ length, byTerm }) => {
    let score = 0;
    for (const [term, count] of byTerm) {
      const containing = counts.filter((c) => c.byTerm.has(term)).length;
      const rarity = Math.log(1 + (passages.length - containing + 0.5) / (containing + 0.5));
      const frequency = (count * 2.2) / (count + 1.2 * (0.25 + (0.75 * length) / averageLength));
      score += Math.sqrt(queryWeights.get(term)) * rarity * frequency;
    }
    return score;
  });
}

// Returns at most maxChars of the text: the opening passage plus the best matching
// ones, in page order, with […] where text was left out.
export function selectPassages(text, queries, maxChars) {
  if (text.length <= maxChars) return text;

  const passages = splitPassages(text);
  if (passages.length === 0) return text.slice(0, maxChars);
  const scores = scorePassages(passages, queries);
  const cutoff = Math.max(...scores) * RELEVANT_SHARE;
  const order = passages.map((_, i) => i);
  const relevant = order.filter((i) => scores[i] > 0 && scores[i] >= cutoff).sort((a, b) => scores[b] - scores[a] || a - b);

  // The opening gives context. Room left after the relevant passages goes to the start of the page.
  const chosen = new Set();
  let used = 0;
  for (const i of [0, ...relevant, ...order]) {
    if (chosen.has(i)) continue;
    const cost = passages[i].length + GAP.length;
    if (used + cost > maxChars) continue;
    chosen.add(i);
    used += cost;
  }

  let result = "";
  let previous = -1;
  for (const i of [...chosen].sort((a, b) => a - b)) {
    if (result || i > 0) result += i === previous + 1 ? "\n" : GAP;
    result += passages[i];
    previous = i;
  }
  return result.trim();
}
