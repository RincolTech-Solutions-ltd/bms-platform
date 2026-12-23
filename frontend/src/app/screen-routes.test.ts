// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { router } from './router';
import { screenRoutes } from './screen-routes';

// Issue #1425: the build reads router.tsx for the files each address needs. An address missing here never opens the new version first, so
// every one of the router's own is compared.
it('names every address of the router, with its layouts and files that exist', () => {
  const folder = `${join(process.cwd(), 'src/app')}/`;
  const read = new Map(screenRoutes(readFileSync(`${folder}router.tsx`, 'utf8')).map((r) => [r.path, r.files]));
  const own = Object.keys(router.routesByPath).map((p) => p.replace(/(.)\/$/, '$1'));
  expect(own.length).toBeGreaterThan(100);
  expect(own.filter((p) => !read.has(p))).toEqual([]);
  expect(read.get('/staff/retail/sale')).toEqual(['../areas/staff/route', '../areas/staff/retail/sale']);
  const files = [...new Set([...read.values()].flat())];
  expect(files.filter((f) => !existsSync(`${folder}${f}.tsx`) && !existsSync(`${folder}${f}.ts`))).toEqual([]);
});
