import type { Browser, BrowserType } from 'playwright';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// Two quick presses on Disburse in a real browser (issue #1506, ADR-229 point 8). The button that pays the loan out comes up exactly
// where Disburse was, so the second of two presses lands on it, and must send nothing: with a finger, a mouse, Enter and Space, in
// Chromium and in the engine of an iPhone. A press after the wait pays out once. barWait=1 keeps the app's own wait, which the other
// layout pages switch off (global-setup.ts). Every name and amount is invented.

const PAY = 'Disburse UGX 38,805,600';

export function barWaitChecks(engine: BrowserType) {
  let browser: Browser;
  beforeAll(async () => { browser = await engine.launch(); });
  afterAll(async () => { await browser?.close(); });

  it.each([
    ['a finger', 0], ['a finger', 150], ['a mouse', 0], ['a mouse', 150], ['Enter', 0], ['Enter', 150], ['Space', 0], ['Space', 150],
  ] as const)('%s, twice, %i ms apart: nothing is paid out, and one press after the wait pays out once', async (how, ms) => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const sent: string[] = [];
    await page.route('**/api/**', (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      sent.push(new URL(route.request().url()).pathname);
      // Never answered, so the page stands still.
      return undefined;
    });
    const first = page.locator('.action-bar').getByRole('button', { name: 'Disburse', exact: true });
    await openLayout(page, 'layout/loan-pages.html?page=pay-out&barWait=1', first);
    await settle(page.locator('body'));
    const box = await first.boundingBox();
    if (!box) throw new Error('Disburse is not on the screen');
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    const key = how === 'Enter' ? 'Enter' : 'Space';
    if (how === 'Enter' || how === 'Space') await first.focus();
    const press = async () => {
      if (how === 'a finger') await page.touchscreen.tap(x, y);
      else if (how === 'a mouse') await page.mouse.click(x, y);
      else {
        // The second key goes to the button that came up, as when the focus is moved there.
        const now = page.locator('.action-bar button').last();
        await now.focus();
        await page.keyboard.press(key);
      }
    };
    await press();
    if (ms > 0) await page.waitForTimeout(ms);
    await press();
    const pay = page.locator('.action-bar').getByRole('button', { name: PAY });
    await pay.waitFor();
    await page.waitForTimeout(700);
    expect(sent).toEqual([]);
    await pay.click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toMatch(/\/loans\/l1\/disbursements$/);
    await page.close();
  });
}
