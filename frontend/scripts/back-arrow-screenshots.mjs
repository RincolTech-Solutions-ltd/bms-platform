// Issue #1075: the pictures in docs/ui/back-arrow-1075, at 412x900 (phone, 2x, touch), from the retail mock, with reduced motion.
// The sales summary and the sale lines are fixture data stubbed into the page (fabricated names and amounts), so All sales
// drills the whole default chain: shop, year, month, salesperson, day, category, item, then the item's sale lines. One picture
// per level with the back arrow at the top left; then the arrow is pressed once per level and each press must show the level
// above, with the address's `drill` one entry shorter. The arrow must be a 48px target named Back, no page may scroll
// sideways, and Home must have no arrow; a miss is printed and fails the run. Fabricated data only (the mock's).
//
//   VITE_DEV_TENANT=demo VITE_RETAIL_MOCK=1 npx vite --port 5174
//   node scripts/back-arrow-screenshots.mjs

import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const BASE = process.env.BACK_URL ?? 'http://localhost:5174';
const OUT = new URL('../../docs/ui/back-arrow-1075/', import.meta.url);
mkdirSync(OUT, { recursive: true });
const problems = [];

async function noTour(page) {
  const close = page.getByRole('button', { name: 'Close the tour' });
  try {
    await close.waitFor({ timeout: 1500 });
    await close.click();
  } catch {
    // No tour this time.
  }
}

const depth = (page) => page.evaluate(() => JSON.parse(new URLSearchParams(window.location.search).get('drill') ?? '[]').length);

async function checkArrow(page, name) {
  const arrow = page.getByTestId('back-arrow');
  if ((await arrow.count()) !== 1) {
    problems.push(`${name}: no back arrow`);
    return;
  }
  const box = await arrow.boundingBox();
  if (!box || box.width < 48 || box.height < 48) problems.push(`${name}: the arrow is smaller than 48px (${box?.width}x${box?.height})`);
  if (box && box.x > 60) problems.push(`${name}: the arrow is not at the top left (x ${box.x})`);
  if ((await arrow.textContent())?.trim() !== 'Back') problems.push(`${name}: the arrow is not named Back`);
  if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) problems.push(`${name}: the page scrolls sideways`);
}

async function shot(page, name) {
  await page.waitForTimeout(600);
  await checkArrow(page, name);
  await page.screenshot({ path: new URL(`${name}-412.png`, OUT).pathname, fullPage: false });
}

/** Taps the first row of the level on screen that is not All, and waits for the address to go one level deeper. */
async function tapFirst(page) {
  const before = await depth(page);
  const rows = page.locator('.rt-drill-list .list-row');
  await rows.first().waitFor();
  const count = await rows.count();
  await rows.nth(count > 1 ? 1 : 0).click();
  await page.waitForFunction((d) => JSON.parse(new URLSearchParams(window.location.search).get('drill') ?? '[]').length > d, before);
  await page.waitForTimeout(500);
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 412, height: 900 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: 'reduce', locale: 'en-GB' });
const page = await ctx.newPage();
// Every shop at the top of the page, so the shop is the drill-down's first level (the mock session's user, fabricated).
await page.goto(`${BASE}/staff/retail`);
await page.evaluate(async () => {
  const { saveBranch } = await import('/src/auth/branch.ts');
  saveBranch('00000000-0000-4000-8000-0000000000f1', 'all');
});
await page.reload();
await page.waitForLoadState('networkidle');
await noTour(page);
if ((await page.getByTestId('back-arrow').count()) !== 0) problems.push('home: an arrow on Home');
await page.screenshot({ path: new URL('home-412.png', OUT).pathname, fullPage: false });

