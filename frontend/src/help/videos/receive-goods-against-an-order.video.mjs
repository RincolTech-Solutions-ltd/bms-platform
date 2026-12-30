// How-to video and walkthrough test: receive goods against a purchase order, when only part of it came (walkthrough suite slice
// 2, house style ADR-183 and ADR-252, test ADR-185). Next to its article, src/help/articles/receive-goods-against-an-order.md. Each step has a
// short `caption`, the words `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what must
// show. The business and its order POMD-000001 to Lakeside Beverages, 40 cartons of soda and 20 of water, are the fabricated
// wholesaler (src/api/retail-mock-wholesaler.ts).

import { TRADEDEMO_SKIP, menu } from './trade.mjs';

export default {
  article: 'receive-goods-against-an-order',
  title: 'How to receive goods against a purchase order',
  outcome: 'What came is in stock, and the rest is still to come.',
  seed: 'wholesaler',
  start: '/staff/retail/stock',
  stagingSkip: TRADEDEMO_SKIP,
  steps: [
    {
      caption: 'Open the order',
      say: 'The soda and water from Lakeside Beverages arrived. Tap Retail at the bottom, tap Purchase orders, and open the order.',
      async run(d) {
        await d.pause(900);
        await menu(d, 'Purchase orders');
        await d.tap(d.page.locator('main').getByRole('link', { name: /POMD-000001/ }).first());
      },
    },
    {
      caption: 'Tap Receive goods',
      say: 'Tap Receive goods. The form starts with everything still to come, at the cost ordered.',
      async run(d) {
        await d.tap(d.page.getByRole('link', { name: /Receive goods/ }).or(d.page.getByRole('button', { name: /Receive goods/ })).first());
        await d.see(d.page.locator('#rc-qty-0'), 'the receive form shows');
      },
    },
    {
      caption: 'The delivery note number',
      say: 'Check where the goods go, here Main Depot, and type the supplier\'s delivery note number.',
      async run(d) {
        await d.show(d.page.getByLabel('The goods go into'));
        await d.type(d.page.getByLabel('Supplier\'s delivery note number (optional)'), 'DN 5120');
      },
    },
    {
      caption: 'Type what really came',
      say: 'Only 25 of the 40 cartons of soda came. Type 25. All 20 cartons of water came, so leave them.',
      async run(d) {
        await d.type(d.page.locator('#rc-qty-0'), '25');
        await d.show(d.page.locator('#rc-qty-1'));
      },
    },
    {
      caption: 'Tap Save goods received',
      say: 'Tap Save goods received. The delivery is saved with its number, and the cartons go into stock.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Save goods received' }));
        const saved = d.page.getByRole('heading', { name: /^GRMD-/ }).first();
        await d.see(saved, 'the delivery is saved');
        await d.show(d.page.locator('main').getByText('Total received').first());
      },
      async after(d) {
        await d.go('/staff/retail/purchase-orders');
        await d.page.locator('main').getByRole('link', { name: /POMD-000001/ }).first().click();
        await d.page.waitForLoadState('networkidle');
        await d.pause(600);
      },
    },
    {
      caption: 'The rest is still to come',
      say: 'The order is now partly received: 40 cartons of soda ordered, 25 received. When the other 15 arrive, receive them the same way.',
      async run(d) {
        const part = d.page.getByText(/Partly received/i).first();
        await d.see(part, 'the order is partly received');
        await d.show(part, d.page.locator('main tr').filter({ hasText: 'Soda 300ml' }).first());
      },
    },
  ],
};
