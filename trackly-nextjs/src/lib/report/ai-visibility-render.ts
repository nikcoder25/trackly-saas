/**
 * Renders ReportData into the HTML template at src/reports/aiVisibilityReport.html.
 * The template holds the CSS and the script that packs blocks into pages;
 * this file only writes the data-driven markup: the cover, then each section
 * as a list of blocks. Pages are cut in Chrome by measured height (see the
 * template), so a row is never split, a table continues with its header, and
 * nothing is drawn over the header or footer.
 * Fonts are inlined as base64 so Chrome never falls back.
 */

import { plural, points, pts } from '../plural';
import { clipQuote } from '../quote';
import fs from 'node:fs';
import path from 'node:path';
import { WINNING_RATE } from '@/lib/prompt-status';
import { SHORT_ENGINE, band, joinAnd, fmtReportDate, type Paper, type ReportData, type QuestionRow } from './ai-visibility-data';
import { direction } from '@/lib/client-report';
import { ENGINE_MOVE_POINTS, MIN_ENGINE_ANSWERS, changeText, shownPeriods, type EngineMove } from '@/lib/progress-report';
import { RIVALS_CHANGED } from '@/lib/rival-compare';

const e = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/* ─── files (cached per process) ─── */

function findFile(rel: string): string {
  const roots = [process.cwd(), path.join(process.cwd(), 'trackly-nextjs')];
  for (const r of roots) {
    const p = path.join(r, rel);
    if (fs.existsSync(p)) return p;
  }
  throw new Error(`Report asset not found: ${rel}`);
}

let templateCache: string | null = null;
function template(): string {
  if (templateCache == null || process.env.NODE_ENV !== 'production') {
    templateCache = fs.readFileSync(findFile('src/reports/aiVisibilityReport.html'), 'utf8');
  }
  return templateCache;
}

let fontsCache: string | null = null;
export function fontFaces(): string {
  if (fontsCache) return fontsCache;
  const face = (fam: string, pkg: string, file: string, w: number) => {
    const b = fs.readFileSync(findFile(`node_modules/@fontsource/${pkg}/files/${file}-latin-${w}-normal.woff2`)).toString('base64');
    return `@font-face{font-family:'${fam}';font-weight:${w};src:url(data:font/woff2;base64,${b}) format('woff2')}`;
  };
  fontsCache = [400, 600, 700, 800].map(w => face('Bric', 'bricolage-grotesque', 'bricolage-grotesque', w)).join('')
    + [400, 500, 600, 700].map(w => face('Inst', 'instrument-sans', 'instrument-sans', w)).join('');
  return fontsCache;
}

/* ─── page geometry (also read by the PDF tests) ─── */

/** Paper sizes in mm. */
export const PAPER_MM: Record<Paper, { w: number; h: number }> = { a4: { w: 210, h: 297 }, letter: { w: 215.9, h: 279.4 } };
/** Bands of an inner page in mm, from the top and from the bottom edge. Keep in step with the template's CSS. */
export const HEADER_BAND_MM = 24;
export const FOOTER_BAND_MM = 18;

/* ─── pieces ─── */

function chg(d: number | null, none: string): string {
  if (d == null) return none ? `<span class="chg fl">${e(none)}</span>` : '';
  if (d > 0) return `<span class="chg up">+${pts(d)}</span>`;
  if (d < 0) return `<span class="chg dn">−${pts(d)}</span>`;
  return '<span class="chg fl">no change</span>';
}

/** The agency's logo or name when set (Add your logo), else Livesov. */
export function mark(d: ReportData): string {
  if (d.agency.logo) return `<img class="alogo" src="${e(d.agency.logo)}" alt="${e(d.agency.name || 'Agency logo')}">`;
  return `<span class="lg">${e(d.agency.name || 'livesov')}</span>`;
}

const has = (d: ReportData, k: ReportData['sections'][number]) => d.sections.includes(k);

/** The name in the running header and footer: whole words, at most 60 characters. */
function runningName(name: string): string {
  if (name.length <= 60) return name;
  const cut = name.slice(0, 60);
  const sp = cut.lastIndexOf(' ');
  return (sp > 30 ? cut.slice(0, sp) : cut).replace(/[\s,&]+$/, '');
}

/** The footer of every page. The script writes "3 / 7" into .pn once the pages are cut. */
function foot(d: ReportData, dark = false): string {
  return `<div class="foot${dark ? ' dk' : ''}">${mark(d)}<span class="ft">${e(runningName(d.brand))} AI visibility report, ${e(d.scanDate)}</span><span class="pn"></span></div>`;
}

