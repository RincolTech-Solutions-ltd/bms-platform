import react from '@vitejs/plugin-react';
import { createLogger, createServer, type Plugin } from 'vite';
import type { TestProject } from 'vitest/node';
import { helpCorpus } from '../vite.config';

// One Vite server for every layout test (issue #717). Each test file used to start its own with no app plugins and the default
// dependency cache: the scan then crawled index.html into src/main.tsx, could not resolve virtual:pwa-register or
// virtual:help-corpus, and skipped pre-bundling, so Vite found the dependencies while a page loaded, optimized them again
// mid-load, answered 504 Outdated Optimize Dep and left the page blank, while up to six servers rewrote one node_modules/.vite.
// Here the scan reads only the layout pages (never index.html, so never the service worker's virtual:pwa-register), the help
// corpus resolves through the app's own plugin, and the cache is the layout suite's own. A scan that fails stops the run before
// any test; an optimization during the run reloads the open pages, which openLayout fails at once, and is named after the run.

declare module 'vitest' {
  export interface ProvidedContext {
    layoutBase: string;
  }
}

/**
 * The wait of the bar's main button (src/app/ui/bar-wait.ts, issue #1506) is off in the layout pages, whose tests press at once and
 * measure; a page opened with barWait=1 in its address keeps the app's own, for the test of the wait itself.
 */
const barWait = (): Plugin => ({
  name: 'layout-bar-wait',
  enforce: 'pre',
  transform(code, id) {
    if (!id.split('?')[0]?.endsWith('/src/app/ui/bar-wait.ts')) return null;
    const off = code.replace(/BAR_WAIT: number = (\d+)/, "BAR_WAIT: number = new URLSearchParams(window.location.search).has('barWait') ? $1 : 0");
    if (off === code) throw new Error('bar-wait.ts no longer sets BAR_WAIT to a number');
    return { code: off, map: null };
  },
});

export default async function setup(project: TestProject) {
  const logger = createLogger('info');
  const problems: string[] = [];
  logger.info = (msg) => {
    if (/new dependencies optimized|optimized dependencies changed/.test(msg)) problems.push(msg);
  };
  const error = logger.error;
  logger.error = (msg, options) => {
    problems.push(msg);
    error(msg, options);
  };
  const server = await createServer({
    configFile: false,
    root: process.cwd(),
    cacheDir: 'node_modules/.vite-layout',
    plugins: [barWait(), react(), helpCorpus()],
    // No index.html for an unknown path: the pages' calls to /api, which has no server here, get a 404 instead of the app's
    // index.html, whose src/main.tsx Vite would transform and fail on virtual:pwa-register for every call.
    appType: 'mpa',
    customLogger: logger,
    optimizeDeps: { entries: ['layout/*.html'] },
    server: { port: 0, host: '127.0.0.1' },
  });
  await server.listen();
  // A scan that fails is the cause of #717 even on a run the pages survive, so it stops the run before any test.
  await server.environments.client.depsOptimizer?.scanProcessing;
  if (problems.length > 0) {
    await server.close();
    throw new Error(`The layout server could not scan the layout pages' dependencies (issue #717):\n${problems.join('\n')}`);
  }
  project.provide('layoutBase', server.resolvedUrls?.local[0] ?? '');
  return async () => {
    await server.close();
    if (problems.length > 0) throw new Error(`The layout server optimized dependencies again or failed during the run (issue #717):\n${problems.join('\n')}`);
  };
}
