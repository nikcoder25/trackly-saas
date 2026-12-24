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

/** Lower-case words that mark a real sentence (a verb), not a title or a label. */
const VERBS = new Set((
  'is are was were be been being am has have had do does did can could will would should may might must '
  + 'offers offer provides provide specializes specialize serves serve gets get makes make gives give helps help '
  + 'earns earn receives receive holds hold comes come says say tells tell mentions mention praises praise '
  + 'highlights highlight known includes include focuses handles handle delivers deliver responds respond '
  + 'arrives arrive recommends recommend operates operate brings bring takes take appears appear remains remain '
  + 'stays stay seems seem describes describe sells sell employs employ boasts maintains maintain stands stand '
  + 'shows show explains explain keeps keep finds find goes go went came got made gave took said told found '
  + 'knows know wants want needs need likes like loves love trusts trust chooses choose picks pick calls call '
  + 'works work runs run uses use fixes fix installs install repairs repair covers cover charges charge '
  + 'answers answer builds build rates rate ranks rank lists list notes note cites cite names name'
).split(' '));

/** Small words a title keeps in lower case. */
const TITLE_SMALL = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'from', 'in', 'of', 'on', 'or', 'the', 'to', 'vs', 'with', '&']);

/** Words of a quote: runs that hold a letter or a digit ("-" and "(" alone do not count). */
export function quoteWords(text: string): string[] {
  return String(text || '').split(/\s+/).filter(w => /[A-Za-z0-9]/.test(w));
}

/** Does the text hold a verb? Known verbs, plus lower-case "-ed" and "-ing" forms. */
function hasVerb(text: string): boolean {
  return quoteWords(text).some((raw) => {
    const w = raw.replace(/^[^A-Za-z']+|[^A-Za-z']+$/g, '');
    if (!w) return false;
    const low = w.toLowerCase();
    if (VERBS.has(low)) return true;
    if (/(n['’]t|['’](re|ve|ll))$/.test(low)) return true; // isn't, they're, we've
    return w === low && low.length >= 5 && /(ed|ing)$/.test(low);
  });
}

/** Every word that carries meaning starts with a capital ("Customer Experience And Service Quality"). */
function isTitleCase(text: string): boolean {
  const words = quoteWords(text).map(w => w.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '')).filter(w => /[A-Za-z]/.test(w));
  const big = words.filter(w => !TITLE_SMALL.has(w.toLowerCase()));
  return big.length > 0 && big.every(w => /^[A-Z]/.test(w));
}

/**
 * How good a quote is to show a client:
 *  - "full": a real sentence (a verb, at least 8 words, not a title, not a label that ends in ":")
 *  - "short": at least 6 words but not a full sentence (a list item, a long title)
 *  - "fragment": under 6 words ("Acme Plumbing Customer Experience.")
 */
/** "Acme, 4.9/5 (144), Mon-Sat, Repairs, water heaters": four or more short items, no sentence. */
export function isBareList(text: string): boolean {
  const parts = String(text || '').split(/[,;]\s+/).map(p => p.trim()).filter(Boolean);
  if (parts.length < 4) return false;
  const words = parts.reduce((n, p) => n + p.split(/\s+/).length, 0);
  return words / parts.length <= 3;
}

export type QuoteStrength = 'full' | 'short' | 'fragment';
export const FEATURED_MIN_WORDS = 6;
const FULL_MIN_WORDS = 8;

export function quoteStrength(quote: string): QuoteStrength {
  const s = String(quote || '').trim();
  // Table cells are never a full sentence, whatever words they hold.
  if (isTableLine(s)) return quoteWords(unpipe(s)).length < FEATURED_MIN_WORDS ? 'fragment' : 'short';
  const n = quoteWords(s).length;
  if (n < FEATURED_MIN_WORDS) return 'fragment';
  // A bare list (table cells or a run of short items joined by commas) is not a sentence.
  if (isBareList(s)) return 'short';
  if (n >= FULL_MIN_WORDS && !/:$/.test(s) && !isTitleCase(s) && hasVerb(s)) return 'full';
  return 'short';
}

interface Piece { text: string; heading: boolean; list: boolean; table?: boolean }

/** A table row ("Name | 4.9/5 | Mon-Sat"): cells, not a sentence. */
export function isTableLine(raw: string): boolean {
  return /\|/.test(String(raw || ''));
}

/** A table row as plain words: the cells joined with commas, rule rows dropped. */
export function unpipe(raw: string): string {
  const s = String(raw || '');
  if (!isTableLine(s)) return s;
  const cells = s.split('|').map(c => c.trim()).filter(c => c && !/^:?-{2,}:?$/.test(c));
  return cells.join(', ');
}

