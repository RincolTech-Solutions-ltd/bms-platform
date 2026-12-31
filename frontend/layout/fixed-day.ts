import { chromium, webkit, type BrowserType } from 'playwright';
import { SHIFT_MS, shiftClock } from '../src/test-utils/fixed-day';

// Issue #1832: every page of the layout suite has the clock of its test, noon on 16 December 2026 in Kampala when the file starts. It is
// put on the browser as it starts, so no test can open a page without it. A test about another day gives its page that day with
// page.clock.setFixedTime before it opens it.
for (const engine of [chromium, webkit] as BrowserType[]) {
  const launch = engine.launch.bind(engine);
  engine.launch = async (options) => {
    const browser = await launch(options);
    // browser.newPage makes its context through this too.
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (of) => {
      const context = await newContext(of);
      await context.addInitScript(shiftClock, SHIFT_MS);
      return context;
    };
    return browser;
  };
}
