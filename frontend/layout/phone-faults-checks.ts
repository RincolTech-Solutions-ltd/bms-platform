import type { Page } from 'playwright';

// The checks of phone-faults.layout.test.ts (issue #1783), on the whole shop of layout/every-page.html?history=browser. Each gives what is
// wrong in words, an empty list when nothing is, so the same checks can be read on an older build.

interface Shop {
  appRouter: { navigate: (to: { to: string }) => Promise<void> };
  shopApi: {
    capabilities: () => Promise<{ version: number }>;
    changeCapabilities: (change: Record<string, boolean>, version: number) => Promise<unknown>;
    listSuppliers: () => Promise<{ id?: string }[]>;
    listProducts: (query: object) => Promise<{ id?: string; description?: string }[]>;
    listGoodsReceipts: (query: object) => Promise<{ items: object[] }>;
    createPurchaseOrder: (order: object, key: string) => Promise<{ id?: string }>;
  };
}

/** The first shop of the mock (retail-mock.ts BRANCH_A). */
const SHOP = '00000000-0000-4000-8000-0000000000a1';

/** Opens the app on `path`, in one theme, with the tour's card put away. */
export async function openShop(page: Page, base: string, path: string, theme: string): Promise<void> {
  await page.goto(`${base}layout/every-page.html?history=browser`);
  await page.locator('main h1').first().waitFor({ timeout: 30_000 });
  await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
  const skip = page.locator('.tour-card button').filter({ hasText: /skip|not now|close/i }).first();
  await skip.waitFor({ timeout: 4000 }).then(() => skip.click(), () => undefined);
  // The card's own step comes off the history a moment later, and a page opened before that would be left again.
  await page.waitForFunction(() => typeof (window.history.state as { overlay?: unknown } | null)?.overlay !== 'number');
  await page.evaluate((to) => (window as unknown as Shop).appRouter.navigate({ to }), path);
  await page.waitForFunction((to) => window.location.pathname === to.split('?')[0], path);
}

/** Makes a purchase order and opens it. */
async function openOrder(page: Page, large = false): Promise<void> {
  const id = await page.evaluate(async ([shop, big]) => {
    const { shopApi } = window as unknown as Shop;
    await shopApi.changeCapabilities({ purchasing: true }, (await shopApi.capabilities()).version);
    const [[supplier], items] = await Promise.all([shopApi.listSuppliers(), shopApi.listProducts({})]);
    const lines = items.slice(0, big ? 5 : 1).map((item) => ({ product_id: item.id, qty: big ? '1000' : '4', cost_minor: big ? 5_000_000 : 185_000 }));
    return (await shopApi.createPurchaseOrder({ supplier_id: supplier?.id, branch_id: shop, lines }, 'layout-order')).id ?? '';
  }, [SHOP, large] as const);
  await page.evaluate((to) => (window as unknown as Shop).appRouter.navigate({ to }), `/staff/retail/purchase-orders/${id}`);
}

/** A purchase order sent to its supplier: the message that says so, once, and its place on the screen. */
export async function sentMessage(page: Page, base: string, theme: string): Promise<string[]> {
  await openShop(page, base, '/staff/retail/purchase-orders', theme);
  await openOrder(page);
  await page.getByRole('button', { name: 'Send to the supplier' }).click();
  const toast = page.locator('.toast').filter({ hasText: 'You can now receive goods against it.' });
  await toast.waitFor();
  await toast.evaluate((t) => Promise.all(t.getAnimations().map((a) => a.finished)));
  const times = await page.getByText('You can now receive goods against it.').count();
  const once = times === 1 ? [] : [`it is said ${times} times`];
  return [...once, ...await toast.evaluate((t) => {
    const at = t.getBoundingClientRect();
    const wrong: string[] = [];
    if (at.left < 8 || at.right > window.innerWidth - 8) wrong.push(`the message runs from ${Math.round(at.left)} to ${Math.round(at.right)} on a screen ${window.innerWidth} wide`);
    if (t.scrollWidth > t.clientWidth + 1) wrong.push('its words are cut');
    return wrong;
  })];
}

