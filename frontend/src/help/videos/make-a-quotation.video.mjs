// How-to video and walkthrough test: quote a customer, then turn the quotation into a sale and its invoice (walkthrough suite
// slice 2, house style ADR-183 and ADR-252, test ADR-185). Next to its article, src/help/articles/make-a-quotation.md. Each step has a short
// `caption`, the words `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what must show.
// The business, Kato General Store on the wholesale list and its account are the fabricated wholesaler
// (src/api/retail-mock-wholesaler.ts): cooking oil is 86,000 a carton of 12 and sugar 88,000 a carton of 20 on that list.

import { TRADEDEMO_SKIP, itemPicker, menu, pick, sellBy } from './trade.mjs';

export default {
  article: 'make-a-quotation',
  title: 'How to quote a customer and turn the quote into an invoice',
  outcome: 'The quotation is now a sale, with its invoice.',
  seed: 'wholesaler',
  start: '/staff/retail/stock',
  stagingSkip: TRADEDEMO_SKIP,
  steps: [
    {
      caption: 'Open Quotations',
      say: 'A shop asks for prices before it buys. Tap Retail at the bottom, tap Quotations, then New quotation.',
      async run(d) {
        await d.pause(900);
        await menu(d, 'Quotations');
        await d.tap(d.page.getByRole('button', { name: 'New quotation' }));
      },
    },
    {
      caption: 'Who it is for, and until when',
      say: 'Choose the customer, here Kato General Store. The quoted prices come from its price list. They are offered until the date shown.',
      async run(d) {
        await d.choose(d.page.getByLabel('Customer from the list'), 'Kato General Store');
        await d.show(d.page.getByLabel('Prices are offered until'));
      },
    },
    {
      caption: 'Add the items in cartons',
      say: 'Find each item and tap By the carton. Here, 5 cartons of cooking oil.',
      async run(d) {
        await pick(d, itemPicker(d.page), 'oil', 'Cooking oil 1 litre');
        await sellBy(d, 0, /^By the carton \(12 pieces\)/);
        await d.type(d.page.locator('#qty-0'), '5');
      },
    },
    {
      caption: 'Add the next item',
      say: 'Add the next item the same way. Find the sugar, tap By the carton, and type 4 cartons.',
      async run(d) {
        await pick(d, itemPicker(d.page), 'sugar', 'Sugar 1kg packet');
        await sellBy(d, 1, /^By the carton \(20 pieces\)/);
        await d.type(d.page.locator('#qty-1'), '4');
        await d.pause(600);
      },
    },
    {
      caption: 'Tap Save quotation',
      say: 'Tap Save quotation. It gets its number, at the customer\'s wholesale prices: 782,000. No stock is held for it.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Save quotation' }));
        const total = d.page.locator('main').getByText(/782,000/).first();
        await d.see(total, 'the quotation is saved at 782,000');
        await d.show(d.page.locator('main').getByRole('listitem').filter({ hasText: /QT-MD-/ }).first());
      },
    },
    {
      caption: 'The customer says yes',
      say: 'The customer says yes. Under Make it a sale, choose how it is paid: on credit. Keep the quoted prices, and tick Also make the invoice.',
      async run(d) {
        // On a phone a tap on the quotation opens it in a sheet (issue #1402).
        await d.tap(d.page.locator('main').getByText(/^QT-MD-/).first());
        const open = d.page.getByRole('button', { name: 'Make it a sale', exact: true }).first();
        if (!(await d.shows(d.page.getByRole('radio', { name: 'Credit (pay later)' }), 1500))) await d.tap(open);
        await d.tap(d.page.getByRole('radio', { name: 'Credit (pay later)' }));
        const invoice = d.page.getByLabel('Also make the invoice');
        if (!(await invoice.isChecked())) await d.tap(invoice);
      },
    },
    {
      caption: 'Tap Make the sale',
      say: 'Tap Make the sale. The quotation stays here, marked Made into a sale, with the sale on Kato\'s account and its numbered invoice.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Make the sale' }));
        // Issue #1217: the card stays in the list it was in, with the sale and its invoice.
        const made = d.page.getByTestId('made-into-sale').first();
        await d.see(made, 'the quotation stays, marked Made into sale');
        await d.see(made.getByRole('button', { name: /^Open invoice / }), 'the invoice opens from it');
        await d.scrollTo(made);
        await d.show(made);
      },
    },
    {
      caption: 'Find it under Made into a sale',
      say: 'Later, under Show, choose Made into a sale to find it again, with the sale it made.',
      async run(d) {
        await d.tap(d.page.getByRole('dialog').getByRole('button', { name: 'Close' }));
        const chip = d.page.getByRole('group', { name: 'Filters' }).getByRole('button', { name: /^Made into a sale/ });
        await d.tap(chip);
        const done = d.page.locator('main').getByText(/^QT-MD-/).first();
        await d.see(done, 'the quotation shows under Made into a sale');
        await d.scrollTo(done);
        // The row is a line of three parts; it is ringed whole.
        await d.tap(done, { around: d.page.locator('main').getByRole('listitem').filter({ hasText: /QT-MD-/ }).first() });
        await d.show(d.page.getByRole('dialog').getByText(/^Made into sale /).first());
      },
    },
  ],
};
