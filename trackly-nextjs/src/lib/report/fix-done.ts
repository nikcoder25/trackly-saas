/**
 * "Fixes done" in the client PDF: what was DONE, never the problem.
 *
 * A recommendation is stored with a title that names a problem ("Visibility
 * declined 23% over the tracking period"). Printed with a green tick, that
 * reads to a client as bad news marked as an achievement. So the PDF never
 * prints a stored title. It prints the action the fix stands for, in plain
 * words, from the fix's kind and its own stored details (the site, the
 * engine, the question, the rival). A fix with no client-safe action text
 * is left out.
 *
 * Pure: no database, no clock. Stored rows are read, never rewritten.
 */

export interface DoneRec {
  type?: unknown;
  /** The site, engine or question the fix is about, by kind. */
  prompt?: unknown;
  payload?: unknown;
}

export interface DoneContext {
  /** The client's name. */
  brand: string;
  /** The client's site as a host ("example.com"), '' when not saved. */
  site?: string;
  /** A rival as the client knows it: the saved business name, else a tidy host. */
  rivalLabel?: (raw: string) => string;
}

const clean = (v: unknown, max = 160) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** Text that must never reach a client: a metric drop, an internal count, a raw problem line. */
const NOT_CLIENT_SAFE = /\d+(\.\d+)?\s*%|declin|dropp|low visibility|never mentioned|negative sentiment|dominat|mention rate|\(\+\d+ more\)|despite|average list position|without citations/i;

/** A note the owner wrote when closing the fix, when one is stored and safe to print. */
function ownNote(payload: Record<string, unknown>): string {
  for (const k of ['resolution', 'doneNote', 'done_note', 'actionTaken', 'action_taken']) {
    const t = clean(payload[k], 200);
    if (t && !NOT_CLIENT_SAFE.test(t)) return /[.!?]$/.test(t) ? t : `${t}.`;
  }
  return '';
}

/**
 * The action of a finished fix in plain words, or '' when there is none to
 * print. Past tense, about the work, with no score in it.
 */
export function fixDoneAction(rec: DoneRec, ctx: DoneContext): string {
  const payload = rec.payload && typeof rec.payload === 'object' && !Array.isArray(rec.payload) ? rec.payload as Record<string, unknown> : {};
  const note = ownNote(payload);
  if (note) return note;
  const brand = clean(ctx.brand, 120) || 'the business';
  const about = clean(rec.prompt);
  switch (String(rec.type || '')) {
    case 'get_listed': {
      const site = clean(payload.site) || about;
      return site ? `Checked the ${site} listing and matched its name, address and phone.` : '';
    }
    case 'site_audit': {
      // A site audit finding added to Fixes: each check carries its own "done" line.
      const done = clean(payload.done, 200);
      return done && !NOT_CLIENT_SAFE.test(done) ? done : '';
    }
    case 'platform_gap': {
      const engine = clean(payload.platform) || about;
      return engine ? `Worked on getting ${brand} named in ${engine} answers.` : '';
    }
    case 'query_blind_spot': {
      const qs = (Array.isArray(payload.queries) ? payload.queries : []).map(q => clean(q)).filter(Boolean);
      if (!qs.length) return '';
      const more = qs.length - 1;
      return `Added a direct answer for “${qs[0]}”${more > 0 ? ` and ${more} more question${more === 1 ? '' : 's'}` : ''}.`;
    }
    case 'competitor_domination': {
      const raw = clean(payload.competitor) || about;
      const rival = raw ? clean(ctx.rivalLabel ? ctx.rivalLabel(raw) : raw) : '';
      return rival ? `Worked on the answers where AI named ${rival} and left ${brand} out.` : '';
    }
    case 'missing_citations':
      return ctx.site ? `Worked on getting AI to link to ${ctx.site} when it names ${brand}.` : `Worked on getting AI to link to the website when it names ${brand}.`;
    case 'visibility_declining':
      return `Reviewed the answers that stopped naming ${brand} and worked on winning them back.`;
    case 'negative_sentiment':
      return `Reviewed what AI said against ${brand} and corrected the sources behind it.`;
    case 'low_visibility':
      return `Worked on getting ${brand} named in more AI answers.`;
    case 'low_rank':
      return `Worked on moving ${brand} higher in the lists AI gives.`;
    default:
      return ''; // no client-safe words for this kind: left out
  }
}
