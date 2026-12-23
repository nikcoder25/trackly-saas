/**
 * Shared by entities.cjs and public-polish.cjs: what a literal HTML entity in
 * page copy looks like, and the character each one stands for.
 *
 * A string in JS/TS is not HTML, so "brand&rsquo;s" in a data array reaches
 * the reader (and the FAQ structured data) as those eight characters.
 */
const ENTITY = /&(?:rsquo|lsquo|apos|quot|amp|ldquo|rdquo|nbsp|mdash|ndash|hellip|lt|gt|#\d{2,6}|#x[0-9a-f]{2,6});/gi;

// An mdash never becomes an em dash character: the copy uses " - ".
const CHARS = {
  rsquo: '\u2019', lsquo: '\u2018', apos: "'", quot: '"', amp: '&',
  ldquo: '\u201C', rdquo: '\u201D', nbsp: '\u00A0', ndash: '-', mdash: '-', hellip: '\u2026', lt: '<', gt: '>',
};

function decode(s) {
  return s.replace(ENTITY, (m) => {
    const name = m.slice(1, -1).toLowerCase();
    if (name[0] !== '#') return CHARS[name];
    return String.fromCodePoint(name[1] === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10));
  });
}

const found = (s) => s.match(ENTITY) || [];

/* Every string inside parsed JSON, with a path for the failure message. */
function strings(value, at = '$', out = []) {
  if (typeof value === 'string') out.push([at, value]);
  else if (Array.isArray(value)) value.forEach((v, i) => strings(v, `${at}[${i}]`, out));
  else if (value && typeof value === 'object') for (const k of Object.keys(value)) strings(value[k], `${at}.${k}`, out);
  return out;
}

/* The same JSON with every entity in every string decoded. */
function decodeDeep(value) {
  if (typeof value === 'string') return decode(value);
  if (Array.isArray(value)) return value.map(decodeDeep);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, decodeDeep(v)]));
  return value;
}

module.exports = { ENTITY, decode, found, strings, decodeDeep };
