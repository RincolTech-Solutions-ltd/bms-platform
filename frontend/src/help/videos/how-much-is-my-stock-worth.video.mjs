// How-to video and walkthrough test: how much is my stock worth (issue #1248, house style ADR-183 and ADR-252, test ADR-185). Next to its
// article, src/help/articles/how-much-is-my-stock-worth.md. Each step has a short `caption`, the words `say` and `run`, which really
// taps and types in the app while they are said; `d.see` checks what must show. Business evaluation is the server's own report (it
// is not in the retail mock), so `routes` answers it here with the Demo Shop seed's own stock (src/api/retail-mock-demo-shop.ts):
// Main Shop at cost 1,167,100 and at price 1,578,000, Back Store at cost 1,937,200 and at price 2,658,000; the profit made so far
// is made up for the video (450,000 this month at Main Shop, 35,000 of it today; 150,000 and 10,000 at Back Store).

import { menu } from './trade.mjs';

const MAIN = '00000000-0000-4000-8000-0000000000a1';
const STORE = '00000000-0000-4000-8000-0000000000a2';
const stock = (cost, price) => ({ at_cost_minor: cost, at_price_minor: price, expected_profit_minor: price - cost, over_cost_bp: Math.round(((price - cost) * 10000) / cost) });
const made = (period, today, daily) => ({
  period: { sales_minor: period * 4, profit_minor: period },
  today: { sales_minor: today * 4, profit_minor: today },
  run_rate: { sales_minor: daily * 120, profit_minor: daily * 30, avg_daily_sales_minor: daily * 4, avg_daily_profit_minor: daily, days_of_stock: '26.3', days_of_stock_capped: false },
});
const rice = { product_id: 'ds04', code: 'DS04', description: 'Rice 5kg bag', unit: 'piece', qty_on_hand: '12.000', period: { sales_minor: 92_000, profit_minor: 20_000 }, stock: stock(216_000, 276_000) };
const food = { category_id: 'food', category: 'Food', period: { sales_minor: 400_000, profit_minor: 90_000 }, stock: stock(602_500, 773_000), products_total: 1, products: [rice] };

/** Business evaluation as the server answers it for the Demo Shop: the cards without detail, a shop's categories with it. */
export async function evaluationRoutes(context) {
  await context.route(/\/api\/v1\/retail\/reports\/business-evaluation/, (route) => {
    const url = new URL(route.request().url());
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Kampala' });
    const main = { branch_id: MAIN, ...made(450_000, 35_000, 15_000), stock: stock(1_167_100, 1_578_000) };
    const store = { branch_id: STORE, ...made(150_000, 10_000, 5_000), stock: stock(1_937_200, 2_658_000) };
    const detail = url.searchParams.get('detail') !== 'false';
    const only = url.searchParams.get('branch_id');
    const branches = [main, store].filter((b) => !only || b.branch_id === only).map((b) => (detail ? { ...b, categories: b.branch_id === MAIN ? [food] : [] } : b));
    route.fulfill({
      json: {
        from: url.searchParams.get('from') ?? `${today.slice(0, 8)}01`, to: url.searchParams.get('to') ?? today, currency: 'UGX', top: 10, run_rate_days: 30,
        note: "An estimate from today's prices and the last 30 days of sales. It is not a forecast or a promise.",
        total: { ...made(600_000, 45_000, 20_000), stock: stock(3_104_300, 4_236_000) },
        branches,
      },
    });
  });
}

export default {
  article: 'how-much-is-my-stock-worth',
  title: 'How much is my stock worth?',
  outcome: 'You know what your stock cost and what it can sell for.',
  start: '/staff/retail/stock',
  // On staging the figures are the server's own and change every day, so the checks of this script would not hold there.
  stagingSkip: 'Business evaluation on staging shows the day\'s real figures, not the ones this script checks',
  routes: (context) => evaluationRoutes(context),
  steps: [
    {
      caption: 'Open What my stock is worth',
      say: 'To see what your stock is worth, tap Retail at the bottom, and under Reports, tap What my stock is worth.',
      async run(d) {
        await d.pause(900);
        await menu(d, 'What my stock is worth');
        await d.see(d.page.locator('main').getByText('All shops together').first(), 'the cards are shown');
      },
    },
    {
      caption: 'Made so far',
      say: 'Each shop has a card. At the top, the profit made so far this month. Main Shop made 450,000, and 35,000 of it today.',
      async run(d) {
        const hero = d.page.locator('main .ev-hero').first();
        await d.see(hero, 'Main Shop has made 450,000 this month');
        await d.scrollTo(hero);
        await d.show(hero);
      },
    },
    {
      caption: 'If you sell today\'s stock',
      say: 'Under it, what the stock is worth. Main Shop\'s stock cost you 1,167,100. At your prices it sells for 1,578,000, so you expect 410,900 more profit.',
      async run(d) {
        const cost = d.page.locator('main').getByText('UGX 1,167,100').first();
        await d.see(cost, 'Main Shop stock at cost is 1,167,100');
        await d.scrollTo(cost);
        await d.show(d.page.locator('main').getByText('UGX 410,900').first());
      },
    },
    {
      caption: 'All shops together',
      say: 'The last card adds up every shop. All your stock cost 3,104,300, and sells for 4,236,000.',
      async run(d) {
        const all = d.page.locator('main').getByText('UGX 4,236,000').first();
        await d.see(all, 'all shops at price is 4,236,000');
        await d.scrollTo(all);
        await d.show(all);
      },
    },
    {
      caption: 'Open a shop for the detail',
      say: 'To see the items behind it, tap a shop under By category and item, then a category. Here, Main Shop, then Food.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: /Main Shop/ }).first());
        await d.tap(d.page.getByRole('button', { name: /Food/ }).first());
        await d.see(d.page.locator('main').getByText('Rice 5kg bag').first(), 'the rice is listed under Food');
        await d.show(d.page.locator('main').getByText('Rice 5kg bag').first());
      },
    },
  ],
};
