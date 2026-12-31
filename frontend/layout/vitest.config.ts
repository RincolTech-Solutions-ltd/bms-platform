import { configDefaults, defineConfig } from 'vitest/config';

// The layout checks in a real browser (issue #544), apart from the unit tests because they need Chromium: npm run test:layout.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['layout/**/*.layout.test.ts'],
    // The WebKit checks (issue #971) need WebKit and its system libraries, so they are a file only LAYOUT_WEBKIT=1 lets in.
    // Without it a run naming that file finds no test file and fails, never a green run of skipped tests.
    exclude: process.env.LAYOUT_WEBKIT === '1' ? configDefaults.exclude : [...configDefaults.exclude, 'layout/**/*.webkit.layout.test.ts'],
    // One Vite server for the whole suite, its dependencies optimized once before any page opens (issue #717).
    globalSetup: ['layout/global-setup.ts'],
    // The tests and the pages run on one day, noon on 16 December 2026 in Kampala, whatever day it is (issue #1832).
    setupFiles: ['layout/fixed-day.ts'],
    testTimeout: 60000,
    hookTimeout: 60000,
  },
});
