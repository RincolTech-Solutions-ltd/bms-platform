// Issue #1080: the pictures in docs/ui/prices-and-packs-1080, at 412x900 (phone, 2x, touch), from the retail mock, with reduced
// motion: the menu's Prices and packs group with a line under each row, the same heading on the Retail page, Items opened from
// Cartons and boxes with its one line, the item page's one way to add a pack, and Buy stock with a box that is set up and no
// hint; issue #1083 adds feature search finding Cartons and boxes. Fabricated data only: an invented socket with a box of 10 pieces is added through the mock's own API in the page.
//
//   VITE_DEV_TENANT=demo VITE_RETAIL_MOCK=1 VITE_RETAIL_MOCK_CAPS=units,price_lists,customer_accounts,documents,purchasing npx vite --port 5174
//   node scripts/prices-and-packs-screenshots.mjs

import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const BASE = process.env.PACKS_URL ?? 'http://localhost:5174';
const OUT = new URL('../../docs/ui/prices-and-packs-1080/', import.meta.url);
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 412, height: 900 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: 'reduce', locale: 'en-GB' });
const page = await ctx.newPage();

async function noTour() {
  const close = page.getByRole('button', { name: 'Close the tour' });
  try {
    await close.waitFor({ timeout: 1500 });
    await close.click();
  } catch {
    // No tour this time.
  }
}

/** Opens a page inside the app without a page load, so the mock keeps what was added. */
async function spa(path) {
  await page.evaluate((to) => {
    window.history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
  await page.waitForTimeout(1500);
  await noTour();
}

async function shot(name) {
  await page.waitForTimeout(500);
  const scroll = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  if (scroll) console.warn(`${name}: the page scrolls sideways`);
  await page.screenshot({ path: new URL(`${name}-412.png`, OUT).pathname, fullPage: false });
}

async function at(selector, by = 0, block = 'start') {
  await page.locator(selector).first().evaluate((e, b) => e.scrollIntoView({ block: b }), block);
  if (by) await page.evaluate((y) => window.scrollBy(0, y), by);
}

const toastGone = () => page.locator('.toast').waitFor({ state: 'detached', timeout: 15000 }).catch(() => undefined);

await page.goto(`${BASE}/staff/retail`);
await page.waitForLoadState('networkidle');
await noTour();
await page.evaluate(async () => {
  const { retail } = await import('/src/api/retail.ts');
  const cats = await retail.listCategories();
  const units = await retail.listUnits();
  const unit = async (name) => units.find((u) => u.name.toLowerCase() === name.toLowerCase())?.id ?? (await retail.createUnit(name)).id;
  const piece = await unit('Piece');
  const box = await unit('Box');
  await unit('Carton');
  const made = await retail.createProduct({ description: 'Test 13A Socket', category_id: cats[0].id, unit_id: piece, sell_minor: 6500, cost_minor: 5000 });
  await retail.addPack(made.id, { unit_id: box, holds_unit_id: piece, holds_qty: 10, purpose: 'both', usual_buy: true });
});

// 1. Part 4: the menu's Prices and packs group, each row with its one line.
await page.getByRole('button', { name: /^Menu|Open the menu/ }).first().click();
await page.waitForTimeout(800);
await page.locator('.side-menu-panel [data-tour="nav-prices-packs"]').first().evaluate((e) => e.scrollIntoView({ block: 'center' }));
await shot('01-menu-prices-and-packs');

// 2. Part 1: Cartons and boxes opens Items with its line.
await page.locator('.side-menu-panel').getByRole('link', { name: 'Cartons and boxes' }).click();
await page.waitForTimeout(1500);
await noTour();
await page.evaluate(() => window.scrollTo(0, 0));
await shot('02-items-from-cartons-and-boxes');

// 3. Part 4: the same heading on the Retail page.
await spa('/staff/retail');
await at('[data-tour="retail-prices-tiles"]', -80);
await shot('03-retail-page-prices-and-packs');

// 4. Part 2: the item page, one way to add a pack, with It holds, Used for and the price.
await spa('/staff/retail/catalogue/products');
await page.getByLabel(/Find|Search/).first().fill('Test 13A');
await page.waitForTimeout(800);
const edit = page.getByRole('button', { name: 'Edit Test 13A Socket' });
await ((await edit.count()) > 0 ? edit : page.getByRole('button', { name: /^Test 13A Socket/ })).first().click();
await page.waitForTimeout(1200);
await page.getByRole('button', { name: 'Add a carton, box or other pack' }).click();
const form = page.locator('[data-testid="ladder-add"]');
await form.getByLabel(/^The pack/).selectOption({ label: 'Carton' });
await form.getByLabel('How many boxes in one carton').fill('12');
await at('[data-testid="ladder-add"]', -140);
await shot('04-item-add-a-pack');
await page.evaluate(() => window.scrollBy(0, 520));
await shot('05-item-add-a-pack-price');

// 5. Part 3: Buy stock with the box chosen and no hint.
await spa('/staff/retail/restock');
// On a phone the item picker opens full screen: tap it, then type in its search.
await page.locator('#restock-search-open').click();
await page.waitForTimeout(500);
await page.keyboard.type('Test 13A');
await page.getByRole('option', { name: /^Test 13A Socket/ }).first().click();
await page.waitForTimeout(800);
await toastGone();
await at('#unit-0', 0, 'center');
await shot('06-buy-stock-box-no-hint');

// 7. Issue #1083: feature search keeps Cartons and boxes beside Items, with the menu's line, and opens Items with packs=yes.
await spa('/staff');
await page.locator('[data-tour="feature-search"]').first().click();
await page.waitForTimeout(600);
await page.keyboard.type('carton');
await page.waitForTimeout(800);
await shot('07-feature-search-cartons-and-boxes');

await ctx.close();
await browser.close();
