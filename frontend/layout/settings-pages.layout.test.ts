import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';

// The settings pages on a phone (issue #1412, docs/ui-rules.md rule 64): one plain row for each setting, its name first, a line about
// it under the name and its switch at the end; no bullet, no box in a box, every target at least 48px, nothing sideways; under the
// one-row bar of every page. The page is layout/settings-pages.html.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const PAGES = ['retail', 'roles', 'setup', 'branches', 'approvals', 'two-step', 'notifications', 'sms'];
/** The pages whose settings are switches, each in a row of its own. */
const SWITCHES = ['retail', 'setup', 'approvals', 'two-step', 'notifications', 'sms'];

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
  // A control's own edge, a label pill and a notice are no box of the page.
  const control = 'input, select, textarea, button, a, [role=radiogroup], .segmented, .badge, .alert, dialog';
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

describe.each([[412, 915, 1], [360, 760, 1], [360, 760, 1.5]])('the settings pages at %i by %i, letters times %f', (width, height, font) => {
  it.each(PAGES)('%s: plain rows, no bullet and no box in a box', async (name) => {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/settings-pages.html?page=${name}&font=${font}`, page.locator('main h1, main h2'));
    await settle(page.locator('main'));
    const seen = await page.evaluate(look);
    expect(seen.nested).toEqual([]);
    expect(seen.bullets).toEqual([]);
    expect(seen.small).toEqual([]);
    expect(seen.loose).toEqual([]);
    expect(seen.onTheEdge).toEqual([]);
    expect(seen.wide).toBeLessThanOrEqual(0);
    expect(seen.bar, 'the one-row bar').toBeLessThanOrEqual(64);
    if (SWITCHES.includes(name)) expect(seen.rows.length).toBeGreaterThan(0);
    for (const row of seen.rows) expect(row, row.name).toMatchObject({ hintUnder: true, switchAfter: true });
    for (const row of seen.rows) expect(row.fromTheEnd, row.name).toBeLessThanOrEqual(2);
    await page.close();
  });
});
