import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openLayout } from './open';

// Ask your business laid out in Chromium (issue #1393): on phones 412 and 360 wide, at the default and a large font size, the box,
// an answer and the wait keep every word inside the card, everything that opens or asks something is a target of at least 48px, the
// page never scrolls sideways, and the box itself is on the first screen.

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

const CASES = [412, 360].flatMap((width) => [1, 1.5].map((font) => [width, font] as const));

describe.each(CASES)('Ask your business at %spx, font scale %s', (width, font) => {
  it('keeps every word and every target inside the card', async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: true, isMobile: true });
    await openLayout(page, `layout/ask-business.html?font=${font}`, page.locator('[data-testid="ask-business"] .ask-answer').first());
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'page width').toBeLessThanOrEqual(width);
    const seen = await page.evaluate(() =>
      [...document.querySelectorAll('.card.ask')].map((card) => {
        const c = card.getBoundingClientRect();
        const of = (e: Element) => {
          const r = e.getBoundingClientRect();
          return { words: (e.textContent ?? '').slice(0, 60), left: r.left, right: r.right, height: r.height, over: e.scrollWidth - e.clientWidth };
        };
        return {
          card: { left: c.left, right: c.right },
          targets: [...card.querySelectorAll('a, button')].map(of),
          words: [...card.querySelectorAll('p:not(.visually-hidden), h3, li, .ask-sides, .ask-sides td')].map(of),
          // Every amount of a table: on one line, its end under the end of the others of its column.
          cells: [...card.querySelectorAll('.ask-sides')].map((t) => [...t.querySelectorAll('tbody tr')].map((r) => [...r.querySelectorAll('td')].map((td) => {
            const range = document.createRange();
            range.selectNodeContents(td);
            const text = range.getBoundingClientRect();
            const cell = td.getBoundingClientRect();
            return { words: td.textContent ?? '', lines: range.getClientRects().length, right: Math.round(text.right), inside: text.left >= cell.left - 0.5 };
          }))),
          // An amount broken over two lines reads as a smaller one.
          amounts: [...card.querySelectorAll('.ask-figure strong')].map((e) => e.getClientRects().length),
          boxTop: card.querySelector('input')?.getBoundingClientRect().top ?? null,
        };
      }));
    expect(seen).toHaveLength(2);
    // Ask, two lines, two rows to call and one Call button, copy, the screen under the answer, the thing to do, two wrong buttons at most, two people and
    // two questions.
    expect(seen[0]?.targets.length).toBeGreaterThanOrEqual(12);
    expect(seen[0]?.targets.filter((t) => t.words === 'Call'), 'a button to call').toHaveLength(1);
    expect(seen[1]?.targets.map((t) => t.words)).toEqual(['Stop']);
    expect(seen[0]?.boxTop ?? 9999, 'the box on the first screen').toBeLessThan(300);
    expect(seen[0]?.amounts, 'the amount on one line').toEqual([1]);
    expect(seen[0]?.cells.map((t) => t.length), 'every table').toEqual([5, 1, 1, 1, 1]);
    for (const table of seen[0]?.cells ?? []) {
      for (const row of table) {
        for (const [i, cell] of row.entries()) {
          expect(cell.lines, `${cell.words} on one line`).toBe(1);
          expect(cell.inside, `${cell.words} clear of what stands before it`).toBe(true);
          expect(cell.right, `${cell.words} on the right`).toBe(table[0]?.[i]?.right);
        }
      }
    }
    for (const { card, targets, words } of seen) {
      for (const t of targets) expect(t.height, t.words).toBeGreaterThanOrEqual(48);
      for (const t of [...targets, ...words]) {
        expect(t.over, t.words).toBeLessThanOrEqual(1);
        expect(t.left, t.words).toBeGreaterThanOrEqual(card.left);
        expect(t.right, t.words).toBeLessThanOrEqual(card.right + 0.5);
      }
    }
    if (process.env.ASK_SHOTS) await page.screenshot({ path: `${process.env.ASK_SHOTS}/ask-${width}-${font}.png`, fullPage: true });
    await page.close();
  });
});