function pageHead(d: ReportData): string {
  return `<div class="ph">${mark(d)}<span class="pt">${e(runningName(d.brand))}</span></div>`;
}

/** A section's title block. It stays with the block after it. */
function sh(title: string, sub = ''): string {
  return `<div class="sh" data-keep><h2>${e(title)}</h2>${sub ? `<p class="lede">${e(sub)}</p>` : ''}</div>`;
}

const section = (key: string, blocks: string) => `<section data-sec="${key}">\n${blocks}\n</section>`;

/** "Up from 23% on May 30, 2026." Both from stored answers; '' when there is no comparison. */
export function trendText(d: ReportData): string {
  const c = d.comparison;
  const dir = c ? direction(c) : null;
  if (!c?.then || !dir) return '';
  const when = fmtReportDate(c.then.at);
  if (dir === 'same') return `Same as on ${when} (${c.then.sov}%).`;
  return `${dir === 'up' ? 'Up' : 'Down'} from ${c.then.sov}% on ${when}.`;
}

/** Cover title size: 96px for short names, smaller for long ones. The script shrinks it more if it must. */
function titleSize(name: string): number {
  const longest = Math.max(...name.split(/\s+/).map(w => w.length), 1);
  const len = name.length;
  let size = 96;
  if (len > 11) size = Math.floor(96 * 11 / len);
  if (longest > 11) size = Math.min(size, Math.floor(96 * 11 / longest));
  // Two lines are fine for long names; don't shrink below 56px.
  if (len > 11 && longest <= 11) size = Math.max(size, len <= 22 ? 64 : 56);
  return Math.max(36, Math.min(96, size));
}

/* ─── cover ─── */

function coverShell(d: ReportData, inner: string): string {
  return `<div class="page cover" data-wmm="${PAPER_MM[d.paper].w}">
 <div class="top">${mark(d)}<span>AI visibility report</span></div>
 ${inner}
 ${foot(d, true)}
</div>`;
}

function cover(d: ReportData): string {
  const { perDot, filled, count } = d.dots;
  const rows = Math.ceil(count / 13);
  // More than 9 rows of dots start narrower; the script then gives the field the room the page has.
  const width = rows > 9 ? (118 * 9) / rows : 118;
  const dots = Array.from({ length: count }, (_, k) => `<i class="${k < filled ? 'f' : 'o'}"></i>`).join('');
  const meta = [d.site, d.location].filter(Boolean).join(', ');
  const title = `<div class="ttl"><h1 style="font-size:${titleSize(d.brand)}px">${e(d.brand)}</h1>
 <div class="meta">${e(meta)}${meta ? '. ' : ''}Scan of ${e(d.scanDate)}.</div></div>`;
  if (!has(d, 'score')) return coverShell(d, `${title}<div class="mid"></div>`);
  const dotText = perDot > 1
    ? `Each dot is ${perDot} AI answers. ${d.named} of the ${d.total} answers named ${e(d.brand)}.`
    : `Each dot is one AI answer. ${d.named} of the ${d.total} answers named ${e(d.brand)}.`;
  // Same note as the dashboard: failed answers are never silently dropped.
  const failText = d.failed > 0 ? `${d.failed} answer${d.failed === 1 ? '' : 's'} failed and ${d.failed === 1 ? 'is' : 'are'} not counted.` : '';
  const fact1 = d.goal
    ? `<div><b>${d.goal}%</b><span>Goal. ${d.noAnswers ? 'No score this scan.' : d.goal > d.sov ? `${points(d.goal - d.sov)} to go.` : 'Reached.'}</span></div>`
    : `<div><b>${d.named}/${d.total}</b><span>Mentions in this scan</span></div>`;
  const trend = trendText(d);
  const big = d.noAnswers ? '<div class="big none">No answers in this scan</div>' : `<div class="big">${d.sov}<small>%</small></div>`;
  return coverShell(d, `${title}
 <div class="mid"><div class="midc">
  ${count ? `<div class="field" aria-hidden="true" style="width:${width.toFixed(1)}mm">${dots}</div>` : ''}
  <div class="hero">${big}<div class="ht">${d.noAnswers ? '' : `<p>${dotText}</p>`}${failText ? `<p class="fine">${failText}</p>` : ''}</div></div>
  ${trend ? `<div class="trend">${e(trend)}</div>` : ''}
 </div></div>
 <div class="facts">
  ${fact1}
  <div><b>${d.best && d.best.answered > 0 ? `${d.best.sov}%` : 'None'}</b><span>Best engine${d.best && d.best.answered > 0 ? `: ${e(d.best.engine)}` : ''}</span></div>
  <div><b>${d.gap && d.gap.answered > 0 ? `${d.gap.sov}%` : 'None'}</b><span>Biggest gap${d.gap && d.gap.answered > 0 ? `: ${e(d.gap.engine)}` : ''}</span></div>
 </div>`);
}

