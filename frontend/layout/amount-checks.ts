import type { Page } from 'playwright';

// What a layout test asks of the amounts on a page (issue #1409, docs/ui-rules.md rule 58).

export interface Offenders { seen: number; bad: string[]; links: string[] }

/**
 * In the page: writes `amount` over every amount and says which of them stand on two lines, pass the inner edge of their card or cell,
 * run off the phone or meet another amount. It stands alone, since a test sends it to the browser.
 */
export function checkAmounts(amount: string): Offenders {
  const AMOUNT = /-?(?:UGX|KES|TZS|USD) -?\d[\d,]*(?:\.\d+)?/g;
  const BOX = 'td, .rt-card, .an-stat, .iv-card, .ui-card, .card, .rt-total, .shop-chip, .alert';
  const main = document.querySelector('.nav-layout-main') ?? document.body;
  const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n as Text;
    if (text.parentElement?.closest('option, script, style, svg, .visually-hidden, [hidden]')) continue;
    if (text.data.match(AMOUNT)) {
      text.data = text.data.replace(AMOUNT, amount);
      nodes.push(text);
    }
  }
  // A screen gives a long figure its smaller size when it draws it; these were drawn with a shorter one.
  for (const el of main.querySelectorAll('.key-figure')) if (el.querySelector('.key-figure-value')?.textContent?.includes(amount)) el.classList.toggle('key-figure-long', amount.length > 15);
  const bad: string[] = [];
  const drawn: { box: DOMRect; row: Element | null; where: string }[] = [];
  let seen = 0;
  for (const text of nodes) {
    for (const m of text.data.matchAll(AMOUNT)) {
      const range = document.createRange();
      range.setStart(text, m.index);
      range.setEnd(text, m.index + m[0].length);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0);
      if (rects.length === 0) continue;
      seen += 1;
      const at = text.parentElement as HTMLElement;
      const around = (at.closest('li, tr, p, dl, article, section') as HTMLElement | null)?.innerText.replace(/\s+/g, ' ').slice(0, 90) ?? '';
      const where = `${at.tagName.toLowerCase()}.${at.className}: ${around}`;
      if (new Set(rects.map((r) => Math.round(r.top))).size > 1) bad.push(`two lines, ${where}`);
      const right = Math.max(...rects.map((r) => r.right));
      let scrolls = false;
      for (let e: HTMLElement | null = at; e && e !== main; e = e.parentElement) if (/auto|scroll/.test(getComputedStyle(e).overflowX)) scrolls = true;
      if (!scrolls && right > window.innerWidth + 0.5) bad.push(`past the edge, ${where}`);
      // A figure is never smaller than the text beside it, whatever its box: base size at the person's own text size.
      const figure = at.closest('.iv-card-value, .an-stat-value, .key-figure-value, .rc-total, .ev-hero, .success-amount');
      if (figure && parseFloat(getComputedStyle(figure).fontSize) < parseFloat(getComputedStyle(document.documentElement).fontSize) - 0.5) bad.push(`smaller than the text beside it, ${where}`);
      const box = at.closest(BOX);
      if (box) {
        const style = getComputedStyle(box);
        if (right > box.getBoundingClientRect().right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth) + 1) bad.push(`out of its box, ${where}`);
      }
      drawn.push({ box: range.getBoundingClientRect(), row: at.closest('li, tr, dl, .an-stats, .iv-grid, .rt-card, section'), where });
    }
  }
  drawn.forEach((a, i) => {
    for (const b of drawn.slice(i + 1)) {
      if (a.row !== b.row && a.row?.parentElement !== b.row?.parentElement) continue;
      const wide = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
      const high = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
      if (wide > 1 && high > Math.min(a.box.height, b.box.height) / 2) bad.push(`over another, ${a.where}`);
    }
  });
  const links = [...main.querySelectorAll<HTMLAnchorElement>('a[href]')].map((a) => a.getAttribute('href')?.split(/[?#]/)[0] ?? '').filter((h) => h.startsWith('/staff/retail/'));
  return { seen, bad: [...new Set(bad)], links };
}

/** Nine digits as a shop here meets them; and, for a person who reads large text, ten and a minus. */
export const offenders = (page: Page, amount = 'UGX 999,999,999'): Promise<Offenders> => page.evaluate(checkAmounts, amount);

/** The same with text 1.3 times larger, ten digits and a minus. The page is left at its usual size. */
export async function largeTextOffenders(page: Page): Promise<string[]> {
  const size = (value: string) => page.evaluate((v) => new Promise<void>((done) => { document.documentElement.style.fontSize = v; requestAnimationFrame(() => requestAnimationFrame(() => done())); }), value);
  await size('130%');
  const { bad } = await offenders(page, '-UGX 9,999,999,999');
  await size('');
  return bad.map((b) => `large text: ${b}`);
}

/** In the page: the amounts that do not end where the others of their list end, whatever lines a row has (issue #1837). It stands alone. */
export function checkEnds(): string[] {
  return [...document.querySelectorAll('.row-list')].flatMap((list) => {
    const ends = [...list.querySelectorAll<HTMLElement>('.list-row-amount')].filter((a) => a.getBoundingClientRect().width > 0)
      .map((a) => ({ right: a.getBoundingClientRect().right, row: a.closest('.list-row')?.textContent ?? '' }));
    const line = Math.max(...ends.map((e) => e.right));
    return ends.filter((e) => line - e.right > 0.5).map((e) => `${(line - e.right).toFixed(1)}px before the others: ${e.row}`);
  });
}

/**
 * In the page: the buttons whose words run out of them or are cut (issue #1774, docs/ui-rules.md rule 12). It stands alone, since a test
 * sends it to the browser.
 */
export function checkButtons(): string[] {
  const bad: string[] = [];
  for (const button of document.querySelectorAll<HTMLElement>('button, .btn')) {
    if (!button.checkVisibility({ visibilityProperty: true }) || button.closest('[aria-hidden="true"]')) continue;
    const box = button.getBoundingClientRect();
    const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.parentElement?.closest('.visually-hidden, .sr-only, svg')) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const out = [...range.getClientRects()].some((r) => r.width > 0 && (r.left < box.left - 0.5 || r.right > box.right + 0.5 || r.top < box.top - 1 || r.bottom > box.bottom + 1));
      if (out) { bad.push(`cut: ${button.textContent}`); break; }
    }
  }
  return bad;
}

/** In the page: the texts that show a day as the server writes it, 2026-12-29 (issue #1774, docs/ui-rules.md rule 8). */
export function checkRawDates(): string[] {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const bad: string[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (/\b\d{4}-\d{2}-\d{2}/.test(n.textContent ?? '') && !n.parentElement?.closest('script, style')) bad.push(`raw date: ${n.textContent}`);
  return bad;
}
