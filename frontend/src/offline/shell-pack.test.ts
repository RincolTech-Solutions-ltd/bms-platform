import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { offlineFiles } from '../../vite.config';

// Issue #1391 (ADR-150): what the app starts with stays whole in the first pack, and small.

it('keeps the shell in one pack, the first, however long its script is', () => {
  const chunk = (fileName: string, length: number, isEntry = false) => ({ type: 'chunk', fileName, isEntry, imports: [], moduleIds: [`/src/${fileName}`], code: 'x'.repeat(length), ...(isEntry && { viteMetadata: { importedCss: new Set(['assets/b.css']) } }) });
  const bundle = { 'assets/a.js': chunk('assets/a.js', 700_000, true), 'assets/b.css': { type: 'asset', fileName: 'assets/b.css', source: 'y'.repeat(200_000) }, 'assets/one.js': chunk('assets/one.js', 10), 'assets/two.js': chunk('assets/two.js', 10) };
  const written: Record<string, string> = {};
  const { handler } = offlineFiles().generateBundle as unknown as { handler: (this: object, options: object, bundle: object) => void };
  handler.call({ emitFile: (f: { fileName: string; source: string }) => void (written[f.fileName] = f.source) }, {}, bundle);
  const packs = Object.entries(written).filter(([name]) => name.includes('offline-pack-')).map(([, source]) => Object.keys(JSON.parse(source) as object));
  expect(packs).toEqual([['/assets/a.js', '/assets/b.css'], ['/assets/one.js', '/assets/two.js']]);
});

it('starts without the code of the staff area: the two files that main.tsx loads for the figures import none of it but the toast', () => {
  const seen = new Set<string>();
  const visit = (path: string) => {
    if (seen.has(path)) return;
    seen.add(path);
    for (const [, from] of readFileSync(path, 'utf8').matchAll(/^import (?!type )[^;]*? from '(\.[^']+)';/gm)) {
      const file = ['.ts', '.tsx'].map((end) => join(dirname(path), from!) + end).find(existsSync);
      if (file) visit(file);
    }
  };
  for (const name of ['read-cache.ts', 'item-figures.ts']) visit(join(__dirname, name));
  expect([...seen].filter((path) => path.includes('/areas/')).map((path) => path.split('/').at(-1))).toEqual(['toast.tsx']);
  expect(seen.size).toBeGreaterThan(5);
});