function emptyCover(d: ReportData): string {
  return coverShell(d, `<div class="ttl"><h1 style="font-size:${titleSize(d.brand)}px">${e(d.brand)}</h1>
 <div class="meta">${e(d.site)}${d.site ? '. ' : ''}No scan yet.</div></div>
 <div class="mid"><div class="midc"><div class="hero" style="margin-top:0"><div class="ht"><p>Run the first scan to fill this report with real AI visibility data.</p></div></div></div></div>`);
}

/* ─── sections ─── */

export const NOT_ENOUGH = 'Not enough data yet for this part. It fills in after the next scan.';

/** A section that says, calmly, that it has no data yet. A few lines, never a page of its own. */
function calm(key: string, title: string, line = NOT_ENOUGH): string {
  return section(key, `${sh(title)}\n<p class="calm">${e(line)}</p>`);
}

function enginesSection(d: ReportData): string {
  if (!d.engines.length) return calm('engines', 'Where AI names you');
  const rows = d.engines.map(x => {
    const on = Math.ceil(Math.max(0, Math.min(100, x.sov)) / 5);
    const segs = Array.from({ length: 20 }, (_, s) => `<b class="${s < on ? 'on' : ''}"></b>`).join('');
    // The change since the last scan. On a first scan there is none, and the note under the list says so once.
    const pill = x.answered === 0 ? '' : d.firstScan ? '' : chg(x.change, '');
    return `<div class="eng ${x.answered === 0 ? 'off' : band(x.sov)}"><div class="en">${e(x.engine)}</div>
<div class="eseg" aria-hidden="true">${x.answered === 0 ? Array.from({ length: 20 }, () => '<b></b>').join('') : segs}${d.noAnswers ? '' : `<span class="mark" style="left:${d.sov}%"></span>`}</div>
${x.answered === 0 ? '<div class="ev na">No answers</div>' : `<div class="ev">${x.sov}<small>%</small></div>`}<div class="ec">${pill}</div></div>`;
  }).join('\n');
  const notes = d.engineNotes.map(t => `<div${t.alert ? ' style="border-color:var(--coral)"' : ''}><b>${e(t.title)}</b><p>${e(t.text)}</p></div>`).join('');
  const silent = d.engines.filter(x => x.answered === 0).length;
  const sub = `Share of answers that named ${d.brand}, by AI engine. ${d.noAnswers ? 'No engine answered in this scan.'
    : `The black line marks the ${d.sov}% average.${silent ? ` ${silent === 1 ? 'One engine' : `${silent} engines`} gave no answers in this scan and ${silent === 1 ? 'has' : 'have'} no score.` : ''}`}`;
  // One unit: the heading, the chart, its legend and the insight cards share a page.
  return section('engines', `${sh('Where AI names you', sub)}
<div class="unit">
${rows}
<div class="key"><span><i style="background:var(--mint)"></i>Strong, 60% and up</span><span><i style="background:var(--iris)"></i>Good, 40 to 59%</span><span><i style="background:var(--amber)"></i>Weak, 20 to 39%</span><span><i style="background:var(--coral)"></i>Very low, under 20%</span></div>
${notes ? `<div class="notes">${notes}</div>` : ''}
</div>`);
}

const GROUPS: Record<QuestionRow['group'], (d: ReportData) => [string, string]> = {
  // Same rule as the dashboard (lib/prompt-status): share of the engines that answered.
  win: () => ['Winning', `Named by ${WINNING_RATE}% or more of the engines that answered`],
  weak: () => ['Weak', `Named, but by under ${WINNING_RATE}% of the engines`],
  miss: d => ['Missing', `No engine named ${d.brand}`],
  none: () => ['No answer', 'No engine answered these in this scan'],
};

/**
 * The question table, written once and whole. The script in the template
 * cuts it into pages: rows stay whole, and each new page repeats the engine
 * names and the group title ("Missing, continued").
 */
