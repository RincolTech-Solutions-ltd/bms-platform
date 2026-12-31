import type { ConsoleMessage, Locator, Page, Request, Response } from 'playwright';
import { inject } from 'vitest';

// Opens a layout page and waits until it draws (issue #717). A page that throws, loses one of its modules or is reloaded under
// the test fails at once with what the page reported, and one that never draws fails at the wait with the same report, instead
// of a bare timeout.

// JUSTIFICATION-A3: nothing waits for fonts or a settled layout yet; one shared wait for the header, reports and pack-table cases.
/**
 * Waits until the fonts have loaded and `target` measures the same on two animation frames in a row (issue #775): its box,
 * scroll and client widths, its text and the page's scroll width. Read earlier, a check once saw "Store " for "Store 1" and a
 * page 418 wide. A layout still moving after `frames` frames fails with its last measurement.
 * No colour may be on its way either: the top bar puts the dark theme on after the first paint, and under reduced motion every element
 * then has a 1ms transition, so a check once read the light theme's words on the dark theme's card (a contrast of 1.14).
 */
export async function settle(target: Locator, frames = 120): Promise<void> {
  await target.first().evaluate(async (el, limit) => {
    const measure = async () => {
      await document.fonts.ready;
      await new Promise<void>((done) => requestAnimationFrame(() => done()));
      const r = el.getBoundingClientRect();
      return [document.fonts.status, r.x, r.y, r.width, r.height, el.scrollWidth, el.clientWidth, document.documentElement.scrollWidth, el.textContent].join('|');
    };
    const changing = () => document.getAnimations().some((a) => a instanceof CSSTransition && a.playState === 'running');
    let last = await measure();
    for (let i = 0; i < limit; i++) {
      const now = await measure();
      if (now === last && document.fonts.status === 'loaded' && !changing()) return;
      last = now;
    }
    throw new Error(`the layout did not settle in ${limit} frames: last measured ${last}`);
  }, frames);
}

/** Puts the page on another day than the suite's (issue #1832), noon in Kampala: before it is opened, the 1st of a month or a new year. */
export const onDay = (page: Page, day: string): Promise<void> => page.clock.setFixedTime(new Date(`${day}T12:00:00+03:00`));

/** Opens `path` (for example `layout/my-stock.html?font=2`) on the layout server and waits for `ready` to show. */
export async function openLayout(page: Page, path: string, ready: Locator): Promise<Page> {
  const report: string[] = [];
  let fail: (reason: Error) => void = () => {};
  const failed = new Promise<never>((_, reject) => {
    fail = reject;
  });
  const stop = (what: string) => fail(new Error(`${path} did not draw: ${what}\n${report.join('\n')}`));
  const onConsole = (m: ConsoleMessage) => {
    if (m.type() === 'error' || m.type() === 'warning') report.push(`console.${m.type()}: ${m.text()}`);
  };
  const onError = (e: Error) => {
    report.push(`page error: ${e.stack ?? e.message}`);
    stop(e.message);
  };
  // Only the page, its modules and its stylesheets count: a missing picture or icon leaves the layout to the assertions.
  const vital = (r: Request) => ['document', 'script', 'stylesheet'].includes(r.resourceType());
  const onFailed = (r: Request) => {
    report.push(`request failed: ${r.url()} ${r.failure()?.errorText ?? ''}`);
    if (vital(r)) stop(`request failed: ${r.url()}`);
  };
  const onResponse = (r: Response) => {
    if (r.status() < 400) return;
    report.push(`HTTP ${r.status()} ${r.statusText()}: ${r.url()}`);
    if (vital(r.request())) stop(`HTTP ${r.status()} ${r.statusText()}: ${r.url()}`);
  };
  // A new document, never a same-document history change: the app's own route tree (offline-start.html, issue #1032)
  // builds its browser history on import, whose replaceState Playwright also reports as a frame navigation, but
  // never as a request; the drill-down's own same-document history.pushState, seeding Back history for a view that
  // arrived already several levels deep, is the same case (issue #1019 review). Counting the main frame's own
  // navigation requests (the initial `goto`, then a real reload, whichever document it lands on) still catches a
  // reload that starts, and tears down its own document, before that document's first paint: a request fires the
  // moment the reload begins, not once the document it interrupts would have settled.
  let loads = 0;
  const onRequest = (r: Request) => {
    // redirectedFrom() is set on every hop after a navigation's own first request, so a redirect chain (none of
    // these pages issue one today) still counts as the one navigation it is, not one load per hop.
    const isNewNavigation = r.resourceType() === 'document' && r.isNavigationRequest() && r.frame() === page.mainFrame() && r.redirectedFrom() === null;
    if (isNewNavigation && ++loads > 1) stop('the page was reloaded while it loaded');
  };
  page.on('console', onConsole);
  page.on('pageerror', onError);
  page.on('requestfailed', onFailed);
  page.on('response', onResponse);
  page.on('request', onRequest);
  failed.catch(() => {});
  try {
    await page.goto(`${inject('layoutBase')}${path}`);
    await Promise.race([ready.first().waitFor(), failed]);
  } catch (e) {
    if (e instanceof Error && !e.message.includes(' did not draw: ')) e.message = `${path} did not draw: ${e.message}\n${report.join('\n')}`;
    throw e;
  } finally {
    page.off('console', onConsole);
    page.off('pageerror', onError);
    page.off('requestfailed', onFailed);
    page.off('response', onResponse);
    page.off('request', onRequest);
  }
  return page;
}
