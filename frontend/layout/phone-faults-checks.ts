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

/** A purchase order sent to its supplier: the message that says so, and its place on the screen. */
export async function sentMessage(page: Page, base: string, theme: string): Promise<string[]> {
  await openShop(page, base, '/staff/retail/purchase-orders', theme);
  const id = await page.evaluate(async (shop) => {
    const { shopApi } = window as unknown as Shop;
    await shopApi.changeCapabilities({ purchasing: true }, (await shopApi.capabilities()).version);
    const [[supplier], [item]] = await Promise.all([shopApi.listSuppliers(), shopApi.listProducts({})]);
    return (await shopApi.createPurchaseOrder({ supplier_id: supplier?.id, branch_id: shop, lines: [{ product_id: item?.id, qty: '4', cost_minor: 185_000 }] }, 'layout-order')).id ?? '';
  }, SHOP);
  await page.evaluate((to) => (window as unknown as Shop).appRouter.navigate({ to }), `/staff/retail/purchase-orders/${id}`);
  await page.getByRole('button', { name: 'Send to the supplier' }).click();
  const toast = page.locator('.toast').filter({ hasText: 'You can now receive goods against it.' });
  await toast.waitFor();
  await toast.evaluate((t) => Promise.all(t.getAnimations().map((a) => a.finished)));
  return toast.evaluate((t) => {
    const at = t.getBoundingClientRect();
    const wrong: string[] = [];
    if (at.left < 8 || at.right > window.innerWidth - 8) wrong.push(`the message runs from ${Math.round(at.left)} to ${Math.round(at.right)} on a screen ${window.innerWidth} wide`);
    if (t.scrollWidth > t.clientWidth + 1) wrong.push('its words are cut');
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
