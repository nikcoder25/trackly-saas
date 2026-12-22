/**
 * Quotes from AI answers: the sentence that names the client, cut cleanly.
 *
 * Every place that shows or stores a quote (Proof, "Add to report", the
 * report page and its PDF) goes through here, so a quote never ends in the
 * middle of "(5.0 stars)" and never repeats the client's name.
 *
 * Read time only: nothing stored is rewritten.
 */

/** Words that end in a dot without ending the sentence. Lower case, no dot. */
const ABBREV = new Set([
  'dr', 'mr', 'mrs', 'ms', 'st', 'mt', 'ft', 'sr', 'jr', 'prof', 'rev', 'gen', 'capt', 'lt', 'col',
  // Not "Inc", "LLC", "Ltd": they often end a sentence ("... Platinum HVAC
  // LLC. They ..."); the capital-letter rule below keeps "Inc. is" whole.
  'bros', 'dept', 'est', 'no', 'nos', 'vs', 'etc', 'approx',
  'e.g', 'i.e', 'eg', 'ie', 'cf', 'al', 'ave', 'blvd', 'rd', 'hwy', 'ste', 'apt', 'jan', 'feb',
  'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'hr', 'hrs', 'min', 'mins',
  'yr', 'yrs', 'mo', 'mos', 'sq', 'lb', 'lbs', 'oz', 'tel', 'ext',
]);