/** A whole line that is only a markdown heading or one bold run: a title or a label, not a sentence. */
function isHeadingLine(raw: string): boolean {
  const line = raw.replace(/^\s*(?:[-*+•]|\d+[.)])\s+/, '').trim();
  if (/^\s{0,3}#{1,6}\s/.test(raw)) return true;
  return /^(\*\*|__)[^*_]+(\*\*|__)\s*:?$/.test(line) || /^(\*\*|__)[^*_]+:\s*(\*\*|__)$/.test(line);
}

/** The sentences of an answer in order, each marked when it came from a heading or a list item. */
function piecesOf(text: string): Piece[] {
  const out: Piece[] = [];
  for (const raw of String(text || '').replace(/\r/g, '').split(/\n+/)) {
    if (isTableLine(raw)) {
      // One piece, never split into sentences and never the first choice.
      const cells = plainAnswer(unpipe(raw));
      if (cells) out.push({ text: cells, heading: false, list: false, table: true });
      continue;
    }
    const plain = plainAnswer(raw);
    if (!plain) continue;
    const heading = isHeadingLine(raw);
    const list = /^\s*(?:[-*+•]|\d+[.)])\s+/.test(raw);
    if (heading) { out.push({ text: plain, heading, list }); continue; }
    for (const s of splitSentences(plain)) out.push({ text: s, heading, list });
  }
  return out;
}

/**
 * The sentence of an answer that names the client: what a client should see
 * as the quote.
 *
 * Order of choice:
 *  1. the first full sentence that names the client (a verb, at least 8
 *     words, not a heading, a title or a list label);
 *  2. else the first piece that names the client. A list item counts; a line
 *     that ends in ":" takes the sentence after it, and so does a heading or
 *     a bold label when a plain sentence follows it;
 *  3. else a table row that names the client, its cells joined with commas.
 *     A table row is never picked while a sentence or a plain line names
 *     the client, and its pipes are never printed.
 * Null when the answer never names the client.
 */
export function quoteFor(text: string, names: string[], max = 420): string | null {
  const list = names.filter(Boolean);
  if (!String(text || '').trim() || !list.length) return null;
  const re = new RegExp(list.map(escapeRe).join('|'), 'i');
  const pieces = piecesOf(text);
  const naming = pieces.map((p, i) => ({ p, i })).filter(x => re.test(x.p.text));
  if (!naming.length) return null;

  const full = naming.find(x => !x.p.heading && !x.p.table && quoteStrength(undoubleNames(x.p.text, names)) === 'full');
  if (full) return clipQuote(undoubleNames(full.p.text, names), max);

  // A table row is the last resort: any other naming line goes first.
  const order = [...naming.filter(x => !x.p.table), ...naming.filter(x => x.p.table)];
  const candidates = order.map(({ p, i }) => {
    let q = undoubleNames(p.text, names);
    const next = pieces[i + 1];
    // "Platinum HVAC LLC:" alone says nothing; join the line that follows.
    if (/:$/.test(q) && next) q = `${q} ${undoubleNames(next.text, names)}`;
    // A heading or bold label ("## Acme Customer Experience"): join the
    // sentence under it, so the quote says something about the client.
    else if (p.heading && next && !next.heading && !next.list && quoteWords(next.text).length >= FEATURED_MIN_WORDS) {
      q = `${q.replace(/[.:]+$/, '')}: ${undoubleNames(next.text, names)}`;
    }
    return undoubleNames(q, names);
  });
  // Next best: the first one long enough to read as a quote, else the first.
  const best = candidates.find(q => quoteStrength(q) !== 'fragment') ?? candidates[0];
  return clipQuote(best, max);
}

/**
 * The quote to feature from a list already in best-first order: the first
 * full sentence, else the first quote of at least 6 words. -1 when every
 * quote is a fragment, so the page shows its empty state and never a
 * heading fragment as the featured quote.
 */
export function pickFeatured(quotes: string[]): number {
  const strengths = quotes.map(quoteStrength);
  const full = strengths.indexOf('full');
  return full >= 0 ? full : strengths.indexOf('short');
}

/** A quote stored before this fix (or by another client), repaired for display. */
export function cleanStoredQuote(quote: unknown, names: string[] = [], max = 420): string {
  const s = plainAnswer(unpipe(String(quote || '')));
  return s ? clipQuote(undoubleNames(s, names), max) : '';
}
