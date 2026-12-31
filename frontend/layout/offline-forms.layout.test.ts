import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// The daily forms kept on the phone (issue #812), in Chromium on a phone 412 wide (layout/offline-forms.html):
// 1. The offline note, the Saved on this phone panel and the sync sheet with a refused and a waiting entry fit the phone, nothing
//    scrolls sideways, and Fix, Send again, Discard and Record another are at least 48px high (docs/ui-rules.md rule 12).
// 2. The time to save on a cheap phone on 3G: the CPU slowed four times and the network throttled to the DevTools 3G and Slow 3G
//    profiles, the expense posted through the real API client to a local server. On 3G the server's answer comes in under 3
//    seconds; the Slow 3G time is printed and reported. A server that does not answer within the 8 seconds a sale waits leaves
//    the entry on the phone, sent later under the same key.

let browser: Browser;
let api: Server;
let apiBase = '';
/** How long the local server takes to answer, as the test sets it. */
let serverMs = 50;
const posts: string[] = [];

beforeAll(async () => {
  browser = await chromium.launch();
  api = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      posts.push(`${req.method} ${req.url} ${req.headers['idempotency-key'] ?? ''}`);
      setTimeout(() => {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'e-812', branch_id: 'b1', business_date: '2026-11-03', category_name: 'Transport', item_name: 'Fuel', amount_minor: 20000 }));
      }, serverMs);
    });
  });
  await new Promise<void>((done) => api.listen(0, '127.0.0.1', done));
  apiBase = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await browser?.close();
  await new Promise((done) => api?.close(done));
});

const WIDTH = 412;

async function phone(): Promise<Page> {
  return browser.newPage({ viewport: { width: WIDTH, height: 915 }, hasTouch: true, isMobile: true });
}

async function fitsAndTall(page: Page, name: string | RegExp) {
  const box = await page.getByRole('button', { name }).first().boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= WIDTH, String(name)).toBe(true);
  expect(box!.height, String(name)).toBeGreaterThanOrEqual(47.5);
}

