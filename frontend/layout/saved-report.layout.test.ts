import { chromium, type Browser, type Locator } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The saved report line (issue #976, ADR-133) in Chromium on phones 360, 390 and 412 wide: Daily profit opened offline shows
// "Saved at <date and time>, you are offline" as one tinted line with the info icon, inside the phone, with no coloured edge
// stripe, at least 8px clear of the period buttons, which stay 48px tall; with nothing saved the page says so in the same line.
// The page is layout/saved-report.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

async function checkLine(line: Locator, width: number) {
  const box = (await line.boundingBox())!;
  expect(box.x, 'left edge').toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, 'right edge').toBeLessThanOrEqual(width);
  const look = await line.evaluate((el) => {
    const s = getComputedStyle(el);
    const icon = el.querySelector('svg');
    const text = el.querySelector('span')!;
    return {
      background: s.backgroundColor,
      edges: [s.borderLeftWidth, s.borderRightWidth, s.borderTopWidth, s.borderBottomWidth],
      icon: icon ? icon.getBoundingClientRect().width : 0,
      textFits: text.scrollWidth <= text.clientWidth + 1,
    };
  });
  // A tint, never transparent, and no stripe on any edge (docs/ui-rules.md rule 1).
  expect(look.background).not.toBe('rgba(0, 0, 0, 0)');
  expect(look.edges).toEqual(['0px', '0px', '0px', '0px']);
  expect(look.icon, 'info icon').toBeGreaterThan(0);
  expect(look.textFits, 'text wraps inside the line').toBe(true);
  return box;
}

describe.each([360, 390, 412])('the saved report line at %ipx (#976)', (width) => {
  it('shows when the report was saved, inside the phone, 8px clear of 48px buttons', async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: true, isMobile: true });
    const line = page.getByTestId('saved-report');
    await openLayout(page, 'layout/saved-report.html?mode=saved', line);
    await settle(line);
    expect(await line.textContent()).toMatch(/^Saved at \d{1,2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}, you are offline\./);
    const box = await checkLine(line, width);
    for (const name of ['Today', 'This week', 'This month', 'Custom']) {
      const button = (await page.getByRole('radio', { name }).or(page.getByRole('button', { name })).first().boundingBox())!;
      expect(button.height, name).toBeGreaterThanOrEqual(48);
      expect(button.x + button.width, name).toBeLessThanOrEqual(width);
      // docs/ui-rules.md rule 12: 8px between the line and the first target under it.
      expect(button.y - (box.y + box.height), `${name} gap`).toBeGreaterThanOrEqual(8);
    }
    expect(await page.getByText('Profit for the period').count()).toBeGreaterThan(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });

  it('back online, says the copy is being brought up to date until the server answers', async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: true, isMobile: true });
    const line = page.getByTestId('saved-report');
    await openLayout(page, 'layout/saved-report.html?mode=online', line);
    await settle(line);
    expect(await line.textContent()).toMatch(/^Saved at \d{1,2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}\. Getting the latest figures\.$/);
    await checkLine(line, width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });

  it('says plainly that nothing is saved, in the same line', async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: true, isMobile: true });
    const line = page.getByTestId('nothing-saved');
    await openLayout(page, 'layout/saved-report.html?mode=none', line);
    await settle(line);
    expect(await line.textContent()).toContain('not saved on this phone yet');
    await checkLine(line, width);
    expect(await page.getByTestId('saved-report').count()).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    await page.close();
  });
});
