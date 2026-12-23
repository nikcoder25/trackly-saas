/**
 * Seven AI engines and the /pricing page.
 *
 * Needs a production build running (no database needed):
 *   npx next build && npx next start -p 3000
 *   NODE_PATH=$(npm root -g) node tests/e2e-public/pricing-engines.cjs
 *
 *  1. No stale engine count on any sitemap page. Livesov tracks 7 engines
 *     (5 AI chatbots plus Google AI Overview and Google AI Mode), so "5 AI
 *     engines", "five platforms", "all five engines" and the like must not
 *     appear in visible text, title, meta tags or structured data.
 *     "5" stays only where it is literally true, listed in LITERAL with the
 *     reason. Left out: /privacy, /terms, /cookies.
 *  2. /pricing at 1440x900 and 390x844: shared header and footer, one H1,
 *     three plan cards with one button each, the engines note naming all 7,
 *     no em dash, no horizontal overflow, tables that scroll inside their
 *     box, FAQ that opens, FAQ structured data equal to the visible FAQ, and
 *     the annual switch showing the annual prices.
 *  3. The limits /pricing and the home page print equal the plan source of
 *     truth (src/lib/plan-limits.ts) and the prices equal PRICING_PLANS.
 *
 * Read only: nothing is submitted, no sign up, no scan, no billing call.
 * Env: BASE (default http://localhost:3000), SHOTS (dir for screenshots),
 * ONLY (1..3). Exits 1 on any failure.
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const BASE = process.env.BASE || 'http://localhost:3000';
const SHOTS = process.env.SHOTS || '';
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
const CHROME = ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find((p) => fs.existsSync(p));
const LEGAL = ['/privacy', '/terms', '/cookies'];
const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];

// The plan source of truth, loaded from the TypeScript the app runs.
const tsx = require('tsx/cjs/api');
const src = (f) => tsx.require(path.join(__dirname, '..', '..', 'src', 'lib', f), __filename);
const { PLAN_CREDITS, TRACKED_ENGINES, GOOGLE_AI_ENGINES, enginesOnPlan } = src('plan-limits.ts');
const { PRICING_PLANS } = src('constants.ts');
const TIERS = ['starter', 'pro', 'agency'];
const num = (n) => n.toLocaleString('en-US');

// A count of five next to a word for what Livesov tracks.
const STALE = /\b(?:5|five)\s+(?:(?:major|different|leading|top|main|big)\s+)?(?:AI\s+|LLM\s+|answer\s+)?(?:engines?|platforms?|LLMs|models|assistants)\b|\ball\s+(?:5|five)\b(?!\s+(?:AI\s+)?chatbots)/gi;

// Where "5" is literally true. Each entry: a pattern for the sentence around
// the match, and why it stays.
const LITERAL = [
  // The chatbot engine limit of a plan: five AI chatbots, pick 2 or 3, Agency
  // has all 5. Both Google AI engines sit outside that limit.
  { re: /chatbot/i, why: 'chatbot engine limit' },
  // Pro runs 3 chatbots + 2 Google AI engines = 5 engines per scan.
  { re: /30 prompts x 5 engines|x 5 = 150|30 x 5/i, why: 'Pro credit sum' },
  // The city check asks 5 engines (GEO_AUDIT_PLATFORMS).
  { re: /city check|regional audit|per city|cities/i, why: 'city check asks 5 engines' },
  // Title of a dated study, as listed on /blog and the author page.
  { re: /We Asked 5 AI Engines/, why: 'dated study title' },
];
// Dated studies: the method really queried the five chatbots at the time.
const LITERAL_PAGES = {
  '/blog/the-cost-of-being-invisible-in-ai-search': 'study method, five chatbots queried',
  '/blog/how-livesov-measures-llm-visibility': 'study method, five chatbots queried',
  '/blog/ai-visibility-study-who-gets-recommended': 'study title and method, five chatbots queried',
};

const failures = [];
const notes = [];
let passes = 0;
const fail = (m) => { failures.push(m); console.log('  FAIL', m); };
const ok = (cond, m) => { if (cond) passes += 1; else fail(m); };

const decode = (s) => s
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#x27;|&#39;/g, "'").replace(/&nbsp;/g, ' ');

/** What a crawler reads: text, title, meta content, alt text, JSON-LD. */
function crawlerText(html) {
  const ld = [...html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const attrs = [...html.matchAll(/\b(?:content|alt|title|aria-label)="([^"]*)"/g)].map((m) => m[1]);
  const body = html.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ');
  return decode([body, ...attrs, ...ld].join(' \n ')).replace(/\\n/g, ' ').replace(/[ \t]+/g, ' ');
}

async function sitemapPaths() {
  const xml = await (await fetch(`${BASE}/sitemap.xml`)).text();
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname.replace(/\/$/, '') || '/');
}