describe('a waiting entry in the sync sheet (#1741)', () => {
  it.each([360, 390])('has its own Fix and Discard, 48px high and inside a phone %ipx wide, light and dark', async (width) => {
    for (const theme of ['light', 'dark']) {
      const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true });
      await openLayout(page, 'layout/offline-forms.html?mode=sheet', page.getByTestId('sync-dot'));
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      await page.getByTestId('sync-dot').click();
      const row = page.getByRole('listitem').filter({ hasText: 'Cleaning, Soap' });
      await row.getByText('Waiting to be sent').waitFor();
      const inside = async (name: string) => {
        const box = await row.getByRole('button', { name, exact: true }).boundingBox();
        expect(box && box.x >= 0 && box.x + box.width <= width && box.height >= 47.5, `${name} ${theme} ${JSON.stringify(box)}`).toBe(true);
      };
      for (const name of ['Fix', 'Discard']) await inside(name);
      await row.getByRole('button', { name: 'Discard', exact: true }).click();
      await row.getByText('It was not sent yet, so it is not recorded.').waitFor();
      expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/waiting-entry-${width}-${theme}.png` });
      await page.close();
    }
  });
});

describe('an entry that is being changed (review of #1806)', () => {
  const at = async (width: number, theme: string, query: string, ready: (page: Page) => ReturnType<Page['getByTestId']>) => {
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/offline-forms.html?mode=${query}`, ready(page));
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    return page;
  };
  const shot = async (page: Page, name: string) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); };
  const fits = async (page: Page, name: string, width: number, root: Page | ReturnType<Page['locator']> = page) => {
    const box = await root.getByRole('button', { name, exact: true }).first().boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= width && box.height >= 47.5, `${name} ${width} ${JSON.stringify(box)}`).toBe(true);
  };

  it.each([360, 390].flatMap((w) => [[w, 'light'], [w, 'dark']] as const))('in the list and in its form at %ipx, %s', async (width, theme) => {
    const list = await at(width, theme, 'sheet&changing', (p) => p.getByTestId('sync-dot'));
    await list.getByTestId('sync-dot').click();
    const row = list.getByRole('listitem').filter({ hasText: 'Cleaning, Soap' });
    await row.getByText('You are changing this entry. It is not sent until you save the change.').waitFor();
    for (const name of ['Fix', 'Send as it was', 'Discard']) await fits(list, name, width, row);
    const tops = await row.getByRole('button').evaluateAll((all) => all.map((b) => Math.round(b.getBoundingClientRect().top)));
    expect(new Set(tops).size, 'on one line').toBe(1);
    expect(await list.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await shot(list, `list-${width}-${theme}`);
    await row.scrollIntoViewIfNeeded();
    await list.getByRole('button', { name: 'Close' }).scrollIntoViewIfNeeded();
    await shot(list, `list-end-${width}-${theme}`);
    await list.close();

    const form = await at(width, theme, 'offline', (p) => p.getByTestId('offline-form-note'));
    await form.getByRole('button', { name: 'Save expense' }).click();
    await form.getByTestId('kept-on-phone').waitFor();
    for (const name of ['Fix', 'Discard', 'Record another']) await fits(form, name, width);
    await shot(form, `kept-${width}-${theme}`);
    await form.getByRole('button', { name: 'Fix', exact: true }).click();
    await form.getByTestId('being-changed').waitFor();
    await fits(form, 'Send as it was', width);
    expect(await form.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await shot(form, `changing-${width}-${theme}`);
    await form.close();
  });

  it.each([360, 390, 412].flatMap((w) => [[w, 'light'], [w, 'dark']] as const))('Fix and Discard stand clear of Done at %ipx, %s, and Fix is as wide as a button (issue #1815)', async (width, theme) => {
    const page = await at(width, theme, 'offline&done', (p) => p.getByTestId('offline-form-note'));
    await page.getByRole('button', { name: 'Save expense' }).click();
    await page.getByTestId('kept-on-phone').waitFor();
    const box = async (name: string) => (await page.getByRole('button', { name, exact: true }).boundingBox())!;
    const [fix, discard, done, another] = [await box('Fix'), await box('Discard'), await box('Done'), await box('Record another')];
    const under = (upper: typeof fix, lower: typeof fix) => Math.round(lower.y - upper.y - upper.height);
    expect(under(fix, done), 'above Done').toBe(under(done, another));
    expect(under(discard, done), 'above Done').toBe(under(done, another));
    expect(fix.width, 'Fix').toBeGreaterThanOrEqual(72);
    await shot(page, `kept-done-${width}-${theme}`);
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await page.getByText('Discarded. It is not sent.').waitFor();
    await shot(page, `discarded-${width}-${theme}`);
    await page.close();
  });

  it.each([360, 412].flatMap((w) => [[w, 'light'], [w, 'dark']] as const))('what the entry and its form say of the shop, the day and the suggestion fits at %ipx, %s (issue #1815)', async (width, theme) => {
    const fitsWide = async (page: Page, words: string) => {
      const box = await page.getByText(words).boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= width, words).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    };
    const list = await at(width, theme, 'sheet&elsewhere', (p) => p.getByTestId('sync-dot'));
    await list.getByTestId('sync-dot').click();
    const row = list.getByRole('listitem').filter({ hasText: 'Cleaning, Soap' });
    await row.getByRole('button', { name: 'Fix', exact: true }).click();
    await fitsWide(list, 'This entry is of Test Shop A, and the shop cannot be switched now');
    await shot(list, `other-shop-${width}-${theme}`);
    await list.close();
    const gone = await at(width, theme, 'sheet&elsewhere&gone', (p) => p.getByTestId('sync-dot'));
    await gone.getByTestId('sync-dot').click();
    await gone.getByRole('listitem').filter({ hasText: 'Cleaning, Soap' }).getByRole('button', { name: 'Fix', exact: true }).click();
    await fitsWide(gone, 'Test Shop A is not one of your shops now');
    await shot(gone, `gone-owner-${width}-${theme}`);
    await gone.close();
    for (const [name, query, words] of [['one-day', 'payment&staff', 'It must be sent today'], ['too-old', 'payment&staff&old', 'Send as it was would be refused']] as const) {
      const late = await at(width, theme, query, (p) => p.getByTestId('being-changed'));
      await fitsWide(late, words);
      await shot(late, `${name}-${width}-${theme}`);
      await late.close();
    }
    const payment = await at(width, theme, 'payment', (p) => p.getByTestId('being-changed'));
    await fitsWide(payment, 'If you save the change, the payment is dated today.');
    await shot(payment, `new-day-${width}-${theme}`);
    await payment.close();
    const savings = await at(width, theme, 'savings', (p) => p.getByTestId('first-suggestion'));
    await fitsWide(savings, 'The suggestion was UGX 4,000 when you first saved this.');
    await savings.getByTestId('first-suggestion').scrollIntoViewIfNeeded();
    await shot(savings, `savings-${width}-${theme}`);
    await savings.close();
  });

  it.each([412, 360, 320].flatMap((w) => (['light', 'dark'] as const).flatMap((t) => [[w, t, 1], [w, t, 1.5]] as const)))('a payment that has no form is named with Discard, and its note and its row fit, at %ipx, %s, text %s (issue #1829)', async (width, theme, font) => {
    const inside = async (page: Page, root: ReturnType<Page['locator']>, names: string[]) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      for (const name of names) await fits(page, name, width, root);
      const wide = await root.evaluate((el) => [el, ...el.querySelectorAll('*')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline').map((e) => e.outerHTML.slice(0, 80)));
      expect(wide).toEqual([]);
    };
    const name = (what: string) => `${what}-${width}-${theme}-${font}`;
    for (const [what, query, words] of [
      ['closed', '', 'This sale owes nothing more.'], ['covered', '&covered', 'Another payment that waits on this phone covers what this sale owes.'], ['marked', '&marked', 'Tap Fix in the list of what waits to go on.'],
    ] as const) {
      const page = await at(width, theme, `closed${query}&font=${font}`, (p) => p.getByTestId('payment-not-saved'));
      const line = page.getByTestId('payment-not-saved');
      await line.getByText(words).waitFor();
      await inside(page, line, ['Discard']);
      await shot(page, name(what));
      await line.getByRole('button', { name: 'Discard' }).click();
      await line.getByText('Discard this payment?').waitFor();
      await inside(page, line, ['Discard it', 'Keep it']);
      await shot(page, name(`${what}-asked`));
      if (what === 'marked') {
        await page.getByTestId('sync-dot').click();
        const row = page.getByRole('listitem').filter({ hasText: 'Not recorded' });
        await inside(page, row, ['Fix', 'Leave as it was', 'Discard']);
        const tops = await row.getByRole('button').evaluateAll((all) => all.map((b) => Math.round(b.getBoundingClientRect().top)));
        if (font === 1 && width >= 360) expect(new Set(tops).size, 'on one line').toBe(1);
        await row.scrollIntoViewIfNeeded();
        await shot(page, name('row'));
      }
      await page.close();
    }
    const form = await at(width, theme, `payment&refused&font=${font}`, (p) => p.getByTestId('being-changed'));
    await inside(form, form.getByTestId('being-changed'), ['Leave as it was']);
    await shot(form, name('refused-form'));
    await form.close();
  });

  it('the rows of the open list stay where they are while the entries go', async () => {
    const page = await at(390, 'light', 'sheet&changing', (p) => p.getByTestId('sync-dot'));
    const answers: (() => void)[] = [];
    await page.route('**/api/v1/retail/expenses', async (route) => {
      await new Promise<void>((done) => answers.push(done));
      await route.fulfill({ status: 201, contentType: 'application/json', body: '{"id":"e-1"}' });
    });
    await page.getByTestId('sync-dot').click();
    const rows = page.getByRole('list', { name: 'Waiting to sync' }).getByRole('listitem');
    await rows.nth(3).waitFor();
    // From the top of the list, so its own scrolling does not count.
    const places = () => rows.evaluateAll((all) => all.map((r) => [Math.round(r.getBoundingClientRect().top - all[0]!.getBoundingClientRect().top), Math.round(r.getBoundingClientRect().height), r.querySelector('strong')?.textContent]));
    const before = await places();
    await page.getByRole('button', { name: 'Sync now' }).click();
    for (const n of [0, 1]) {
      await expect.poll(() => answers.length).toBe(n + 1);
      await rows.nth(n + 2).getByText('It cannot be changed while it is being sent.').waitFor();
      expect(await places(), `while ${n} goes`).toEqual(before);
      answers[n]!();
    }
    await rows.nth(3).getByText('Sent. It is recorded.').waitFor();
    expect(await places(), 'after').toEqual(before);
    await page.close();
  });
});