// Fixture data for every level of the chain (fabricated), stubbed into the page's own retail adapter.
await page.evaluate(async () => {
  const { retail } = await import('/src/api/retail.ts');
  const g = (key, label, total, count, over = {}) => ({ key, label, total_minor: total, sales_count: count, voided_count: 0, ...over });
  const LEVELS = {
    branch: [g('b1', 'Test Shop Gayaza', 1_264_000, 46), g('b2', 'Test Shop Wampewo', 418_000, 17)],
    year: [g('2026', '2026', 1_264_000, 46, { period: '2026', from: '2026-01-01', to: '2026-12-31' })],
    month: [g('2026-12', '2026-12', 512_000, 19, { period: '2026-12', from: '2026-12-01', to: '2026-12-31' }), g('2026-11', '2026-11', 752_000, 27, { period: '2026-11', from: '2026-11-01', to: '2026-11-30' })],
    seller: [g('u1', 'Test Seller Esther', 341_000, 12), g('u2', 'Test Seller Moses', 171_000, 7)],
    day: [g('2026-12-11', '2026-12-11', 96_000, 4, { period: '2026-12-11', from: '2026-12-11', to: '2026-12-11' }), g('2026-12-10', '2026-12-10', 75_000, 3, { period: '2026-12-10', from: '2026-12-10', to: '2026-12-10' })],
    category: [g('c1', 'Test Category Cables and wires', 61_000, 3), g('c2', 'Test Category Bulbs', 35_000, 2)],
    item: [g('p1', 'Test Brand Copper Cable 2.5mm x 100m Red', 45_000, 2), g('p2', 'Test Brand Twin Flex 1.5mm', 16_000, 1)],
    variant: [g('p1', 'Test Brand Copper Cable 2.5mm x 100m Red', 45_000, 2)],
  };
  retail.salesSummary = async (q) => {
    const chain = q.chain ?? [q.level];
    const next = chain[chain.indexOf(q.level) + 1];
    return { group_by: q.level, levels: chain, ...(next ? { next_level: next } : {}), currency: 'UGX', has_more: false, items: LEVELS[q.level] ?? [] };
  };
  const line = (id, total, qty) => ({ id, line_no: 1, product_id: 'p1', description: 'Test Brand Copper Cable 2.5mm x 100m Red', qty, unit_price_minor: total / Number(qty), line_total_minor: total });
  const sale = (id, no, time, total, qty) => ({ id, sale_no: no, branch_id: 'b1', sale_date: '2026-12-11', created_at: `2026-12-11T${time}:00Z`, payment_method: 'cash', status: 'completed', total_minor: total, paid_minor: total, balance_minor: 0, historical: false, lines: [line(`l-${id}`, total, qty)] });
  const sales = [sale('s1', 'S-HQ-000201', '09:10', 30_000, '2'), sale('s2', 'S-HQ-000207', '14:35', 15_000, '1')];
  retail.listSales = async () => ({ items: sales, next_cursor: null });
});

// Into All sales inside the app, so the arrow has an earlier step to go back to.
await page.evaluate(() => {
  window.history.pushState(window.history.state, '', '/staff/retail/sales');
  window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
});
await page.waitForTimeout(1500);
await noTour(page);
await shot(page, 'sales-first-level');

// Shop, year, month, salesperson, day, category, then the item: seven levels, the last opening the item's sale lines.
const NAMES = ['shop', 'year', 'month', 'salesperson', 'day', 'category', 'item-lines'];
const levels = [];
for (const name of NAMES) {
  if ((await page.locator('.rt-drill-list .list-row').count()) === 0) break;
  await tapFirst(page);
  levels.push(await depth(page));
  await shot(page, `sales-${levels.length}-${name}`);
}
if (levels.length < NAMES.length) problems.push(`only ${levels.length} levels could be opened, not ${NAMES.length}`);
if ((await page.getByText('Test Brand Copper Cable 2.5mm x 100m Red').count()) === 0) problems.push('the item level does not show the item');

// Back one level per press.
for (let d = levels.at(-1) ?? 0; d > 0; d--) {
  await page.getByTestId('back-arrow').click();
  await page.waitForFunction((want) => JSON.parse(new URLSearchParams(window.location.search).get('drill') ?? '[]').length === want, d - 1).catch(() => problems.push(`back from level ${d} did not go to level ${d - 1}`));
}
await page.waitForTimeout(600);
await shot(page, 'sales-back-to-top');

await browser.close();
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Pictures in ${OUT.pathname}`);
