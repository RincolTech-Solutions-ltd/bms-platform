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
  for (const el of main.querySelectorAll('.rt-total-amount')) el.classList.toggle('rt-total-amount-long', amount.length > 13);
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
      const figure = at.closest('.iv-card-value, .an-stat-value, .key-figure-value, .rc-total, .rt-total-amount, .ev-hero, .success-amount');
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
