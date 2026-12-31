import type { Browser, BrowserContextOptions, Page } from 'playwright';
import { expect } from 'vitest';
import { openLayout } from './open';
import type { PhoneOutbox, Tab } from './tab-work';

// What a closed tab leaves to the next one (issue #1734, ADR-251), in real tabs of one browser with its own locks and storage.

declare global {
  interface Window { tab: Tab; outbox: PhoneOutbox }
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

/** Two tabs that have one entry, as the race of issue #1793 left them, load again together, as after an update of the app: one of them has it after that. */
export async function checkSharedEntry(browser: Browser, options: BrowserContextOptions) {
  for (const how of ['type', 'lose'] as const) {
    const { open, close } = await phone(browser, options);
    const both = await Promise.all([open(), open()]);
    await Promise.all(both.map((p) => settle(p)));
    for (const p of both) await p.evaluate((h) => window.tab[h]('expense:a:1', 'k1'), how);
    await Promise.all(both.map(async (p) => {
      await p.reload();
      await p.getByTestId('ready').waitFor();
      await settle(p);
    }));
    expect((await Promise.all(both.map(keys))).flat()).toEqual(['k1']);
    const marks = await Promise.all(both.map(async (p) => [(await keys(p)).length, await p.evaluate(() => window.tab.mayBeRecorded('k1'))]));
    expect(marks.find(([has]) => has === 1)).toEqual([1, how === 'lose']);
    await close();
  }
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

/** A tab that the phone ended keeps its sessionStorage and loses its lock: `ended` is what it comes back with. */
async function end(page: Page): Promise<Record<string, string>> {
  const ended = await page.evaluate(() => ({ ...sessionStorage }));
  await page.close();
  return ended;
}
async function comeBack(open: () => Promise<Page>, ended: Record<string, string>): Promise<Page> {
  const page = await open();
  await page.evaluate((all) => Object.entries(all).forEach(([k, v]) => sessionStorage.setItem(k, v)), ended);
  await page.reload();
  await page.getByTestId('ready').waitFor();
  return page;
}

/** Another tab took over what an ended tab held: the key stays in that one, and once it is closed too, the mark is there for the first. */
export async function checkEndedTab(browser: Browser, options: BrowserContextOptions) {
  const { open, close } = await phone(browser, options);
  const first = await open();
  await settle(first);
  await first.evaluate(() => window.tab.type('expense:a:1', 'k1'));
  const ended = await end(first);
  const second = await open();
  await settle(second);
  expect(await keys(second)).toEqual(['k1']);
  await second.evaluate(() => window.tab.lose('expense:a:1', 'k1'));
  const back = await comeBack(open, ended);
  await settle(back);
  expect(await keys(back)).toEqual([]);
  expect(await back.evaluate(() => window.tab.unansweredElsewhere())).toBe(true);
  await second.close();
  await back.close();
  const again = await comeBack(open, ended);
  await settle(again);
  expect(await keys(again)).toEqual(['k1']);
  expect(await again.evaluate(() => window.tab.mayBeRecorded('k1'))).toBe(true);
  await close();
}

/** Signed out in one tab: another open one hears it and drops what was only typed, and so does one that was ended before. */
export async function checkSignOutElsewhere(browser: Browser, options: BrowserContextOptions) {
  const { open, close } = await phone(browser, options);
  const [one, opened, ending] = [await open(), await open(), await open()];
  for (const page of [one, opened, ending]) await settle(page);
  await opened.evaluate(() => window.tab.type('expense:a:1', 'k-open'));
  await opened.evaluate(() => window.tab.lose('withdrawal:a:1', 'k-lost'));
  await ending.evaluate(() => window.tab.type('banking:a:1', 'k-ended'));
  const ended = await end(ending);
  await one.evaluate((p) => window.tab.signOut(p), A);
  await opened.waitForFunction(() => window.tab.keys().length === 1);
  expect(await keys(opened)).toEqual(['k-lost']);
  const back = await comeBack(open, ended);
  await settle(back, 'person-b');
  expect(await keys(back)).toEqual([]);
  expect(await back.evaluate(() => JSON.stringify({ ...localStorage }))).not.toMatch(/k-open|k-ended/);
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

/** The sign of an entry that was fixed or discarded, in the browser's own IndexedDB: of two tabs one takes it, the other finds the sign, also after a restart. */
export async function checkSettledSign(browser: Browser, options: BrowserContextOptions) {
  const { open, close } = await phone(browser, options);
  const [one, two] = [await open(), await open()];
  await one.evaluate(async () => { await window.outbox.refused('k1'); await window.outbox.refused('k2'); });
  const took = await Promise.all([one, two].map((p) => p.evaluate(() => window.outbox.settle('k1', 500))));
  expect(took.filter(Boolean)).toEqual(['k1']);
  expect(await two.evaluate(() => window.outbox.settle('never-there'))).toBeUndefined();
  await one.close();
  await two.close();
  const next = await open();
  expect(await next.evaluate(() => window.outbox.left())).toEqual({ items: ['k2'], signs: { k1: { how: 'fixed', at: 500 } } });
  // One with no time gets it at the first sweep, and each goes by its own.
  await next.evaluate(async () => { await window.outbox.settle('k2'); await window.outbox.sweep(1499); });
  expect(await next.evaluate(() => window.outbox.left())).toEqual({ items: [], signs: { k1: { how: 'fixed', at: 500 }, k2: { how: 'fixed', at: 1499 } } });
  await next.evaluate(() => window.outbox.sweep(1500));
  expect((await next.evaluate(() => window.outbox.left())).signs).toEqual({ k2: { how: 'fixed', at: 1499 } });
  await next.evaluate(() => window.outbox.sweep(2499));
  expect((await next.evaluate(() => window.outbox.left())).signs).toEqual({});
  await close();
}

/** A waiting entry taken off in one tab as another tab is about to send it, many times (issue #1741): one of the two happens, never both and never neither. */
export async function checkSentOrTakenOff(browser: Browser, options: BrowserContextOptions) {
  const { open, close } = await phone(browser, options);
  const [one, two] = [await open(), await open()];
  const ids = Array.from({ length: 30 }, (_, i) => `w${i}`);
  await one.evaluate((all) => Promise.all(all.map((id) => window.outbox.waiting(id))), ids);
  // Every second one is asked for by the other tab first, so both ends of the race are met.
  const [took, sent] = await Promise.all([
    one.evaluate((all) => Promise.all(all.map((id) => window.outbox.settle(id, 500))), ids),
    two.evaluate((all) => Promise.all(all.map((id) => window.outbox.claim(id))), [...ids].reverse()),
  ]);
  const claimed = [...sent].reverse();
  ids.forEach((id, i) => expect([took[i] === id, claimed[i] === 'sending'].filter(Boolean), id).toHaveLength(1));
  const left = await two.evaluate(() => window.outbox.left());
  expect([...left.items].sort()).toEqual(ids.filter((_, i) => claimed[i]).sort());
  expect(Object.keys(left.signs).sort()).toEqual(ids.filter((_, i) => took[i]).sort());
  // What was taken off is not put back by a tab that still shows it.
  await one.evaluate(() => window.outbox.waiting('again').then(() => window.outbox.settle('again', 500)));
  expect(await two.evaluate(() => window.outbox.waiting('again'))).toBe(false);
  expect(await two.evaluate(() => window.outbox.claim('again'))).toBeUndefined();
  await close();
}

/** A new item discarded in one tab as another tab saves a sale of it, many times (review of #1806): the sale is kept with its item, or neither is there. */
export async function checkDiscardedOrNamed(browser: Browser, options: BrowserContextOptions) {
  const { open, close } = await phone(browser, options);
  const [one, two] = [await open(), await open()];
  const ids = Array.from({ length: 30 }, (_, i) => `n${i}`);
  await one.evaluate((all) => Promise.all(all.map((id) => window.outbox.newItem(id))), ids);
  const [gone, sold] = await Promise.all([
    one.evaluate((all) => Promise.all(all.map((id) => window.outbox.discard(id))), ids),
    two.evaluate((all) => Promise.all(all.map((id) => window.outbox.saleOf(id))), [...ids].reverse()),
  ]);
  const kept = [...sold].reverse();
  ids.forEach((id, i) => expect([gone[i] === id, kept[i]].filter(Boolean), id).toHaveLength(1));
  const left = await two.evaluate(() => window.outbox.left());
  expect([...left.items].sort()).toEqual(ids.filter((_, i) => kept[i]).flatMap((id) => [id, `sale-${id}`]).sort());
  await close();
}

/** An entry opened to be changed in two tabs and saved in both at once: one of the two takes its place, and it is never there beside it. */
export async function checkChangedOnce(browser: Browser, options: BrowserContextOptions) {
  const { open, close } = await phone(browser, options);
  const [one, two] = [await open(), await open()];
  const ids = Array.from({ length: 20 }, (_, i) => `c${i}`);
  await one.evaluate((all) => Promise.all(all.map((id) => window.outbox.waiting(id))), ids);
  for (const [page, by] of [[one, 'one'], [two, 'two']] as const) await page.evaluate(([all, b]) => Promise.all(all.map((id) => window.outbox.change(id, `${id}-${b}`))), [ids, by] as const);
  const saved = await Promise.all(([[one, 'one'], [two, 'two']] as const).map(([page, by]) => page.evaluate(([all, b]) => Promise.all(all.map((id) => window.outbox.waiting(`${id}-${b}`))), [ids, by] as const)));
  ids.forEach((id, i) => expect(saved.map((s) => s[i]).filter(Boolean), id).toHaveLength(1));
  const { items, signs } = await one.evaluate(() => window.outbox.left());
  expect([...items].sort()).toEqual(ids.map((id, i) => `${id}-${saved[0]![i] ? 'one' : 'two'}`).sort());
  for (const id of ids) expect(signs[id]?.how).toBe('fixed');
  await close();
}

/** A tab on the older version writes back its own copy of an entry that another tab is changing, and with it the mark goes: the change is not kept beside it. */
export async function checkOlderTabWipesTheMark(browser: Browser, options: BrowserContextOptions) {
  const { open, close } = await phone(browser, options);
  const [older, one] = [await open(), await open()];
  await one.evaluate(() => window.outbox.waiting('o1'));
  const copy = await older.evaluate(() => window.outbox.read('o1'));
  await one.evaluate(() => window.outbox.change('o1', 'form-1'));
  await older.evaluate((c) => window.outbox.olderWrite(c), copy);
  expect(await one.evaluate(() => window.outbox.waiting('form-1'))).toBe(false);
  await one.close();
  const next = await open();
  expect(await next.evaluate(() => window.outbox.waiting('form-1'))).toBe(false);
  expect((await next.evaluate(() => window.outbox.left())).items).toEqual(['o1']);
  await close();
}