/** An order that waits for approval (issue #1811): the message where the person looks, the note, no Send, also once it is opened again; gone once cancelled. */
export async function waitingOrder(page: Page, base: string, theme: string): Promise<string[]> {
  await openShop(page, base, '/staff/retail/purchase-orders', theme);
  await openOrder(page, true);
  const send = page.getByRole('button', { name: 'Send to the supplier' });
  await send.waitFor();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await send.click();
  const toast = page.locator('.toast').filter({ hasText: 'Sent for approval' });
  await toast.waitFor();
  await toast.evaluate((t) => Promise.all(t.getAnimations().map((a) => a.finished)));
  const wrong = await toast.evaluate((t) => {
    const at = t.getBoundingClientRect();
    const met = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
    return at.top >= 0 && at.bottom <= window.innerHeight && at.left >= 8 && at.right <= window.innerWidth - 8 && t.contains(met) ? [] : [`the message is at ${Math.round(at.top)} to ${Math.round(at.bottom)}, not seen`];
  });
  const stays = page.getByTestId('approval-waiting');
  wrong.push(...await page.evaluate(readLines));
  if (await stays.count() !== 1) wrong.push('the page does not say that it waits');
  if (await send.count() > 0) wrong.push('Send still stands there');
  // Opened again from the list, where it says so too.
  const order = await page.evaluate(() => window.location.pathname);
  await page.evaluate(() => (window as unknown as Shop).appRouter.navigate({ to: '/staff/retail/purchase-orders' }));
  await page.locator('[data-tour=purchase-orders-list]').getByText('Waits for approval').waitFor();
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (wide > 0) wrong.push(`the list is ${wide}px too wide`);
  // A long name gives way to the number, which it never touches.
  wrong.push(...await page.evaluate(() => {
    const line = document.querySelector('.record-title') as Element;
    const [name, number] = [line.querySelector('.record-name') as Element, line.querySelector('.record-note > span:last-child') as Element];
    const was = name.textContent;
    name.textContent = 'Test Supplier of Cables and Lights and Pipes 02';
    const [a, b] = [name.getBoundingClientRect(), number.getBoundingClientRect()];
    name.textContent = was;
    return a.right > b.left && a.bottom > b.top + 1 ? [`a long name runs ${Math.round(a.right - b.left)}px into the number`] : [];
  }));
  // The count of items is whole or not there: never "2 it...", and never a part of a line under it.
  wrong.push(...await page.evaluate(() => [...document.querySelectorAll('.record-parts')].flatMap((box) => {
    const room = box.getBoundingClientRect();
    return [...box.children].flatMap((piece) => {
      const at = piece.getBoundingClientRect();
      const out = at.top >= room.bottom - 1 || at.bottom <= room.top + 1;
      return out || (at.left >= room.left - 1 && at.right <= room.right + 1 && at.top >= room.top - 1 && at.bottom <= room.bottom + 1) ? [] : [`"${piece.textContent}" is cut`];
    });
  })));
  await page.evaluate((to) => (window as unknown as Shop).appRouter.navigate({ to }), order);
  await stays.waitFor();
  if (await send.count() > 0) wrong.push('Send is back though it still waits');
  await page.getByRole('button', { name: 'Cancel this order' }).click();
  await page.getByLabel(/Why is it cancelled/).fill('Test reason');
  await page.getByRole('button', { name: 'Cancel the order' }).click();
  await page.getByText('Cancelled', { exact: true }).waitFor();
  if (await stays.count() > 0) wrong.push('a cancelled order still says that it waits');
  return wrong;
}

