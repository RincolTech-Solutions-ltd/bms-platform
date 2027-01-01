import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The settings pages on a phone (issue #1412, docs/ui-rules.md rule 64): one plain row for each setting, its name first, a line about
// it under the name and its switch at the end; no bullet, no box in a box, every target at least 48px, nothing sideways; under the
// one-row bar of every page. The page is layout/settings-pages.html. The two other SMS pages, Wording and No texts to, are no settings and are
// held to their own shape.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const PAGES = ['retail', 'roles', 'setup', 'branches', 'approvals', 'two-step', 'notifications', 'mine', 'sms', 'assistant'];
/** The pages whose settings are switches, each in a row of its own. */
const SWITCHES = ['retail', 'setup', 'approvals', 'two-step', 'notifications', 'mine', 'sms', 'assistant'];

/** What the rule forbids, by the words of the thing found, and the rows with where their name and their switch stand. */
function look() {
  const shown = (e: Element) => e.getBoundingClientRect().height > 0;
  const edged = (e: Element) => {
    const s = getComputedStyle(e);
    return shown(e) && [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth].every((w) => parseFloat(w) > 0)
      && [s.borderTopStyle, s.borderRightStyle, s.borderBottomStyle, s.borderLeftStyle].every((b) => b !== 'none');
  };
  const say = (e: Element) => `${e.tagName}.${e.className} ${(e.textContent ?? '').slice(0, 40)}`;
  const main = document.querySelector('main') as HTMLElement;
  // A control's own edge, a label pill and a notice are no box of the page. A date is one row, its edge the control's (issue #1507).
  const control = 'input, select, textarea, button, a, [role=radiogroup], .segmented, .date-field-row, .badge, .alert, dialog';
  const boxes = [...main.querySelectorAll('*')].filter((e) => !e.closest(control) && edged(e));
  return {
    nested: boxes.filter((e) => boxes.some((o) => o !== e && o.contains(e))).map(say),
    bullets: [...main.querySelectorAll('li')].filter((e) => shown(e) && getComputedStyle(e).display === 'list-item' && getComputedStyle(e).listStyleType !== 'none').map(say),
    small: [...main.querySelectorAll('button, a.btn, label.set-row, select, input:not([type=checkbox]):not([type=radio])')].filter((e) => shown(e) && e.getBoundingClientRect().height < 47.5).map(say),
    wide: document.documentElement.scrollWidth - window.innerWidth,
    bar: document.querySelector('.staff-bar')?.getBoundingClientRect().height ?? 0,
    // The heading of a group of fields stands inside its card, not on the card's edge.
    onTheEdge: [...main.querySelectorAll('fieldset > legend')].filter((e) => shown(e) && edged(e.parentElement as Element) && e.getBoundingClientRect().top - (e.parentElement as Element).getBoundingClientRect().top < 8).map(say),
    // A box to tick that stands in no row, so its name and its words could run together.
    loose: [...main.querySelectorAll('input[type=checkbox], input[type=radio]')].filter((e) => shown(e) && !e.closest('.set-row, .segmented, [role=radiogroup]')).map((e) => say(e.closest('label') ?? e)),
    rows: [...main.querySelectorAll('label.set-row')].filter(shown).map((row) => {
      const at = (e: Element | null | undefined) => e?.getBoundingClientRect();
      const [line, name, hint, box] = [at(row), at(row.querySelector('strong')), at(row.querySelector('.hint')), at(row.querySelector('input'))];
      return {
        name: row.querySelector('strong')?.textContent ?? '',
        hintUnder: !hint || !name || hint.top >= name.bottom - 1,
        switchAfter: !!box && !!name && box.left >= name.right,
        fromTheEnd: line && box ? line.right - box.right : Infinity,
      };
    }),
  };
}

/** What every page of this file holds to, and its rows. */
function plain(seen: ReturnType<typeof look>) {
  expect(seen.nested).toEqual([]);
  expect(seen.bullets).toEqual([]);
  expect(seen.small).toEqual([]);
  expect(seen.loose).toEqual([]);
  expect(seen.onTheEdge).toEqual([]);
  expect(seen.wide).toBeLessThanOrEqual(0);
  expect(seen.bar, 'the one-row bar').toBeLessThanOrEqual(64);
  for (const row of seen.rows) expect(row, row.name).toMatchObject({ hintUnder: true, switchAfter: true });
  for (const row of seen.rows) expect(row.fromTheEnd, row.name).toBeLessThanOrEqual(2);
}

describe.each([[412, 915, 1], [390, 844, 1], [360, 760, 1.5], [320, 700, 1.5]])('the settings pages at %i by %i, letters times %f', (width, height, font) => {
  const open = async (params: string) => {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/settings-pages.html?${params}&font=${font}`, page.locator('main h1'));
    await settle(page.locator('main'));
    return page;
  };

  it.each(PAGES)('%s: plain rows, no bullet and no box in a box', async (name) => {
    const page = await open(`page=${name}`);
    const seen = await page.evaluate(look);
    plain(seen);
    // Each row that opens in place is as plain once it is open (issue #1515).
    const folded = page.locator('main .fold-row > button[aria-expanded="false"]');
    if (await folded.count()) {
      while (await folded.count()) await folded.first().click();
      await settle(page.locator('main'));
      plain(await page.evaluate(look));
    }
    if (SWITCHES.includes(name)) expect(seen.rows.length).toBeGreaterThan(0);
    await page.close();
  });

  it.each([['sms', 'Switch SMS on'], ['assistant', 'Switch the assistant on']])('%s, switched off: the notice to accept is a plain row too', async (name, button) => {
    const page = await open(`page=${name}&off=1`);
    await page.getByRole('button', { name: button }).click();
    await page.getByRole('checkbox', { name: 'I have read this and accept it for my business' }).waitFor();
    await settle(page.locator('main'));
    plain(await page.evaluate(look));
    await page.close();
  });

  // Not settings: the words of the messages and the numbers that get none, under the same heading and menu.
  it('wording: the message a member gets keeps its frame, and nothing runs sideways', async () => {
    const page = await open('page=wording');
    await page.getByRole('button', { name: /^Test receipt/ }).click();
    const text = page.getByTestId('sms-preview-text');
    await text.waitFor();
    const frame = await text.evaluate((el) => { const s = getComputedStyle(el); return [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth, s.paddingLeft].map(parseFloat); });
    for (const side of frame) expect(side).toBeGreaterThan(0);
    const seen = await page.evaluate(look);
    expect(seen.nested).toHaveLength(1);
    expect(seen).toMatchObject({ small: [], loose: [], wide: 0 });
    await page.close();
  });

  it('no texts to: each number is a row, and nothing runs sideways', async () => {
    const page = await open('page=opt-outs');
    await page.getByText('+256 7** *** 001').waitFor();
    expect(await page.evaluate(look)).toMatchObject({ nested: [], small: [], loose: [], wide: 0 });
    for (const row of ['Add a number', 'Paste a list']) await page.getByRole('button', { name: new RegExp(`^${row}`) }).click();
    await settle(page.locator('main'));
    expect(await page.evaluate(look)).toMatchObject({ nested: [], small: [], loose: [], wide: 0 });
    await page.close();
  });
});

it.each([['approvals', 'rule-retail_sale_return'], ['setup', 'reports'], ['setup', 'change-reasons'], ['setup', 'your-data'], ['setup', 'plan'], ['retail', 'cap-returns'], ['retail', 'low-stock']])('a link to %s#%s lands right under the bar, its name in sight', async (name, id) => {
  const page = await browser.newPage({ viewport: { width: 360, height: 760 }, hasTouch: true, isMobile: true });
  await openLayout(page, `layout/settings-pages.html?page=${name}#${id}`, page.locator(`[id="${id}"]`));
  await expect.poll(() => page.evaluate((at) => document.activeElement?.closest(`[id="${at}"]`)?.id, id)).toBe(id);
  await settle(page.locator(`[id="${id}"]`));
  const [top, bar] = await page.evaluate((at) => [document.getElementById(at)?.getBoundingClientRect().top ?? 0, document.querySelector('.staff-bar')?.getBoundingClientRect().bottom ?? 0], id);
  expect((top ?? 0) - (bar ?? 0)).toBeGreaterThanOrEqual(0);
  expect((top ?? 0) - (bar ?? 0)).toBeLessThanOrEqual(80);
  await page.close();
});

// The same rows on a laptop and a wide screen, light and dark (issue #1515): nothing sideways, and a letter that can be read on its row.
it.each([[1366, 768, 0], [1366, 768, 1], [1920, 1080, 0], [390, 844, 1]])('set-up, my notifications and the messages at %i by %i, dark %i', async (width, height, dark) => {
  const page = await browser.newPage({ viewport: { width, height } });
  for (const name of ['setup', 'mine', 'sms', 'wording', 'opt-outs']) {
    await openLayout(page, `layout/settings-pages.html?page=${name}&dark=${dark}`, page.locator('main h1'));
    await settle(page.locator('main'));
    const seen = await page.evaluate(look);
    expect(seen, name).toMatchObject({ nested: [], bullets: [], small: [], loose: [] });
    expect(seen.wide, name).toBeLessThanOrEqual(0);
    const faint = await page.locator('main').evaluate((main) => {
      const parts = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
      const light = (c: string) => { const [r = 0, g = 0, b = 0] = parts(c).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const under = (e: Element | null): string => { for (let at = e; at; at = at.parentElement) { const c = getComputedStyle(at).backgroundColor; if (parts(c).length === 3) return c; } return 'rgb(255, 255, 255)'; };
      return [...main.querySelectorAll('.fold-row strong, .fold-row span, .list-row-title, .list-row-meta, .set-row strong, .hint')]
        .filter((e) => e.getBoundingClientRect().height > 0 && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim()))
        .filter((e) => { const [a, b] = [light(getComputedStyle(e).color), light(under(e))].sort((x, y) => y - x) as [number, number]; return (a + 0.05) / (b + 0.05) < 4.5; })
        .map((e) => (e.textContent ?? '').slice(0, 40));
    });
    expect(faint, name).toEqual([]);
  }
  await page.close();
});
