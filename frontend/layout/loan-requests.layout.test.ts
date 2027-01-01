import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The page a lender's customer opens, and the loan requests of its staff (issue #1823, FR-ORG-10 to FR-ORG-13), in a real browser on phones
// and a laptop, light and dark: nothing goes past the screen, every control is a 48px target, there is one main button, the first rows of
// the list are on the first screen of a phone. With LAYOUT_SHOTS=1 it saves the pictures in frontend/layout-shots, which is not committed.

let browser: Browser;
const SHOTS = process.env.LAYOUT_SHOTS === '1' ? resolve(process.cwd(), 'layout-shots/loan-requests') : null;

beforeAll(async () => {
  browser = await chromium.launch();
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

afterAll(async () => {
  await browser?.close();
});

/** Each page, what shows it is drawn, and how many main buttons it has. */
const PAGES: [string, string, number][] = [
  ['ask', 'text=Send', 1], ['ask-filled', 'text=A sewing machine >> nth=0', 1], ['ask-sent', 'text=will call you', 0], ['ask-closed', 'text=not open', 0], ['ask-failed', 'text=Try again', 1],
  ['staff', '.ps-line', 0], ['staff-empty', '#ask-link', 1], ['staff-off', 'text=Switch on', 1], ['staff-off-clerk', 'text=The link is off', 0], ['staff-failed', 'text=Try again', 0],
  ['one-member', 'text=Start the application', 1], ['one-new', 'text=Add as a member', 1], ['one-changed', 'text=Changed since it was first sent', 1], ['one-none-active', 'text=none of them is active', 0], ['one-taken', 'text=Open loan', 0], ['application', 'text=asked online', 1], ['member-new', '#mf-phone', 1],
];
const READY: Record<string, string> = { ask: 'form', 'ask-filled': 'form' };

async function open(which: string, ready: string, width: number, height: number, dark: number, font = 1): Promise<Page> {
  const phone = width < 600;
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: SHOTS ? 2 : 1, hasTouch: phone, isMobile: phone });
  await openLayout(page, `layout/loan-requests.html?page=${which}&dark=${dark}&font=${font}`, page.locator(READY[which] ?? ready).first());
  await settle(page.locator('main'));
  return page;
}

const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
  await page.screenshot({ path: `${SHOTS}/${name}-whole.png`, fullPage: true });
};

const measure = (page: Page) => page.evaluate(() => {
  const main = document.querySelector('main') as HTMLElement;
  const shown = (e: Element) => e.getBoundingClientRect().height > 0 && !e.closest('.visually-hidden');
  const say = (e: Element) => `${e.tagName}.${e.className} ${(e.textContent ?? '').slice(0, 40)}`;
  return {
    headings: [...main.querySelectorAll('h1')].filter(shown).length,
    mains: [...main.querySelectorAll('.btn-primary, .rt-primary')].filter(shown).length,
    small: [...main.querySelectorAll('a, button, select, input:not([type=checkbox]):not([type=radio])')].filter((e) => shown(e) && !e.closest('p') && e.getBoundingClientRect().height < 47.5).map(say),
    out: [...main.querySelectorAll('*')].filter((e) => shown(e) && e.getBoundingClientRect().right > window.innerWidth + 1).map(say),
    wide: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
  };
});

describe.each([[320, 700, 0, 1.5], [320, 700, 1, 1.5], [360, 740, 0, 1], [360, 740, 1, 1], [412, 915, 0, 1], [412, 915, 1, 1], [1366, 768, 0, 1], [1366, 768, 1, 1]])('loan requests at %i by %i, dark %i, letters times %f (#1823)', (width, height, dark, font) => {
  it.each(PAGES)('%s', async (which, ready, mains) => {
    const page = await open(which, ready, width, height, dark, font);
    await shot(page, `${which}-${width}-${font === 1 ? '' : 'big-'}${dark ? 'dark' : 'light'}`);
    expect(await measure(page)).toEqual({ headings: 1, mains, small: [], out: [], wide: 0 });
    await page.close();
  });
});

describe.each([[0, 'light'], [1, 'dark']] as const)('what a press changes on a phone, dark %i (#1823)', (dark, theme) => {
  it('marks every empty answer and stands at the first', async () => {
    const page = await open('ask', 'form', 412, 915, dark);
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByText('Type your name.').waitFor();
    await settle(page.locator('main'));
    await shot(page, `ask-errors-412-${theme}`);
    expect(await page.locator('main .field-error').count()).toBe(5);
    expect(await measure(page)).toEqual({ headings: 1, mains: 1, small: [], out: [], wide: 0 });
    await page.close();
  });

  it('keeps the answers when the connection drops', async () => {
    const page = await open('ask-filled', 'form', 412, 915, dark);
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByText(/was not sent/).waitFor();
    await settle(page.locator('main'));
    await shot(page, `ask-dropped-412-${theme}`);
    expect(await page.getByLabel(/Your phone number/).inputValue()).toBe('0700 000 001');
    await page.close();
  });

  it('opens the link, the refusal and the blocked numbers in place', async () => {
    const list = await open('staff', '.ps-line', 412, 915, dark);
    await list.getByRole('button', { name: 'Your link is on' }).click();
    await list.locator('#ask-link').waitFor();
    await settle(list.locator('main'));
    await shot(list, `staff-link-412-${theme}`);
    expect(await measure(list)).toEqual({ headings: 1, mains: 1, small: [], out: [], wide: 0 });
    await list.getByRole('radio', { name: 'Refused' }).click();
    await list.getByText('Blocked numbers').waitFor();
    await settle(list.locator('main'));
    await shot(list, `staff-refused-412-${theme}`);
    await list.close();
    const one = await open('refuse', 'text=Add as a member', 412, 915, dark);
    await one.getByRole('button', { name: 'Refuse' }).click();
    await one.getByText('Refuse this request?').waitFor();
    await settle(one.locator('main'));
    await shot(one, `refuse-412-${theme}`);
    expect(await measure(one)).toEqual({ headings: 1, mains: 0, small: [], out: [], wide: 0 });
    await one.close();
  });
});

it('shows seven requests on the first screen of a phone, over the tabs', async () => {
  const page = await open('staff', '.ps-line', 412, 915, 0);
  const whole = await page.evaluate(() => {
    const tabs = document.querySelector('nav.tab-bar, .tab-bar')?.getBoundingClientRect().top ?? window.innerHeight;
    return [...document.querySelectorAll('.ps-line')].filter((r) => r.getBoundingClientRect().bottom <= tabs + 0.5).length;
  });
  expect(whole).toBeGreaterThanOrEqual(7);
  await page.close();
});