/** A delivery that waits for its costs (issue #1835): "Held, not costed" and the number are whole and leave the supplier's name a part that can be read. */
export async function heldDelivery(page: Page, base: string, theme: string): Promise<string[]> {
  await openShop(page, base, '/staff/retail/purchase-orders', theme);
  await page.evaluate(async () => {
    const { shopApi } = window as unknown as Shop;
    await shopApi.changeCapabilities({ purchasing: true }, (await shopApi.capabilities()).version);
    shopApi.listGoodsReceipts = () => Promise.resolve({ items: [{ id: 'held', receipt_no: 'GRTOWN-000001', status: 'posted', held_for_costing: true, supplier_name: 'Test Supplier of Cables and Lights 02', order_no: 'POTOWN-000001', received_on: '2026-12-21', total_minor: 145_000 }] });
    await (window as unknown as Shop).appRouter.navigate({ to: '/staff/retail/goods-received' });
  });
  await page.locator('.record-flag').waitFor();
  return page.evaluate(() => {
    const [name, note] = [document.querySelector('.record-name') as Element, document.querySelector('.record-note') as Element];
    const [a, b] = [name.getBoundingClientRect(), note.getBoundingClientRect()];
    const wrong: string[] = [];
    if (a.width < 95) wrong.push(`the supplier's name has ${Math.round(a.width)}px`);
    if (a.right > b.left + 1 && a.bottom > b.top + 1) wrong.push('the name runs into the number');
    const line = (document.querySelector('.record-title') as Element).getBoundingClientRect();
    if (b.left < line.left - 1 || b.right > line.right + 1) wrong.push('the number and its word are cut');
    return wrong;
  });
}

/** Puts the shop's first item on the form by its search. */
async function pickItem(page: Page): Promise<void> {
  const name = await page.evaluate(async () => (await (window as unknown as Shop).shopApi.listProducts({}))[0]?.description ?? '');
  await page.locator('main [data-item-picker]').first().click();
  await page.locator('.ip-screen input').first().fill(name);
  await page.locator('.ip-screen [role=option]').first().click();
}

/** Where the title stands after a save: whole, under the bar that stays. */
async function titleClear(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const words = document.createRange();
    words.selectNodeContents(document.querySelector('main h1') as Element);
    const [title, bar] = [words.getBoundingClientRect().top, document.querySelector('.staff-bar')?.getBoundingClientRect().bottom ?? 0];
    return title < bar ? [`the title starts at ${Math.round(title)}, under the bar that ends at ${Math.round(bar)}`] : [];
  });
}

const toTheEnd = (page: Page) => page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));

export async function savedSale(page: Page, base: string, theme: string): Promise<string[]> {
  await openShop(page, base, '/staff/retail/sale', theme);
  await pickItem(page);
  await page.locator('main').getByRole('radio', { name: 'Cash', exact: true }).click();
  await toTheEnd(page);
  await page.locator('.action-bar .rt-primary').click();
  await page.getByText('Sale saved').first().waitFor();
  await page.waitForTimeout(300);
  return titleClear(page);
}

export async function savedPurchase(page: Page, base: string, theme: string): Promise<string[]> {
  await openShop(page, base, '/staff/retail/restock', theme);
  await pickItem(page);
  for (const [box, value] of [['#cost-0', '9000'], ['#sell-0', '240000'], ['input[id^="q-0-"]', '4']] as const) await page.locator(`main ${box}`).first().fill(value);
  await page.locator('main').getByRole('radio', { name: 'Cash', exact: true }).click();
  await page.locator('main').getByText('Choose the supplier').last().click();
  await page.getByText('Test Supplier 01', { exact: true }).last().click();
  await toTheEnd(page);
  await page.locator('.action-bar .rt-primary').click();
  await page.getByText(/^Purchase saved/).first().waitFor();
  await page.waitForTimeout(300);
  return titleClear(page);
}

const M = 9_282_809;
const figures = (sign: number) => ({ sales_minor: M * 9, cost_minor: M * 7, gross_minor: M * 2 * sign, own_use_minor: 120_000, bad_debts_minor: 0, expenses_minor: M, net_minor: M * sign, gross_margin_bp: 2200, net_margin_bp: 1100 });

