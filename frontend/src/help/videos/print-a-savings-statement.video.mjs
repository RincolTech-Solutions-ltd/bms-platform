// How-to video and walkthrough test: see and print a member's savings statement (walkthrough suite slice 3, issue #1197, house
// style ADR-183, test ADR-185). Next to its article, src/help/articles/print-a-savings-statement.md. Each step has a short
// `caption`, the words `say` and `run`, which really taps in the app while they are said; `d.see` checks what must show. The
// business and Tumusiime Ronald's School fees savings account SV000006 are the made-up lending-group seed.

import { LENDINGDEMO_SKIP, lendingRoutes, openFromMore } from './lending.mjs';
import { openSavingsAccount } from './lending-savings.mjs';

export default {
  article: 'print-a-savings-statement',
  title: 'How to print a member\'s savings statement',
  outcome: 'The statement is ready to print or send.',
  seed: 'lending-group',
  start: '/staff',
  stagingSkip: LENDINGDEMO_SKIP,
  routes: (context) => lendingRoutes(context),
  steps: [
    {
      caption: 'Find the member\'s account',
      say: 'Tumusiime Ronald, a teacher, asks for a statement of his school fees savings. Tap More, then Savings, and find his account.',
      async run(d) {
        await d.pause(900);
        await openSavingsAccount(d, openFromMore, 'Tumusiime', 'SV000006');
      },
    },
    {
      caption: 'Tap Statement',
      say: 'Tap Statement. It shows the last three months.',
      async run(d) {
        await d.tap(d.page.getByRole('link', { name: 'Statement', exact: true }));
        await d.see(d.page.getByRole('list', { name: 'Statement lines' }), 'the statement opens');
      },
    },
    {
      caption: 'Choose the days',
      say: 'To show other days, tap the days beside the title. The member, the account and the dates are under it.',
      async run(d) {
        await d.show(d.page.getByRole('button', { name: /^Days/ }).first());
      },
    },
    {
      caption: 'Every movement and the balance',
      say: 'It starts with the opening balance. Then every deposit and interest payment, with the receipt number and the balance after it.',
      async run(d) {
        const opening = d.page.getByRole('list', { name: 'Statement lines' }).getByText('Opening balance');
        await d.scrollTo(opening);
        await d.show(opening.locator('xpath=ancestor::li[1]'));
      },
    },
    {
      caption: 'The closing balance',
      say: 'At the bottom, the money in and out, and the closing balance. To give him a paper copy, print this page from your phone or computer.',
      async run(d) {
        const total = d.page.getByRole('list', { name: 'Statement lines' }).getByText('Closing balance');
        await d.scrollTo(total);
        await d.see(total, 'the totals and closing balance show');
        await d.show(total.locator('xpath=ancestor::li[1]'));
      },
    },
  ],
};
