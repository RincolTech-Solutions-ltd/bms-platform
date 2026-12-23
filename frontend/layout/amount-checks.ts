import type { Page } from 'playwright';

// What a layout test asks of the amounts on a page (issue #1409, docs/ui-rules.md rule 58).

/** Writes the largest amount over every amount in the page, then says which of them stand on two lines or run off the phone. */
export async function offenders(page: Page): Promise<{ seen: number; bad: string[]; links: string[] }> {
  return page.evaluate(() => {
    const AMOUNT = /(?:UGX|KES|TZS|USD) -?\d[\d,]*(?:\.\d+)?/g;
    const main = document.querySelector('.nav-layout-main') ?? document.body;
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n as Text;
      if (text.parentElement?.closest('option, script, style, svg, .visually-hidden, [hidden]')) continue;
      if (text.data.match(AMOUNT)) {
        text.data = text.data.replace(AMOUNT, 'UGX 999,999,999');
        nodes.push(text);
      }
    }
    const bad: string[] = [];
    let seen = 0;
    for (const text of nodes) {
      for (const m of text.data.matchAll(AMOUNT)) {
        const range = document.createRange();
        range.setStart(text, m.index);
        range.setEnd(text, m.index + m[0].length);
        const rects = [...range.getClientRects()].filter((r) => r.width > 0);
        if (rects.length === 0) continue;
        seen += 1;
        const around = (text.parentElement?.closest('li, tr, p, dl, article, section') as HTMLElement | null)?.innerText.replace(/\s+/g, ' ').slice(0, 90) ?? '';
        const where = `${text.parentElement?.tagName.toLowerCase()}.${text.parentElement?.className}: ${around}`;
        if (new Set(rects.map((r) => Math.round(r.top))).size > 1) bad.push(`two lines, ${where}`);
        let scrolls = false;
        for (let e = text.parentElement; e && e !== main; e = e.parentElement) if (/auto|scroll/.test(getComputedStyle(e).overflowX)) scrolls = true;
        if (!scrolls && Math.max(...rects.map((r) => r.right)) > window.innerWidth + 0.5) bad.push(`past the edge, ${where}`);
      }
    }
    const links = [...main.querySelectorAll<HTMLAnchorElement>('a[href]')].map((a) => a.getAttribute('href')?.split(/[?#]/)[0] ?? '').filter((h) => h.startsWith('/staff/retail/'));
    return { seen, bad: [...new Set(bad)], links };
  });
}