describe.each(CASES)('asking at %spx, font scale %s', (width, font) => {
  it('never asks for a question that was typed, and stops with the question and the figure under the top bar', async () => {
    const page = await browser.newPage({ viewport: { width, height: 760 }, hasTouch: true, isMobile: true });
    let give: () => void = () => {};
    const ready = new Promise<void>((resolve) => { give = resolve; });
    await page.route('**/api/v1/lending/advisor/ask', async (route) => {
      await ready;
      const answer = {
        kind: 'answered', question_id: '1', conversation_id: '2', figure: 'UGX 34,113,689 owed to you', covers: 'All your branches', left: 9, notes: [], next: [], step: null,
        lines: ['63 borrowers owe you UGX 34,113,689 on 70 loans.', '30 of your 70 running loans are late.', 'Borrowers paid you UGX 13,105,198 this month so far.', 'You made UGX 2,276,000 after expenses.'].map((text) => ({ text, rows: [], link: { screen: 'loans' } })),
      };
      await route.fulfill({ status: 200, contentType: 'text/event-stream', body: `event: answer\ndata: ${JSON.stringify(answer)}\n\n` });
    });
    const field = page.locator('[data-testid="ask-business"] input');
    await openLayout(page, `layout/ask-business.html?font=${font}&ask=1`, field);
    await field.tap();
    await page.keyboard.type('How is my business doing?');
    await page.getByRole('button', { name: 'Ask', exact: true }).tap();
    await page.locator('[data-testid="ask-business"] .ask-work').waitFor();
    expect(await page.locator('.field-error').count(), 'while the answer is on its way').toBe(0);
    give();
    await page.locator('[data-testid="ask-business"] .ask-question').waitFor();
    // The scroll follows the answer in a turn of its own.
    await page.waitForFunction(() => document.activeElement?.classList.contains('ask-question'));
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    expect(await page.locator('.field-error').count(), 'after the answer').toBe(0);
    const at = await page.evaluate(() => {
      const box = (s: string) => (document.querySelector(s) as HTMLElement).getBoundingClientRect();
      return { bar: box('[data-testid="bar"]').bottom, question: box('.ask-question').top, figure: box('.ask-figure').bottom, scrolled: window.scrollY };
    });
    expect(at.scrolled, 'the page went to the answer').toBeGreaterThan(0);
    expect(at.question, 'the question under the bar').toBeGreaterThanOrEqual(at.bar);
    expect(at.question, 'and not far under it').toBeLessThan(at.bar + 60);
    expect(at.figure, 'the figure on the screen').toBeLessThan(760);
    // Asked with nothing typed, it says so.
    await page.getByRole('button', { name: 'Ask', exact: true }).tap();
    expect(await page.locator('.field-error').innerText()).toContain('Type your question');
    if (process.env.ASK_SHOTS) await page.screenshot({ path: `${process.env.ASK_SHOTS}/asked-${width}-${font}.png` });
    await page.close();
  });

  it('answers a tap under a long answer at once, and nothing on the screen moves under the finger meanwhile', async () => {
    const page = await browser.newPage({ viewport: { width, height: 760 }, hasTouch: true, isMobile: true });
    const wait: (() => void)[] = [];
    let marked = 0;
    await page.route('**/api/v1/lending/advisor/ask/*/wrong', async (route) => {
      marked++;
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"noted":true}' });
    });
    await page.route('**/api/v1/lending/advisor/ask', async (route) => {
      const n = wait.length + 1;
      await new Promise<void>((resolve) => wait.push(resolve));
      const answer = {
        kind: 'answered', question_id: `${n}`, conversation_id: '9', figure: 'UGX 34,113,689 owed to you', covers: 'All your branches', left: 9, notes: [], step: null,
        next: ['Who should I call first?', 'Is late money growing?'],
        lines: Array.from({ length: 14 }, (_, i) => ({ text: `Fact ${i + 1}: 63 borrowers owe you UGX 34,113,689 on 70 loans, and 30 of them are late.`, rows: [], link: { screen: 'loans' } })),
      };
      await route.fulfill({ status: 200, contentType: 'text/event-stream', body: `event: progress\ndata: {"text":"Looking at late loans"}\n\nevent: progress\ndata: {"done":"Looked at late loans"}\n\nevent: answer\ndata: ${JSON.stringify(answer)}\n\n` });
    });
    const drawn = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    const top = (s: string) => page.evaluate((q) => (document.querySelector(q) as HTMLElement).getBoundingClientRect().top, s);
    const field = page.locator('[data-testid="ask-business"] input');
    await openLayout(page, `layout/ask-business.html?font=${font}&ask=1`, field);
    await field.tap();
    await page.keyboard.type('How is my business doing?');
    await page.getByRole('button', { name: 'Ask', exact: true }).tap();
    await page.locator('.ask-answers .ask-work').waitFor();
    await drawn();
    const bar = await page.evaluate(() => (document.querySelector('[data-testid="bar"]') as HTMLElement).getBoundingClientRect().bottom);
    expect(await top('.ask-work'), 'a typed question: what goes on is under the bar').toBeLessThan(bar + 60);
    expect(await top('.ask-work')).toBeGreaterThanOrEqual(bar);
    await expect.poll(() => wait.length).toBe(1);
    wait[0]?.();
    await page.waitForFunction(() => document.activeElement?.classList.contains('ask-question'));

    // Down to the questions under the long answer, and a real tap on one, twice as an impatient finger does.
    const offered = page.getByRole('button', { name: 'Who should I call first?' });
    await offered.scrollIntoViewIfNeeded();
    await page.waitForTimeout(800);
    const at = await offered.boundingBox();
    if (!at) throw new Error('the question is not drawn');
    const finger = { x: at.x + at.width / 2, y: at.y + at.height / 2 };
    const url = page.url();
    await page.touchscreen.tap(finger.x, finger.y);
    await page.locator('.ask-answers .ask-work').waitFor({ timeout: 1_000 });
    await drawn();
    expect(await top('.ask-work'), 'a tapped question: what goes on is under the bar').toBeLessThan(bar + 60);
    expect(await top('.ask-work')).toBeGreaterThanOrEqual(bar);
    const under = () => page.evaluate(({ x, y }) => {
      const e = document.elementFromPoint(x, y) as HTMLElement;
      return `${e.className} ${(e.textContent ?? '').slice(0, 40)} ${Math.round(e.getBoundingClientRect().top)}`;
    }, finger);
    const first = await under();
    await page.touchscreen.tap(finger.x, finger.y);
    await page.waitForTimeout(300);
    expect(page.url(), 'the second tap opens nothing').toBe(url);
    expect(await under(), 'and the same stands under the finger').toBe(first);
    for (const name of ['Is late money growing?', 'This answer is wrong']) expect(await page.getByRole('button', { name }).isDisabled(), name).toBe(true);
    await expect.poll(() => wait.length).toBe(2);
    wait[1]?.();
    await page.waitForFunction(() => document.querySelectorAll('.ask-question').length === 2 && document.activeElement?.classList.contains('ask-question'));
    await page.touchscreen.tap(finger.x, finger.y);
    await page.waitForTimeout(200);
    expect(page.url(), 'nor a tap in the moment the answer comes').toBe(url);
    expect(await page.getByText('Marked as wrong.').count()).toBe(0);
    expect(wait.length, 'no question was asked twice').toBe(2);

    // Marked on purpose, and taken back: a second tap in the same place does not take it back by itself.
    await page.waitForTimeout(800);
    const wrong = page.getByRole('button', { name: 'This answer is wrong' }).first();
    await wrong.tap();
    await page.getByRole('button', { name: 'Undo' }).tap();
    await page.waitForTimeout(6_500);
    expect(marked, 'taken back in time').toBe(0);
    await page.close();
  }, 60_000);
});
