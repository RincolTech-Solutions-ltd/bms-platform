import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout, settle } from './open';
import { measure, scrollTo } from './stock-list-checks';

// A lender's lists and tabs on a phone (issue #1404, FR-UXN-22, ADR-219), under the shared list header of ADR-216: at least 7 rows
// on the first screen (LEAST_AT_360 names the lists with fewer on the smallest phone), at most 100px fixed after a scroll with the branch still named, the days late on the row, no amount over two
// lines, and five tabs of 48px that fit at 360px. Then How my lending is doing (issue #1418).

let browser: Browser;
/** LAYOUT_SHOTS=1 keeps a picture of each first screen, for the reviewer; never committed. */
const SHOTS = process.env.LAYOUT_SHOTS ? 'layout-shots' : null;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

/** Whole rows on the first screen of 360 by 760, where it is not 7. */
const LEAST_AT_360: Record<string, number> = { loans: 5, members: 6, collateral: 5 };

async function open(page: string, width: number, height: number): Promise<Page> {
  const p = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
  await openLayout(p, `layout/lender-lists.html?page=${page}`, page === 'performance' ? p.locator('.lp-made .iv-bar') : ['home', 'shop'].includes(page) ? p.locator('main section, main .card') : p.locator('.ps-line'));
  await settle(p.locator('body'));
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/${page}-${width}.png` });
  return p;
}

describe.each([
  [412, 915],
  [360, 760],
])('at %i by %i', (width, height) => {
  it.each(['loans', 'members', 'savings', 'investments', 'collateral'])('%s shows its rows at once, and names its branch after a scroll', async (page) => {
    const p = await open(page, width, height);
    const first = await measure(p);
    expect(first.sideways, first.past).toBeLessThanOrEqual(0);
    // The page's name stands over the list since issue #1505. On the smallest phone the bar of the
    // main button takes a row or two (issue #1506): Savings and Investments have none, and a pledge or a long name is a taller row.
    expect(first.items, `whole rows, heights ${first.heights.join(' ')}, under ${first.fixed}px`).toBeGreaterThanOrEqual(width === 360 ? LEAST_AT_360[page] ?? 7 : 7);
    // What the bar of the main button costs (issue #1506): it is no taller than its button and 8px on each side of it, and the rows
    // it takes are the ones that stood between its top and the tabs.
    const cost = await p.evaluate(() => {
      const top = (e: Element | null) => e?.getBoundingClientRect().top ?? 0;
      const height = (e: Element | null) => e?.getBoundingClientRect().height ?? 0;
      const rows = [...document.querySelectorAll('.ps-line')].map((r) => r.getBoundingClientRect()).filter((r) => r.height > 0);
      const tabs = top(document.querySelector('.tab-bar'));
      const bar = document.querySelector('main .action-bar');
      return {
        bar: height(bar), button: height(bar?.querySelector('.rt-primary') ?? null), tabBar: height(document.querySelector('.tab-bar')), tabs,
        barTop: bar ? top(bar) : tabs, firstRow: rows[0]?.top ?? 0, heights: rows.slice(0, 9).map((r) => Math.round(r.height)), overTabs: rows.filter((r) => r.bottom <= tabs + 1).length,
        ends: rows.slice(0, 9).map((r) => Math.round(r.bottom)), room: parseFloat(getComputedStyle(document.querySelector('.app-shell') as Element).paddingBottom),
      };
    });
    console.info(`${page} at ${width}, the bar: ${JSON.stringify(cost)}`);
    expect(cost.bar, 'the bar is its button and 8px over and under it').toBeLessThanOrEqual(cost.button === 0 ? 0 : cost.button + 18);
    const broken = await p.locator('.ll-amount').evaluateAll((all) => all.filter((a) => a.getClientRects().length > 1).map((a) => a.textContent));
    expect(broken, 'amounts over two lines').toEqual([]);
    await scrollTo(p, 1200);
    const small = await measure(p);
    console.info(`${page} at ${width}: ${first.items} rows open under ${Math.round(first.fixed)}px, ${small.items} scrolled under ${Math.round(small.fixed)}px`);
    expect(small.fixed).toBeLessThanOrEqual(100);
    expect(small.where).toMatchObject({ text: 'All branches', shown: true });
    if (SHOTS) await p.screenshot({ path: `${SHOTS}/${page}-scrolled-${width}.png` });
    await p.close();
  });

  it('says the days late on the row, and what the total covers over the first one', async () => {
    const p = await open('loans', width, height);
    expect(await p.locator('.ps-line').first().textContent()).toContain('132 days');
    const total = p.getByTestId('still-to-collect');
    expect(await total.textContent()).toBe('All branches, as of todayUGX 388,056,000 still to pay on 240 loans. UGX 111,744,000 is late on 12');
    await p.close();
  });

  it('has five tabs, each 48px or more, on one line inside the screen', async () => {
    const p = await open('loans', width, height);
    const tabs = await p.locator('.tab-bar .tab').evaluateAll((all) => all.map((t) => {
      const r = t.getBoundingClientRect();
      const label = t.querySelector('.tab-label') as HTMLElement;
      return { name: label.textContent, left: r.left, right: r.right, width: r.width, height: r.height, cut: label.scrollWidth > label.clientWidth + 1 };
    }));
    expect(tabs.map((t) => t.name)).toEqual(['Home', 'Loans', 'Members', 'Savings', 'More']);
    for (const t of tabs) {
      expect(Math.min(t.width, t.height), t.name ?? '').toBeGreaterThanOrEqual(48);
      expect(t.left).toBeGreaterThanOrEqual(0);
      expect(t.right).toBeLessThanOrEqual(width);
      expect(t.cut, t.name ?? '').toBe(false);
    }
    await p.close();
  });

  it.each(['home', 'shop'])('%s starts with what is on it, right under one row that names the branch whole, once (issue #1442)', async (page) => {
    const p = await open(page, width, height);
    const at = await p.evaluate(() => {
      const name = document.querySelector('.top-title-name') as HTMLElement;
      const first = [...document.querySelectorAll('main > *')].find((e) => !e.matches('.visually-hidden') && e.getBoundingClientRect().height > 1);
      return { bar: document.querySelector('.staff-bar')?.getBoundingClientRect().bottom ?? 0, first: first?.getBoundingClientRect().top ?? 9999, cut: name.scrollWidth > name.clientWidth + 1 };
    });
    console.info(`${page} at ${width}: the first thing starts ${Math.round(at.first)}px down`);
    expect(at.bar).toBeLessThanOrEqual(64);
    expect(at.first - at.bar).toBeGreaterThanOrEqual(8);
    expect(at.first).toBeLessThanOrEqual(100);
    if (width >= 412) expect(at.cut, 'the branch is cut').toBe(false);
    await p.close();
  });

  it('How my lending is doing keeps what was opened in view, down and back, and draws in the chart blue', async () => {
    const p = await open('performance', width, height);
    const blue = await p.evaluate(() => {
      const probe = document.createElement('i');
      probe.style.color = 'var(--viz-1-value)';
      document.body.append(probe);
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return colour;
    });
    expect(await p.locator('.lp-made .iv-bar').first().evaluate((b) => getComputedStyle(b).fill)).toBe(blue);
    // What was opened: the trail that names it, whole under the bar that stays, with its chart beginning on the same screen.
    const opened = async (what: string) => {
      await p.waitForTimeout(300);
      const at = await p.evaluate(() => ({
        bar: document.querySelector('.staff-bar')?.getBoundingClientRect().bottom ?? 0,
        trail: document.querySelector('.rt-trail-line')?.getBoundingClientRect().top ?? -9999,
        chart: document.querySelector('.lp-made .iv-chart')?.getBoundingClientRect().top ?? 9999,
      }));
      expect(at.trail, `${what}: the trail under the bar`).toBeGreaterThanOrEqual(at.bar);
      expect(at.chart, `${what}: the chart on the screen`).toBeLessThan(height * 0.6);
    };
    await p.getByRole('list', { name: 'Each year' }).getByRole('button', { name: /^2026/ }).click();
    await p.getByRole('list', { name: 'Each month' }).waitFor();
    await opened('a year');
    await p.getByRole('list', { name: 'Each month' }).getByRole('button', { name: /^June 2026/ }).click();
    await p.getByRole('list', { name: 'Each week' }).waitFor();
    await opened('a month');
    if (SHOTS) await p.screenshot({ path: `${SHOTS}/performance-month-${width}.png` });
    // Back shows the year again, at its months or its chart, never the cards at the top of the page.
    await p.goBack();
    await p.getByRole('list', { name: 'Each month' }).waitFor();
    await p.waitForTimeout(300);
    const made = await p.locator('.lp-made').evaluate((m) => { const r = m.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
    expect(made.top).toBeLessThan(height * 0.4);
    expect(made.bottom).toBeGreaterThan(height * 0.4);
    await p.close();
  });

  it('a period just opened stands at the top of the screen while its figures are on their way, and stays there when they come', async () => {
    const p = await open('performance', width, height);
    const call = (what: 'hold' | 'answer') => p.evaluate((w) => (window as unknown as Record<string, () => void>)[w]?.(), what);
    const tops = async () => {
      await p.waitForTimeout(300);
      return p.evaluate(() => ({ bar: document.querySelector('.staff-bar')?.getBoundingClientRect().bottom ?? 0, trail: document.querySelector('.rt-trail-line')?.getBoundingClientRect().top ?? -9999, made: document.querySelector('.lp-made')?.getBoundingClientRect().top ?? 9999, y: window.scrollY }));
    };
    await call('hold');
    await p.getByRole('list', { name: 'Each year' }).getByRole('button', { name: /^2026/ }).click();
    await p.locator('.rt-trail-line').waitFor();
    const waiting = await tops();
    expect(await p.getByRole('list', { name: 'Each month' }).count()).toBe(0);
    expect(waiting.trail, 'the trail under the bar that stays').toBeGreaterThanOrEqual(waiting.bar);
    expect(waiting.made, 'the cards are above the screen').toBeLessThan(waiting.bar + 40);
    await call('answer');
    await p.getByRole('list', { name: 'Each month' }).waitFor();
    const come = await tops();
    expect(Math.abs(come.y - waiting.y), 'the page did not move').toBeLessThanOrEqual(1);
    expect(Math.abs(come.made - waiting.made)).toBeLessThanOrEqual(1);
    await p.close();
  });
});