function questionsSection(d: ReportData): string {
  const TITLE = 'What buyers ask, and who AI names';
  const counts = { win: 0, weak: 0, miss: 0, none: 0 };
  d.questions.forEach(q => { counts[q.group]++; });
  const th = d.columns.map(c => `<th scope="col">${e(SHORT_ENGINE[c] || c)}</th>`).join('');
  const span = d.columns.length + 2 + (d.promptRates ? 1 : 0);
  let body = '';
  let current: QuestionRow['group'] | null = null;
  for (const q of d.questions) {
    if (q.group !== current) {
      const [gName, gText] = GROUPS[q.group](d);
      body += `<tr class="gh ${q.group}" data-g="${e(gName)}"><td colspan="${span}"><span class="gn">${e(gName)}</span><span class="gc">${counts[q.group]}</span><span class="gd">${e(gText)}</span></td></tr>\n`;
      current = q.group;
    }
    const cells = d.columns.map(c => {
      const state = q.named.includes(c) ? ['y', 'Named'] : q.answered.includes(c) ? ['n', 'Not named'] : ['x', 'No answer'];
      return `<td class="c"><i class="${state[0]}" role="img" aria-label="${state[1]}"></i></td>`;
    }).join('');
    const rv = q.rivals.length && q.group !== 'win' ? `<span class="rv">Rivals named: ${e(q.rivals.join(', '))}</span>` : '';
    const wr = d.promptRates ? d.promptRates.get(q.question.trim().replace(/\s+/g, ' ').toLowerCase()) : undefined;
    const rateCell = d.promptRates ? `<td class="w">${wr && wr.rate != null ? `${wr.rate}%<span>${wr.named} of ${wr.answered}</span>` : '<span>no answers</span>'}</td>` : '';
    const found = q.answered.length ? `<td class="k">${q.named.length}<span>/${q.answered.length}</span></td>` : '<td class="k na">none</td>';
    body += `<tr class="${q.group}"><td class="q">${e(q.question)}${rv}</td>${cells}${found}${rateCell}</tr>\n`;
  }
  if (!d.questions.length) body = `<tr><td colspan="${span}" class="q">No tracked questions were answered in this scan.</td></tr>`;
  const rateTh = d.promptRates ? `<th scope="col" class="r" style="width:20mm">Win rate, ${d.rangeDays || 30} days</th>` : '';
  const n = d.questions.length;
  const sub = `The ${n} question${n === 1 ? '' : 's'} ${d.promptRates ? 'picked for this report' : 'we track'}. A filled dot means that engine named ${d.brand} in the last scan. An empty dot means it answered without naming the business. A short line means it gave no answer.`;
  return section('prompts', `${sh(TITLE, sub)}
<table data-split><thead><tr><th scope="col">Question</th>${th}<th scope="col" class="r" style="width:13mm">Found</th>${rateTh}</tr></thead><tbody>
${body}</tbody></table>`);
}

const PROGRESS_TITLE = 'Progress since the start';

/** True when the progress section has a comparison to draw. Otherwise it is a small note. */
const progressReady = (d: ReportData) => !!d.progress && d.progress.state === 'ready';

/** Progress with little to show (baseline being set, no scans): a small note, never a page. */
function progressNote(d: ReportData): string {
  const p = d.progress;
  const line = p ? p.headline : NOT_ENOUGH;
  return section('progress', `<div class="nb"><h3>${e(PROGRESS_TITLE)}</h3><p>${e(line)}</p>${p?.detail ? `<p class="small">${e(p.detail)}</p>` : ''}</div>`);
}

/**
 * One engine line. A gain is said as it is. A loss keeps both figures but
 * is said calmly, and when the plan at the end of the report has a move for
 * that engine the line says which one. Nothing is promised that the plan
 * does not hold.
 */
export function moveLine(d: ReportData, m: EngineMove): string {
  if (m.delta > 0) return m.text.replace('the client', d.brand);
  const fact = `${m.engine} now names ${d.brand} less often than at the start (${m.to}% in ${m.period || 'the latest month'}, was ${m.from}% in the baseline week).`;
  const n = d.steps.findIndex(s => Array.isArray(s.engines) && s.engines.includes(m.engine));
  return n < 0 ? fact : `${fact} Winning it back is move ${n + 1} of the plan at the end of this report.`;
}

/**
 * "Progress since the start": the same headline, bars and table as the
 * card on the Reports page (lib/progress-report), plus one line per engine
 * that moved 5 points or more from its baseline.
 */
