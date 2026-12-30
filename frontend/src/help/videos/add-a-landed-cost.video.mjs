// How-to video and walkthrough test: add transport and clearing to a delivery as a landed cost (walkthrough suite slice 2, house
// style ADR-183, test ADR-185). Next to its article, src/help/articles/add-a-landed-cost.md. Each step has a short `caption`, the
// words `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what must show. The business,
// the forwarder Swift Clearing and Forwarding and the delivery GRMD-000001 of sugar and cooking oil are the fabricated wholesaler
// (src/api/retail-mock-wholesaler.ts).

import { TRADEDEMO_SKIP, dateIn, menu } from './trade.mjs';

export default {
  article: 'add-a-landed-cost',
  title: 'How to add transport and clearing to a delivery',
  outcome: 'The goods now carry their share of the transport.',
  seed: 'wholesaler',
  start: '/staff/retail/stock',
  stagingSkip: TRADEDEMO_SKIP,
  steps: [
    {
      caption: 'Open Landed costs',
      say: 'Transport and clearing make goods cost more than the supplier\'s price. Tap Retail at the bottom, tap Landed costs, then New landed cost.',
      async run(d) {
        await d.pause(900);
        await menu(d, 'Landed costs');
        await d.tap(d.page.getByRole('link', { name: 'New landed cost' }).or(d.page.getByRole('button', { name: 'New landed cost' })).first());
      },
    },
    {
      caption: 'Who is owed, and their invoice',
      say: 'Choose who is owed, here the forwarder, Swift Clearing and Forwarding. Type their invoice number and when it is due.',
      async run(d) {
        await d.choose(d.page.getByLabel('Who is owed (the forwarder, carrier or agent)'), 'Swift Clearing and Forwarding');
        await d.type(d.page.getByLabel('Their invoice number'), 'SCF 310');
        await dateIn(d, d.page.getByLabel('Due on'), 14);
      },
    },
    {
      caption: 'The charges',
      say: 'Type each charge. Freight, 150,000. Tap Add a charge, choose Clearing, and type 50,000.',
      async run(d) {
        await d.type(d.page.getByLabel('Amount of charge 1'), '150000');
        await d.tap(d.page.getByRole('button', { name: 'Add a charge' }));
        await d.choose(d.page.getByLabel('Kind of charge 2'), 'Clearing');
        await d.type(d.page.getByLabel('Amount of charge 2'), '50000');
        await d.see(d.page.getByTestId('landed-charges-total').filter({ hasText: 'The charges come to UGX 200,000' }), 'the charges come to 200,000');
      },
    },
    {
      caption: 'The total, and how to spread it',
      say: 'Type the invoice total, 200,000. Choose how to spread it over the goods. By value: dearer goods carry more.',
      async run(d) {
        await d.type(d.page.getByLabel('Invoice total, as printed'), '200000');
        await d.tap(d.page.getByLabel(/^By value/));
      },
    },
    {
      caption: 'Add the delivery',
      say: 'Under The goods, find the delivery the charges belong to. Type the supplier, Valley, and tap Add this delivery.',
      async run(d) {
        await d.type(d.page.getByLabel('Find a delivery these charges belong to'), 'valley');
        await d.tap(d.page.getByRole('button', { name: 'Add GRMD-000001' }));
        await d.see(d.page.getByRole('button', { name: 'Review' }), 'the delivery is added');
        await d.pause(600);
      },
    },
    {
      caption: 'Tap Review',
      say: 'Tap Review. You see each line\'s share of the 200,000 before anything is saved.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Review' }));
        const review = d.page.getByText(/UGX 200,000 owed to Swift Clearing and Forwarding/).first();
        await d.see(review, 'the review shows the 200,000 shared over the lines');
        await d.show(review);
      },
    },
    {
      caption: 'Tap Save landed cost',
      say: 'Tap Save landed cost. The sugar and oil now cost what they really cost you, and the forwarder is owed 200,000.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Save landed cost' }));
        const saved = d.page.getByRole('heading', { name: /^LC/ }).last();
        await d.see(saved, 'the landed cost is saved');
        await d.show(saved);
      },
    },
  ],
};
