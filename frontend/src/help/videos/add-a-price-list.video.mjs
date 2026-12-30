// How-to video and walkthrough test: add a price list and its prices (walkthrough suite slice 2, house style ADR-183 and ADR-252, test ADR-185).
// Next to its article, src/help/articles/add-a-price-list.md. Each step has a short `caption` (above the phone, with its number),
// the words `say` (the voice and the captions file) and `run`, which really taps and types in the app while they are said; `d.see`
// checks what must show. The business, its items, cartons and price lists are the fabricated wholesaler
// (src/api/retail-mock-wholesaler.ts).

import { TRADEDEMO_SKIP, itemPicker, menu, pick } from './trade.mjs';

export default {
  article: 'add-a-price-list',
  title: 'How to add a price list and its prices',
  outcome: 'Customers on the new list pay its prices.',
  seed: 'wholesaler',
  start: '/staff/retail/stock',
  stagingSkip: TRADEDEMO_SKIP,
  steps: [
    {
      caption: 'Open Price lists',
      say: 'A price list gives some customers their own prices. Tap Retail at the bottom, and tap Price lists.',
      async run(d) {
        await d.pause(900);
        await menu(d, 'Price lists');
        await d.see(d.page.getByRole('heading', { name: 'Price lists' }), 'the Price lists screen shows');
      },
    },
    {
      caption: 'Add a price list',
      say: 'This business has a retail and a wholesale list. Tap Add a price list, and type its name. Here, Supermarkets.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Add a price list' }));
        await d.type(d.page.getByLabel('Name', { exact: true }), d.unique('Supermarkets'));
      },
    },
    {
      caption: 'Tap Add price list',
      say: 'Tap Add price list. The new list opens, with no prices yet.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Add price list' }));
        await d.see(d.page.getByText('No prices in this list yet').first(), 'the new list is open and empty');
      },
    },
    {
      caption: 'Add a price: find the item',
      say: 'Tap Add a price. Find the item, here soda, and tap Choose.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Add a price', exact: true }));
        await pick(d, itemPicker(d.page), 'soda', 'Soda 300ml');
        await d.see(d.page.getByLabel('Price for', { exact: true }), 'the price form shows');
      },
    },
    {
      caption: 'The price of a carton',
      say: 'Choose what the price is for. Here, a carton of 24. Type the price of one carton, 19,500.',
      async run(d) {
        await d.choose(d.page.getByLabel('Price for', { exact: true }), 'carton (24 pieces)');
        await d.type(d.page.getByLabel('Price for one carton'), '19500');
      },
    },
    {
      caption: 'Tap Save price',
      say: 'Leave the first day as today, and tap Save price. The carton price is in the list.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Save price' }));
        await d.see(d.page.locator('main').getByText('19,500').first(), 'the carton price is in the list');
        await d.scrollTo(d.page.locator('main').getByText('19,500').first());
      },
    },
    {
      caption: 'Add the piece price too',
      say: 'Add the price of one piece the same way, here 850. A customer on this list now pays these prices.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Add a price', exact: true }));
        await pick(d, itemPicker(d.page), 'soda', 'Soda 300ml');
        await d.type(d.page.getByLabel('Price for one piece'), '850');
        await d.tap(d.page.getByRole('button', { name: 'Save price' }));
        await d.see(d.page.locator('main').getByText('850').first(), 'the piece price is in the list');
        await d.show(d.page.locator('main').getByText('850').first());
      },
    },
  ],
};