function progressSection(d: ReportData): string {
  const p = d.progress!;
  const { shown, hidden } = shownPeriods(p.periods);
  const bars = shown.map(x => {
    const w = x.sov == null ? 0 : Math.max(1, Math.min(100, x.sov));
    const cls = x.kind === 'baseline' ? ' b' : x === p.latest ? ' l' : '';
    return `<div class="pr${cls}"><div class="pn2">${e(x.label)}</div><div class="pbar" aria-hidden="true">${x.sov == null ? '' : `<div style="width:${w}%"></div>`}</div>${x.sov == null ? '<div class="pv na">No scans</div>' : `<div class="pv">${x.sov}<small>%</small></div>`}</div>`;
  }).join('');
  const rows = shown.map(x => {
    const ch = x.kind === 'baseline' ? '<span class="chg fl">Baseline</span>'
      : x.change == null ? ''
        : x.change > 0 ? `<span class="chg up">${e(changeText(x.change))}</span>`
          : x.change < 0 ? `<span class="chg dn">${e(changeText(x.change))}</span>`
            : '<span class="chg fl">No change</span>';
    return `<tr><td class="q">${e(x.label)}</td><td>${e(x.dates)}</td><td class="r">${x.sov == null ? 'No scans' : `${x.sov}%`}</td><td class="r">${ch}</td><td class="r">${x.scans}</td></tr>`;
  }).join('\n');
  const more = hidden > 0 ? `<p class="small" style="margin-top:2mm">Showing the baseline and the latest ${shown.length - 1} months. ${hidden} earlier month${hidden === 1 ? ' is' : 's are'} left out.</p>` : '';
  // One list: the heading and its lines stay together (data-li, see the template).
  const out = p.engineMovesLeftOut || [];
  const thin = out.length
    ? `<p class="small" style="margin-top:3mm">${e(joinAnd(out))} ${out.length === 1 ? 'is' : 'are'} not compared: fewer than ${MIN_ENGINE_ANSWERS} answers in the baseline week or the latest month, too few for a fair change.</p>`
    : '';
  const moves = p.engineMoves.length
    ? `<h4 data-keep>Engines that moved ${ENGINE_MOVE_POINTS} points or more</h4>\n${p.engineMoves.map(m => `<p class="mv ${m.delta > 0 ? 'up' : 'dn'}" data-li>${e(moveLine(d, m))}</p>`).join('\n')}\n${thin}`
    : thin;
  return section('progress', `${sh(PROGRESS_TITLE, p.detail)}
<p class="pline" data-keep>${e(p.headline)}</p>
${p.likeForLike ? `<p class="small" data-keep>${e(p.likeForLike)}</p>\n` : ''}<div class="prs">${bars}</div>
<table class="ptab" data-split><thead><tr><th scope="col" class="l">Period</th><th scope="col" class="l" style="width:46mm">Dates</th><th scope="col" class="r" style="width:32mm">Named in answers</th><th scope="col" class="r" style="width:34mm">Change vs baseline</th><th scope="col" class="r" style="width:14mm">Scans</th></tr></thead><tbody>
${rows}</tbody></table>
${more}
${moves}`);
}

const IRIS = '#3D2EF5';
const GREYS = ['#6F6A9E', '#9C97C2', '#BDB9D8', '#D5D3E6', '#E4E3EF', '#EDECF4'];
/** A segment this wide (percent of the bar) holds its value inside; a narrower one gets it under the bar. */
const INSIDE_MIN = 9;
/** Room one value under the bar needs, in percent of the bar's width. */
const OUTSIDE_GAP = 8;

