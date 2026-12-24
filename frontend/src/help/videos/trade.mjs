// What the wholesale and trade video scripts share (walkthrough suite slice 2, ADR-185): opening a screen from the side menu, the
// full-screen item and supplier pickers, a line of a sale, and the customer ageing report of the wholesaler seed. The scripts run on
// the fabricated wholesaler (src/api/retail-mock-wholesaler.ts): a distributor of drinks, food and soap that sells by the carton
// and by the piece, at a wholesale and a retail price list, to shops and kiosks on account.

/** Taps Retail at the bottom of the screen, then the screen named `label` on its list (Price lists, Purchase orders, ...). */
export async function menu(d, label) {
  await d.tap(d.page.locator('nav').getByRole('link', { name: 'Retail', exact: true }).last(), { scroll: false });
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  await d.tap(d.page.locator('main').getByRole('link', { name: new RegExp(`^${escaped}\\b`) }).first());
}

/** Taps a full-screen picker's button, types `search` and taps the row holding `name` (an item, a supplier, a customer). */
export async function pick(d, button, search, name) {
  await d.tap(button);
  await d.type(d.page.locator('.ip-box input'), search, { clear: false });
  await d.tap(d.page.locator('.ip-screen [role=option]').filter({ hasText: name }).first(), { scroll: false });
}

/** The item picker of a form: "Find an item by name, code or category". */
export const itemPicker = (page) => page.getByRole('button', { name: /by name, code or category/ }).first();

/** Taps a unit of line `i` of a sale or a quotation, such as /^By the carton/ (issue #1502). */
export const sellBy = (d, i, unit) => d.tap(d.page.locator(`#unit-${i}`).getByRole('radio', { name: unit }));

/** Opens the Customer row of Sell and chooses `name`; the row then shows who it is. */
export async function saleCustomer(d, name) {
  const row = d.page.locator('[data-tour="sale-customer"]');
  await d.tap(row.getByRole('button', { name: /^Customer/ }));
  await d.choose(d.page.getByLabel('Customer (optional): sets the price list'), name);
  await d.see(row.getByRole('button', { name: `Customer ${name}` }), `the row says ${name}`);
}

/** The sale's line of an item: its card on Record a sale. */
export const saleLine = (page, name) => page.locator('main li, main .sale-line, main article').filter({ has: page.getByText(name, { exact: true }) }).first();

/**
 * The customer ageing report as the server answers it for the wholesaler seed: the ageing is the server's own report (it is not in
 * the retail mock), so a script that shows it answers it here with the seed's credit sales, aged as of today. The figures follow
 * the seed: Kato General Store owes 400,000 for soap 52 days ago on 30 days' terms (22 days late) and 200,000 for soda 12 days ago
 * (not due); Hilltop Mini Market 176,000 for sugar 75 days ago on 14 days' terms (61 days late) and 258,000 for oil 20 days ago
 * (6 days late); Sunrise Kiosk 240,000 for soda 3 days ago on 7 days' terms (not due).
 */
/**
 * The screens of the server that the wholesale videos pass and the retail mock does not answer, answered in the browser with the
 * seed's own figures: the Retail tab's sales summary at its foot (an empty week: the videos are not about it, and an error box would
 * show), and with `ageing` the customer ageing report.
 */
export async function tradeRoutes(context, { ageing = false } = {}) {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Kampala' });
  await context.route(/\/api\/v1\/retail\/reports\/dashboard/, (route) =>
    route.fulfill({ json: { currency: 'UGX', date: today, profit_visible: false, days: [], shops: [], last7_sales_minor: 0, last7_received_minor: 0, last30_sales_minor: 0, last30_received_minor: 0 } }));
  if (ageing) await ageingRoutes(context);
}

export async function ageingRoutes(context) {
  const row = (customer_id, name, limit, terms, sales, oldest, a) => ({
    customer_id, name, credit_limit_minor: limit, terms_days: terms, sale_count: sales, oldest_overdue_days: oldest, over_limit: false,
    ageing: { not_due_minor: 0, days1_to30_minor: 0, days31_to60_minor: 0, days61_to90_minor: 0, over90_minor: 0, ...a, owed_minor: Object.values(a).reduce((s, v) => s + v, 0) },
  });
  const customers = [
    row('ageing-hilltop', 'Hilltop Mini Market', 1_000_000, 14, 2, 61, { days1_to30_minor: 258_000, days61_to90_minor: 176_000 }),
    row('ageing-kato', 'Kato General Store', 2_000_000, 30, 2, 22, { not_due_minor: 200_000, days1_to30_minor: 400_000 }),
    row('ageing-sunrise', 'Sunrise Kiosk', 300_000, 7, 1, 0, { not_due_minor: 240_000 }),
  ];
  const keys = ['not_due_minor', 'days1_to30_minor', 'days31_to60_minor', 'days61_to90_minor', 'over90_minor', 'owed_minor'];
  const totals = Object.fromEntries(keys.map((k) => [k, customers.reduce((s, c) => s + c.ageing[k], 0)]));
  await context.route(/\/api\/v1\/retail\/reports\/customer-ageing/, (route) =>
    route.fulfill({ json: { as_of: new Date().toISOString().slice(0, 10), currency: 'UGX', top: 20, customer_count: customers.length, customers, totals } }));
}

/**
 * Why the wholesale scripts do not run on staging yet (ADR-185): the staging wholesaler `tradedemo` holds other made-up items,
 * customers and orders than the wholesaler seed, and its walkthrough login (WALKTHROUGH_TRADEDEMO_LOGIN and _PASSWORD) is not added.
 */
export const TRADEDEMO_SKIP = 'tradedemo does not hold the wholesaler seed (its items, customers and orders) yet, and its walkthrough login is not added';

/** Sets a date field to `days` from today (a phone's date picker is not filmed): the ring shows on it while the date goes in. */
export async function dateIn(d, target, days) {
  const day = new Date(Date.now() + days * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Africa/Kampala' });
  await d.show(target);
  await target.fill(day);
  await target.dispatchEvent('change');
  await d.pause(600);
}
