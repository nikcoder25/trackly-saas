/**
 * Writes the PDFs the real-PDF tests check (tests/helpers/report-cases.ts),
 * on A4 and on Letter, so they can be opened and looked at.
 *
 *   npx tsx scripts/render-report-cases.ts [outDir] [case]
 *
 * Cases: one-scan, hundred-scans, zero-named, all-failed, eight-months,
 * eight-months-live (the client whose PDF showed the content defects).
 * Set CHROME_EXECUTABLE_PATH on macOS. No scans, no credits, no emails.
 */
import fs from 'node:fs';
import path from 'node:path';
import { generateReport } from '../src/lib/pdf-report';
import { CASES, fullOptions } from '../tests/helpers/report-cases';

async function main() {
  const out = path.resolve(process.argv[2] || 'report-out');
  fs.mkdirSync(out, { recursive: true });
  const names = process.argv[3] ? [process.argv[3]] : Object.keys(CASES);
  for (const name of names) {
    if (!CASES[name]) throw new Error(`Unknown case "${name}". Cases: ${Object.keys(CASES).join(', ')}`);
    for (const paper of ['a4', 'letter'] as const) {
      const b = CASES[name]();
      const t = Date.now();
      const pdf = await generateReport(b, fullOptions(b, paper));
      fs.writeFileSync(path.join(out, `${name}-${paper}.pdf`), pdf);
      console.log(`${name}-${paper}.pdf  ${(pdf.length / 1024).toFixed(0)} KB  ${Date.now() - t} ms`);
    }
  }
}
main().catch(e => { console.error(e); process.exit(1); });
