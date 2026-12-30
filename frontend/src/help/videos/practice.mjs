// The figures of the server's own reports in the how-to videos (issue #1773, ADR-252). The retail mock keeps the shop's records but
// not the server's reports, and an unanswered report shows an error box or zeros on a screen a video passes. So every video on a
// mock seed answers them here with one set of made-up figures that fit each other, on the seed's own shops and items. A script whose
// subject is one of these reports still answers it itself (`routes`), and that answer wins.

const MAIN = '00000000-0000-4000-8000-0000000000a1';
/** Today at the business, and `days` before it. */
const day = (days = 0) => new Date(Date.now() - days * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Africa/Kampala' });

/** The best sellers of each seed, with their prices in the seed; a shop on its first day has sold nothing. */
const TOP = {
  'demo-shop': [['Rice 5kg bag', 'piece', 23_000, 6], ['Cooking oil 1 litre', 'piece', 8_000, 11], ['Sugar 1kg packet', 'piece', 5_000, 14]],
  'clothes-shop': [['School shirt', 'piece', 20_000, 9], ['Bed sheet', 'piece', 45_000, 3], ['Baby bodysuit', 'piece', 10_000, 7]],
  wholesaler: [['Soda 300ml', 'piece', 1_000, 480], ['Cooking oil 1 litre', 'piece', 8_000, 48], ['Sugar 1kg packet', 'piece', 4_800, 60]],
};
/** Sales of the last seven days and the seven before, today last, as a share of a usual day in thousandths. */
const WEEK = [880, 940, 1010, 1120, 1390, 760, 1000];
const BEFORE = [820, 900, 930, 1050, 1280, 700, 910];
const USUAL = { 'demo-shop': 486_000, 'clothes-shop': 624_000, wholesaler: 2_140_000 };

const sum = (values) => values.reduce((a, b) => a + b, 0);
const share = (total, thousandths) => Math.round((total * thousandths) / 1_000_000) * 1000;

/** Today's figures of a seed: what was sold, the part paid at once, the part on credit, the profit. */
function today(seed) {
  const sales = USUAL[seed] ?? 0;
  const credit = share(sales, 150);
  return { sales_minor: sales, sale_count: sales === 0 ? 0 : 27, cash_minor: sales - credit, credit_minor: credit, gross_profit_minor: share(sales, 210) };
}

/** The shop dashboard at the top of Retail (ADR-053), over its last seven days. */
export function dashboard(seed) {
  const usual = USUAL[seed] ?? 0;
  const now = today(seed);
  const series = WEEK.map((s, i) => ({ start: day(6 - i), sales_minor: share(usual, s), previous_sales_minor: share(usual, BEFORE[i]) }));
  const total = (key) => sum(series.map((p) => p[key]));
  const sales = total('sales_minor');
  const before = total('previous_sales_minor');
  const count = usual === 0 ? 0 : 184;
  return {
    currency: 'UGX', date: day(), profit_visible: true, today: now, days: [],
    last7_sales_minor: sales, last7_received_minor: share(sales, 880), last30_sales_minor: sales * 4, last30_received_minor: share(sales * 4, 900),
    range: {
      period: '7d', from: day(6), to: day(), previous_from: day(13), previous_to: day(7), group: 'day', series,
      current: { sales_minor: sales, sale_count: count, gross_profit_minor: share(sales, 210), ...(count > 0 ? { average_sale_minor: Math.round(sales / count / 100) * 100 } : {}) },
      previous: { sales_minor: before, sale_count: count === 0 ? 0 : 171, gross_profit_minor: share(before, 208), ...(count > 0 ? { average_sale_minor: Math.round(before / 171 / 100) * 100 } : {}) },
    },
    shops: usual === 0 ? [] : [{ branch_id: MAIN, range_sales_minor: sales, previous_sales_minor: before, range_gross_profit_minor: share(sales, 210) }],
  };
}

/** The shop's part of Home (ADR-076); `sold` replaces the day's sales, all in cash, for a script that made its own. */
export function home(seed, sold) {
  const now = sold ? { ...sold, cash_minor: sold.sales_minor } : today(seed);
  const top = (sold?.top ?? TOP[seed] ?? []).map(([label, unit, price, qty], i) => ({ item_id: `top-${i}`, label, unit, qty: `${qty}.000`, sales_minor: price * qty }));
  const cash = sold ? now.cash_minor : share(now.cash_minor, 700);
  return {
    currency: 'UGX', date: day(), week_from: day(6), low_stock: 0, open_orders: 0,
    sales_today: { sales_minor: now.sales_minor, sale_count: now.sale_count },
    takings: { total_minor: now.cash_minor, methods: now.cash_minor === 0 ? [] : [{ method: 'cash', amount_minor: cash, sales_minor: cash }, ...(cash === now.cash_minor ? [] : [{ method: 'mobile_money', amount_minor: now.cash_minor - cash, sales_minor: now.cash_minor - cash }])] },
    // The wholesaler's three accounts owe what its seed says (src/api/retail-mock-wholesaler.ts).
    credit_owed: seed === 'wholesaler' ? { owed_minor: 1_274_000, customers: 3, sales: 5, oldest_due_date: day(61) } : { owed_minor: 0, customers: 0, sales: 0 },
    top_items: { today: top, week: top.map((t) => ({ ...t, qty: `${Number.parseFloat(t.qty) * 6}.000`, sales_minor: t.sales_minor * 6 })) },
  };
}

/** Each item in each shop (issue #1266) of the Demo Shop this month: its first sellers, the store that sells nothing itself left at what it holds. */
export function itemByShop() {
  const STORE = '00000000-0000-4000-8000-0000000000a2';
  const cell = (branch_id, sold, price, cost, held) => ({
    branch_id, qty_sold: `${sold}.000`, sales_minor: sold * price, gross_profit_minor: sold * (price - cost), profit_after_damage_minor: sold * (price - cost), qty_purchased: '0.000', purchases_minor: 0,
    qty_used_or_spoilt: '0.000', used_or_spoilt_cost_minor: 0, qty_in_stock: `${held}.000`, stock_at_cost_minor: held * cost, stock_at_price_minor: held * price,
  });
  const add = (cells, branch_id) => cells.reduce((all, c) => {
    for (const [k, v] of Object.entries(c)) if (typeof v === 'number') all[k] = (all[k] ?? 0) + v;
    return all;
  }, branch_id ? { branch_id } : {});
  const rows = [['DS04', 'Rice 5kg bag', 23_000, 18_000, 34, 12, 20], ['DS05', 'Cooking oil 1 litre', 8_000, 6_500, 61, 24, 36], ['DS03', 'Sugar 1kg packet', 5_000, 4_200, 78, 40, 50]]
    .map(([code, label, price, cost, sold, shop, store]) => {
      const shops = [cell(MAIN, sold, price, cost, shop), cell(STORE, 0, price, cost, store)];
      return { id: code, code, label, unit: 'piece', shops, total: { ...add(shops), qty_sold: `${sold}.000`, qty_in_stock: `${shop + store}.000`, qty_purchased: '0.000', qty_used_or_spoilt: '0.000' } };
    });
  const shop_totals = [MAIN, STORE].map((id, i) => add(rows.map((r) => r.shops[i]), id));
  return {
    currency: 'UGX', from: `${day().slice(0, 8)}01`, to: day(), top: 50, items_total: rows.length, profit_visible: true, stock_visible: true,
    branches: [{ id: MAIN, code: 'MS', name: 'Main Shop' }, { id: STORE, code: 'ST', name: 'Back Store' }], by_product_branch: rows, shop_totals, total: add(shop_totals),
  };
}

/** Answers the server's reports for the script's seed. */
export async function practiceRoutes(context, seed = 'demo-shop') {
  await context.route(/\/api\/v1\/retail\/reports\/dashboard/, (route) => route.fulfill({ json: dashboard(seed) }));
  await context.route(/\/api\/v1\/retail\/reports\/home/, (route) => route.fulfill({ json: home(seed) }));
  // Where money is leaking (ADR-195) finds nothing in a tidy shop.
  await context.route(/\/api\/v1\/retail\/leakage(\?|$)/, (route) => route.fulfill({ json: { currency: 'UGX', recent_from: day(29), recent_to: day(), base_from: day(119), base_to: day(30), findings: [], write_up: { lines: [] } } }));
  await context.route(/\/api\/v1\/retail\/reports\/item-by-shop/, (route) => route.fulfill({ json: itemByShop() }));
  // The lowest stock to keep, worked out from the sales (My stock, Low): the levels of the seed stand.
  await context.route(/\/api\/v1\/retail\/stock\/minimum-suggestions/, (route) => route.fulfill({ json: { branch_id: MAIN, can_set: true, window_days: 60, items: [] } }));
  // Names while an item is typed (ADR-186): the names of the videos are right already.
  await context.route(/\/api\/v1\/retail\/naming\/suggestions/, (route) => route.fulfill({ json: { checks: [], ai: [], ai_status: 'off' } }));
}
