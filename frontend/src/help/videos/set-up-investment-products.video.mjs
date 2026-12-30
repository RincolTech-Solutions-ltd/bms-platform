// How-to video and walkthrough test: add an investment product with its rate, terms and early withdrawal rule (walkthrough suite
// slice 3, #1197, house style ADR-183 and ADR-252, test ADR-185). Each step has a short `caption`, the words `say` and `run`, which really
// taps and types in the app while they are said; `d.see` checks what must show. The business and its two fixed deposit products
// are the made-up lending-group seed (lending-book.mjs, lending-investments.mjs).

import { LENDINGDEMO_SKIP, lendingRoutes, openFromMore } from './lending.mjs';
import { investmentsNav } from './lending-investments.mjs';

export default {
  article: 'set-up-investment-products',
  title: 'How to set up an investment product',
  outcome: 'Members can now invest in the new product.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Open Products setup',
      say: 'The group wants a short 3-month deposit. Tap More at the bottom, then Investments, then Products setup.',
      async run(d) {
        await d.pause(900);
        await openFromMore(d, 'Investments');
        await d.tap(investmentsNav(d.page, 'Products setup'));
        await d.see(d.page.getByText('FD6 6-month fixed deposit'), 'the products are listed');
      },
    },
    {
      caption: 'Code and name',
      say: 'Tap New product. Type a short code, FD3, and the name members will see.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'New product' }));
        await d.type(d.page.getByLabel('Code', { exact: true }), 'FD3');
        await d.type(d.page.getByLabel('Name', { exact: true }), '3-month fixed deposit');
      },
    },
    {
      caption: 'Term, rate and amounts',
      say: 'Type the term in months, 3, and the return rate a year, 8 percent. It is paid at maturity. Then the smallest amount it takes, 300,000.',
      async run(d) {
        await d.type(d.page.getByLabel('Terms offered (months)'), '3');
        await d.type(d.page.getByLabel('Return rate (% a year)'), '8');
        await d.type(d.page.getByLabel('Minimum amount (UGX)'), '300000');
      },
    },
    {
      caption: 'Early withdrawal',
      say: 'Tick Early withdrawal allowed. A member who takes the money early earns 4 percent instead, less a penalty of 1 percent.',
      async run(d) {
        await d.tap(d.page.getByLabel('Early withdrawal allowed'));
        await d.type(d.page.getByLabel('Reduced rate (% a year)'), '4');
        await d.type(d.page.getByLabel('Penalty (% of principal)'), '1');
      },
    },
    {
      caption: 'Tap Create product',
      say: 'Tap Create product. It is on the list now, ready for new investments.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Create product' }));
        const card = d.page.locator('li.rt-card').filter({ hasText: 'FD3 3-month fixed deposit' });
        await d.see(card, 'the new product is on the list');
        await d.show(card);
      },
    },
  ],
};
