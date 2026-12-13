// Issue #1068: the pictures in docs/ui/full-item-names, at 412x900 (phone, 2x, touch), from the retail mock, with reduced motion.
// Three colours of one roll whose names differ only at their end are added through the mock's own API (fabricated names), then
// the sell search and the Count stock search are opened on "sunbird flex". Every name must show whole (no ellipsis), every row must
// end above the next one, and no page may scroll sideways; a miss is printed and fails the run.
//
//   VITE_DEV_TENANT=demo VITE_RETAIL_MOCK=1 npx vite --port 5174
//   node scripts/full-item-names-screenshots.mjs

import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const BASE = process.env.NAMES_URL ?? 'http://localhost:5174';
const OUT = new URL('../../docs/ui/full-item-names/', import.meta.url);
mkdirSync(OUT, { recursive: true });

const NAMES = [
  'Test Brand / Sunbird Flex Coil 1.5mm x 50m - Black',
  'Test Brand / Sunbird Flex Coil 1.5mm x 50m - Yellow Green',
  'Test Brand / Sunbird Flex Coil 1.5mm x 50m - Red',
];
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

/** Opens a screen inside the app, so the mock keeps the items added: a reload would start it afresh. */
async function go(page, path) {
  await page.evaluate((to) => {
    window.history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
  await page.waitForTimeout(1200);
  await noTour(page);
}

/** Every option of the open picker: its name shows whole and it ends above the next one. */
async function check(page, name) {
  if ((await page.locator('.ip-local').count()) === 0) problems.push(`${name}: not the windowed list of the phone`);
  const rows = await page.locator('.ip-screen [role=option]').evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect();
    // Issue #1072: the cut is read on a block. Count stock's name is an inline strong, whose scroll and client widths are always 0, so
    // its row is read on the .cb-text block that holds it; the sale picker's .pr-name is a block of its own.
    const n = el.querySelector('.pr-name') ?? el.querySelector('.cb-text');
    const s = n ? getComputedStyle(n) : null;
    return { top: r.top, bottom: r.bottom, text: el.textContent ?? '', cut: n && s ? n.clientWidth === 0 || n.scrollWidth > n.clientWidth + 1 || s.textOverflow === 'ellipsis' || s.whiteSpace === 'nowrap' : true };
  }));
  for (const want of NAMES) if (!rows.some((r) => r.text.includes(want))) problems.push(`${name}: "${want}" not shown whole`);
  rows.forEach((r, i) => {
    if (r.cut) problems.push(`${name}: row ${i + 1} cuts its name`);
    const next = rows[i + 1];
    if (next && r.bottom > next.top + 0.5) problems.push(`${name}: row ${i + 1} runs into row ${i + 2}`);
  });
  if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) problems.push(`${name}: the page scrolls sideways`);
}

async function shot(page, name) {
  await page.waitForTimeout(600);
  await check(page, name);
  await page.screenshot({ path: new URL(`${name}-412.png`, OUT).pathname, fullPage: false });
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 412, height: 900 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: 'reduce', locale: 'en-GB' });
const page = await ctx.newPage();
await page.goto(`${BASE}/staff/retail/stock`);
await page.waitForLoadState('networkidle');
await noTour(page);
// The three colours, through the mock's own API in the page (the same module instance the screens read).
await page.evaluate(async (names) => {
  const { retail } = await import('/src/api/retail.ts');
  const [category] = await retail.listCategories();
  const unit = (await retail.listUnits()).find((u) => /roll/i.test(u.name)) ?? (await retail.listUnits())[0];
  for (const description of names) await retail.createProduct({ description, category_id: category.id, unit_id: unit.id, sell_minor: 85000, cost_minor: 60000 });
}, NAMES);

await go(page, '/staff/retail/sale');
await page.getByRole('button', { name: /by name, code or category/ }).first().click();
await page.locator('.ip-box input').fill('sunbird flex');
await page.locator('.ip-screen [role=option]').first().waitFor();
await shot(page, 'sell-search');
// The picker's own Back: the staff bar has a Back arrow too since issue #1075.
await page.locator('.ip-back').click();

await go(page, '/staff/retail/stocktake');
await page.getByRole('button', { name: /by name, code or category/ }).first().click();
await page.locator('.ip-box input').fill('sunbird flex');
await page.locator('.ip-screen [role=option]').first().waitFor();
await shot(page, 'count-stock-search');

await browser.close();
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Pictures in ${OUT.pathname}`);
