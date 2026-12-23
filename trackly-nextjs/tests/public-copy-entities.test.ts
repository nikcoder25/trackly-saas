import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import ts from 'typescript';

/**
 * A string in JS/TS is not HTML: "brand&rsquo;s" in page data reaches the
 * reader, and the FAQ structured data, as those characters. JSX text and
 * plain JSX attributes are decoded by the compiler, so only string literals
 * and template strings are read here. tests/e2e-public/entities.cjs checks
 * the same thing on the rendered pages.
 */
const ENTITY = /&(?:rsquo|lsquo|apos|quot|amp|ldquo|rdquo|nbsp|mdash|ndash|hellip|lt|gt|#\d{2,6}|#x[0-9a-f]{2,6});/gi;
const ROOT = path.join(__dirname, '..', 'src');
const DIRS = ['app/(public)', 'app/(auth)', 'components/seo', 'components/site', 'data'];
// Blog post bodies and the legal pages are not covered by this rule.
const SKIP = /blog|[\\/](privacy|terms|cookies)[\\/]|__tests__/;

function files(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (SKIP.test(p)) continue;
    if (e.isDirectory()) files(p, out);
    else if (/\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

export function entitiesInStrings(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const hits: string[] = [];
  const visit = (n: ts.Node) => {
    const isString = ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)
      || n.kind === ts.SyntaxKind.TemplateHead || n.kind === ts.SyntaxKind.TemplateMiddle || n.kind === ts.SyntaxKind.TemplateTail;
    // title="a&apos;b" on a JSX element is decoded by the compiler.
    if (isString && !(n.parent && ts.isJsxAttribute(n.parent))) {
      const found = (n as ts.LiteralLikeNode).text.match(ENTITY);
      if (found) hits.push(`${path.relative(ROOT, file)}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1} ${found.join(' ')}`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return hits;
}

describe('public copy holds no literal HTML entity', () => {
  it('finds an entity in a string, not in JSX text or a JSX attribute', () => {
    expect(entitiesInStrings('a.tsx', "const a = 'brand&rsquo;s';")).toHaveLength(1);
    expect(entitiesInStrings('a.tsx', 'const a = `Q&amp;A ${x} &quot;best&quot;`;')).toHaveLength(2);
    expect(entitiesInStrings('a.tsx', 'const a = <p title="it&apos;s">it&apos;s</p>;')).toHaveLength(0);
    expect(entitiesInStrings('a.tsx', "const a = <p title={'it&apos;s'} />;")).toHaveLength(1);
    expect(entitiesInStrings('a.ts', "const a = 'R&D and Q & A; done';")).toHaveLength(0);
  });

  it('none in the strings of public pages, their components and data', () => {
    const all = DIRS.flatMap((d) => files(path.join(ROOT, d)));
    expect(all.length).toBeGreaterThan(50);
    const hits = all.flatMap((f) => entitiesInStrings(f, fs.readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });
});