function marketSection(d: ReportData): string {
  const rows = d.competitors;
  const mentionsTotal = rows.reduce((s, c) => s + c.mentions, 0);
  let grey = 0;
  const colors = rows.map(c => (c.you ? IRIS : GREYS[Math.min(grey++, GREYS.length - 1)]));
  const light = (hex: string) => hex !== IRIS && GREYS.indexOf(hex) >= 1;
  // The bar: largest first, the client in iris. Every segment shows its share:
  // inside when it is wide enough, under the bar next to its colour when not.
  let left = 0;
  const outside: { at: number; html: string }[] = [];
  const stack = rows.map((c, i) => {
    const w = mentionsTotal > 0 ? (c.mentions / mentionsTotal) * 100 : 100 / rows.length;
    const mid = left + w / 2;
    left += w;
    if (w < INSIDE_MIN) outside.push({ at: mid, html: `<i style="background:${colors[i]}"></i><b class="bv" style="color:var(--ink)">${c.share}%</b>` });
    return `<div style="flex:${w.toFixed(3)} 0 0;background:${colors[i]}">${w < INSIDE_MIN ? '' : `<b class="bv" style="color:${light(colors[i]) ? 'var(--ink)' : '#fff'}">${c.share}%</b>`}</div>`;
  }).join('');
  // Values under the bar never overlap: each keeps its own room, pushed right, then pulled back in.
  const at = outside.map(o => o.at);
  for (let i = 0; i < at.length; i++) at[i] = Math.max(at[i], OUTSIDE_GAP / 2, i ? at[i - 1] + OUTSIDE_GAP : 0);
  for (let i = at.length - 1; i >= 0; i--) at[i] = Math.min(at[i], 100 - OUTSIDE_GAP / 2, i < at.length - 1 ? at[i + 1] - OUTSIDE_GAP : 100);
  const outl = outside.length ? `<div class="outl">${outside.map((o, i) => `<span style="left:${at[i].toFixed(2)}%">${o.html}</span>`).join('')}</div>` : '';
  const legend = rows.map((c, i) => {
    // A change is only shown between two scans that counted rivals the same way.
    const pill = d.firstScan || d.rivalsChanged || c.other ? '' : chg(c.change, '');
    return `<div class="cl"><i style="background:${colors[i]}"></i><div><b>${e(c.name)}${c.you ? ' (you)' : ''}</b><span class="cv"><strong>${c.share}%</strong> of mentions, ${c.mentions} mention${c.mentions === 1 ? '' : 's'}</span>${pill}</div></div>`;
  }).join('');
  const me = rows.find(c => c.you);
  const first = d.firstScan ? '<p class="small" style="margin-top:3mm">First scan, no change to show yet.</p>'
    : d.rivalsChanged ? `<p class="small" style="margin-top:3mm">${e(RIVALS_CHANGED)}</p>` : '';
  // Two different numbers, said in plain words so they never look like a mistake.
  const explain = me && d.rivals > 0 && !d.noAnswers
    ? `<p class="explain">How to read this: AI named ${e(d.brand)} or a tracked rival ${mentionsTotal} time${mentionsTotal === 1 ? '' : 's'} in this scan, and ${me.mentions} of those ${me.mentions === 1 ? 'was' : 'were'} ${e(d.brand)}. That is ${me.share}%, the share among the brands named. The ${d.sov}% ${has(d, 'score') ? 'on the cover' : 'visibility score'} is a different number: the share of all answers that named ${e(d.brand)}.</p>`
    : '';
  const mx = d.sources[0]?.citations || 1;
  const src = d.sources.map(s =>
    `<div class="s ${s.type}"><div class="sn">${e(s.domain)}${s.merged && s.merged.length ? `<span>with ${e(s.merged.join(', '))}</span>` : ''}</div><div class="sb" aria-hidden="true"><div style="width:${((s.citations / mx) * 100).toFixed(0)}%"></div></div><div class="sv">${s.citations}</div></div>`).join('')
    || '<p class="small">No citations in this scan.</p>';
  const t = d.tone;
  const tt = d.total || 1;
  const ownPct = d.citationsTotal ? Math.round((d.citationsOwn / d.citationsTotal) * 100) : 0;
  const listCallout = d.listingCitations > 0
    ? `<div class="callout"><b>${d.listingCitations} citation${d.listingCitations === 1 ? '' : 's'}</b>${d.listingCitations === 1 ? 'comes' : 'come'} from listing and review sites. A complete profile for ${e(d.brand)} on them is a quick way into more answers.</div>`
    : d.citationsTotal > 0 ? `<div class="callout"><b>0 citations</b>come from listing and review sites in the top ${Math.min(10, d.sources.length)}. AI leans on publishers and brand sites for these questions.</div>` : '';
  const ownCallout = d.site && d.citationsTotal > 0
    ? `<div class="callout"><b style="color:var(--iris)">${d.citationsOwn} of ${d.citationsTotal}</b>citations point to ${e(d.site)}. That is ${ownPct}% of all sources AI used.</div>`
    : '';
  const title = d.leader && d.rivals > 0 ? 'You lead the category' : 'Where you stand';
  return section('rivals', `${sh(title, d.leadText)}
<div class="stackw">${explain}
 ${mentionsTotal > 0 ? `<div class="stack" aria-hidden="true" style="margin-top:5mm">${stack}</div>
 ${outl}
 <div class="cls">${legend}</div>
 ${first}` : '<p class="calm">No brand was named in this scan, so there is no share to show yet.</p>'}
</div>
<div class="cols">
 <div>
  <h4>Sites AI cites</h4><p class="small">${d.sources.length ? `Top ${Math.min(10, d.sources.length)} site${d.sources.length === 1 ? '' : 's'}, of ${d.citationsTotal} citation${d.citationsTotal === 1 ? '' : 's'} in this scan.` : ''}</p>
  <div style="margin-top:3mm">${src}</div>
  <div class="key" style="margin-top:3mm"><span><i style="background:var(--iris)"></i>Your site</span><span><i style="background:var(--amber)"></i>Listing or review site</span></div>
 </div>
 <div>
  <h4>How AI talks about you</h4><p class="small">Tone of all ${d.total} answer${d.total === 1 ? '' : 's'}.</p>
  <div class="tone" aria-hidden="true"><div style="width:${((t.positive / tt) * 100).toFixed(2)}%;background:var(--mint)"></div><div style="flex:1;background:var(--fog)"></div><div style="width:${((t.negative / tt) * 100).toFixed(2)}%;background:var(--coral)"></div></div>
  <div class="tl"><div><b style="color:var(--mint)">${t.positive}</b>positive</div><div><b>${t.neutral}</b>neutral</div><div style="text-align:right"><b style="color:var(--coral)">${t.negative}</b>negative</div></div>
  ${listCallout}
  ${ownCallout}
 </div>
</div>`);
}