async function checkStale() {
  console.log('1. no stale engine count on any sitemap page');
  const paths = (await sitemapPaths()).filter((p) => !LEGAL.includes(p));
  ok(paths.length > 80, `sitemap lists ${paths.length} pages, expected more than 80`);
  let kept = 0;
  for (const p of paths) {
    const res = await fetch(BASE + p);
    if (res.status !== 200) { fail(`${p} returned ${res.status}`); continue; }
    const text = crawlerText(await res.text());
    const bad = [];
    for (const m of text.matchAll(STALE)) {
      const around = text.slice(Math.max(0, m.index - 160), m.index + m[0].length + 160);
      const lit = LITERAL_PAGES[p] || (LITERAL.find((l) => l.re.test(around)) || {}).why;
      if (lit) { kept += 1; if (process.env.VERBOSE) console.log(`  kept ${p} (${lit}): ${m[0]}`); continue; }
      bad.push(`"${text.slice(Math.max(0, m.index - 60), m.index + m[0].length + 40).trim()}"`);
    }
    ok(bad.length === 0, `${p} stale engine count: ${[...new Set(bad)].slice(0, 3).join(' | ')}`);
  }
  notes.push(`${paths.length} sitemap pages read, ${kept} literal uses of 5 kept (chatbot limit, Pro sum, city check, dated studies)`);
}

async function checkPricing(browser) {
  console.log('2. /pricing at 1440 and 390');
  for (const vp of VIEWPORTS) {
    const tag = `[${vp.width}]`;
    const page = await browser.newPage({ viewport: vp });
    // Read only: block every write.
    await page.route('**/*', (r) => (r.request().method() === 'GET' ? r.continue() : r.abort()));
    await page.goto(`${BASE}/pricing`, { waitUntil: 'load' });
    await page.waitForSelector('[data-testid="plan-card"]');
    const d = await page.evaluate(() => {
      const t = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
      const cards = [...document.querySelectorAll('[data-testid="plan-card"]')];
      return {
        sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
        header: !!document.querySelector('header'), footer: !!document.querySelector('footer'),
        shell: !!document.querySelector('.lh.lp'),
        h1: [...document.querySelectorAll('h1')].map(t),
        cards: cards.map((c) => ({
          plan: c.dataset.plan, buttons: c.querySelectorAll('a, button').length,
          price: t(c.querySelector('[data-testid="plan-price"] b')), href: c.querySelector('a').getAttribute('href'),
          btnH: c.querySelector('a').getBoundingClientRect().height,
        })),
        note: t(document.querySelector('[data-testid="pricing-engines-note"]')),
        body: document.body.innerText,
        tables: [...document.querySelectorAll('.lh-table-box')].map((b) => {
          const r = b.getBoundingClientRect();
          return { left: r.left, right: r.right, scrolls: getComputedStyle(b).overflowX };
        }),
        faq: [...document.querySelectorAll('.ls-faq details')].map((x) => ({ q: t(x.querySelector('summary span')), a: t(x.querySelector('p')) })),
        ld: [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) => JSON.parse(s.textContent)),
        fontH1: getComputedStyle(document.querySelector('h1')).fontFamily,
      };
    });
    ok(d.sw <= d.cw, `${tag} horizontal overflow ${d.sw} > ${d.cw}`);
    ok(d.header && d.footer && d.shell, `${tag} shared header, footer and house shell`);
    ok(d.h1.length === 1, `${tag} one H1, found ${d.h1.length}`);
    ok(d.cards.length === 3, `${tag} three plan cards, found ${d.cards.length}`);
    for (const c of d.cards) {
      ok(c.buttons === 1, `${tag} ${c.plan} card has ${c.buttons} buttons, expected 1`);
      ok(c.href === `/signup?plan=${c.plan}&billing=monthly`, `${tag} ${c.plan} button href ${c.href}`);
      ok(c.btnH >= 44, `${tag} ${c.plan} button is ${c.btnH}px tall, under 44`);
    }
    for (const e of TRACKED_ENGINES) ok(d.note.includes(e), `${tag} engines note names ${e}`);
    ok(/on every plan, outside the chatbot engine limit/.test(d.note), `${tag} engines note says Google engines are on every plan`);
    ok(!/\u2014/.test(d.body), `${tag} em dash in visible text`);
    for (const b of d.tables) ok(b.left >= 0 && b.right <= vp.width + 1 && b.scrolls === 'auto', `${tag} table box stays inside the page`);
    const faqLd = d.ld.find((x) => x['@type'] === 'FAQPage');
    ok(!!faqLd, `${tag} FAQPage structured data present`);
    if (faqLd) {
      ok(faqLd.mainEntity.length === d.faq.length, `${tag} FAQ structured data has ${faqLd.mainEntity.length} items, page shows ${d.faq.length}`);
      faqLd.mainEntity.forEach((q, i) => ok(d.faq[i] && q.name === d.faq[i].q && q.acceptedAnswer.text === d.faq[i].a, `${tag} FAQ item ${i + 1} differs from its structured data`));
    }
    // No Offer or price block in structured data may disagree with the cards.
    const prices = PRICING_PLANS.map((p) => p.price.replace('$', ''));
    JSON.stringify(d.ld).replace(/"price":\s*"?(\d+(?:\.\d+)?)/g, (_, v) => { ok(prices.includes(String(Number(v))), `${tag} structured data price ${v} is not a plan price`); return ''; });

    // FAQ opens.
    const first = page.locator('.ls-faq details').first();
    await first.locator('summary').click();
    ok(await first.evaluate((el) => el.open), `${tag} FAQ item opens`);

    // Annual switch.
    await page.getByRole('button', { name: /Annual/ }).click();
    const annual = await page.$$eval('[data-testid="plan-card"]', (cs) => cs.map((c) => ({
      plan: c.dataset.plan, price: c.querySelector('[data-testid="plan-price"] b').textContent.trim(), href: c.querySelector('a').getAttribute('href'),
    })));
    for (const c of annual) {
      const plan = PRICING_PLANS.find((p) => p.name.toLowerCase() === c.plan);
      ok(c.price === plan.annualPrice, `${tag} ${c.plan} annual price ${c.price}, expected ${plan.annualPrice}`);
      ok(c.href === `/signup?plan=${c.plan}&billing=annual`, `${tag} ${c.plan} annual href ${c.href}`);
    }
    const sw2 = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    ok(sw2 <= 0, `${tag} horizontal overflow on annual`);
    if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `pricing-${vp.width}.png`), fullPage: true }); }
    await page.close();
  }
}

