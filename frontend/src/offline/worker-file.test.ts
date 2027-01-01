import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { generateSW } from 'workbox-build';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { WORKER_FILE } from '../../vite.config';

// Issue #1687. sw.js imports the worker's own code from a second file. With the internet gone between the two, a browser throws the new worker away only
// when the script itself fails. Workbox's usual output imports in a promise: the script ended well, and the browser installed a worker that did nothing
// and never took over. Asking again was no help, since sw.js was the same.

const OWN = 'assets/offline-worker-0123456789abcdef.js';
let folder = '';
let code = '';
beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), 'worker-file-'));
  writeFileSync(join(folder, 'theme-init.js'), '');
  await generateSW({ ...WORKER_FILE, importScripts: [OWN], skipWaiting: true, clientsClaim: true, globDirectory: folder, swDest: join(folder, 'sw.js') });
  code = readFileSync(join(folder, 'sw.js'), 'utf8');
}, 60_000);
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** Runs sw.js as a browser does, with the files that do not come; what it listens to. */
function start(lost: (path: string) => boolean): { asked: string[]; heard: string[] } {
  const asked: string[] = [];
  const heard: string[] = [];
  const self: Record<string, unknown> = {
    location: new URL('https://shop.example/sw.js'),
    registration: { scope: 'https://shop.example/' },
    addEventListener: (type: string) => heard.push(type),
    skipWaiting: () => undefined,
    URL,
    importScripts: (...paths: string[]) => {
      asked.push(...paths);
      if (paths.some(lost)) throw new Error('NetworkError: the script did not load');
    },
  };
  self.self = self;
  runInContext(code, createContext(self));
  return { asked, heard };
}

it('the worker fails as a whole when its own code does not come, so no browser installs it', () => {
  expect(() => start((path) => path.includes('offline-worker-'))).toThrow('NetworkError');
});

it('it needs one other file and no more, and is complete as soon as it has run', () => {
  const { asked, heard } = start(() => false);
  expect(asked).toEqual([OWN]);
  expect(heard).toEqual(expect.arrayContaining(['install', 'activate', 'fetch']));
});