/** The answers of What my stock is worth, which the mock has none of. Invented figures. */
async function answerEvaluation(page: Page): Promise<void> {
  await page.route('**/api/v1/retail/reports/business-evaluation**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/profit')) {
      const day = (n: number) => String(n).padStart(2, '0');
      const starts: Record<string, string[]> = {
        year: ['2025-01-01', '2026-01-01'],
        month: Array.from({ length: 12 }, (_, i) => `2026-${day(i + 1)}-01`),
        week: ['2026-06-01', '2026-06-08', '2026-06-15', '2026-06-22', '2026-06-29'],
      };
      const periods = (starts[url.searchParams.get('group') ?? ''] ?? ['2026-06-08', '2026-06-09']).map((start, i) => ({ start, figures: figures(i % 3 === 1 ? -1 : 1) }));
      return route.fulfill({ json: { periods, statement: { figures: figures(1), expense_categories: [{ category: 'Transport', amount_minor: M }], other_expenses_minor: 0, still_owed_minor: M } } });
    }
    const shop = {
      period: { sales_minor: M, profit_minor: M }, today: { sales_minor: M, profit_minor: M }, run_rate: { avg_daily_profit_minor: 90_000, avg_daily_sales_minor: 90_000, days_of_stock: '40' },
      stock: { at_cost_minor: M, at_price_minor: M * 2, expected_profit_minor: M, over_cost_bp: 5000 },
    };
    return route.fulfill({ json: { from: '2026-12-01', to: '2026-12-31', total: shop, branches: [{ ...shop, branch_id: SHOP }, { ...shop, branch_id: SHOP.replace('a1', 'a2') }] } });
  });
}

/** Every tap that opens something in Made so far, on What my stock is worth: the page stays at that part, and Back goes where it was. */
export async function keptPlace(page: Page, base: string, theme: string): Promise<string[]> {
  await answerEvaluation(page);
  await openShop(page, base, '/staff/retail/evaluation', theme);
  const part = page.locator('#profit-drill');
  await part.locator('.row-list button').first().waitFor();
  // The cards above are drawn after the list: the place is measured once they stand, or their arrival moves the page and not the tap.
  await page.getByRole('button', { name: 'See it by year, month and day' }).nth(1).waitFor();
  await page.waitForTimeout(300);
  const wrong: string[] = [];
  const at = () => page.evaluate(() => ({
    y: Math.round(window.scrollY),
    part: Math.round(document.querySelector('#profit-drill')?.getBoundingClientRect().top ?? 0),
    bar: Math.round(document.querySelector('.staff-bar')?.getBoundingClientRect().bottom ?? 0),
  }));
  const tap = async (what: string, act: () => Promise<unknown>, shown: string) => {
    await act();
    await part.getByRole('list', { name: shown }).waitFor();
    await page.waitForTimeout(300);
    return { what, ...(await at()) };
  };
  const seen = ({ what, part: top, bar, y }: { what: string; part: number; bar: number; y: number }) => {
    if (top < bar || top > bar + 40) wrong.push(`${what}: Made so far starts at ${top}, the bar ends at ${bar}, the page stands at ${y}`);
  };
  await page.evaluate(() => window.scrollTo(0, (document.querySelector('#profit-drill')?.getBoundingClientRect().top ?? 0) + window.scrollY - 150));
  const before = await at();
  const gross = await tap('Gross', () => page.getByRole('radio', { name: 'Gross' }).click(), 'Gross profit by year');
  if (Math.abs(gross.y - before.y) > 1) wrong.push(`Gross: the page moved from ${before.y} to ${gross.y}`);
  seen(await tap('a year', () => part.locator('.row-list button').filter({ hasText: '2026' }).click(), 'Gross profit by month'));
  const june = part.locator('.row-list button').filter({ hasText: 'June 2026' });
  await june.scrollIntoViewIfNeeded();
  const months = await at();
  seen(await tap('a month', () => june.click(), 'Gross profit by week'));
  const back = await tap('Back', () => page.goBack(), 'Gross profit by month');
  if (Math.abs(back.y - months.y) > 1) wrong.push(`Back: the page stands at ${back.y}, it was left at ${months.y}`);
  await page.evaluate(() => window.scrollTo(0, 0));
  seen(await tap('a card', () => page.getByRole('button', { name: 'See it by year, month and day' }).nth(1).click(), 'Gross profit by month'));
  return wrong;
}