async function checkLimits(browser) {
  console.log('3. limits shown equal the plan source of truth');
  const page = await browser.newPage({ viewport: VIEWPORTS[0] });
  await page.route('**/*', (r) => (r.request().method() === 'GET' ? r.continue() : r.abort()));
  await page.goto(`${BASE}/pricing`, { waitUntil: 'load' });
  await page.waitForSelector('[data-testid="plan-card"]');
  const d = await page.evaluate(() => {
    const t = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
    const table = (id) => [...document.querySelectorAll(`[data-testid="${id}"] tbody tr`)].map((tr) => [...tr.children].map(t));
    return {
      cards: [...document.querySelectorAll('[data-testid="plan-card"]')].map((c) => ({
        plan: c.dataset.plan, credits: c.dataset.credits, prompts: c.dataset.prompts, chatbots: c.dataset.chatbots,
        price: t(c.querySelector('[data-testid="plan-price"] b')), text: t(c),
      })),
      plan: table('plan-table'), cost: table('cost-table'), rival: table('competitor-table'),
      math: [...document.querySelectorAll('[data-testid="credit-math"]')].map((m) => ({ plan: m.dataset.plan, text: t(m) })),
      note: t(document.querySelector('[data-testid="pricing-note"]')),
    };
  });
  const rowOf = (rows, label) => rows.find((r) => r[0] === label) || [];
  TIERS.forEach((t, i) => {
    const cfg = PLAN_CREDITS[t];
    const plan = PRICING_PLANS.find((p) => p.name.toLowerCase() === t);
    const card = d.cards.find((c) => c.plan === t);
    ok(!!card, `${t} card present`);
    if (!card) return;
    ok(card.price === plan.price, `${t} card price ${card.price}, source ${plan.price}`);
    ok(card.text.includes(`${num(cfg.monthlyCredits)} AI credits / month`), `${t} card credits, source ${num(cfg.monthlyCredits)}`);
    ok(card.text.includes(`${num(cfg.trackedPromptsPerAccount)} tracked prompts`), `${t} card prompts, source ${cfg.trackedPromptsPerAccount}`);
    ok(card.text.includes('Google AI Overview & AI Mode'), `${t} card says both Google engines are included`);
    ok(Number(card.credits) === cfg.monthlyCredits && Number(card.prompts) === cfg.trackedPromptsPerAccount && Number(card.chatbots) === cfg.maxPlatforms, `${t} card data attributes equal the source`);
    ok(rowOf(d.plan, 'AI credits a month')[i + 1] === num(cfg.monthlyCredits), `${t} table credits ${rowOf(d.plan, 'AI credits a month')[i + 1]}, source ${num(cfg.monthlyCredits)}`);
    ok(rowOf(d.plan, 'Tracked prompts (whole account)')[i + 1] === num(cfg.trackedPromptsPerAccount), `${t} table prompts, source ${cfg.trackedPromptsPerAccount}`);
    ok(rowOf(d.plan, 'AI chatbots (engine limit)')[i + 1] === (cfg.maxPlatforms >= 5 ? 'All 5' : `${cfg.maxPlatforms} of 5`), `${t} table chatbot limit, source ${cfg.maxPlatforms}`);
    ok(rowOf(d.plan, 'Google AI Overview and Google AI Mode')[i + 1] === 'Included', `${t} table Google AI engines included`);
    const math = d.math.find((m) => m.plan === t);
    const cost = cfg.trackedPromptsPerAccount * enginesOnPlan(t);
    ok(!!math && math.text.includes(`${num(cfg.trackedPromptsPerAccount)} x ${enginesOnPlan(t)} = ${num(cost)} credits`), `${t} credit sum, source ${cfg.trackedPromptsPerAccount} x ${enginesOnPlan(t)} = ${cost}`);
    const m = Number(plan.price.replace('$', '')); const a = Number(plan.annualPrice.replace('$', ''));
    const costRow = d.cost[i] || [];
    ok(costRow[1] === `$${m}/mo` && costRow[2] === `$${num(m * 12)}` && costRow[3] === `$${a}/mo` && costRow[4] === `$${num(a * 12)}` && costRow[5] === `$${num((m - a) * 12)}`, `${t} total cost row ${costRow.join(' ')}`);
  });
  ok(GOOGLE_AI_ENGINES.length === 2 && TRACKED_ENGINES.length === 7, 'source lists 7 engines, 2 of them Google AI');
  // Competitor table, as approved.
  ok(rowOf(d.rival, 'Starting price').slice(1).join(' ') === `${PRICING_PLANS.find((p) => p.name === 'Starter').price}/mo $129/mo $139/mo`, `competitor starting prices: ${rowOf(d.rival, 'Starting price').join(' ')}`);
  ok(rowOf(d.rival, 'Sentiment analysis')[2] === 'With add-on', 'Ahrefs sentiment says With add-on');
  ok(rowOf(d.rival, 'Fixes, not just reports').length === 4, 'row "Fixes, not just reports" present');
  ok(/Fix Engine/.test(d.note) && /7-day free trial/.test(d.note) && /no per-seat fee/.test(d.note), 'pricing note names Fix Engine, 7-day trial and no per-seat fee');
  ok(!/[\u2713\u2717]/.test(JSON.stringify([d.plan, d.rival])), 'tables use words, not tick or cross glyphs');

  // The home page cards print the same numbers.
  await page.goto(`${BASE}/`, { waitUntil: 'load' });
  const home = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));
  for (const t of TIERS) {
    const cfg = PLAN_CREDITS[t];
    ok(home.includes(`${num(cfg.monthlyCredits)} AI credits`), `home shows ${t} credits ${num(cfg.monthlyCredits)}`);
    ok(home.includes(`${num(cfg.trackedPromptsPerAccount)} tracked prompts`), `home shows ${t} prompts ${cfg.trackedPromptsPerAccount}`);
  }
  for (const e of TRACKED_ENGINES) ok(home.includes(e), `home names ${e}`);
  await page.close();
}

(async () => {
  const want = (n) => !ONLY.length || ONLY.includes(String(n));
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    if (want(1)) await checkStale();
    if (want(2)) await checkPricing(browser);
    if (want(3)) await checkLimits(browser);
  } finally { await browser.close(); }
  for (const n of notes) console.log('  note', n);
  console.log(`\n${passes} checks passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
