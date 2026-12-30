// How-to video and walkthrough test: add a savings product (walkthrough suite slice 3, issue #1197, house style ADR-183 and ADR-252, test
// ADR-185). Next to its article, src/help/articles/set-up-savings-products.md. Each step has a short `caption`, the words `say` and
// `run`, which really taps and types in the app while they are said; `d.see` checks what must show. The business and its two
// products, Ordinary savings and School fees savings, are the made-up lending-group seed.

import { LENDINGDEMO_SKIP, lendingRoutes, openFromMore } from './lending.mjs';

export default {
  article: 'set-up-savings-products',
  title: 'How to set up savings products',
  outcome: 'Members can now open Christmas savings.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Open the savings products',
      say: 'The group wants a Christmas savings club, where members save all year and take it out in December. Tap More, then Savings, then Products.',
      async run(d) {
        await d.pause(900);
        await openFromMore(d, 'Savings');
        await d.tap(d.page.getByRole('navigation', { name: 'Savings' }).getByRole('link', { name: 'Products' }));
        await d.see(d.page.getByRole('heading', { name: 'Savings products' }), 'the products open');
      },
    },
    {
      caption: 'Tap New product',
      say: 'Each product shows its interest, the balance it keeps and its fee. Tap New product, and type a short code and the name.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'New product' }));
        await d.type(d.page.getByLabel('Code', { exact: true }), 'XMAS');
        await d.type(d.page.getByLabel('Name', { exact: true }), 'Christmas savings');
      },
    },
    {
      caption: 'The interest it earns',
      say: 'Under Interest, choose On the lowest balance of each month, at 4 percent a year, added yearly.',
      async run(d) {
        await d.choose(d.page.getByLabel('Interest', { exact: true }), 'On the lowest balance of each month');
        await d.type(d.page.getByLabel('Rate, percent a year'), '4');
        await d.choose(d.page.getByLabel('Interest is added'), 'Yearly');
      },
    },
    {
      caption: 'The rules for money in and out',
      say: 'The first deposit is at least 10,000, and one withdrawal is allowed a month. Leave the rest empty.',
      async run(d) {
        await d.type(d.page.getByLabel('First deposit at least (UGX, optional)'), '10000');
        await d.type(d.page.getByLabel('Withdrawals allowed a month (optional)'), '1');
      },
    },
    {
      caption: 'Tap Create product',
      say: 'Tap Create product. Christmas savings is on the list, ready for new accounts.',
      async run(d) {
        await d.tap(d.page.getByRole('button', { name: 'Create product' }));
        const row = d.page.locator('li.rt-card').filter({ hasText: 'Christmas savings' }).first();
        await d.see(row, 'the new product is listed');
        await d.scrollTo(row);
        await d.show(row);
      },
    },
  ],
};