/** Opened on one shop, as after a reload: the shops are read after the page is drawn, and the first tap on Gross still moves nothing. */
export async function keptOnShop(page: Page, base: string, theme: string): Promise<string[]> {
  await answerEvaluation(page);
  await openShop(page, base, `/staff/retail/evaluation?shop=${SHOP}`, theme);
  await page.locator('#profit-drill .row-list button').first().waitFor();
  await page.getByRole('button', { name: 'See it by year, month and day' }).first().waitFor();
  await page.waitForTimeout(300);
  await page.evaluate(() => window.scrollTo(0, (document.querySelector('#profit-drill')?.getBoundingClientRect().top ?? 0) + window.scrollY - 150));
  const before = await page.evaluate(() => Math.round(window.scrollY));
  await page.getByRole('radio', { name: 'Gross' }).click();
  await page.getByRole('list', { name: 'Gross profit by year' }).waitFor();
  await page.waitForTimeout(300);
  const [after, title] = await page.evaluate(() => [Math.round(window.scrollY), document.querySelector('#profit-drill h2')?.textContent ?? ''] as const);
  const wrong = title.includes('All shops') ? ['the page is not on the one shop'] : [];
  return Math.abs(after - before) > 1 ? [...wrong, `Gross on one shop: the page moved from ${before} to ${after}`] : wrong;
}

/** In the page: what is wrong with the lines of the record on screen (issue #1795, LineTable). */
function readLines(): string[] {
  const wrong: string[] = [];
  const at = (e: Element) => {
    const words = document.createRange();
    // The words of a link, not the room round them for a finger.
    words.selectNodeContents(e.querySelector('.figure-link') ?? e);
    return words.getBoundingClientRect();
  };
  const rows = [...document.querySelectorAll('main .line-table > tbody > tr')];
  if (rows.length === 0) wrong.push('no lines to read');
  for (const row of rows) {
    const [item, qty, price, total] = ['item', 'qty', 'price', 'total'].map((is) => at(row.querySelector(`.lt-${is}`) as Element)) as [DOMRect, DOMRect, DOMRect, DOMRect];
    const name = row.querySelector('.lt-item')?.textContent ?? '?';
    const inside = row.getBoundingClientRect();
    if (Math.abs(total.top - item.top) > 24) wrong.push(`${name}: the total is not on the first line`);
    if (inside.right - total.right > 24 || inside.right - total.right < 8) wrong.push(`${name}: the total is not at the right`);
    if (qty.top < item.bottom - 1 || Math.abs(price.bottom - qty.bottom) > 1) wrong.push(`${name}: the quantity and the price are not together under the name`);
    for (const cell of row.children) if (at(cell).right > inside.right + 0.5) wrong.push(`${name}: ${cell.textContent} runs out of its row`);
  }
  for (const box of document.querySelectorAll('main .table-wrap')) if (box.scrollWidth > box.clientWidth + 1) wrong.push(`a table is ${box.scrollWidth} wide in a card of ${box.clientWidth}`);
  const wide = document.documentElement.scrollWidth - document.documentElement.clientWidth;
  if (wide > 0) wrong.push(`the page is ${wide}px too wide`);
  return wrong;
}

/** The lines of a sale just saved, of the sale opened, and of a purchase order: whole, in one shape. */
export async function wholeLines(page: Page, base: string, theme: string): Promise<string[]> {
  const sold = await savedSale(page, base, theme);
  const saved = await page.evaluate(readLines);
  await openShop(page, base, '/staff/retail/purchase-orders', theme);
  await openOrder(page);
  await page.locator('.line-table').waitFor();
  const ordered = await page.evaluate(readLines);
  return [...sold, ...saved.map((w) => `Sale saved: ${w}`), ...ordered.map((w) => `Purchase order: ${w}`)];
}