const MOVES = ['', 'One move', 'Two moves', 'Three moves', 'Four moves', 'Five moves'];

function planSection(d: ReportData): string {
  const TITLE = 'Plan for next month';
  if (d.noAnswers) return calm('plan', TITLE, 'No answers came back in this scan, so there is no score to plan from yet. The next scan fills this part.');
  const fill = Math.max(0, Math.min(100, d.sov));
  const target = Math.max(0, Math.min(100, d.target));
  const goal = `<div class="goal" data-keep style="margin:5mm 0 3mm"><div><b>From ${d.sov}% to ${d.target}%</b><div style="font-size:11px;opacity:.8;margin-top:1mm">${d.goal ? 'Share of voice goal' : 'Suggested next target'}</div></div>
 <div><div class="gbar" aria-hidden="true"><div style="width:${fill}%"></div><span style="left:${target}%"></span></div><div class="gl"><span>Now ${d.sov}%</span><span>${d.goal ? 'Goal' : 'Target'} ${d.target}%</span></div></div></div>`;
  if (!d.steps.length) {
    return section('plan', `${sh(TITLE)}\n${d.sov < d.target ? goal : ''}\n<p class="calm">No gaps showed up in this scan. Keep the scans running so a change is seen early.</p>`);
  }
  const steps = d.steps.map((s, i) => `<div class="st"><div class="sn2" aria-hidden="true">${i + 1}</div><div><h3>${e(s.title)}</h3>
<p class="why">${e(s.why)}</p><p class="do"><b>Do this:</b> ${e(s.todo)}</p></div></div>`).join('\n');
  return section('plan', `${sh(TITLE, `${MOVES[d.steps.length] || `${d.steps.length} moves`}, in order of impact on your share of voice.`)}
${d.sov < d.target ? goal : ''}
${steps}`);
}

function quotesSection(d: ReportData): string {
  const items = d.quotes.map(q => {
    const meta = [q.engine, q.prompt ? `asked “${q.prompt}”` : '', q.at ? fmtReportDate(q.at) : ''].filter(Boolean).join(', ');
    return `<div class="qt"><blockquote>${e(clipQuote(q.quote, 600))}</blockquote><p>${e(meta)}</p></div>`;
  }).join('\n');
  return section('quotes', `${sh('What AI says about you', `${d.quotes.length} quote${d.quotes.length === 1 ? '' : 's'} from real AI answers, saved for this report.`)}\n${items}`);
}

function fixesSection(d: ReportData): string {
  // What was done, in plain words, with its date. Never a stored problem title.
  const items = d.fixesDone.map(f => `<div class="fx" data-li><i aria-hidden="true"></i><b>${e(f.action)}</b><span>${e(fmtReportDate(f.at))}</span></div>`).join('\n');
  return section('fixes', `${sh('Fixes done', `${plural(d.fixesDone.length, 'fix', 'fixes')} finished in the last ${d.rangeDays || 30} days.`)}\n${items}`);
}

