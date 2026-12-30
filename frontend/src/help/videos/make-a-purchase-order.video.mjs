// How-to video and walkthrough test: make a purchase order and send it to the supplier (walkthrough suite slice 2, house style
// ADR-183, test ADR-185). Next to its article, src/help/articles/make-a-purchase-order.md. Each step has a short `caption`, the
// words `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what must show. The business,
// its soap in cartons and its suppliers are the fabricated wholesaler (src/api/retail-mock-wholesaler.ts).

import { TRADEDEMO_SKIP, itemPicker, menu, pick } from './trade.mjs';

export default {
  article: 'make-a-purchase-order',
  title: 'How to make a purchase order',
  outcome: 'The order is sent and waits for the goods.',
  seed: 'wholesaler',
  start: '/staff/retail/stock',
  stagingSkip: TRADEDEMO_SKIP,
  steps: [
    {
      caption: 'Open Purchase orders',
      say: 'An order tells a supplier what you want, and at what cost. Tap Retail at the bottom, tap Purchase orders, then New purchase order.',
      async run(d) {
        await d.pause(900);
        await menu(d, 'Purchase orders');
        await d.tap(d.page.getByRole('link', { name: 'New purchase order' }));
      },
    },
    {
      caption: 'The supplier, and where to',
      say: 'Choose the supplier, here Eastern Soap Industries, and where the goods should come: Main Depot.',
      async run(d) {
        await d.choose(d.page.getByLabel('Supplier', { exact: true }), 'Eastern Soap Industries');
        await d.choose(d.page.getByLabel('Goods are expected at'), 'Main Depot (MD)');
      },
    },
    {
      caption: 'Order by the carton',
      say: 'Find the item, here bar soap. Order it by the carton: 10 cartons, at 95,000 a carton.',
      async run(d) {
        await pick(d, itemPicker(d.page), 'soap', 'Bar soap 800g');
        await d.choose(d.page.locator('#unit-0'), 'carton (25 pieces)');
        await d.type(d.page.locator('#qty-0'), '10');
        await d.type(d.page.locator('#cost-0'), '95000');
      },
    },
    {
      caption: 'Add the next item',
      say: 'Add washing powder the same way: 8 cartons at 60,000. The order total is 1,430,000.',
      async run(d) {
        await pick(d, itemPicker(d.page), 'washing', 'Washing powder 500g');
        await d.choose(d.page.locator('#unit-1'), 'carton (20 pieces)');
        await d.type(d.page.locator('#qty-1'), '8');
        await d.type(d.page.locator('#cost-1'), '60000');
        const total = d.page.locator('main').getByText(/Order total UGX 1,430,000/).first();
        await d.see(total, 'the order totals 1,430,000');
        await d.show(total);
      },
    },
    {
      caption: 'Tap Save draft order',
      say: 'Tap Save draft order. A draft orders nothing yet, so you can still change it.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Save draft order' }));
        await d.see(d.page.getByText('Draft', { exact: true }).first(), 'the order is a draft');
      },
    },
    {
      caption: 'Tap Send to the supplier',
      say: 'When it is right, tap Send to the supplier. The order is sent, and waits for the goods.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Send to the supplier' }));
        await d.see(d.page.getByText('Sent', { exact: true }).first(), 'the order is sent');
        await d.show(d.page.getByText('Sent', { exact: true }).first());
      },
    },
  ],
};