/** The lines of an order with larger text (issue #1811): the price stays with its quantity, and an arrow with the last word of its name. */
export async function largeTextLines(page: Page, base: string, theme: string): Promise<string[]> {
  await openShop(page, base, '/staff/retail/purchase-orders', theme);
  await openOrder(page, true);
  await page.locator('.line-table').waitFor();
  const cdp = await page.context().newCDPSession(page);
  const wrong: string[] = [];
  for (const text of [100, 130, 160]) {
    await page.evaluate((size) => { document.documentElement.style.fontSize = `${size}%`; }, text);
    const rows = await page.evaluate(() => [...document.querySelectorAll('main .line-table > tbody > tr')].map((row) => {
      const lines = (s: string) => {
        const words = document.createRange();
        words.selectNodeContents(row.querySelector(s) as Element);
        return [...words.getClientRects()].filter((r) => r.width > 0);
      };
      const [name, qty, price, total] = [lines('.figure-link'), lines('.lt-qty'), lines('.lt-price'), lines('.lt-total')].map((l) => l.at(-1) as DOMRect) as [DOMRect, DOMRect, DOMRect, DOMRect];
      const more = Math.min(...[...row.querySelectorAll('.lt-more')].map((m) => m.getBoundingClientRect().top));
      const edge = row.getBoundingClientRect().right;
      return { name: row.querySelector('.lt-item')?.textContent ?? '?', apart: price.top - qty.bottom > 8 || price.bottom > more + 4, out: Math.max(price.right, total.right) > edge - 8, words: { top: name.top, bottom: name.bottom, right: name.right } };
    }));
    // The arrow is drawn by the style sheet, so only the browser itself knows where it stands.
    const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
    const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: 'main .line-table .lt-item > .figure-link' });
    for (const [i, row] of rows.entries()) {
      if (row.apart) wrong.push(`${text}%: ${row.name}: the price is away from its quantity`);
      if (row.out) wrong.push(`${text}%: ${row.name}: a figure runs out of the row`);
      const { node } = await cdp.send('DOM.describeNode', { nodeId: nodeIds[i] });
      const { model } = await cdp.send('DOM.getBoxModel', { backendNodeId: node.pseudoElements?.[0]?.backendNodeId });
      const [left = 0, top = 0] = model.content;
      const middle = top + model.height / 2;
      if (middle < row.words.top || middle > row.words.bottom || left < row.words.right - 3 || left > row.words.right + 8) wrong.push(`${text}%: ${row.name}: the arrow is not after the last word`);
    }
  }
  return wrong;
}

/** The rows of Made so far (issue #1795): the period and its profit on the first line, then one figure on each line, its amount at the right. */
export async function profitRows(page: Page, base: string, theme: string): Promise<string[]> {
  await answerEvaluation(page);
  await openShop(page, base, '/staff/retail/evaluation', theme);
  await page.locator('#profit-drill .list-row-figures').first().waitFor();
  return page.evaluate(() => {
    const wrong: string[] = [];
    for (const row of document.querySelectorAll('#profit-drill .list-row')) {
      const box = (s: string) => (row.querySelector(s) as Element).getBoundingClientRect();
      const name = row.querySelector('.list-row-title')?.textContent ?? '?';
      const [title, amount] = [box('.list-row-title'), box('.list-row-amount')];
      if (amount.top > title.bottom - 1) wrong.push(`${name}: the profit is not on the first line`);
      const lines = [...row.querySelectorAll('.list-row-figures > span')].map((l) => l.getBoundingClientRect());
      if (lines.length !== 4) wrong.push(`${name}: ${lines.length} figures`);
      lines.forEach((l, i) => { if (l.top < (lines[i - 1]?.bottom ?? title.bottom) - 1) wrong.push(`${name}: figure ${i + 1} is not on a line of its own`); });
      for (const n of row.querySelectorAll('.list-row-figures .num')) if (Math.abs(n.getBoundingClientRect().right - amount.right) > 1.5) wrong.push(`${name}: ${n.textContent} does not end under the profit`);
    }
    const wide = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    return wide > 0 ? [...wrong, `the page is ${wide}px too wide`] : wrong;
  });
}

