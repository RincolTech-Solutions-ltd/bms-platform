import { defineConfig } from 'vitest/config';

// The installed app's cold start offline through its real service worker (issue #1053, ADR-150): npx vitest run --config
// layout/sw.vitest.config.ts, after npm run build. Apart from the layout suite because it needs the production build in dist/ and
// no Vite dev server (without-worker.sw.test.ts, issue #1425, opens a tab with no worker, and open-newest.sw.test.ts the app after a release, in Chromium and WebKit): each test serves dist/ the way the web container's Caddyfile does and turns the network off under it.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['layout/**/*.sw.test.ts'],
    fileParallelism: false,
    testTimeout: 180000,
    hookTimeout: 60000,
  },
});