function siteHealthSection(d: ReportData): string {
  const h = d.siteHealth!;
  const delta = h.previousScore == null ? null : h.score - h.previousScore;
  const move = delta == null ? '' : delta === 0 ? ' Same score as the audit before.' : ` ${delta > 0 ? 'Up' : 'Down'} ${plural(Math.abs(delta), 'point')} since the audit before.`;
  const head = `<div class="callout" data-keep><b>${h.score} of 100</b>${e(h.domain)}: ${e(plural(h.pagesRead, 'page'))} checked on ${e(fmtReportDate(h.checkedAt))}${h.partial ? ' (part of the site)' : ''}.${e(move)}
<br>${e(plural(h.counts.errors, 'error'))}, ${e(plural(h.counts.warnings, 'warning'))}, ${h.counts.passed} passed.</div>`;
  const steps = h.fixes.map((f, i) => `<div class="st"><div class="sn2" aria-hidden="true">${i + 1}</div><div><h3>${e(f.title)}</h3>
<p class="why">${e(f.why)}</p><p class="do"><b>Do this:</b> ${e(f.todo)}</p></div></div>`).join('\n');
  const sub = h.fixes.length ? `The score of the whole website, and the ${h.fixes.length === 1 ? 'fix that helps' : `${h.fixes.length} fixes that help`} most.` : 'The score of the whole website. Nothing to fix right now.';
  return section('site', `${sh('Site health', sub)}\n${head}\n${steps}`);
}

/**
 * The sections of the report, in reading order, each a list of blocks.
 * A section that cannot be drawn becomes a calm "Not enough data yet" note,
 * and the real error goes to the server log. The PDF is always made.
 */
export function reportSections(d: ReportData): { key: string; html: string }[] {
  const out: { key: string; html: string }[] = [];
  const safe = (key: string, title: string, fn: () => string) => {
    let html: string;
    if (key in d.thin) html = calm(key, title);
    else {
      try { html = fn(); } catch (err) {
        console.error(`[PDF Report] The "${title}" page could not be drawn for ${d.brand}:`, (err as Error)?.stack || err);
        html = calm(key, title);
      }
    }
    out.push({ key, html });
  };
  // Progress with nothing to compare yet is a small note under the next section, not a page of its own.
  let note = '';
  if (has(d, 'progress')) {
    if (progressReady(d)) safe('progress', PROGRESS_TITLE, () => progressSection(d));
    else note = progressNote(d);
  }
  const noteAfter = out.length;
  if (has(d, 'engines')) safe('engines', 'Where AI names you', () => enginesSection(d));
  if (has(d, 'prompts')) safe('prompts', 'What buyers ask, and who AI names', () => questionsSection(d));
  if (has(d, 'quotes') && d.quotes.length) safe('quotes', 'What AI says about you', () => quotesSection(d));
  if (has(d, 'rivals')) safe('rivals', 'Where you stand', () => marketSection(d));
  if (has(d, 'fixes') && d.fixesDone.length) safe('fixes', 'Fixes done', () => fixesSection(d));
  // Only when a site audit exists: a client with none gets no page about it.
  if (has(d, 'site') && d.siteHealth) safe('site', 'Site health', () => siteHealthSection(d));
  safe('plan', 'Plan for next month', () => planSection(d));
  if (note) out.splice(Math.min(noteAfter + 1, out.length - 1), 0, { key: 'progress', html: note });
  return out;
}

export function renderReportHtml(d: ReportData): string {
  let coverHtml: string;
  let sections = '';
  if (!d.scanned) {
    coverHtml = emptyCover(d);
  } else {
    try { coverHtml = cover(d); } catch (err) {
      console.error(`[PDF Report] The cover could not be drawn for ${d.brand}:`, (err as Error)?.stack || err);
      coverHtml = cover({ ...d, sections: d.sections.filter(k => k !== 'score') });
    }
    sections = reportSections(d).map(s => s.html).join('\n');
  }
  const paper = PAPER_MM[d.paper] || PAPER_MM.a4;
  return template()
    .replace('{{TITLE}}', () => e(`${d.brand} AI visibility report`))
    .replace('{{FONTS}}', () => fontFaces())
    .replaceAll('{{PAGE_W}}', `${paper.w}mm`)
    .replaceAll('{{PAGE_H}}', `${paper.h}mm`)
    .replace('{{COVER}}', () => coverHtml)
    .replace('{{SECTIONS}}', () => sections)
    .replace('{{HEAD}}', () => pageHead(d))
    .replace('{{FOOT}}', () => foot(d));
}
