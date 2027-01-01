/**
 * In the page: what is wrong with Made so far of How my lending is doing (issue #1778). A row's amount never stands on its words, its
 * arrow stays at the right in the middle of the row, the chart writes no two values over each other, Export stands beside the heading,
 * and there is room between what is covered and the switch. And the page itself never scrolls sideways (issue #1783).
 */
export function readMadeSoFar(): string[] {
  const wrong: string[] = [];
  const words = (e: Element | null) => {
    const range = document.createRange();
    range.selectNodeContents(e as Element);
    return range.getBoundingClientRect();
  };
  const over = (a: DOMRect, b: DOMRect) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
  // Lines under each other: the empty room a font keeps over and under its letters may meet, the letters may not.
  const letters = (r: DOMRect) => new DOMRect(r.x, r.y + r.height / 5, r.width, (r.height * 3) / 5);
  const rows = [...document.querySelectorAll('.lp-made .list-row')];
  if (rows.length < 2) wrong.push('no rows to read');
  for (const row of rows) {
    const name = row.querySelector('.list-row-title')?.textContent ?? '?';
    const box = row.getBoundingClientRect();
    // What the amount is made of stands on lines of its own, each a name and an amount (issue #1810).
    const made = [...row.querySelectorAll('.list-row-figures > span > span')].map(words);
    if (made.length < 4) wrong.push(`${name}: no interest and fees to read`);
    const [amount, arrow] = [words(row.querySelector('.list-row-amount')), (row.querySelector('.list-row-chevron') as Element).getBoundingClientRect()];
    const parts = [words(row.querySelector('.list-row-title')), ...made];
    if (parts.some((p, i) => over(letters(p), letters(amount)) || parts.slice(i + 1).some((q) => over(letters(p), letters(q))))) wrong.push(`${name}: the amount is over the words`);
    if (over(arrow, amount) || parts.some((p) => over(arrow, p))) wrong.push(`${name}: the arrow is over the words`);
    if (Math.abs((arrow.top + arrow.bottom) / 2 - (box.top + box.bottom) / 2) > 2) wrong.push(`${name}: the arrow is not in the middle of the row`);
    if (box.right - arrow.right > 24) wrong.push(`${name}: the arrow is not at the right`);
  }
  const ticks = [...document.querySelectorAll('.lp-made .iv-axis[text-anchor=end]')].map((t) => ({ text: t.textContent, box: t.getBoundingClientRect() }));
  if (ticks.length < 2) wrong.push('no values beside the chart');
  ticks.forEach((a, i) => ticks.slice(i + 1).forEach((b) => { if (over(a.box, b.box)) wrong.push(`the chart writes ${a.text} and ${b.text} over each other`); }));
  const heading = words(document.querySelector('#lp-made-title'));
  const save = document.querySelector('.lp-made [data-tour=report-export]')?.getBoundingClientRect();
  if (!save) wrong.push('no Export');
  else if (save.top > heading.bottom || save.bottom < heading.top) wrong.push('Export is not beside the heading');
  const [covers, control] = [document.querySelector('.lp-made .covers')?.getBoundingClientRect(), document.querySelector('.lp-made .segmented')?.getBoundingClientRect()];
  if (!covers || !control) wrong.push('no line of what is covered over the switch');
  else if (control.top - covers.bottom < 8) wrong.push(`only ${Math.round(control.top - covers.bottom)}px between what is covered and the switch`);
  const wide = document.documentElement.scrollWidth - document.documentElement.clientWidth;
  if (wide > 0) wrong.push(`the page is ${wide}px too wide`);
  return wrong;
}

/** In the page: the balances of a loan (issue #1778): a label is of its amount's size and on its baseline. */
export function readBalances(): string[] {
  const wrong: string[] = [];
  const first = (e: Element) => {
    const range = document.createRange();
    range.selectNodeContents(e);
    return range.getClientRects()[0] as DOMRect;
  };
  const labels = [...document.querySelectorAll('.ln-facts')].flatMap((list) => [...list.querySelectorAll('dt')]);
  if (labels.length < 3) wrong.push('no balances to read');
  for (const label of labels) {
    const amount = label.nextElementSibling as Element;
    const value = amount.querySelector('.amount') ?? amount;
    if (getComputedStyle(label).fontSize !== getComputedStyle(value).fontSize) wrong.push(`${label.textContent}: ${getComputedStyle(label).fontSize} beside ${getComputedStyle(value).fontSize}`);
    const off = first(value).bottom - first(label).bottom;
    if (Math.abs(off) > 1) wrong.push(`${label.textContent}: the amount is ${Math.round(off)}px off the baseline`);
  }
  return wrong;
}
