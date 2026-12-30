// How-to video and walkthrough test: sell on account within the customer's credit limit, and what happens above it (walkthrough
// suite slice 2, house style ADR-183 and ADR-252, test ADR-185). Next to its article, src/help/articles/sell-on-account.md. Each step has a
// short `caption`, the words `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what must
// show. The business and Sunrise Kiosk, with its limit of 300,000 of which it owes 240,000, are the fabricated wholesaler
// (src/api/retail-mock-wholesaler.ts); its soda is 20,000 a carton on the wholesale list.

import { TRADEDEMO_SKIP, itemPicker, pick, saleCustomer, sellBy } from './trade.mjs';

const save = (page) => page.locator('[data-tour="sale-save"]');

export default {
  article: 'sell-on-account',
  title: 'How to sell on account within the credit limit',
  outcome: 'The sale is on the account, within the limit.',
  seed: 'wholesaler',
  start: '/staff/retail/stock',
  stagingSkip: TRADEDEMO_SKIP,
  steps: [
    {
      caption: 'Tap Sell, choose the customer',
      say: 'A shop with an account can buy now and pay later, up to its credit limit. Tap Sell, tap Customer, and choose who is buying. Here, Sunrise Kiosk.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.locator('nav').getByRole('link', { name: 'Sell', exact: true }).last(), { scroll: false });
        await saleCustomer(d, 'Sunrise Kiosk');
      },
    },
    {
      caption: 'Add the cartons',
      say: 'Find the item, here soda. Tap By the carton, and type 4 cartons. That is 80,000.',
      async run(d) {
        await pick(d, itemPicker(d.page), 'soda', 'Soda 300ml');
        await sellBy(d, 0, /^By the carton/);
        await d.type(d.page.locator('#qty-0'), '4');
        await d.see(save(d.page).getByText('80,000'), 'the total is 80,000');
      },
    },
    {
      caption: 'How is it paid? Credit',
      say: 'Under How is it paid, tap Credit. The customer\'s credit limit and payment terms show under the name.',
      async run(d) {
        await d.tap(d.page.getByLabel('Credit (pay later)', { exact: true }));
        await d.show(d.page.locator('main p').filter({ hasText: /^Credit limit UGX 300,000/ }).last());
      },
    },
    {
      caption: 'Above the limit: refused',
      meant: /credit limit/i,
      say: 'Tap Record sale. Sunrise Kiosk already owes 240,000 of its 300,000 limit, so this sale goes 20,000 above it. The sale is not saved. Only someone allowed to can sell above a limit, with a reason.',
      async run(d) {
        await d.tap(save(d.page), { scroll: false });
        const refusal = d.page.getByText(/credit limit/i).last();
        await d.see(refusal, 'the sale is refused above the credit limit');
        await d.scrollTo(refusal);
        await d.show(refusal);
      },
    },
    {
      caption: 'Sell within the limit',
      meant: /credit limit/i,
      say: 'Sell what the limit allows. Change the cartons to 3, which is 60,000.',
      async run(d) {
        await d.type(d.page.locator('#qty-0'), '3');
        await d.see(save(d.page).getByText('60,000'), 'the total is 60,000');
      },
    },
    {
      caption: 'Tap Record sale',
      say: 'Tap Record sale. The sale is saved on the customer\'s account, with the day it must be paid by.',
      async run(d) {
        await d.tap(save(d.page), { scroll: false });
        await d.see(d.page.getByRole('button', { name: 'View receipt' }), 'the credit sale is saved');
        await d.page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
        await d.pause(600);
        await d.show(d.page.getByRole('heading', { name: 'Sale saved' }).first());
      },
    },
  ],
};
