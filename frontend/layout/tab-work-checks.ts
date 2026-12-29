import type { Browser, BrowserContextOptions, Page } from 'playwright';
import { expect } from 'vitest';
import { openLayout } from './open';
import type { Tab } from './tab-work';

// What a closed tab leaves to the next one (issue #1734, ADR-249), in real tabs of one browser with its own locks and storage.

declare global {
  interface Window { tab: Tab }
}
const A = 'person-a';

async function phone(browser: Browser, options: BrowserContextOptions) {
  const context = await browser.newContext(options);
  const open = async () => {
    const page = await context.newPage();
    return openLayout(page, 'layout/tab-work.html', page.getByTestId('ready'));
  };
  return { open, close: () => context.close() };
}
const settle = (page: Page, person = A) => page.evaluate((p) => window.tab.settle(p), person);
const keys = (page: Page) => page.evaluate(() => window.tab.keys());

/** Several tabs open at the very same moment after one closed: one of them has its save, with the mark that it may be recorded. */
export async function checkOneTabTakesIt(browser: Browser, options: BrowserContextOptions) {
  const { open, close } = await phone(browser, options);
  const first = await open();
  await settle(first);
  await first.evaluate(() => window.tab.lose('expense:a:1', 'k1'));
  const next = await Promise.all([open(), open(), open(), open()]);
  // While the first one lives they get nothing, and know that it waits for an answer.
  await Promise.all(next.map((p) => settle(p)));
  expect((await Promise.all(next.map(keys))).flat()).toEqual([]);
  expect(await next[0]!.evaluate(() => window.tab.unansweredElsewhere())).toBe(true);
  await first.close();
  await Promise.all(next.map(async (p) => {
    await p.reload();
    await p.getByTestId('ready').waitFor();
    await settle(p);
  }));
  expect((await Promise.all(next.map(keys))).flat()).toEqual(['k1']);
  const marks = await Promise.all(next.map(async (p) => [await keys(p), await p.evaluate(() => window.tab.mayBeRecorded('k1'))]));
  expect(marks.filter(([has]) => (has as string[]).length > 0)).toEqual([[['k1'], true]]);
  await close();
}

/** A page load gives the tab its own things back, and does not take them for a copy's. */
export async function checkReloadKeepsIt(browser: Browser, options: BrowserContextOptions) {
  const { open, close } = await phone(browser, options);
  const page = await open();
  await settle(page);
  await page.evaluate(() => window.tab.lose('expense:a:1', 'k1'));
  for (let i = 0; i < 3; i += 1) {
    await page.reload();
    await page.getByTestId('ready').waitFor();
    await settle(page);
    expect(await keys(page)).toEqual(['k1']);
  }
  await close();
}

export async function checkSignOut(browser: Browser, options: BrowserContextOptions) {
  const { open, close } = await phone(browser, options);
  const page = await open();
  await settle(page);
  await page.evaluate(() => window.tab.lose('expense:a:1', 'k1'));
  await page.evaluate((p) => window.tab.signOut(p), A);
  await settle(page, 'person-b');
  expect(await keys(page)).toEqual([]);
  await page.evaluate(() => window.tab.signOut('person-b'));
  await settle(page);
  expect(await keys(page)).toEqual(['k1']);
  await close();
}
