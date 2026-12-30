// How-to video and walkthrough test: record a supplier's invoice against the goods received (walkthrough suite slice 2, house style
// ADR-183, test ADR-185). Next to its article, src/help/articles/record-a-supplier-invoice.md. Each step has a short `caption`, the
// words `say` and `run`, which really taps and types in the app while they are said; `d.see` checks what must show. The business and
// the delivery GRMD-000001 from Valley Foods Distributors, 20 cartons of sugar at 80,000 and 10 of cooking oil at 78,000, not yet
// invoiced, are the fabricated wholesaler (src/api/retail-mock-wholesaler.ts).

import { TRADEDEMO_SKIP, dateIn, menu } from './trade.mjs';

export default {
  article: 'record-a-supplier-invoice',
  title: 'How to record a supplier invoice',
  outcome: 'The invoice is saved and shows as owed.',
  seed: 'wholesaler',
  start: '/staff/retail/stock',
  stagingSkip: TRADEDEMO_SKIP,
  steps: [
    {
      caption: 'Open Supplier invoices',
      say: 'The invoice for the sugar and oil came. Tap Retail at the bottom, tap Supplier invoices, then New supplier invoice.',
      async run(d) {
        await d.pause(900);
        await menu(d, 'Supplier invoices');
        await d.tap(d.page.getByRole('link', { name: 'New supplier invoice' }));
      },
    },
    {
      caption: 'Choose the supplier',
      say: 'Choose the supplier, here Valley Foods Distributors. The goods received from it and not yet invoiced show.',
      async run(d) {
        await d.choose(d.page.getByLabel('Supplier', { exact: true }), 'Valley Foods Distributors');
        await d.see(d.page.getByLabel(/^Bill Sugar 1kg packet/), 'the delivery not yet invoiced shows');
      },
    },
    {
      caption: 'Tick what the invoice bills',
      say: 'Tick each line on the invoice. The quantity and price received fill in. Change them if the invoice says other.',
      async run(d) {
        await d.tap(d.page.getByLabel(/^Bill Sugar 1kg packet/));
        await d.tap(d.page.getByLabel(/^Bill Cooking oil 1 litre/));
        await d.show(d.page.locator('#bq-0'), d.page.locator('#bp-0'));
      },
    },
    {
      caption: 'Its number, dates and total',
      say: 'Type the invoice number, the day it is due, and the total printed on it: 2,380,000.',
      async run(d) {
        await d.type(d.page.getByLabel('Supplier\'s invoice number'), 'VF 7781');
        await dateIn(d, d.page.getByLabel('Due on'), 30);
        await d.type(d.page.getByLabel('Invoice total, as printed'), '2380000');
        await d.show(d.page.getByText(/The lines you ticked come to UGX 2,380,000/).first());
      },
    },
    {
      caption: 'Tap Save supplier invoice',
      say: 'The total matches the lines, so tap Save supplier invoice. It gets our number, and it is owed to the supplier until it is paid.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Save supplier invoice' }));
        await d.see(d.page.getByText(/VF 7781/).first(), 'the invoice is saved with its number');
        const saved = d.page.getByRole('heading', { name: /^SB-/ }).last();
        await d.show(saved);
      },
    },
  ],
};
