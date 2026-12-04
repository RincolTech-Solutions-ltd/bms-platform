import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The admin area on the shared data picker, the real screens (issue #1008), on a phone 360 and 412 wide at the default and a large
// font size: Role as the Change roles and Invite cards draw it, New plan inside the operator console's confirm panel, and Transfer
// ownership. Each field is a 48px button inside the page, nothing scrolls sideways, and the open picker is the whole screen above
// everything else (the confirm panel never covers it), its rows 48px or more and inside the screen. The page is
// layout/admin-pickers.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const SCREENS = [
  { screen: 'role', field: /^What will this person do\?/, first: 'Administrator' },
  { screen: 'plan', field: /^New plan/, first: 'Test Plan A' },
  { screen: 'owner', field: /^Who becomes the owner/, first: 'Test Admin 1' },
] as const;

describe.each([360, 412])('the admin pickers at %ipx wide', (width) => {
  it.each(SCREENS.flatMap((s) => [1, 2].map((font) => ({ ...s, font }))))('$screen fits and opens above the page at font scale $font', async ({ screen, field, first, font }) => {
    const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/admin-pickers.html?screen=${screen}&font=${font}`, page.getByRole('button', { name: field }));
    await settle(page.locator('#root'));
    const button = await page.getByRole('button', { name: field }).boundingBox();
    expect(button?.height ?? 0, 'the field is a 48px target').toBeGreaterThanOrEqual(47.5);
    expect(button?.x ?? 0).toBeGreaterThanOrEqual(0);
    expect((button?.x ?? 0) + (button?.width ?? 0), 'the field ends inside the page').toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no sideways scroll before').toBeLessThanOrEqual(width);
    await page.getByRole('button', { name: field }).click();
    const dialog = page.getByRole('dialog').last();
    await settle(dialog);
    const box = await dialog.boundingBox();
    expect(box?.width).toBe(width);
    expect(box?.height).toBe(800);
    // Whatever stands at the middle of the screen is the picker: no panel or card above it.
    expect(await page.evaluate(() => document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('[role="dialog"]')?.getAttribute('aria-modal'))).toBe('true');
    const options = page.getByRole('option');
    expect(await options.first().textContent()).toContain(first);
    const rows = await options.evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { h: r.height, left: r.left, right: r.right }; }));
    for (const r of rows) {
      expect(r.h).toBeGreaterThanOrEqual(47.5);
      expect(r.left).toBeGreaterThanOrEqual(0);
      expect(r.right).toBeLessThanOrEqual(width + 0.5);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no sideways scroll open').toBeLessThanOrEqual(width);
    // Back closes it and the field is as it was.
    await page.getByRole('button', { name: 'Back' }).click();
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0);
    await page.close();
  });
});
