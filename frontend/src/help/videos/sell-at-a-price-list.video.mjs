// How-to video and walkthrough test: sell by the carton and by the piece at a customer's price list (walkthrough suite slice 2,
// house style ADR-183 and ADR-252, test ADR-185). Next to its article, src/help/articles/sell-at-a-price-list.md. Each step has a short
// `caption`, the words `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what must show.
// The business, its soda in cartons of 24, its price lists and the shop on the wholesale list are the fabricated wholesaler
// (src/api/retail-mock-wholesaler.ts): soda is 20,000 a carton and 900 a piece on Wholesale, 23,000 and 1,000 on Retail.

import { TRADEDEMO_SKIP, itemPicker, pick, saleCustomer, sellBy } from './trade.mjs';

const save = (page) => page.locator('[data-tour="sale-save"]');
const list = (page, name) => page.getByRole('radiogroup', { name: 'Prices for this sale' }).getByRole('radio', { name, exact: true });

export default {
  article: 'sell-at-a-price-list',
  title: 'How to sell by the carton and by the piece at a price list',
  outcome: 'The sale is saved at the wholesale prices.',
  seed: 'wholesaler',
  start: '/staff/retail/stock',
  stagingSkip: TRADEDEMO_SKIP,
  steps: [
    {
      caption: 'Tap Sell, choose the customer',
      say: 'Tap Sell. Tap Customer and choose who is buying: the customer sets the prices. Here, Kato General Store, a shop that buys at wholesale prices.',
      async run(d) {
        await d.pause(900);
        await d.tap(d.page.locator('nav').getByRole('link', { name: 'Sell', exact: true }).last(), { scroll: false });
        await saleCustomer(d, 'Kato General Store');
        await d.see(d.page.locator('[data-tour="sale-price-list"] [aria-checked="true"]').getByText('Wholesale'), 'the wholesale list of the customer is chosen');
        await d.show(list(d.page, 'Wholesale'));
      },
    },
    {
      caption: 'Find the item',
      say: 'Tap the search box, type the name of the item, and tap it. Here, soda. Under each unit is its price on the wholesale list.',
      async run(d) {
        await pick(d, itemPicker(d.page), 'soda', 'Soda 300ml');
        await d.see(d.page.locator('#unit-0').getByRole('radio', { name: /^By the piece UGX 900$/ }), 'a piece is 900 on the wholesale list');
        await d.show(d.page.locator('#unit-0'));
      },
    },
    {
      caption: 'Sell by the carton',
      say: 'Tap By the carton. Type how many cartons, 5. One carton is 20,000 on this list.',
      async run(d) {
        await d.see(d.page.locator('#unit-0').getByRole('radio', { name: /^By the carton \(24 pieces\) UGX 20,000$/ }), 'a carton is 20,000 on the wholesale list');
        await sellBy(d, 0, /^By the carton/);
        await d.type(d.page.locator('#qty-0'), '5');
        await d.see(d.page.getByTestId('line-total-0').getByText('100,000'), '5 cartons are 100,000');
        await d.show(d.page.getByTestId('line-total-0').locator('xpath=..'));
      },
    },
    {
      caption: 'Add loose pieces too',
      say: 'The shop also wants 6 loose sodas. Find soda again. It comes on its own line, in pieces, at 900 each.',
      async run(d) {
        await pick(d, itemPicker(d.page), 'soda', 'Soda 300ml');
        await d.type(d.page.locator('#qty-1'), '6');
        await d.see(d.page.getByTestId('line-total-1').getByText('5,400'), '6 pieces are 5,400');
        await d.show(d.page.getByTestId('line-total-1').locator('xpath=..'));
      },
    },
    {
      caption: 'Another list for this sale',
      say: 'To sell at another list for this one sale, tap it under Prices for this sale. On Retail, the carton is 23,000.',
      async run(d) {
        await d.tap(list(d.page, 'Retail'));
        await d.see(save(d.page).getByText('121,000'), 'the total is at retail prices');
        await d.show(save(d.page));
      },
    },
    {
      caption: 'Back to the customer\'s list',
      say: 'This customer pays wholesale, so tap Wholesale again. The total is 105,400.',
      async run(d) {
        await d.tap(list(d.page, 'Wholesale'));
        await d.see(save(d.page).getByText('105,400'), 'the total is at wholesale prices');
        await d.show(save(d.page));
      },
    },
    {
      caption: 'Cash, then Record sale',
      say: 'The shop pays cash. Tap Cash, then tap Record sale. The sale is saved at the wholesale prices.',
      async run(d) {
        await d.tap(d.page.getByLabel('Cash', { exact: true }));
        await d.tap(save(d.page), { scroll: false });
        await d.see(d.page.getByRole('button', { name: 'View receipt' }), 'the sale is saved');
        await d.page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
        await d.pause(600);
        await d.show(d.page.getByRole('heading', { name: 'Sale saved' }).first());
      },
    },
  ],
};
