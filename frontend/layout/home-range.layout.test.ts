import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkHome } from './home-range-checks';

// The shop Home's range picker on a phone (issue #988), in Chromium at 360, 390 and 412 wide: Choose days opens the one days
// sheet, From above To, each the full width, 48px tall, 8px apart, an empty To clear of From, nothing past the screen. The page
// is layout/home-range.html; home-range.webkit.layout.test.ts runs the same checks in WebKit (opt in, as CI does).

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

describe.each([360, 390, 412])('the Home range picker at %ipx (#988)', (width) => {
  it('opens Choose days in the shared sheet with From above To, an empty To clear of From', async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true });
    await checkHome(page, width);
    // With the native look dropped, a desktop Chromium still draws its calendar button in the field and can open its picker
    // (issue #988 review): the field stays a date field, not a plain box.
    const field = page.locator('.sheet-body input[type="date"]').first();
    const native = await field.evaluate((el) => ({
      indicator: getComputedStyle(el, '::-webkit-calendar-picker-indicator').display,
      picker: typeof (el as HTMLInputElement).showPicker,
    }));
    expect(native.indicator, 'the calendar button').toBe('block');
    expect(native.picker, 'the native picker').toBe('function');
    await page.close();
  });
});
