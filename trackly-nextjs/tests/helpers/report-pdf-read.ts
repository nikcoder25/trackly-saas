/**
 * Reads a real PDF for the report tests (pdf.js, no browser):
 *   - text boxes with their place on the page (top-left origin, in points);
 *   - the title, language and outline;
 *   - strictText(): the page's text with a space only where the PDF really
 *     leaves a word gap. Chrome draws each letter at its own place and does
 *     not draw spaces, so a reader has to see the gap. A heading with tight
 *     letters and a gap under a fifth of the font size reads as one word
 *     ("Progresssincethestart") in strict readers and in copied text.
 */
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';

export const PT_PER_MM = 72 / 25.4;

export interface TextBox { str: string; x: number; top: number; bottom: number; right: number; size: number }
export interface PdfPage { n: number; width: number; height: number; boxes: TextBox[]; text: string; strict: string }
export interface PdfDoc { pages: PdfPage[]; title: string; lang: string; outline: string[]; text: string; strict: string }

/** A word gap: this share of the font size, or more. */
const WORD_GAP = 0.2;

/* eslint-disable @typescript-eslint/no-explicit-any */
async function strictText(page: any): Promise<string> {
  const ol = await page.getOperatorList();
  let out = '';
  let size = 0;
  // Text matrix and line matrix (a b c d e f), as PDF text objects keep them.
  let tm = [1, 0, 0, 1, 0, 0];
  let lm = [1, 0, 0, 1, 0, 0];
  let lastEnd: number | null = null;
  let lastY: number | null = null;
  let charSpace = 0;
  for (let i = 0; i < ol.fnArray.length; i++) {
    const fn = ol.fnArray[i];
    const a = ol.argsArray[i];
    if (fn === OPS.beginText) { tm = [1, 0, 0, 1, 0, 0]; lm = [...tm]; lastEnd = null; lastY = null; out += '\n'; }
    else if (fn === OPS.setFont) size = Number(a[1]) || 0;
    else if (fn === OPS.setCharSpacing) charSpace = Number(a[0]) || 0;
    else if (fn === OPS.setTextMatrix) { const m = a.length >= 6 ? a : a[0]; tm = [m[0], m[1], m[2], m[3], m[4], m[5]]; lm = [...tm]; }
    else if (fn === OPS.moveText) { lm = [lm[0], lm[1], lm[2], lm[3], lm[0] * a[0] + lm[2] * a[1] + lm[4], lm[1] * a[0] + lm[3] * a[1] + lm[5]]; tm = [...lm]; }
    else if (fn === OPS.showText) {
      const scale = Math.hypot(tm[0], tm[1]) || 1;
      let x = tm[4];
      const y = tm[5];
      for (const g of a[0] as any[]) {
        if (typeof g === 'number') { x -= (g / 1000) * size * scale; continue; }
        const adv = ((Number(g.width) || 0) / 1000) * size * scale + charSpace * scale;
        const ch = String(g.unicode ?? '');
        // A drawn space is not trusted: only the gap it leaves counts.
        if (!ch.trim()) { x += adv; continue; }
        if (lastEnd != null && lastY != null && Math.abs(y - lastY) > size * scale * 0.5) out += '\n';
        else if (lastEnd != null && x - lastEnd >= size * scale * WORD_GAP && !out.endsWith(' ')) out += ' ';
        out += ch;
        lastEnd = x + adv; lastY = y;
        x += adv;
      }
      tm = [tm[0], tm[1], tm[2], tm[3], x, tm[5]];
    }
  }
  return out.replace(/[ \t]+/g, ' ');
}

export async function readPdf(buf: Buffer): Promise<PdfDoc> {
  const task = getDocument({ data: new Uint8Array(buf), useSystemFonts: false, verbosity: 0 });
  const doc = await task.promise;
  const pages: PdfPage[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const boxes: TextBox[] = [];
    for (const it of tc.items as any[]) {
      if (typeof it.str !== 'string' || !it.str.trim()) continue;
      const size = Math.abs(it.transform[3]) || it.height || 0;
      const base = vp.height - it.transform[5];
      boxes.push({ str: it.str, x: it.transform[4], right: it.transform[4] + it.width, top: base - size * 0.8, bottom: base + size * 0.22, size });
    }
    const text = (tc.items as any[]).map(it => (it.str || '') + (it.hasEOL ? '\n' : ' ')).join('').replace(/[ \t]+/g, ' ');
    pages.push({ n, width: vp.width, height: vp.height, boxes, text, strict: await strictText(page) });
  }
  const meta = await doc.getMetadata();
  const flat = (items: any[] | null): string[] => (items || []).flatMap(o => [String(o.title), ...flat(o.items)]);
  const info = (meta.info || {}) as Record<string, unknown>;
  const out: PdfDoc = {
    pages, title: String(info.Title || ''), lang: String(info.Language || ''), outline: flat(await doc.getOutline()),
    text: pages.map(p => p.text).join('\n'), strict: pages.map(p => p.strict).join('\n'),
  };
  await task.destroy();
  return out;
}