/** Controls (issue #1795): a line tapped opens in its place, and Back leaves the page where it stands. */
export async function keptControls(page: Page, base: string, theme: string): Promise<string[]> {
  const period = { from: '2026-12-01', to: '2026-12-31', sales_count: 48, sales_minor: 14_400_000 };
  await page.route('**/api/v1/retail/controls/**', (route) => {
    const url = new URL(route.request().url());
    const ask = (name: string) => url.searchParams.get(name) ?? '';
    const chain = ask('group_by').split(',');
    const answers: Record<string, object> = {
      summary: { currency: 'UGX', period, previous: period, within_minutes: 10, cost_visible: false, cards: ['voided_sales', 'discounts'].map((metric) => ({ metric, tracked: true, count: 6, sales_affected: 6, value_minor: 1_800_000, previous_count: 2, previous_value_minor: 600_000, rate_per_100: '12.5', previous_rate_per_100: '4.0', share_of_sales_bp: 125 })) },
      groups: { metric: ask('metric'), group_by: ask('group_by'), level: ask('level'), levels: chain, next_level: chain[chain.indexOf(ask('level')) + 1], currency: 'UGX', has_more: false, items: ['One', 'Two', 'Three', 'Four'].map((n) => ({ key: `u${n}`, label: `Test Seller ${n}`, count: 5, sales_affected: 5, value_minor: 1_500_000, sales_count: 18, rate_per_100: '27.8' })) },
      records: { metric: ask('metric'), currency: 'UGX', has_more: false, items: [] },
      patterns: { ...period, min_events: 3, min_out_of: 10, items: [] },
    };
    return route.fulfill({ json: answers[url.pathname.split('/').pop() ?? ''] ?? {} });
  });
  await openShop(page, base, '/staff/retail/controls', theme);
  const line = page.locator('[data-tour=controls-tables] .rt-group-head, [data-tour=controls-tables] button').filter({ hasText: 'Test Seller Three' }).first();
  await line.waitFor();
  await line.evaluate((e) => window.scrollTo(0, e.getBoundingClientRect().top + window.scrollY - 300));
  const y = () => page.evaluate(() => Math.round(window.scrollY));
  const before = await y();
  await line.click();
  await page.waitForFunction(() => new URLSearchParams(window.location.search).size > 0);
  await page.waitForTimeout(400);
  const opened = await y();
  await page.goBack();
  await page.waitForTimeout(400);
  const back = await y();
  return [...(before === 0 ? ['the page was never scrolled'] : []), ...(Math.abs(opened - before) > 1 ? [`opened: the page moved from ${before} to ${opened}`] : []), ...(Math.abs(back - opened) > 1 ? [`Back: the page stands at ${back}, it was left at ${opened}`] : [])];
}

/** My requests of somebody who may not read the approvals (issue #1850): the sentence after sending leads there, and every request is whole. */
export async function ownRequests(page: Page, base: string, theme: string): Promise<string[]> {
  const row = (n: number, action_type: string, amount_minor: number) => ({
    id: SHOP.replace('a1', `b${n}`), action_type, branch_id: SHOP, status: 'pending', can_cancel: true, can_decide: false, currency: 'UGX', amount_minor, requested_at: '2026-12-31T10:00:00Z',
  });
  const waiting = [row(1, 'retail_sale_void', 120_450_000), row(2, 'retail_sale_return', 2_450_000), row(3, 'retail_expense', 45_000)];
  await page.route('**/api/v1/approvals/mine', (route) => route.fulfill({ json: { items: waiting } }));
  await page.route('**/api/v1/approvals/closed', (route) => route.fulfill({ json: { items: [{ ...waiting[2], id: SHOP.replace('a1', 'b4'), status: 'stale', decided_at: '2026-12-31T09:00:00Z', decision_note: 'This category or item is switched off.' }] } }));
  await openShop(page, base, '/staff/retail/expenses', theme);
  await page.evaluate(() => {
    const { queries } = window as unknown as { queries: { setQueriesData: (filter: object, change: (me?: { permissions: string[] }) => unknown) => void } };
    queries.setQueriesData({ queryKey: ['me'] }, (me) => me && { ...me, asks_approval: true, permissions: me.permissions.filter((p) => p !== 'core.approvals.read') });
  });
  await page.getByTestId('approval-waiting').getByRole('link', { name: 'See it, or cancel it, on My requests' }).click();
  await page.locator('.request-row').nth(2).waitFor();
  return page.evaluate(() => {
    const wrong: string[] = [];
    const wide = document.documentElement.scrollWidth - window.innerWidth;
    if (wide > 0) wrong.push(`the page is ${wide} wider than the screen`);
    for (const r of document.querySelectorAll<HTMLElement>('.request-row')) {
      const button = r.querySelector('button')?.getBoundingClientRect();
      if (!button || button.height < 44) wrong.push(`${r.textContent}: Cancel is ${Math.round(button?.height ?? 0)} high`);
      for (const part of r.querySelectorAll<HTMLElement>('p, span')) if (part.scrollWidth > part.clientWidth + 1 && getComputedStyle(part).display !== 'inline') wrong.push(`${part.textContent} is cut`);
    }
    return wrong;
  });
}
