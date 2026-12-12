import { afterEach } from 'vitest';

// Every test starts at the top of the address (issue #1075): a drill-down keeps its open level in the address's `drill`
// parameter and jsdom keeps the address between the tests of a file, so a level one test opened would otherwise open the
// next test's list deep. Run after each test's own clean-up (vitest runs afterEach hooks last registered, first).
afterEach(() => {
  if (typeof window !== 'undefined') window.history.replaceState(null, '', '/');
});
