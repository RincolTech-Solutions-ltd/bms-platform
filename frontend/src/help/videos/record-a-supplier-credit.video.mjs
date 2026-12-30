// How-to video and walkthrough test: record a supplier credit note for goods sent back (walkthrough suite slice 2, house style
// ADR-183, test ADR-185). Next to its article, src/help/articles/record-a-supplier-credit.md. Each step has a short `caption`, the
// words `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what must show. The business and
// Eastern Soap Industries' invoice SB-000001 for 12 cartons of bar soap and 10 of washing powder are the fabricated wholesaler
// (src/api/retail-mock-wholesaler.ts).

import { TRADEDEMO_SKIP, menu } from './trade.mjs';

export default {
  article: 'record-a-supplier-credit',
  title: 'How to record a supplier credit note',
  outcome: 'You now owe the supplier 190,000 less.',
  seed: 'wholesaler',
  start: '/staff/retail/stock',
  stagingSkip: TRADEDEMO_SKIP,
  steps: [
    {
      caption: 'Open Supplier credit notes',
      say: 'Two cartons of soap came crushed, and the supplier gave a credit note. Tap Retail at the bottom, and tap Supplier credit notes.',
      async run(d) {
        await d.pause(900);
        await menu(d, 'Supplier credit notes');
        await d.tap(d.page.getByRole('link', { name: 'New supplier credit note' }).or(d.page.getByRole('button', { name: 'New supplier credit note' })).first());
      },
    },
    {
      caption: 'Find the invoice it is against',
      say: 'Find the supplier invoice the credit is against. Type the supplier, Eastern, and tap Credit this invoice.',
      async run(d) {
        await d.type(d.page.getByLabel('Find the supplier invoice'), 'eastern');
        await d.tap(d.page.getByRole('button', { name: 'Credit invoice SB-000001' }));
        await d.see(d.page.locator('#cq-0'), 'the invoice lines show');
      },
    },
    {
      caption: 'Goods sent back',
      say: 'The soap goes back to the supplier, so keep Goods sent back. Type how many cartons go back: 2, at 95,000 each.',
      async run(d) {
        await d.show(d.page.getByLabel(/^Goods sent back/));
        await d.type(d.page.locator('#cq-0'), '2');
      },
    },
    {
      caption: 'The credit note\'s details',
      say: 'Type the supplier\'s credit note number, why it is given, and the total printed on it: 190,000.',
      async run(d) {
        await d.type(d.page.getByLabel('Supplier\'s credit note number'), 'CN 118');
        await d.type(d.page.getByLabel('Why is it given? (at least 5 characters)'), 'Cartons crushed on delivery');
        await d.type(d.page.getByLabel('Credit total, as printed'), '190000');
      },
    },
    {
      caption: 'Tap Save credit note',
      say: 'Tap Save credit note. The 2 cartons leave stock, and the invoice has 190,000 less to pay.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Save credit note' }));
        const saved = d.page.getByRole('heading', { name: /^SC/ }).last();
        await d.see(saved, 'the credit note is saved');
        await d.show(saved);
      },
    },
  ],
};
