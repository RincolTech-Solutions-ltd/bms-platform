import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The card that offers notifications and the switch of the Notifications page (issue #1779) in Chromium on an iPhone 390 wide: nothing is
// cut off, and no more than the card's own padding and one gap stands round its buttons. The page is layout/turn-on-card.html.

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';
let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

async function open(address: string) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, userAgent: IPHONE, hasTouch: true, isMobile: true });
  // The installed app: the card is for it.
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
  await openLayout(page, address, page.locator('.notify-card, #push-state-words'));
  return page;
}
const shot = async (page: Awaited<ReturnType<typeof open>>, name: string) => {
  if (process.env.LAYOUT_SHOTS) await page.screenshot({ path: `${process.env.LAYOUT_SHOTS}/${name}.png` });
};

const ENDS = [
  ['asking', null],
  ['stopped', 'Notifications are on.'],
  ['busy', 'This can take up to a minute.'],
  ['on', 'Notifications are on.'],
  ['failed', 'Check your internet, then try again.'],
  ['blocked', 'Open Settings, tap Notifications, find this app, then allow them.'],
] as const;

describe.each(['light', 'dark'])('turning notifications on at 390px, %s (#1779)', (theme) => {
  it.each(ENDS)('the card: %s', async (end, words) => {
    const page = await open(`layout/turn-on-card.html?theme=${theme}&end=${end}`);
    const card = page.locator('.notify-card');
    if (end === 'stopped') {
      await page.getByRole('heading', { name: 'Notifications stopped on this device' }).waitFor();
      await settle(card);
      await shot(page, `card-${end}-${theme}`);
    } else if (words) {
      await page.getByRole('button', { name: 'Turn on' }).click();
      await page.getByText(words).waitFor();
    }
    await settle(card);
    await shot(page, `card-${end}-${theme}`);
    const got = await card.evaluate((el) => {
      const pad = (side: string) => parseFloat(getComputedStyle(el).getPropertyValue(`padding-${side}`));
      const box = el.getBoundingClientRect();
      const rows = [...el.children].map((c) => c.getBoundingClientRect()).sort((a, b) => a.top - b.top);
      const below = rows.map((r, i) => Math.round(r.top - Math.max(...rows.slice(0, i).map((p) => p.bottom), box.top + pad('top') + 1)));
      const bottom = Math.max(...rows.map((r) => r.bottom));
      return { gaps: below.slice(1), over: Math.round(box.bottom - pad('bottom') - 1 - bottom), cut: el.scrollWidth > el.clientWidth, page: document.documentElement.scrollWidth };
    });
    expect(Math.max(0, ...got.gaps), JSON.stringify(got)).toBeLessThanOrEqual(12);
    expect(got.over).toBeLessThanOrEqual(1);
    expect(got.cut).toBe(false);
    expect(got.page).toBeLessThanOrEqual(390);
    if (end === 'failed') expect(await card.getByRole('button', { name: 'Try again' }).isVisible()).toBe(true);
    await page.close();
  });

  it.each(ENDS.filter(([end]) => end !== 'stopped'))('the switch: %s', async (end, words) => {
    const page = await open(`layout/turn-on-card.html?page=1&theme=${theme}&end=${end}`);
    const toggle = page.getByRole('switch');
    await page.getByText('Off. Turn it on').waitFor();
    if (words) {
      await toggle.click({ force: true });
      await page.getByText(end === 'on' ? 'On. This device' : words).waitFor();
    }
    await settle(page.locator('main'));
    await shot(page, `page-${end}-${theme}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    if (end === 'failed') expect(await page.getByRole('button', { name: 'Try again' }).isVisible()).toBe(true);
    await page.close();
  });

  it('a device that was signed out everywhere says so in full, and one tap turns it on (#1792)', async () => {
    const page = await open(`layout/turn-on-card.html?page=1&theme=${theme}&end=stopped`);
    const words = page.getByText('signed out everywhere');
    await words.waitFor();
    await settle(page.locator('main'));
    await shot(page, `page-stopped-${theme}`);
    expect(await words.evaluate((el) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight + 1)).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.getByRole('switch').click({ force: true });
    await page.getByText('On. This device').waitFor();
    await page.close();
  });

  it.each(['stopped', 'on'])('an answer that comes late never moves the button of the page that is open: %s (#1792)', async (end) => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, userAgent: IPHONE, hasTouch: true, isMobile: true });
    await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
    const approve = page.getByRole('button', { name: 'Approve' });
    await openLayout(page, `layout/turn-on-card.html?late=1&theme=${theme}&end=${end}`, approve);
    // Measured in the app's own font: one that loads in between changes the width of the words, not the place of the button.
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await settle(page.locator('main'));
    const before = await approve.boundingBox();
    await page.evaluate(() => (window as unknown as { answer: () => void }).answer());
    await settle(page.locator('main'));
    expect(await approve.boundingBox()).toEqual(before);
    expect(await page.locator('.notify-card').count()).toBe(0);
    await page.getByRole('button', { name: 'Next page' }).click();
    await page.locator('.notify-card').waitFor();
    await settle(page.locator('main'));
    expect((await approve.boundingBox())?.y).toBeGreaterThan(before?.y ?? 0);
    await page.close();
  });

  it.each(['unsure', 'refused'])('a device that cannot be checked can be turned off: %s (#1782)', async (end) => {
    const page = await open(`layout/turn-on-card.html?page=1&theme=${theme}&end=${end}`);
    if (end === 'refused') {
      await page.getByText('Off. Turn it on').waitFor();
      await page.getByRole('switch').click({ force: true });
    }
    const off = page.getByRole('button', { name: 'Turn off on this device' });
    await off.waitFor();
    // Not known whether it is on, so no switch says Off (issue #1795).
    expect(await page.getByRole('switch').count()).toBe(0);
    await settle(page.locator('main'));
    await shot(page, `page-${end}-${theme}`);
    for (const button of [off, page.getByRole('button', { name: 'Try again' })]) expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(48);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await off.click();
    await page.getByText('Off. Turn it on').waitFor();
    await page.close();
  });
});