describe('the daily forms kept on the phone at 412px (#812)', () => {
  it('fits the offline note and Saved on this phone', async () => {
    const page = await phone();
    await openLayout(page, 'layout/offline-forms.html?mode=offline', page.getByTestId('offline-form-note'));
    const note = await page.getByTestId('offline-form-note').boundingBox();
    expect(note && note.x >= 0 && note.x + note.width <= WIDTH).toBe(true);
    // Issue #1041: offline the Expenses date box stays, so a chosen day travels with the entry; it fits the phone.
    const date = await page.locator('#expense-date').boundingBox();
    expect(date && date.x >= 0 && date.x + date.width <= WIDTH && date.height >= 48).toBe(true);
    await page.getByRole('button', { name: 'Save expense' }).click();
    await page.getByTestId('kept-on-phone').waitFor();
    expect(await page.getByTestId('kept-on-phone').textContent()).toContain('Waiting to be sent');
    await fitsAndTall(page, 'Record another');
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    await page.close();
  });

  it('fits the sync sheet with a refused entry and its Fix, Send again and Discard', async () => {
    const page = await phone();
    await openLayout(page, 'layout/offline-forms.html?mode=sheet', page.getByTestId('sync-dot'));
    await page.getByTestId('sync-dot').click();
    await page.getByText('Not recorded: This item is switched off. Choose another one.').waitFor();
    for (const name of ['Fix', 'Send again', 'Discard', 'Sync now', 'Close']) await fitsAndTall(page, name);
    expect(await page.getByText('Waiting to be sent').count()).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(WIDTH);
    await page.close();
  });
});

