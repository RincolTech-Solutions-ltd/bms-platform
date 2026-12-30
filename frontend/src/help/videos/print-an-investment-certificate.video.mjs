// How-to video and walkthrough test: open an investment's certificate and statement to print (walkthrough suite slice 3, #1197,
// house style ADR-183 and ADR-252, test ADR-185). Each step has a short `caption`, the words `say` and `run`, which really taps and types in the
// app while they are said; `d.see` checks what must show. The business, its members and their fixed deposits are the made-up
// lending-group seed (lending-book.mjs, lending-investments.mjs).

import { LENDINGDEMO_SKIP, lendingRoutes, openFromMore } from './lending.mjs';
import { investmentRow } from './lending-investments.mjs';

export default {
  article: 'print-an-investment-certificate',
  title: 'How to print an investment certificate',
  outcome: 'The certificate is ready to print or send.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Open Investments',
      say: 'Ssemakula Peter asks for the certificate of his deposit. Tap More at the bottom, then Investments.',
      async run(d) {
        await d.pause(900);
        await openFromMore(d, 'Investments');
      },
    },
    {
      caption: 'Find his investment',
      say: 'Type part of his name, his member number or the account number, and tap the investment.',
      async run(d) {
        await d.type(d.page.getByLabel('Account number, member number, name or phone'), 'Ssemakula');
        await d.tap(investmentRow(d.page, 'IV000001'));
      },
    },
    {
      caption: 'Open the certificate',
      say: 'Tap Certificate and statement to print.',
      async run(d) {
        await d.tap(d.page.getByRole('link', { name: 'Certificate and statement to print' }));
        await d.see(d.page.getByRole('heading', { name: 'Investment certificate IC000001' }), 'the certificate opens');
      },
    },
    {
      caption: 'The terms of the deposit',
      say: 'The certificate gives the amount, the rate, the term, the dates and the value at maturity: 11,300,000 shillings.',
      async run(d) {
        const value = d.page.getByRole('definition').filter({ hasText: 'UGX 11,300,000' }).first();
        await d.see(value, 'the value at maturity is 11,300,000');
        await d.show(value);
      },
    },
    {
      caption: 'The statement under it',
      say: 'Under it, the statement: the money he put in and every return earned and paid, with the balance after each.',
      async run(d) {
        const table = d.page.getByRole('list', { name: 'Statement' });
        await d.scrollTo(table);
        await d.see(table.getByText('Return paid').first(), 'the returns paid are on the statement');
        await d.show(table);
      },
    },
    {
      caption: 'Tap Print',
      say: 'Tap Print to print it from the phone, or save it as a file to send him.',
      async run(d) {
        const print = d.page.getByRole('button', { name: 'Print' });
        await d.scrollTo(print);
        await d.see(print, 'the Print button is there');
        await d.show(print);
      },
    },
  ],
};
