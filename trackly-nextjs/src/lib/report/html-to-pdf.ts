/**
 * HTML -> PDF with headless Chrome.
 *
 * Production (DigitalOcean App Platform, Linux) uses @sparticuz/chromium: a
 * Chromium build made for AWS Lambda. Set CHROME_EXECUTABLE_PATH to use a
 * local Chrome instead (handy on macOS, where the Sparticuz binary does not
 * run).
 *
 * The Sparticuz binary still links to a few system libraries (libnss3,
 * libnspr4, libnssutil3, libexpat). The package ships its own copies
 * (bin/al2023.tar.br) but only unpacks them, and only points the loader at
 * them, when it sees AWS Lambda. On any other host without these libraries
 * Chromium exits at launch with "error while loading shared libraries:
 * libnss3.so", and every download answered "Failed to generate PDF report".
 * So when the first launch fails we unpack the bundled libraries ourselves
 * and launch again with LD_LIBRARY_PATH set for the browser process only,
 * and remember which way worked.
 *
 * One render at a time per process: each Chromium needs ~150-250 MB and the
 * pods are 1 GB, so parallel downloads queue instead of racing for memory.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Browser } from 'puppeteer-core';

/** Why a PDF could not be made, so the route can say it in plain words. */
export type PdfFailure = 'launch' | 'timeout' | 'render';

export class PdfError extends Error {
  readonly reason: PdfFailure;
  constructor(reason: PdfFailure, message: string, cause?: unknown) {
    super(message);
    this.name = 'PdfError';
    this.reason = reason;
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

let queue: Promise<unknown> = Promise.resolve();

function serialize<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

export type LaunchOptions = { executablePath: string; headless: true; args: string[]; env?: Record<string, string | undefined> };
export type Launcher = (opts: LaunchOptions) => Promise<Browser>;

/** Where @sparticuz/chromium's bundled libraries land once unpacked. */
export function bundledLibDir(): string {
  return path.join(os.tmpdir(), 'al2023', 'lib');
}

/** The browser's environment with the bundled libraries first on the loader path. */
export function envWithBundledLibs(env: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  const dir = bundledLibDir();
  const rest = String(env.LD_LIBRARY_PATH || '').split(':').filter(p => p && p !== dir);
  return {
    ...env,
    LD_LIBRARY_PATH: [dir, ...rest].join(':'),
    FONTCONFIG_PATH: env.FONTCONFIG_PATH || path.join(os.tmpdir(), 'fonts'),
    HOME: env.HOME || os.tmpdir(),
  };
}

// 'system': the host's own libraries work. 'bundled': they did not, the
// package's copies do. Remembered so later renders launch once.
let libMode: 'system' | 'bundled' | null = null;

/** Test hook: forget which libraries worked. */
export function resetPdfLauncher(): void { libMode = null; }

const short = (e: unknown) => String((e as Error)?.message || e).replace(/\s+/g, ' ').trim().slice(0, 400);

/**
 * Launch the Sparticuz Chromium. Tries the host's libraries first, then the
 * bundled ones. LIVESOV_PDF_BUNDLED_LIBS=1 goes straight to the bundled ones.
 * Its dependencies are arguments so the retry is unit tested.
 */
export async function launchBundled(deps: {
  launch: Launcher;
  executablePath: () => Promise<string>;
  args: string[];
  unpackLibs: () => Promise<unknown>;
}): Promise<Browser> {
  const executablePath = await deps.executablePath();
  // /dev/shm is 64 MB in most containers; Chrome then writes to /tmp instead.
  const base: LaunchOptions = { executablePath, headless: true, args: [...deps.args, '--disable-dev-shm-usage', '--font-render-hinting=none'] };
  const forced = process.env.LIVESOV_PDF_BUNDLED_LIBS === '1';
  let first: unknown = null;
  if (libMode !== 'bundled' && !forced) {
    try {
      const b = await deps.launch(base);
      libMode = 'system';
      return b;
    } catch (e) {
      first = e;
      console.error('[PDF] Chromium did not start with the system libraries, trying the bundled ones:', short(e));
    }
  }
  try {
    await deps.unpackLibs();
    const b = await deps.launch({ ...base, env: envWithBundledLibs() });
    libMode = 'bundled';
    return b;
  } catch (e) {
    const msg = first
      ? `Chromium did not start. With the system libraries: ${short(first)} With the bundled libraries: ${short(e)}`
      : `Chromium did not start. ${short(e)}`;
    throw new PdfError('launch', msg, e);
  }
}

/** bin/al2023.tar.br of @sparticuz/chromium (kept out of the bundle, see next.config.ts). */
function bundledLibArchive(): string {
  const rel = 'node_modules/@sparticuz/chromium/bin/al2023.tar.br';
  for (const root of [process.cwd(), path.join(process.cwd(), 'trackly-nextjs')]) {
    const p = path.join(root, rel);
    if (fs.existsSync(p)) return p;
  }
  throw new Error(`Chromium library archive not found: ${rel}`);
}

async function launch(): Promise<Browser> {
  const puppeteer = (await import('puppeteer-core')).default;
  const local = process.env.CHROME_EXECUTABLE_PATH;
  if (local) {
    try {
      return await puppeteer.launch({ executablePath: local, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'] });
    } catch (e) {
      throw new PdfError('launch', `Chrome at CHROME_EXECUTABLE_PATH did not start. ${short(e)}`, e);
    }
  }
  const mod = await import('@sparticuz/chromium');
  const chromium = mod.default;
  return launchBundled({
    launch: opts => puppeteer.launch(opts as Parameters<typeof puppeteer.launch>[0]),
    executablePath: () => chromium.executablePath(),
    args: chromium.args,
    // The archive the package itself unpacks on Lambda; a no-op once unpacked.
    unpackLibs: () => mod.inflate(bundledLibArchive()),
  });
}

export function htmlToPdf(html: string, timeoutMs = 45_000): Promise<Buffer> {
  return serialize(async () => {
    const browser = await launch();
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(timeoutMs);
      // The report is self-contained (inline CSS, base64 fonts); block any network.
      await page.setRequestInterception(true);
      page.on('request', req => (req.url().startsWith('data:') || req.url() === 'about:blank' ? req.continue() : req.abort()));
      await page.setContent(html, { waitUntil: 'load', timeout: timeoutMs });
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      // A report that cuts its own pages (the AI visibility report) says when it is done.
      const paged = await page.evaluate(() => Promise.resolve((window as unknown as { __reportReady?: Promise<string> }).__reportReady).then(v => (v == null ? '' : String(v))));
      if (paged.startsWith('failed')) console.error('[PDF] The report could not cut its own pages, Chrome cut them instead:', paged);
      // The paper size comes from the page's own CSS (A4 or Letter); A4 when it names none.
      // Tagged, with an outline built from the headings, so screen readers and PDF viewers can move by section.
      const pdf = await page.pdf({
        format: 'A4', printBackground: true, margin: { top: 0, right: 0, bottom: 0, left: 0 }, preferCSSPageSize: true,
        tagged: true, outline: true, timeout: timeoutMs,
      });
      return Buffer.from(pdf);
    } catch (e) {
      const timedOut = (e as Error)?.name === 'TimeoutError' || /timed? ?out|timeout/i.test(String((e as Error)?.message));
      throw new PdfError(timedOut ? 'timeout' : 'render', `Chromium ${timedOut ? 'timed out' : 'failed'} while making the PDF. ${short(e)}`, e);
    } finally {
      await browser.close().catch(() => undefined);
    }
  });
}
