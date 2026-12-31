// How-to video and walkthrough test: see my profit by year, month and day (issue #1255, house style ADR-183 and ADR-252, test ADR-185). Next to
// its article, src/help/articles/see-my-profit-by-year-month-and-day.md. Each step has a short `caption`, the words `say` and `run`,
// which really taps in the app while they are said; `d.see` checks what must show. The profit drill is the server's own report (it
// is not in the retail mock), so `routes` answers it here, over the cards of how-much-is-my-stock-worth: made up figures for the
// Demo Shop, 2025 and 2026, November and December 2026.

import { menu } from './trade.mjs';
import { evaluationRoutes } from './how-much-is-my-stock-worth.video.mjs';

const figures = (sales, cost, ownUse, badDebts, expenses) => {
  const gross = sales - cost;
  const net = gross - ownUse - badDebts - expenses;
  return {
    sales_minor: sales, cost_minor: cost, gross_minor: gross, own_use_minor: ownUse, bad_debts_minor: badDebts, expenses_minor: expenses, net_minor: net,
    gross_margin_bp: Math.round((gross * 10000) / sales), net_margin_bp: Math.round((net * 10000) / sales),
  };
};
const statement = (f, owed) => ({ figures: f, expense_categories: [{ category: 'Rent', amount_minor: Math.round(f.expenses_minor * 0.6) }, { category: 'Transport', amount_minor: f.expenses_minor - Math.round(f.expenses_minor * 0.6) }], other_expenses_minor: 0, still_owed_minor: owed });
const YEARS = {
  group: 'year', currency: 'UGX',
  periods: [
    { start: '2025-01-01', end: '2025-12-31', figures: figures(9_000_000, 6_600_000, 60_000, 40_000, 1_200_000) },
    { start: '2026-01-01', end: '2026-12-31', figures: figures(12_000_000, 8_500_000, 90_000, 60_000, 1_500_000) },
  ],
  statement: statement(figures(21_000_000, 15_100_000, 150_000, 100_000, 2_700_000), 350_000),
};
const MONTHS = {
  group: 'month', from: '2026-01-01', to: '2026-12-31', currency: 'UGX',
  periods: [
    { start: '2026-11-01', end: '2026-11-30', figures: figures(1_400_000, 1_000_000, 10_000, 0, 150_000) },
    { start: '2026-12-01', end: '2026-12-31', figures: figures(1_800_000, 1_300_000, 20_000, 30_000, 200_000) },
  ],
  statement: statement(figures(12_000_000, 8_500_000, 90_000, 60_000, 1_500_000), 300_000),
};

/** Business evaluation's cards, and the profit drill by year and by month. */
export async function profitRoutes(context) {
  await evaluationRoutes(context);
  // Set after the cards' route, so it answers the drill's own address first.
  await context.route(/\/api\/v1\/retail\/reports\/business-evaluation\/profit/, (route) => {
    const url = new URL(route.request().url());
    route.fulfill({ json: url.searchParams.get('group') === 'month' ? MONTHS : YEARS });
  });
}

export default {
  article: 'see-my-profit-by-year-month-and-day',
  title: 'How do I see my profit by year, month and day?',
  outcome: 'You can follow your profit from the year to the day.',
  start: '/staff/retail/stock',
  // On staging the figures are the server's own and change every day, so the checks of this script would not hold there.
  stagingSkip: 'Business evaluation on staging shows the day\'s real figures, not the ones this script checks',
  routes: (context) => profitRoutes(context),
  steps: [
    {
      caption: 'Open What my stock is worth',
      say: 'To see your profit over time, tap Retail at the bottom, and under Reports, tap What my stock is worth.',
      async run(d) {
        await d.pause(900);
        await menu(d, 'What my stock is worth');
        await d.see(d.page.locator('main').getByText('All shops together').first(), 'the cards are shown');
      },
    },
    {
      caption: 'See it by year, month and day',
      say: 'On a card, tap See it by year, month and day. Each bar is a year of profit.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'See it by year, month and day' }).first());
        const chart = d.page.locator('main .rc-chart').first();
        await d.see(chart, 'the bar chart of the years');
        await d.scrollTo(chart);
        await d.show(chart);
      },
    },
    {
      caption: 'Tap a year for its months',
      say: 'Tap a bar or a row to go down. Here, 2026 shows its months. Back goes up one step.',
      async run(d) {
        await d.tap(d.page.locator('main .row-list button').filter({ hasText: '2026' }).first());
        const month = d.page.locator('main .row-list button').filter({ hasText: 'December 2026' }).first();
        await d.see(month, 'the months of 2026');
        // The tap brings Made so far to the top of the screen; December may be further down.
        await d.show(month);
      },
    },
    {
      caption: 'Gross or net',
      say: 'Net takes off own use and damage, bad debts and expenses. Tap Gross to see sales less what the goods cost.',
      async run(d) {
        await d.tap(d.page.getByRole('radio', { name: 'Gross' }));
        const month = d.page.locator('main .row-list button').filter({ hasText: 'UGX 500,000' }).first();
        await d.see(month, 'December gross profit is 500,000');
        await d.show(month);
      },
    },
    {
      caption: 'The statement',
      say: 'Under the chart, the statement: sales, cost of goods, gross profit, the costs, and net profit. What customers still owe is shown apart.',
      async run(d) {
        const owed = d.page.getByTestId('pd-stillOwed');
        await d.see(owed, 'what customers still owe is shown apart');
        await d.scrollTo(owed);
        await d.show(owed.getByText(/^UGX/).first());
      },
    },
    {
      caption: 'What these mean',
      say: 'Tap What these mean to read each line in plain words.',
      async run(d) {
        await d.tap(d.page.getByTestId('pd-meanings').locator('summary'));
        await d.see(d.page.locator('main').getByText('what the business really made', { exact: false }).first(), 'the meanings are open');
        await d.show(d.page.locator('main').getByText('what the business really made', { exact: false }).first());
      },
    },
  ],
};
