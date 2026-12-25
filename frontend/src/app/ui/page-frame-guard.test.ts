import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The guard of the one page frame (issue #1505, docs/ui-rules.md rule 67): a signed in page has one title, drawn by PageFrame.tsx and
// sized by page-frame.css, one shop picker and one help button. The real layout is checked in shop-here-layout.dom.test.tsx; here the
// source is, so a page that brings its own fails before anyone sees it.

const SRC = fileURLToPath(new URL('../../', import.meta.url));

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path, ext);
    return ext.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}
const short = (path: string) => relative(SRC, path);
const read = (path: string) => readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const pages = ['areas/staff', 'areas/platform'].flatMap((dir) => files(join(SRC, dir), /\.tsx$/));

/** A page outside the frame of a signed in person: the platform team's own sign in, drawn on the sign in card. */
const NOT_SIGNED_IN = ['areas/platform/sign-in.tsx'];
/** Where each part of the frame may be drawn, and nowhere else. */
const ONE_PLACE: Record<string, string[]> = {
  HelpButton: ['areas/staff/route.tsx'],
  // The top of the side menu on a laptop and of the drawer on a phone.
  MenuShop: ['areas/staff/route.tsx'],
  // The shop in the bar of a phone, and of a person who must set up two-step sign-in first and has no menu yet.
  BranchTitle: ['areas/staff/route.tsx'],
  BranchOptions: ['areas/staff/branch-picker.tsx', 'areas/staff/top-bar.tsx'],
};

/** The rules of a stylesheet as [selector, declarations], without its media queries. */
function rules(css: string): [string, string][] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => [selector!.trim().replace(/\s+/g, ' '), body!]);
}
const TITLE_SIZE = /(?:^|;)\s*(?:font(?:-size)?|line-height)\s*:/;
const PAGE_WIDTH = /(?:^|;)\s*(?:max-width|width|margin(?:-inline|-left)?\s*:[^;]*auto)\b/;

/** What a stylesheet says about the title of a page of the frame, or about how wide a page is or where it starts. */
function ownFrame(css: string, pageClasses: string[]): string[] {
  const page = new RegExp(`(?:^|[ >])main$|(?:^|[ >]|main)(?:${pageClasses.map((c) => `\\.${c}`).join('|') || '(?!)'})$`);
  return rules(css).flatMap(([selector, body]) =>
    selector.split(/,(?![^(]*\))/).map((s) => s.trim()).filter((s) =>
      (/(?:\.page-title|\bmain\b.*|\.(?:rt|stack)\b.*)[ >]+h1$/.test(s) && TITLE_SIZE.test(body)) || (page.test(s) && PAGE_WIDTH.test(body))),
  );
}
/** The classes the pages give their <main> or their PageFrame. */
const pageClasses = [...new Set(pages.filter((p) => !NOT_SIGNED_IN.includes(short(p))).flatMap((p) => [...readFileSync(p, 'utf8').matchAll(/<(?:main|PageFrame)\b[^>]*?className="([^"]+)"/g)].flatMap(([, c]) => c!.split(' '))))].filter((c) => c !== 'stack');

/**
 * How many titles each <main> of a file draws, by the line it starts on: its own PageTitles, and those of a piece of the page kept in a
 * constant and drawn as {head}. Two in one <main>, even one for each platform, are two titles to keep the same.
 */
function titlesOfPages(code: string): [number, number][] {
  const count = (part: string) => (part.match(/<(?:Page|Placed)Title\b/g) ?? []).length;
  const pieces = new Map([...code.matchAll(/const (\w+) = \(\n([\s\S]*?)\n {2}\);/g)].map(([, name, body]) => [name!, count(body!)]));
  return [...code.matchAll(/<main\b[\s\S]*?<\/main>/g)].map((m) => [
    code.slice(0, m.index).split('\n').length,
    count(m[0]) + [...m[0].matchAll(/\{(\w+)\}/g)].reduce((sum, [, name]) => sum + (pieces.get(name!) ?? 0), 0),
  ]);
}

describe('the one page frame', () => {
  it('has one title on every page, never none and never two', () => {
    const wrong = pages.filter((p) => !NOT_SIGNED_IN.includes(short(p))).flatMap((p) => titlesOfPages(readFileSync(p, 'utf8')).filter(([, n]) => n !== 1).map(([line, n]) => `${short(p)}:${line} has ${n} titles`));
    expect(wrong).toEqual([]);
    expect(titlesOfPages('<main>\n<p>No title</p></main>')).toEqual([[1, 0]]);
    expect(titlesOfPages('<main><PageTitle title="A" /><PageTitle title="B" /></main>')).toEqual([[1, 2]]);
    expect(titlesOfPages('  const head = (\n    <PageTitle title="A" />\n  );\n<main>{head}</main>')).toEqual([[4, 1]]);
  });

  it('has one title for each signed in page: no page draws an h1 of its own', () => {
    expect(pages.length).toBeGreaterThan(100);
    expect(pages.filter((p) => /<h1\b/.test(readFileSync(p, 'utf8'))).map(short)).toEqual(NOT_SIGNED_IN);
  });

  it('hides no title: PageTitle is drawn the same on a phone', () => {
    expect(readFileSync(join(SRC, 'app/ui/PageFrame.tsx'), 'utf8')).not.toMatch(/visually-hidden|useIsPhone/);
  });

  it.each(Object.entries(ONE_PLACE))('draws %s only in %j', (part, places) => {
    expect(pages.filter((p) => new RegExp(`<${part}\\b`).test(readFileSync(p, 'utf8'))).map(short).sort()).toEqual(places);
  });

  it('has one laptop picker and one help button in the layout', () => {
    const route = readFileSync(join(SRC, 'areas/staff/route.tsx'), 'utf8');
    expect(route.match(/<HelpButton\b/g)).toHaveLength(1);
    // The side menu's and the drawer's.
    expect(route.match(/<MenuShop\b/g)).toHaveLength(2);
  });

  it('keeps the size of the title and the width of a page in page-frame.css', () => {
    const own = files(join(SRC, 'app'), /\.css$/).filter((p) => !p.endsWith('page-frame.css')).flatMap((p) => ownFrame(read(p), pageClasses).map((s) => `${short(p)}: ${s}`));
    expect(own).toEqual([]);
  });

  it('sees the ways a page could bring its own', () => {
    expect(ownFrame('.rt > h1 { font-size: 2rem; }', [])).toEqual(['.rt > h1']);
    expect(ownFrame('@media (max-width: 719px) { .page-title > h1 { line-height: 1; } }', [])).toEqual(['.page-title > h1']);
    expect(ownFrame('.nav-layout-main > main { max-width: 40rem; }', [])).toEqual(['.nav-layout-main > main']);
    expect(ownFrame('.rt { margin: 0 auto; }', ['rt'])).toEqual(['.rt']);
    expect(ownFrame('.rt table { width: 100%; } .rt { padding: 0; }', ['rt'])).toEqual([]);
  });
});