const ENDERS = /[.!?…]/;
const CLOSERS = /["'”’)\]]/;

/** Plain text of a markdown-ish AI answer (links, bold, headings, list marks and [1] refs removed). */
export function plainAnswer(text: string): string {
  return String(text || '')
    .replace(/\r/g, '')
    .replace(/\[(\d+(?:\s*,\s*\d+)*)\]/g, '')
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s*/gm, '')
    .replace(/^\s*(?:[-*+•]|\d+[.)])\s+/gm, '')
    .replace(/(\*\*|__|\*|`)/g, '')
    .replace(/(^|[\s(])_([^_\n]+)_(?=[\s.,;:!?)]|$)/g, '$1$2')
    .replace(/[ \t]+/g, ' ')
    .replace(/ +([.,;:!?])/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Does the dot at text[i] end a sentence? */
function dotEnds(text: string, i: number, depth: number): boolean {
  if (depth > 0) return false; // inside ( ) or [ ]: "(5.0 stars. Open 24/7.)" stays whole
  const prev = text[i - 1] || '';
  const next = text[i + 1] || '';
  if (/\d/.test(prev) && /\d/.test(next)) return false; // 5.0, 4.9
  if (next && !/\s/.test(next) && !CLOSERS.test(next) && !ENDERS.test(next)) return false; // U.S, example.com
  // The word before the dot: "Dr", "approx", "U.S" (letters with inner dots).
  const m = /([A-Za-z][A-Za-z.]*)$/.exec(text.slice(Math.max(0, i - 12), i));
  const word = m ? m[1] : '';
  if (word) {
    const w = word.toLowerCase();
    if (ABBREV.has(w)) return false;
    if (/^([a-z]\.)+[a-z]$/i.test(word)) return false; // U.S, D.C, e.g
    if (word.length === 1 && /[A-Z]/.test(word)) return false; // initials: "John F. Smith"
  }
  // After the dot, the next real character must start a sentence.
  const rest = text.slice(i + 1).replace(/^["'”’)\]\s]+/, '');
  if (!rest) return true;
  return /^[A-Z0-9"'“‘(\[]/.test(rest);
}

/** Split one line of plain text into sentences, keeping dots inside numbers, brackets and abbreviations. */
export function splitSentences(line: string): string[] {
  const out: string[] = [];
  let start = 0, depth = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '(' || c === '[') depth++;
    else if ((c === ')' || c === ']') && depth > 0) depth--;
    else if (c === '!' || c === '?' || c === '…' || (c === '.' && dotEnds(line, i, depth))) {
      if (depth > 0) continue;
      let j = i + 1;
      while (j < line.length && (ENDERS.test(line[j]) || CLOSERS.test(line[j]))) j++;
      out.push(line.slice(start, j).trim());
      start = j;
      i = j - 1;
    }
  }
  const tail = line.slice(start).trim();
  if (tail) out.push(tail);
  return out.filter(Boolean);
}

function escapeRe(s: string) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/**
 * Remove a name said twice in a row ("Platinum HVAC LLC Platinum HVAC LLC (5.0
 * stars)", "Platinum HVAC LLC: Platinum HVAC LLC is ..."). With no names, any
 * repeated run of 2 to 6 capitalised words is collapsed.
 */
export function undoubleNames(s: string, names: string[] = []): string {
  let out = s;
  for (const n of names) {
    if (!n) continue;
    const re = new RegExp(`(${escapeRe(n)})(?:\\s*[:\\-–—|]?\\s*\\1)+`, 'gi');
    out = out.replace(re, '$1');
  }
  return out.replace(/\b((?:[A-Z][\w&'’.-]*\s+){1,5}[A-Z][\w&'’.-]*)(?:\s*[:\-–—|]?\s+\1)+\b/g, '$1');
}

/** True when text ends like a finished sentence (or with an ellipsis). */
export function endsClean(s: string): boolean {
  return /[.!?…]["'”’)\]]*$/.test(s.trim()) && !/\d\.$/.test(s.trim());
}

/**
 * Cut text to at most max characters at a sentence end when one is close,
 * else at a word end with an ellipsis. A text that does not end in a clean
 * sentence end (a cut-off "(5." from an older quote, a list item with no
 * full stop) ends with an ellipsis or a full stop, never a bare digit-dot.
 */
export function clipQuote(text: string, max = 420): string {
  let s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return s;
  // A stored quote cut inside a number or bracket: drop the broken tail.
  if (/\d\.$/.test(s) || /\([^)]*$/.test(s)) {
    const sents = splitSentences(s);
    const whole = sents.slice(0, -1).join(' ');
    const last = (sents[sents.length - 1] || s).replace(/\s*\([^)]*$/, '').replace(/[\s,;:(\-–—]+$/, '');
    s = (whole && last.length < 12 ? whole : (whole ? whole + ' ' : '') + last).trim();
    return s.length > max ? clipQuote(s, max) : (endsClean(s) ? s : s + '…');
  }
  if (s.length > max) {
    const sents = splitSentences(s);
    let acc = '';
    for (const x of sents) { if ((acc ? acc.length + 1 : 0) + x.length > max) break; acc = acc ? `${acc} ${x}` : x; }
    if (acc.length >= max * 0.5 && endsClean(acc)) return acc;
    const cut = s.slice(0, max - 1).replace(/\s+\S*$/, '').replace(/[\s,;:(\-–—]+$/, '');
    return cut + '…';
  }
  if (endsClean(s)) return s;
  return /[,;:\-–—(]$/.test(s) ? s.replace(/[\s,;:(\-–—]+$/, '') + '…' : s + '.';
}

/**
 * The sentence of an answer that names the client: what a client should see
 * as the quote. A list item counts as a sentence; a heading line that ends in
 * ":" takes the sentence after it. Null when the answer never names the client.
 */
export function quoteFor(text: string, names: string[], max = 420): string | null {
  const plain = plainAnswer(text);
  if (!plain || !names.length) return null;
  const re = new RegExp(names.filter(Boolean).map(escapeRe).join('|'), 'i');
  const pieces = plain.split(/\n+/).flatMap(line => splitSentences(line.trim()));
  const at = pieces.findIndex(p => re.test(p));
  if (at < 0) return null;
  let q = undoubleNames(pieces[at], names);
  // "Platinum HVAC LLC:" alone says nothing; join the line that follows.
  if (/:$/.test(q) && pieces[at + 1]) q = `${q} ${undoubleNames(pieces[at + 1], names)}`;
  q = undoubleNames(q, names);
  return clipQuote(q, max);
}

/** A quote stored before this fix (or by another client), repaired for display. */
export function cleanStoredQuote(quote: unknown, names: string[] = [], max = 420): string {
  const s = plainAnswer(String(quote || ''));
  return s ? clipQuote(undoubleNames(s, names), max) : '';
}