/** DevTools' network profiles, in bytes per second and milliseconds of latency. */
const PROFILES = {
  '3G': { latency: 562.5, downloadThroughput: (1.6 * 1024 * 1024 * 0.9) / 8, uploadThroughput: (750 * 1024 * 0.9) / 8 },
  'Slow 3G': { latency: 2000, downloadThroughput: (500 * 1024 * 0.8) / 8, uploadThroughput: (500 * 1024 * 0.8) / 8 },
};

/** Opens the online form on a throttled cheap phone and returns how long Save expense took to say it was saved, in ms. */
async function timeToSave(profile: keyof typeof PROFILES, server: number): Promise<{ ms: number; kept: boolean }> {
  serverMs = server;
  const page = await phone();
  await openLayout(page, 'layout/offline-forms.html?mode=online', page.getByRole('button', { name: 'Save expense' }));
  // Every API call goes on to the local server through the browser's network, so the throttling applies to it.
  await page.route('**/api/**', (route) => route.continue({ url: `${apiBase}${new URL(route.request().url()).pathname}` }));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, ...PROFILES[profile] });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const start = Date.now();
  await page.getByRole('button', { name: 'Save expense' }).click();
  const done = await Promise.race([
    page.getByTestId('saved-online').waitFor({ timeout: 15000 }).then(() => false),
    page.getByTestId('kept-on-phone').waitFor({ timeout: 15000 }).then(() => true),
  ]);
  const ms = Date.now() - start;
  console.log(`time to save an expense, ${profile}, server ${server} ms, CPU 4x slower: ${ms} ms${done ? ' (kept on the phone)' : ''}`);
  await page.close();
  return { ms, kept: done };
}

describe('the time to save on a cheap phone on 3G (#812)', () => {
  it('saves an expense on 3G in under 3 seconds, answered by the server', async () => {
    const { ms, kept } = await timeToSave('3G', 50);
    expect(kept).toBe(false);
    expect(ms).toBeLessThan(3000);
  });

  // Reported, as the lead decided on the review of #839: Slow 3G's 2 second latency alone takes most of it.
  it('saves an expense on Slow 3G, answered by the server, and reports the time', async () => {
    const { ms, kept } = await timeToSave('Slow 3G', 50);
    expect(kept).toBe(false);
    expect(ms).toBeLessThan(8000);
  });

  it('keeps the entry on the phone under the same key when the server does not answer within the 8 seconds a sale waits', async () => {
    posts.length = 0;
    const { ms, kept } = await timeToSave('3G', 9000);
    expect(kept).toBe(true);
    expect(ms).toBeLessThan(10000);
    // The late request and the outbox's send carry the one key, so the server records one expense (RetailOfflineEntriesIT).
    const keys = new Set(posts.filter((p) => p.startsWith('POST /api/v1/retail/expenses')).map((p) => p.split(' ')[2]));
    expect([...keys]).toEqual(['00000000-0000-4000-8000-000000000812']);
  });
});
