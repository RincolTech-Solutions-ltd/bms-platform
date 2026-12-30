// How-to video and walkthrough test: record a customer's payment against the invoices it pays (walkthrough suite slice 2, house
// style ADR-183, test ADR-185). Next to its article, src/help/articles/take-a-payment-on-account.md. Each step has a short
// `caption`, the words `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what must show.
// The business and Kato General Store, which owes 400,000 for soap and 200,000 for soda, are the fabricated wholesaler
// (src/api/retail-mock-wholesaler.ts).

import { TRADEDEMO_SKIP, menu } from './trade.mjs';

const alloc = (page, owes) => page.getByLabel(new RegExp(`owes UGX ${owes}$`));

export default {
  article: 'take-a-payment-on-account',
  title: 'How to take a payment on a customer account',
  outcome: 'The payment is saved, and the account owes less.',
  seed: 'wholesaler',
  start: '/staff/retail/stock',
  stagingSkip: TRADEDEMO_SKIP,
  steps: [
    {
      caption: 'Open Customer accounts',
      say: 'A shop that buys on account pays later, often for several sales at once. Tap Retail at the bottom, and tap Customer accounts.',
      async run(d) {
        await d.pause(900);
        await menu(d, 'Customer accounts');
      },
    },
    {
      caption: 'Open the customer\'s account',
      say: 'Find the customer, here Kato General Store, which owes 600,000. Tap Open account.',
      async run(d) {
        await d.tap(d.page.getByRole('link', { name: 'Open the account of Kato General Store' }));
        await d.see(d.page.getByText('Owes UGX 600,000').first(), 'the account shows 600,000 owed');
      },
    },
    {
      caption: 'Where, how much and how',
      say: 'Tap Record payment. Choose the branch that got the money, type the amount, here 500,000, and choose how it was paid: mobile money.',
      async run(d) {
        await d.tap(d.page.getByRole('link', { name: 'Record payment from Kato General Store' }));
        await d.choose(d.page.getByLabel('Branch that received the money'), 'Main Depot (MD)');
        await d.type(d.page.getByLabel('Amount received'), '500000');
        await d.tap(d.page.getByRole('radio', { name: 'Mobile money' }));
      },
    },
    {
      caption: 'Choose which sales it pays',
      say: 'Tick Choose which sales it pays. Put 400,000 on the older sale, and the other 100,000 on the newer one.',
      async run(d) {
        await d.tap(d.page.getByLabel('Choose which sales it pays'));
        await d.type(alloc(d.page, '400,000'), '400000');
        await d.type(alloc(d.page, '200,000'), '100000');
      },
    },
    {
      caption: 'Tap Save payment',
      say: 'Tap Save payment. You are back on the account. The customer now owes 100,000, and the older sale is paid in full.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Save payment' }));
        await d.see(d.page.getByText('Owes UGX 100,000').first(), 'the account now owes 100,000');
        await d.scrollTo(d.page.getByText('Owes UGX 100,000').first());
        await d.show(d.page.getByText('Owes UGX 100,000').first());
      },
    },
    {
      caption: 'The payment and what it paid',
      say: 'The payment is under Payments taken, with the sales it paid and how much went to each. It is on the statement too.',
      async run(d) {
        const taken = d.page.locator('li.rt-card').filter({ hasText: /UGX 500,000 by Mobile money/ }).first();
        await d.see(taken, 'the payment is under Payments taken');
        await d.scrollTo(taken);
        await d.show(taken);
        await d.pause(600);
      },
    },
  ],
};
