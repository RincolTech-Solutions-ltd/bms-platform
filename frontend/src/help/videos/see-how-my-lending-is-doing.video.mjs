// How-to video and walkthrough test: see how the lending is doing (issue #1256, house style ADR-183 and ADR-252, test ADR-185). Next to its
// article, src/help/articles/see-how-my-lending-is-doing.md. Each step has a short `caption`, the words `say` and `run`, which
// really taps in the app while they are said; `d.see` checks what must show. The business is the made-up savings and loans group
// of the lending-group seed; its figures are the server's screens answered in the browser (lending.mjs), since the retail mock
// holds no loans.

import { LENDINGDEMO_SKIP, kampalaToday, lendingRoutes } from './lending.mjs';

export default {
  article: 'see-how-my-lending-is-doing',
  title: 'How to see how your lending is doing',
  outcome: 'You know what is out, what is late and what you made.',
  seed: 'lending-group',
  start: '/staff/lending/performance',
  stagingSkip: LENDINGDEMO_SKIP,
  // The whole lending server: the cards and the income are the book's own (lending.mjs).
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Your loan book today',
      say: 'How my lending is doing opens from Reports, or from the Lending card on Home. At the top, the loan book today. Across both branches, 7,100,000 is out on loan, and 8,891,000 is still to collect with the interest.',
      async run(d) {
        await d.pause(900);
        const together = d.page.getByRole('article', { name: 'All branches together' });
        await d.see(together.getByText('UGX 7,100,000').first(), 'the principal out on loan of both branches is 7,100,000');
        await d.scrollTo(together);
        await d.show(together.getByText('UGX 8,891,000').first());
      },
    },
    {
      caption: 'Loans more than 30 days late',
      say: 'PAR30 is the money on loans more than 30 days late. Here 1,250,000, one farming loan at Lakeside, about 18 percent of the book. Lower is better.',
      async run(d) {
        const par = d.page.getByRole('article', { name: 'All branches together' }).getByText('UGX 1,250,000').first();
        await d.see(par, 'PAR30 of both branches is 1,250,000');
        await d.show(par);
      },
    },
    {
      caption: 'Made so far, year by year',
      say: 'Under Made so far, a bar for each year, and its name says the best and the lowest. Tap a year\'s bar to see its months.',
      async run(d) {
        // The bars run from the first year of the book (bar-0) to this year (the last one); in January, when this year has
        // hardly begun, last year's bar, the one before it.
        const bars = d.page.locator('main [data-testid^="bar-"]');
        await bars.first().waitFor();
        const n = await bars.count();
        const bar = bars.nth(kampalaToday().slice(5, 7) === '01' && n > 1 ? n - 2 : n - 1);
        await d.scrollTo(bar);
        await d.tap(bar);
        const months = d.page.getByRole('list', { name: 'Each month' });
        await d.see(months, 'the months of the year are listed');
        // A month of the chosen year by its name, as the list labels it: January of this year (of last year in January).
        const today = kampalaToday();
        const year = Number(today.slice(0, 4)) - (today.slice(5, 7) === '01' ? 1 : 0);
        await d.see(months.getByText(`January ${year}`, { exact: true }).first(), `January ${year} is labelled with its name`);
        // The tap brings Made so far to the top of the screen: bring its months into view.
        await d.scrollTo(months);
      },
    },
    {
      caption: 'Gross or net',
      say: 'Gross is the interest and fees collected. Net takes off the loans written off and the expenses, so it is what the lending really made. Tap Gross, then Net again.',
      async run(d) {
        await d.tap(d.page.getByRole('radio', { name: 'Gross' }));
        await d.pause(900);
        await d.tap(d.page.getByRole('radio', { name: 'Net' }));
      },
    },
    {
      caption: 'The statement of the year',
      say: 'Under the months, the year\'s statement: income, less write-offs and expenses, gives net income. Tap a question mark to see what a line means.',
      async run(d) {
        const help = d.page.getByRole('button', { name: 'More about Net income' }).first();
        await d.scrollTo(help);
        await d.tap(help);
        await d.see(d.page.getByText(/what the lending really made/).last(), 'the meaning of net income shows');
      },
    },
    {
      caption: 'Explain this',
      say: 'Tap Explain this for a few plain sentences on what changed against the period before.',
      async run(d) {
        const button = d.page.getByRole('button', { name: 'Explain this' });
        await d.scrollTo(button);
        await d.tap(button);
        await d.see(d.page.getByText(/Cash collected is not income/), 'the explanation shows');
        await d.show(d.page.getByText(/Cash collected is not income/).first());
      },
    },
  ],
};
