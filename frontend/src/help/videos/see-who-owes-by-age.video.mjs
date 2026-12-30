// How-to video and walkthrough test: see what each customer owes and how late it is (walkthrough suite slice 2, house style
// ADR-183, test ADR-185). Next to its article, src/help/articles/see-who-owes-by-age.md. Each step has a short `caption`, the words
// `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what must show. The business and its
// customers' credit sales are the fabricated wholesaler (src/api/retail-mock-wholesaler.ts). The ageing is the server's own report,
// so on the mock `routes` answers it with the seed's credit sales, aged as of today (trade.mjs).

import { TRADEDEMO_SKIP, menu, ageingRoutes } from './trade.mjs';

export default {
  article: 'see-who-owes-by-age',
  title: 'How to see who owes and for how long',
  outcome: 'You know who to call first.',
  seed: 'wholesaler',
  start: '/staff/retail/stock',
  stagingSkip: TRADEDEMO_SKIP,
  routes: ageingRoutes,
  steps: [
    {
      caption: 'Open Customer ageing',
      say: 'To see who owes, and for how long, tap Retail at the bottom, and tap Customer ageing.',
      async run(d) {
        await d.pause(900);
        await menu(d, 'Customer ageing');
        await d.see(d.page.locator('main').getByText('Hilltop Mini Market').first(), 'the customers who owe are listed');
      },
    },
    {
      caption: 'What all customers owe',
      say: 'At the top is what every customer owes together, 1,274,000. Under Ageing, the same money by how late it is. Not yet due is still within the customer\'s terms.',
      async run(d) {
        const total = d.page.locator('main').getByText('1,274,000').first();
        await d.see(total, 'the total owed is 1,274,000');
        await d.scrollTo(total);
        await d.show(total);
        const ageing = d.page.getByRole('heading', { name: 'Ageing', exact: true });
        await d.scrollTo(ageing);
        await d.show(d.page.getByRole('list', { name: 'Owed by age' }).getByRole('listitem').filter({ hasText: '61 to 90 days late' }));
      },
    },
    {
      caption: 'Each customer, by how late',
      say: 'Under By buyer, each customer, with the oldest late sale. Hilltop Mini Market owes 434,000, and one sale is 61 days late, so call them first.',
      async run(d) {
        const hilltop = d.page.locator('main').getByText('Hilltop Mini Market').first();
        await d.scrollTo(hilltop);
        await d.see(d.page.locator('main').getByText('176,000').first(), 'Hilltop\'s 61 to 90 days is 176,000');
        await d.show(hilltop);
      },
    },
    {
      caption: 'Find one customer',
      say: 'To find one customer, type the name under Find a buyer in this list. Here, Kato. Kato owes 600,000, of which 400,000 is late.',
      async run(d) {
        await d.type(d.page.getByLabel('Find a buyer in this list'), 'kato');
        await d.see(d.page.locator('main').getByText('Kato General Store').first(), 'Kato is found');
        await d.show(d.page.locator('main').getByText('Kato General Store').first());
      },
    },
  ],
};
