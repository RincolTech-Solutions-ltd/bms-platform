// How-to video and walkthrough test: open a customer account with a credit limit and payment terms (walkthrough suite slice 2,
// house style ADR-183 and ADR-252, test ADR-185). Next to its article, src/help/articles/open-a-customer-account.md. Each step has a short
// `caption`, the words `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what must show.
// The business and its customers are the fabricated wholesaler (src/api/retail-mock-wholesaler.ts); the hotel is made here.

import { TRADEDEMO_SKIP } from './trade.mjs';

export default {
  article: 'open-a-customer-account',
  title: 'How to open a customer account with a credit limit',
  outcome: 'The customer can now buy on account, up to the limit.',
  seed: 'wholesaler',
  start: '/staff/retail/catalogue/buyers',
  stagingSkip: TRADEDEMO_SKIP,
  steps: [
    {
      caption: 'Add the customer',
      say: 'A hotel wants to buy on account. On Customers who owe, tap Add a customer.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.getByRole('button', { name: 'Add a customer' }));
      },
    },
    {
      caption: 'Name and phone',
      say: 'Type the name, here Lakeview Hotel, and a phone number. Then tap Add customer.',
      async run(d) {
        await d.type(d.page.getByLabel('Name', { exact: true }), d.unique('Lakeview Hotel'));
        await d.type(d.page.getByLabel('Phone or other contact (optional)'), '0700000036');
        await d.tap(d.page.getByRole('button', { name: 'Add customer' }));
        await d.see(d.page.getByRole('link', { name: `Open the account of ${d.unique('Lakeview Hotel')}` }), 'the hotel is on the list');
      },
    },
    {
      caption: 'Tap Open account',
      say: 'Tap Open account under the hotel. A new customer has no credit limit and no payment terms.',
      async run(d) {
        await d.tap(d.page.getByRole('link', { name: `Open the account of ${d.unique('Lakeview Hotel')}` }));
        await d.see(d.page.getByText(/No credit limit/).first(), 'the new account has no limit');
        await d.show(d.page.getByText(/No credit limit/).first());
      },
    },
    {
      caption: 'Change the limit and terms',
      say: 'Tap Change the limit and terms. Type the most the hotel may owe, 1,500,000, and the days it has to pay, 30.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Change the limit and terms' }));
        await d.type(d.page.getByLabel('Credit limit (leave empty for no limit)'), '1500000');
        await d.type(d.page.getByLabel('Payment terms in days (leave empty for none)'), '30');
      },
    },
    {
      caption: 'Tap Save',
      say: 'Tap Save. The hotel can now buy on account up to 1,500,000, and each sale is due 30 days after it is made.',
      async run(d) {
        await d.tap(d.page.locator('main').getByRole('button', { name: 'Save', exact: true }));
        const limit = d.page.getByText(/Credit limit UGX 1,500,000/).first();
        await d.see(limit, 'the limit is 1,500,000');
        await d.scrollTo(limit);
        await d.show(limit, d.page.getByText('Payment is due 30 days after the sale.').first());
      },
    },
  ],
};
